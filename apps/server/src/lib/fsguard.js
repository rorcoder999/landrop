/**
 * fsguard — the only way a client-supplied path becomes a path on disk.
 *
 * Nothing in this codebase may call `path.join(root, req.query.path)` or hand a
 * client string to `fs` directly. Every route goes through `resolveSafe()` or
 * `resolveRef()`, both of which return a `real` path that has been proven to
 * live inside its configured root.
 *
 * The guarantee, in order:
 *   1. syntactic rejection  — null bytes, control chars, `..`, absolute paths,
 *      drive prefixes, UNC paths, percent-encoded separators;
 *   2. resolution           — resolve against the root, then `realpath` the
 *      deepest existing ancestor so symlinks are resolved, never followed blindly;
 *   3. containment          — assert the result is the root itself or sits
 *      beneath `realpath(root) + sep`. A prefix sibling such as
 *      `/home/r/Documents-private` is not beneath `/home/r/Documents`.
 *
 * Backslash is treated as a path separator on every platform. A Windows client
 * talking to a Linux server must not be able to smuggle `..\..\etc` through, and
 * that costs only the ability to address POSIX filenames containing a literal
 * backslash — a trade this project makes deliberately.
 */

import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {
  ErrorCode,
  MAX_PATH_SEGMENT_LENGTH,
  MAX_REL_PATH_LENGTH,
} from '@landrop/shared';
import { LandropError, invalidPath, pathEscape } from './errors.js';

/** macOS and Windows compare filenames case-insensitively; Linux does not. */
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const IS_WINDOWS = process.platform === 'win32';

/** C0 controls plus DEL. Covers the null byte. */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
/**
 * Percent-encoded `.`, `/`, `\` and NUL, plus the two classic overlong-UTF-8
 * encodings of `/`. A client that means a literal `%2f` in a filename must send
 * it decoded; a client sending `..%2f..%2fetc` is attacking us.
 */
const ENCODED_SEPARATOR_RE = /%(?:2e|2f|5c|00)|%c0%af|%c1%9c/i;
/** `C:` / `c:foo` — a drive-relative or drive-absolute Windows path. */
const WIN_DRIVE_RE = /^[a-zA-Z]:/;
/** `\\server\share` or `//server/share`. */
const UNC_RE = /^[\\/]{2}/;
/** Windows device names. Writing to `NUL` inside a root would not be a file. */
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/* ------------------------------------------------------------------ *
 * Step 1 — syntax
 * ------------------------------------------------------------------ */

/**
 * Validate and canonicalise a client-supplied relative path.
 *
 * @param {unknown} input
 * @returns {string} forward-slash separated, no leading or trailing slash.
 *   `''` means the root directory itself, which is legitimate.
 * @throws {LandropError} INVALID_PATH
 */
export function validateRelPath(input) {
  if (input === undefined || input === null || input === '') return '';
  if (typeof input !== 'string') {
    throw invalidPath('path must be a string');
  }
  if (input.length > MAX_REL_PATH_LENGTH) {
    throw invalidPath(`path is longer than ${MAX_REL_PATH_LENGTH} characters`);
  }
  if (CONTROL_CHARS_RE.test(input)) {
    throw invalidPath('path contains a null byte or control character');
  }
  if (ENCODED_SEPARATOR_RE.test(input)) {
    throw invalidPath('path contains a percent-encoded separator; send decoded paths');
  }
  if (WIN_DRIVE_RE.test(input)) {
    throw invalidPath('path must be relative to its root, not a drive path');
  }
  if (UNC_RE.test(input)) {
    throw invalidPath('UNC paths are not accepted');
  }

  // Backslash is a separator everywhere, so both platforms see the same string.
  const unified = input.replace(/\\/g, '/');
  if (unified.startsWith('/') || path.posix.isAbsolute(unified) || path.win32.isAbsolute(input)) {
    throw invalidPath('path must be relative to its root');
  }

  const segments = [];
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw invalidPath('path must not contain ".." segments');
    }
    if (segment.length > MAX_PATH_SEGMENT_LENGTH) {
      throw invalidPath(`path segment is longer than ${MAX_PATH_SEGMENT_LENGTH} characters`);
    }
    if (IS_WINDOWS && WIN_RESERVED_RE.test(segment)) {
      throw invalidPath(`"${segment}" is a reserved device name on this server`);
    }
    segments.push(segment);
  }
  return segments.join('/');
}

/* ------------------------------------------------------------------ *
 * Step 3 — containment (used by step 2, defined first)
 * ------------------------------------------------------------------ */

function stripTrailingSep(p) {
  if (p.length <= 1) return p;
  // Keep `/` and `C:\` intact — they are their own roots.
  if (IS_WINDOWS && /^[a-zA-Z]:[\\/]?$/.test(p)) return p.slice(0, 2);
  let end = p.length;
  while (end > 1 && (p[end - 1] === path.sep || p[end - 1] === '/')) end -= 1;
  return p.slice(0, end);
}

const compareKey = (p) => (CASE_INSENSITIVE_FS ? p.toLowerCase() : p);

