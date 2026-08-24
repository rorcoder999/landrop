/**
 * Recursive search, yielded as it goes.
 *
 * An async generator rather than a function returning an array: §6 wants
 * results streaming in with a live count and a working cancel button, which
 * means the first match must reach the client long before the walk finishes.
 *
 * Symlinked directories are matched but never descended into. Not following
 * them removes the possibility of a cycle entirely, which is a better trade
 * than maintaining a visited-realpath set for a case that barely occurs.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { describeEntry, isInternalName, joinRel } from './entries.js';
import { isHiddenName } from './patterns.js';

/** Substring by default; `*`/`?` switch it to a glob over the whole name. */
function buildMatcher(q) {
  const needle = q.trim();
  if (!needle) return () => false;

  if (/[*?]/.test(needle)) {
    const source = needle
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/[*?]/g, (m) => (m === '*' ? '.*' : '.'));
    const re = new RegExp(`^${source}$`, 'i');
    return (name) => re.test(name);
  }

  const lower = needle.toLowerCase();
  return (name) => name.toLowerCase().includes(lower);
}

function passesFilters(entry, { type, minSize, maxSize, modifiedAfter }) {
  if (type && type !== 'any') {
    if (type === 'file') {
      if (entry.isDir) return false;
    } else if (type === 'dir') {
      if (!entry.isDir) return false;
    } else if (entry.kind !== type) {
      return false;
    }
  }
  if (minSize !== undefined && entry.size < minSize) return false;
  if (maxSize !== undefined && entry.size > maxSize) return false;
  if (modifiedAfter !== undefined && entry.mtime < modifiedAfter) return false;
  return true;
}

/**
 * @param {object} args
 * @param {import('@landrop/shared').ResolvedRoot} args.root
 * @param {import('@landrop/shared').SafePath} args.safe   where to start
 * @param {import('@landrop/shared').ResolvedConfig} args.config
 * @param {(kind: string) => boolean} args.canThumb
 * @param {object} args.query  q, type, minSize, maxSize, modifiedAfter, limit, showHidden
 * @param {AbortSignal} [args.signal]
 * @yields {import('@landrop/shared').SearchEvent}
 */
export async function* searchTree({ root, safe, config, canThumb, query, signal }) {
  const matches = buildMatcher(query.q);
  const limit = query.limit;

  /** Breadth-first: shallow results, which are usually the wanted ones, land first. */
  const queue = [{ rel: safe.rel, real: safe.real }];
  let matched = 0;
  let scanned = 0;
  let truncated = false;

  while (queue.length > 0) {
    if (signal?.aborted) return;
    const current = queue.shift();

    let dirents;
    try {
      dirents = await fsp.readdir(current.real, { withFileTypes: true });
    } catch {
      // Unreadable subtree: skip it and keep going rather than failing the
      // whole search over one locked folder.
      continue;
    }

    for (const dirent of dirents) {
      if (signal?.aborted) return;

      const { name } = dirent;
      if (isInternalName(name, config)) continue;
      if (!query.showHidden && isHiddenName(name, config.hiddenFilePatterns)) continue;

      scanned += 1;
      const rel = joinRel(current.rel, name);
      const isSymlink = dirent.isSymbolicLink();

      if (dirent.isDirectory() && !isSymlink) {
        queue.push({ rel, real: path.join(current.real, name) });
      }

      if (!matches(name)) continue;

      // Only now is a stat worth paying for.
      const entry = await describeEntry({
        dirReal: current.real,
        root,
        name,
        rel,
        direntIsDir: isSymlink ? null : dirent.isDirectory(),
        isSymlink,
        canThumb,
      });

      if (!passesFilters(entry, query)) continue;

      matched += 1;
      yield { type: 'result', entry };

      if (matched >= limit) {
        // Stopped early, so there may well be more matches than were reported.
        yield { type: 'done', matched, scanned, truncated: true };
        return;
      }
    }
  }

  yield { type: 'done', matched, scanned, truncated };
}
