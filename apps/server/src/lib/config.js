/**
 * Config loader for landrop.config.json.
 *
 * Loading is strict on purpose: a typo in a root path or a nested root is a
 * security question, not a convenience question, so the server refuses to start
 * rather than exposing something the user did not mean to expose.
 *
 * Hot reload keeps the same posture. A reload that fails validation is
 * discarded and the previous good config stays live — editing the file badly
 * must never open the server up, and must never take it down mid-transfer.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ConfigSchema, ErrorCode } from '@landrop/shared';
import { LandropError, configInvalid } from './errors.js';
import { isWithinRoot, validateRelPath } from './fsguard.js';

export const CONFIG_FILENAME = 'landrop.config.json';

/** Walk up from `startDir` looking for landrop.config.json. */
export function findConfigPath(startDir = process.cwd()) {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, CONFIG_FILENAME);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** `~` and `~/x` expand to the home directory; `~user` is not supported. */
function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function formatZodIssues(error) {
  return error.issues.map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : '(root)';
    return `${where}: ${issue.message}`;
  });
}

/**
 * Resolve one configured root to an absolute, symlink-free directory.
 * @returns {import('@landrop/shared').ResolvedRoot}
 */
function resolveRoot(root, configDir) {
  const expanded = expandHome(root.path);
  const absolute = path.resolve(configDir, expanded);

  let realPath;
  try {
    // .native to match the resolver fsguard uses; see realpathDeepestSync.
    realPath = fs.realpathSync.native(absolute);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw configInvalid(
        `root "${root.id}" points at ${absolute}, which does not exist. Create it or fix the path in ${CONFIG_FILENAME}.`,
      );
    }
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      throw configInvalid(`root "${root.id}" at ${absolute} cannot be read by this user.`);
    }
    throw configInvalid(`root "${root.id}" at ${absolute} could not be resolved: ${err?.code ?? err}`);
  }

  const stat = fs.statSync(realPath);
  if (!stat.isDirectory()) {
    throw configInvalid(`root "${root.id}" points at ${absolute}, which is not a directory.`);
  }

  return { ...root, configuredPath: root.path, realPath };
}

/**
 * Roots must be disjoint. A writable root nested inside a read-only one would
 * silently defeat the read-only flag, and overlapping roots make trash,
 * watching and the sync index ambiguous.
 */
function assertRootsDisjoint(roots) {
  for (let i = 0; i < roots.length; i += 1) {
    for (let j = i + 1; j < roots.length; j += 1) {
      const a = roots[i];
      const b = roots[j];
      if (isWithinRoot(a.realPath, b.realPath) || isWithinRoot(b.realPath, a.realPath)) {
        throw configInvalid(
          `roots "${a.id}" and "${b.id}" overlap on disk (${a.realPath} / ${b.realPath}). Roots must not contain one another.`,
        );
      }
    }
  }
}

/** Split `docs/_Inbox` into a Ref and check the target root can be written. */
function resolveInbox(inbox, roots) {
  if (!inbox) return null;
  const unified = inbox.replace(/\\/g, '/');
  const slash = unified.indexOf('/');
  const rootId = slash === -1 ? unified : unified.slice(0, slash);
  const rest = slash === -1 ? '' : unified.slice(slash + 1);

  const root = roots.find((r) => r.id === rootId);
  if (!root) {
    throw configInvalid(`inbox references unknown root "${rootId}".`);
  }
  if (!root.writable) {
    throw configInvalid(
      `inbox is in root "${rootId}", which is read-only. Uploads need a writable root.`,
    );
  }

  let rel;
  try {
    rel = validateRelPath(rest);
  } catch (err) {
    throw configInvalid(`inbox path is not valid: ${err.message}`);
  }
  return { root: rootId, path: rel };
}

/**
 * Read, validate and resolve a config file.
 *
 * @param {string} configPath
 * @returns {Promise<import('@landrop/shared').ResolvedConfig>}
 * @throws {LandropError} CONFIG_INVALID with every problem spelled out
 */