/**
 * True when `target` is the root itself or a descendant of it.
 *
 * The `+ separator` is the whole point: `/home/r/Documents-private` shares a
 * string prefix with `/home/r/Documents` but is not inside it.
 *
 * @param {string} rootRealPath absolute, already realpath'd
 * @param {string} target absolute, already realpath'd
 */
export function isWithinRoot(rootRealPath, target) {
  const root = compareKey(stripTrailingSep(rootRealPath));
  const t = compareKey(stripTrailingSep(target));
  if (t === root) return true;
  // Accept either separator so a mixed-separator caller cannot slip past.
  return t.startsWith(`${root}${path.sep}`) || t.startsWith(`${root}/`);
}

/* ------------------------------------------------------------------ *
 * Step 2 — resolution
 * ------------------------------------------------------------------ */

function mapResolveError(err) {
  if (err?.code === 'ELOOP') {
    return new LandropError(ErrorCode.SYMLINK_LOOP, 'path resolves through a symlink cycle');
  }
  if (err?.code === 'EACCES' || err?.code === 'EPERM') {
    return new LandropError(ErrorCode.ACCESS_DENIED, 'the server may not resolve that path');
  }
  return err;
}

/** True when the error means "this component is not there yet". */
const isMissing = (err) =>
  err?.code === 'ENOENT' || err?.code === 'ENOTDIR' || err?.code === 'UNKNOWN';

/**
 * `fs.realpath` fails on paths that do not exist yet, but uploads, mkdir and
 * rename all target paths that do not exist yet. So realpath the deepest
 * ancestor that *does* exist, then re-attach the missing tail. The tail can
 * only be plain names — `validateRelPath` already removed `.` and `..` — so
 * re-attaching cannot reintroduce traversal.
 */
