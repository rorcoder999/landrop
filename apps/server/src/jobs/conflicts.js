/**
 * The conflict policy matrix (§5).
 *
 * `ask` is the interesting one: the job stops, publishes the conflicting pair,
 * and waits for the client. Every other policy is decided here without pausing.
 *
 * Directories are merged rather than prompted about. Asking "this folder exists,
 * overwrite?" for every folder in a deep tree is unusable, and "overwrite" would
 * be ambiguous anyway — users mean "put my files in there", not "delete what is
 * already in there". Conflicts are therefore always resolved per file.
 */

import path from 'node:path';
import { statOrNull } from './fsops.js';

/**
 * Split on the last extension. `path.extname` already treats `.gitignore` as
 * extensionless, which is what we want — `.gitignore (2)` beats `(2).gitignore`.
 */
export function splitName(name) {
  const ext = path.extname(name);
  return ext ? { stem: name.slice(0, -ext.length), ext } : { stem: name, ext: '' };
}

/** §5: `rename` produces `file (2).ext`, incrementing. */
export async function nextAvailableName(dirReal, name) {
  const { stem, ext } = splitName(name);
  for (let n = 2; n < 10_000; n += 1) {
    const candidate = `${stem} (${n})${ext}`;
    if (!(await statOrNull(path.join(dirReal, candidate)))) return candidate;
  }
  // Pathological; fall back to something guaranteed unique.
  return `${stem} (${Date.now()})${ext}`;
}

/**
 * Decide what to do about one destination name.
 *
 * @param {object} args
 * @param {string} args.destDirReal
 * @param {string} args.name              proposed name in the destination
 * @param {import('node:fs').Stats} args.srcStat
 * @param {string} args.policy            one of CONFLICT_POLICIES
 * @param {(prompt: object) => Promise<string>} args.ask  resolves to a decision
 * @param {object} args.srcRef            { root, path } for the prompt
 * @param {string} args.destRootId
 * @param {string} args.destRel           destination directory, relative to root
 * @returns {Promise<{ action: 'write'|'overwrite'|'skip'|'merge', name: string }>}
 */
export async function planTarget({
  destDirReal,
  name,
  srcStat,
  policy,
  ask,
  srcRef,
  destRootId,
  destRel,
}) {
  const targetReal = path.join(destDirReal, name);
  const targetStat = await statOrNull(targetReal);

  if (!targetStat) return { action: 'write', name };

  // Two directories: merge, and let the files inside raise their own conflicts.
  if (srcStat.isDirectory() && targetStat.isDirectory()) {
    return { action: 'merge', name };
  }

  let decision = policy;

  if (policy === 'ask') {
    decision = await ask({
      source: {
        root: srcRef.root,
        path: srcRef.path,
        size: srcStat.size,
        mtime: Math.round(srcStat.mtimeMs),
        isDir: srcStat.isDirectory(),
      },
      target: {
        root: destRootId,
        path: destRel ? `${destRel}/${name}` : name,
        size: targetStat.size,
        mtime: Math.round(targetStat.mtimeMs),
        isDir: targetStat.isDirectory(),
      },
      renameTo: await nextAvailableName(destDirReal, name),
    });
  }

  switch (decision) {
    case 'skip':
      return { action: 'skip', name };
    case 'overwrite':
      return { action: 'overwrite', name };
    case 'rename':
      return { action: 'write', name: await nextAvailableName(destDirReal, name) };
    case 'keepNewer':
      return srcStat.mtimeMs > targetStat.mtimeMs
        ? { action: 'overwrite', name }
        : { action: 'skip', name };
    default:
      return { action: 'skip', name };
  }
}