export async function loadConfig(configPath) {
  const absolute = path.resolve(configPath);

  let text;
  try {
    text = await fsp.readFile(absolute, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw configInvalid(`${absolute} not found. Create it before starting the server.`);
    }
    throw configInvalid(`${absolute} could not be read: ${err?.code ?? err}`);
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw configInvalid(`${CONFIG_FILENAME} is not valid JSON: ${err.message}`);
  }

  const parsed = ConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error);
    throw configInvalid(`${CONFIG_FILENAME} is not valid:\n  ${issues.join('\n  ')}`, issues);
  }

  const configDir = path.dirname(absolute);
  const roots = parsed.data.roots.map((root) => resolveRoot(root, configDir));
  assertRootsDisjoint(roots);
  const inboxRef = resolveInbox(parsed.data.inbox, roots);

  return {
    ...parsed.data,
    roots,
    configPath: absolute,
    configDir,
    inboxRef,
    loadedAt: Date.now(),
  };
}

/**
 * Holds the live config and reloads it when the file changes.
 *
 * Events:
 *   `change`  (next, previous) — a reload validated and is now live
 *   `invalid` (LandropError)   — a reload failed; the previous config stays live
 *
 * `invalid` rather than `error` so an unhandled listener cannot crash the
 * process the way EventEmitter's special-cased `error` event would.
 */
export class ConfigStore extends EventEmitter {
  #config;
  #watcher = null;
  #debounce = null;
  #debounceMs;
  #closed = false;

  constructor(config, { debounceMs = 250 } = {}) {
    super();
    this.#config = config;
    this.#debounceMs = debounceMs;
  }

  /**
   * @param {string} configPath
   * @param {{ watch?: boolean, debounceMs?: number }} [options]
   */
  static async open(configPath, options = {}) {
    const { watch = false, debounceMs = 250 } = options;
    const config = await loadConfig(configPath);
    const store = new ConfigStore(config, { debounceMs });
    if (watch) store.watch();
    return store;
  }

  /** @returns {import('@landrop/shared').ResolvedConfig} */
  get current() {
    return this.#config;
  }

  get configPath() {
    return this.#config.configPath;
  }

  /** @param {string} id */
  getRoot(id) {
    const root = this.#config.roots.find((r) => r.id === id);
    if (!root) throw new LandropError(ErrorCode.ROOT_NOT_FOUND, `no root named "${id}"`);
    return root;
  }

  /**
   * Re-read the file. Returns the new config, or null when it was rejected.
   * Never throws — a bad edit is an event, not a crash.
   */
  async reload() {
    try {
      const next = await loadConfig(this.#config.configPath);
      const previous = this.#config;
      this.#config = next;
      this.emit('change', next, previous);
      return next;
    } catch (err) {
      const error =
        err instanceof LandropError
          ? err
          : configInvalid(`reload failed: ${err?.message ?? err}`);
      this.emit('invalid', error);
      return null;
    }
  }

  /**
   * Watch the *directory*, not the file. Editors that save by writing a temp
   * file and renaming over the original break a file watch on the first save.
   */
  watch() {
    if (this.#watcher || this.#closed) return;
    const dir = this.#config.configDir;
    const name = path.basename(this.#config.configPath);

    this.#watcher = fs.watch(dir, { persistent: true }, (_event, filename) => {
      if (filename && path.basename(filename.toString()) !== name) return;
      if (this.#debounce) clearTimeout(this.#debounce);
      this.#debounce = setTimeout(() => {
        this.#debounce = null;
        void this.reload();
      }, this.#debounceMs);
      this.#debounce.unref?.();
    });

    this.#watcher.on('error', (err) => {
      this.emit('invalid', configInvalid(`config watcher failed: ${err.message}`));
    });
  }

  close() {
    this.#closed = true;
    if (this.#debounce) {
      clearTimeout(this.#debounce);
      this.#debounce = null;
    }
    this.#watcher?.close();
    this.#watcher = null;
    this.removeAllListeners();
  }
}