async function realpathDeepest(target) {
  let current = target;
  const missing = [];
  for (;;) {
    try {
      const real = await fsp.realpath(current);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch (err) {
      if (!isMissing(err)) throw mapResolveError(err);
      const parent = path.dirname(current);
      if (parent === current) {
        throw pathEscape('path has no resolvable ancestor');
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Synchronous twin of {@link realpathDeepest}, for boot-time config loading.
 *
 * `realpathSync.native`, not `realpathSync`: the plain version is a JS
 * emulation that leaves Windows 8.3 short names (`RIZWAN~1`) intact, while the
 * async `fsp.realpath` used above goes straight to libuv and expands them. The
 * two must agree or containment comparisons fail — and expanding is also the
 * safer behaviour, since a short name is an alias for a path the caller never
 * spelled out.
 */
function realpathDeepestSync(target) {
  let current = target;
  const missing = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch (err) {
      if (!isMissing(err)) throw mapResolveError(err);
      const parent = path.dirname(current);
      if (parent === current) {
        throw pathEscape('path has no resolvable ancestor');
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function assertRootShape(root) {
  if (!root || typeof root.realPath !== 'string' || !root.realPath) {
    throw new LandropError(ErrorCode.ROOT_NOT_FOUND, 'root is not resolved');
  }
}

/** The escape error. Deliberately says nothing about the host filesystem. */
function escaped(root, rel) {
  return pathEscape(`"${rel}" resolves outside ${root.label ?? root.id}`, {
    root: root.id,
    path: rel,
  });
}

/**
 * @typedef {object} ResolveOptions
 * @property {boolean} [resolveFinal=true]
 *   `true`  — follow a symlink at the final segment. Use for reads and writes:
 *             a link pointing outside its root then fails containment, which is
 *             exactly the rule "listed but not readable".
 *   `false` — resolve only the parent and keep the final segment literal. Use
 *             for `lstat`, `unlink`, `rename` — operations that act on the link
 *             itself rather than its target.
 * @property {boolean} [mustExist=false] Throw NOT_FOUND when nothing is there.
 */

/**
 * Turn `(root, clientPath)` into a path that is safe to hand to `fs`.
 *
 * @param {import('@landrop/shared').ResolvedRoot} root
 * @param {unknown} relPath
 * @param {ResolveOptions} [options]
 * @returns {Promise<import('@landrop/shared').SafePath>}
 */
export async function resolveSafe(root, relPath, options = {}) {
  const { resolveFinal = true, mustExist = false } = options;
  assertRootShape(root);

  const rel = validateRelPath(relPath);
  const segments = rel === '' ? [] : rel.split('/');
  const abs = path.resolve(root.realPath, ...segments);

  let real;
  if (resolveFinal || segments.length === 0) {
    real = await realpathDeepest(abs);
  } else {
    const parentReal = await realpathDeepest(path.dirname(abs));
    if (!isWithinRoot(root.realPath, parentReal)) throw escaped(root, rel);
    real = path.join(parentReal, /** @type {string} */ (segments.at(-1)));
  }

  if (!isWithinRoot(root.realPath, real)) throw escaped(root, rel);

  if (mustExist) {
    const stat = await fsp.lstat(real).catch(() => null);
    if (!stat) {
      throw new LandropError(ErrorCode.NOT_FOUND, `"${rel || '/'}" does not exist`, {
        root: root.id,
        path: rel,
      });
    }
  }

  return { root, rootId: root.id, rel, abs, real, writable: root.writable === true };
}

/**
 * Synchronous {@link resolveSafe}. Only for startup paths — never inside a
 * request handler, where blocking the event loop on a network mount would stall
 * every other transfer.
 *
 * @param {import('@landrop/shared').ResolvedRoot} root
 * @param {unknown} relPath
 * @param {ResolveOptions} [options]
 * @returns {import('@landrop/shared').SafePath}
 */
export function resolveSafeSync(root, relPath, options = {}) {
  const { resolveFinal = true, mustExist = false } = options;
  assertRootShape(root);

  const rel = validateRelPath(relPath);
  const segments = rel === '' ? [] : rel.split('/');
  const abs = path.resolve(root.realPath, ...segments);

  let real;
  if (resolveFinal || segments.length === 0) {
    real = realpathDeepestSync(abs);
  } else {
    const parentReal = realpathDeepestSync(path.dirname(abs));
    if (!isWithinRoot(root.realPath, parentReal)) throw escaped(root, rel);
    real = path.join(parentReal, /** @type {string} */ (segments.at(-1)));
  }

  if (!isWithinRoot(root.realPath, real)) throw escaped(root, rel);

  if (mustExist && !fs.existsSync(real)) {
    throw new LandropError(ErrorCode.NOT_FOUND, `"${rel || '/'}" does not exist`, {
      root: root.id,
      path: rel,
    });
  }

  return { root, rootId: root.id, rel, abs, real, writable: root.writable === true };
}

/* ------------------------------------------------------------------ *
 * Root lookup, write permission, symlink inspection
 * ------------------------------------------------------------------ */

/**
 * @param {{ roots: import('@landrop/shared').ResolvedRoot[] }} config
 * @param {unknown} rootId
 * @returns {import('@landrop/shared').ResolvedRoot}
 */
export function getRoot(config, rootId) {
  if (typeof rootId !== 'string' || rootId === '') {
    throw new LandropError(ErrorCode.ROOT_NOT_FOUND, 'no root specified');
  }
  const root = config.roots.find((r) => r.id === rootId);
  if (!root) {
    throw new LandropError(ErrorCode.ROOT_NOT_FOUND, `no root named "${rootId}"`);
  }
  return root;
}

/**
 * Resolve a `{ root, path }` Ref straight from a request body or query.
 *
 * @param {{ roots: import('@landrop/shared').ResolvedRoot[] }} config
 * @param {{ root?: unknown, path?: unknown }} ref
 * @param {ResolveOptions} [options]
 */
export function resolveRef(config, ref, options) {
  const root = getRoot(config, ref?.root);
  return resolveSafe(root, ref?.path, options);
}

/**
 * Guard every mutating operation. The message is the one the UI shows verbatim.
 * @param {import('@landrop/shared').ResolvedRoot} root
 */
export function assertWritable(root) {
  if (root?.writable !== true) {
    throw new LandropError(
      ErrorCode.ROOT_READONLY,
      `${root?.label ?? root?.id} is read-only. Change it in landrop.config.json to allow writes.`,
      { root: root?.id },
    );
  }
}

/** {@link resolveSafe} for a write. Refuses read-only roots before touching disk. */
export async function resolveSafeForWrite(root, relPath, options) {
  assertWritable(root);
  return resolveSafe(root, relPath, options);
}

/** {@link resolveRef} for a write. */
export function resolveRefForWrite(config, ref, options) {
  const root = getRoot(config, ref?.root);
  assertWritable(root);
  return resolveSafe(root, ref?.path, options);
}

/**
 * Classify an entry without following its link — what listing needs.
 * A symlink whose target leaves the root is reported, with `readable: false`,
 * so the UI can show it greyed out rather than pretending it is not there.
 *
 * @param {import('@landrop/shared').ResolvedRoot} root
 * @param {unknown} relPath
 * @returns {Promise<import('@landrop/shared').LinkInfo>}
 */
export async function inspectLink(root, relPath) {
  const safe = await resolveSafe(root, relPath, { resolveFinal: false });
  const stat = await fsp.lstat(safe.real).catch(() => null);

  if (!stat) {
    throw new LandropError(ErrorCode.NOT_FOUND, `"${safe.rel || '/'}" does not exist`, {
      root: root.id,
      path: safe.rel,
    });
  }
  if (!stat.isSymbolicLink()) {
    return {
      rel: safe.rel,
      real: safe.real,
      isSymlink: false,
      target: null,
      escapes: false,
      readable: true,
    };
  }

  const target = await fsp.readlink(safe.real).catch(() => null);
  let escapes;
  try {
    escapes = !isWithinRoot(root.realPath, await realpathDeepest(safe.real));
  } catch {
    // Unresolvable — a cycle or a dangling link into forbidden territory.
    escapes = true;
  }

  return {
    rel: safe.rel,
    real: safe.real,
    isSymlink: true,
    target,
    escapes,
    readable: !escapes,
  };
}

/** Exposed for the config loader, which realpaths root directories at boot. */
export { realpathDeepest, realpathDeepestSync };
