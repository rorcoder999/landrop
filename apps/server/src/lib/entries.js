/**
 * Turning directory contents into `Entry` records.
 *
 * Two rules run through this file:
 *
 *  - An entry the server cannot stat is still listed, flagged
 *    `unreadableReason`. A file manager that silently drops files it cannot
 *    read is worse than one that shows them greyed out — the user goes looking
 *    for something they know is there and concludes the tool lost it.
 *  - A symlink is described by `lstat` first. Its target is consulted only
 *    after fsguard confirms the target is inside the root.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { ErrorCode, INTERNAL_DIR_NAMES } from '@landrop/shared';
import { LandropError } from './errors.js';
import { classify } from './mime.js';
import { isHiddenName } from './patterns.js';
import { isWithinRoot } from './fsguard.js';
import { mapWithConcurrency } from './pool.js';

/**
 * Wide enough to keep the disk busy, narrow enough to leave room in the libuv
 * threadpool for in-flight transfers.
 */
const STAT_CONCURRENCY = 64;

/** Directories LANDROP owns. Hidden from listing and search unconditionally. */
export function isInternalName(name, config) {
  return name === config.trashDirName || INTERNAL_DIR_NAMES.includes(name);
}

export const joinRel = (parentRel, name) => (parentRel ? `${parentRel}/${name}` : name);

export const parentRelOf = (rel) => {
  if (!rel) return null;
  const cut = rel.lastIndexOf('/');
  return cut === -1 ? '' : rel.slice(0, cut);
};

/** Root label first, then one crumb per segment, each carrying its full path. */
export function breadcrumbsFor(root, rel) {
  const crumbs = [{ name: root.label, path: '' }];
  if (!rel) return crumbs;
  let acc = '';
  for (const segment of rel.split('/')) {
    acc = acc ? `${acc}/${segment}` : segment;
    crumbs.push({ name: segment, path: acc });
  }
  return crumbs;
}

function mapReaddirError(err, rel) {
  if (err?.code === 'ENOTDIR') {
    return new LandropError(ErrorCode.NOT_A_DIRECTORY, `"${rel || '/'}" is not a folder`);
  }
  if (err?.code === 'ENOENT') {
    return new LandropError(ErrorCode.NOT_FOUND, `"${rel || '/'}" does not exist`);
  }
  if (err?.code === 'EACCES' || err?.code === 'EPERM') {
    return new LandropError(ErrorCode.ACCESS_DENIED, `"${rel || '/'}" cannot be read`);
  }
  return err;
}

/**
 * Describe one directory entry.
 *
 * @param {object} args
 * @param {string} args.dirReal   realpath of the containing directory
 * @param {import('@landrop/shared').ResolvedRoot} args.root
 * @param {string} args.name
 * @param {string} args.rel       path of this entry relative to the root
 * @param {boolean | null} args.direntIsDir  from readdir, when available
 * @param {boolean} args.isSymlink
 * @param {(kind: string) => boolean} args.canThumb
 * @returns {Promise<import('@landrop/shared').Entry>}
 */
export async function describeEntry({
  dirReal,
  root,
  name,
  rel,
  direntIsDir,
  isSymlink,
  canThumb,
}) {
  const full = path.join(dirReal, name);

  let stats = null;
  let unreadableReason;
  try {
    stats = await fsp.lstat(full);
  } catch (err) {
    unreadableReason = err?.code ?? 'ESTAT';
  }

  const linkIsSymlink = isSymlink ?? stats?.isSymbolicLink() ?? false;
  let isDir = direntIsDir ?? stats?.isDirectory() ?? false;
  let readable = true;

  if (linkIsSymlink) {
    // Follow only far enough to answer "is this inside the root?".
    try {
      const target = await fsp.realpath(full);
      if (!isWithinRoot(root.realPath, target)) {
        readable = false;
        isDir = false;
      } else {
        const targetStats = await fsp.stat(full);
        isDir = targetStats.isDirectory();
        stats = targetStats; // size and times describe the target
      }
    } catch {
      // Dangling, cyclic, or unreadable — list it, do not resolve it.
      readable = false;
      isDir = false;
    }
  }

  const { ext, mime, kind } = classify(name, isDir);

  /** @type {import('@landrop/shared').Entry} */
  const entry = {
    name,
    path: rel,
    isDir,
    size: isDir ? 0 : (stats?.size ?? 0),
    mtime: stats ? Math.round(stats.mtimeMs) : 0,
    ctime: stats ? Math.round(stats.ctimeMs) : 0,
    mime,
    ext,
    kind,
    isSymlink: linkIsSymlink,
    hasThumb: !isDir && readable && !unreadableReason && canThumb(kind),
  };
  if (linkIsSymlink) entry.readable = readable;
  if (unreadableReason) entry.unreadableReason = unreadableReason;
  return entry;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Sort in place. Folders always come first regardless of direction — reversing
 * the sort should not scatter folders through the file list.
 */
export function sortEntries(entries, key = 'name', order = 'asc') {
  const direction = order === 'desc' ? -1 : 1;
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let cmp = 0;
    switch (key) {
      case 'size':
        cmp = a.size - b.size;
        break;
      case 'mtime':
        cmp = a.mtime - b.mtime;
        break;
      case 'type':
        // Extensionless files sort last rather than first.
        cmp = collator.compare(a.ext || '￿', b.ext || '￿');
        break;
      default:
        cmp = 0;
    }
    if (cmp === 0) cmp = collator.compare(a.name, b.name);
    return cmp * direction;
  });
  return entries;
}

/**
 * List one directory.
 *
 * @param {object} args
 * @param {import('@landrop/shared').ResolvedRoot} args.root
 * @param {import('@landrop/shared').SafePath} args.safe
 * @param {import('@landrop/shared').ResolvedConfig} args.config
 * @param {(kind: string) => boolean} args.canThumb
 * @param {{ sort?: string, order?: string, showHidden?: boolean }} args.options
 * @returns {Promise<import('@landrop/shared').ListResult>}
 */
export async function listDirectory({ root, safe, config, canThumb, options = {} }) {
  const { sort = 'name', order = 'asc', showHidden = false } = options;

  let dirents;
  try {
    dirents = await fsp.readdir(safe.real, { withFileTypes: true });
  } catch (err) {
    throw mapReaddirError(err, safe.rel);
  }

  // Filter before statting: on a 50k directory this is the difference between
  // 50k syscalls and only as many as we are actually going to show.
  let hiddenCount = 0;
  const visible = [];
  for (const dirent of dirents) {
    if (isInternalName(dirent.name, config)) continue;
    if (!showHidden && isHiddenName(dirent.name, config.hiddenFilePatterns)) {
      hiddenCount += 1;
      continue;
    }
    visible.push(dirent);
  }

  const entries = await mapWithConcurrency(visible, STAT_CONCURRENCY, (dirent) =>
    describeEntry({
      dirReal: safe.real,
      root,
      name: dirent.name,
      rel: joinRel(safe.rel, dirent.name),
      direntIsDir: dirent.isSymbolicLink() ? null : dirent.isDirectory(),
      isSymlink: dirent.isSymbolicLink(),
      canThumb,
    }),
  );

  sortEntries(entries, sort, order);

  return {
    root: root.id,
    path: safe.rel,
    entries,
    parent: parentRelOf(safe.rel),
    breadcrumbs: breadcrumbsFor(root, safe.rel),
    rootWritable: root.writable === true,
    hiddenCount,
  };
}
