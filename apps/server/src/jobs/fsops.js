/**
 * Filesystem primitives used by the operations.
 *
 * Everything here takes paths that fsguard has already resolved. Nothing in
 * this file validates paths — that is deliberate, so there is exactly one place
 * where validation happens and no temptation to do it twice, differently.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { ErrorCode } from '@landrop/shared';
import { LandropError } from '../lib/errors.js';

export async function statOrNull(real) {
  try {
    return await fsp.lstat(real);
  } catch {
    return null;
  }
}

export const exists = async (real) => (await statOrNull(real)) !== null;

/** Walk a tree depth-first, directories before their contents. */
export async function* walkTree(real, rel = '') {
  const stats = await fsp.lstat(real);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    yield { real, rel, isDir: false, size: stats.size, mtimeMs: stats.mtimeMs };
    return;
  }
  yield { real, rel, isDir: true, size: 0, mtimeMs: stats.mtimeMs };

  const dirents = await fsp.readdir(real, { withFileTypes: true });
  for (const dirent of dirents) {
    yield* walkTree(path.join(real, dirent.name), rel ? `${rel}/${dirent.name}` : dirent.name);
  }
}

/**
 * Count items and bytes up front so progress has a denominator.
 * §5 requires totalBytes and totalItems on every job.
 */
export async function measureTree(real, signal) {
  let items = 0;
  let bytes = 0;
  for await (const node of walkTree(real)) {
    if (signal?.aborted) break;
    items += 1;
    bytes += node.size;
  }
  return { items, bytes };
}

/**
 * Copy one file, hashing the source as the bytes go past.
 *
 * The hash is free here — the data is already in memory — which is what makes
 * verify-after-copy affordable on a cross-device move.
 *
 * @returns {Promise<string>} sha256 of the source, lower-case hex
 */
export async function copyFileHashed(src, dest, { signal, onBytes, algo = 'sha256' } = {}) {
  const hash = createHash(algo);
  await pipeline(
    createReadStream(src, { signal }),
    async function* count(source) {
      for await (const chunk of source) {
        hash.update(chunk);
        onBytes?.(chunk.length);
        yield chunk;
      }
    },
    createWriteStream(dest),
    { signal },
  );
  return hash.digest('hex');
}

export async function hashPath(real, algo = 'sha256', signal) {
  const hash = createHash(algo);
  await pipeline(createReadStream(real, { signal }), hash, { signal });
  return hash.digest('hex');
}

/** Copies should keep the original's timestamps; a copy is not a new file. */
export async function preserveTimes(src, dest) {
  try {
    const stats = await fsp.stat(src);
    await fsp.utimes(dest, stats.atime, stats.mtime);
  } catch {
    // Timestamps are cosmetic. Never fail a transfer over them.
  }
}

export async function ensureDir(real) {
  await fsp.mkdir(real, { recursive: true });
}

export async function removePath(real) {
  await fsp.rm(real, { recursive: true, force: true, maxRetries: 3 });
}

/**
 * Move a single file, falling back to copy-verify-unlink across devices.
 *
 * §4 requires this fallback; §13 requires that a failed verify leaves the
 * source intact. So the source is unlinked only after the destination has been
 * read back and matched — and if it does not match, the *destination* is what
 * gets removed.
 *
 * @param {object} [options]
 * @param {(real: string, algo: string, signal?: AbortSignal) => Promise<string>} [options.verifyWith]
 *   Seam for reading the destination back. Defaults to hashing it for real;
 *   tests substitute it to exercise the mismatch branch, which is otherwise
 *   unreachable without corrupting a file mid-write.
 * @returns {Promise<'rename' | 'copy'>} which strategy was used
 */
export async function moveFileAcrossDevices(
  src,
  dest,
  { signal, onBytes, verifyWith = hashPath } = {},
) {
  try {
    await fsp.rename(src, dest);
    return 'rename';
  } catch (err) {
    if (err?.code !== 'EXDEV') throw err;
  }

  const sourceHash = await copyFileHashed(src, dest, { signal, onBytes });
  const destHash = await verifyWith(dest, 'sha256', signal);

  if (sourceHash !== destHash) {
    await removePath(dest);
    throw new LandropError(
      ErrorCode.VERIFY_FAILED,
      `"${path.basename(src)}" did not match after copying, so the original was kept`,
      { expected: sourceHash, actual: destHash },
    );
  }

  await preserveTimes(src, dest);
  await fsp.unlink(src);
  return 'copy';
}

/**
 * Is `candidate` the same as, or inside, `ancestor`?
 * Used to reject copying a folder into its own descendant before any bytes move.
 */
export function isSameOrInside(ancestor, candidate) {
  const insensitive = process.platform === 'win32' || process.platform === 'darwin';
  const a = insensitive ? ancestor.toLowerCase() : ancestor;
  const c = insensitive ? candidate.toLowerCase() : candidate;
  return c === a || c.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
}
