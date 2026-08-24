import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

/**
 * Stream a file through a digest. Never buffers the file, so a 40 GB video
 * costs the same memory as a 4 KB note.
 *
 * @param {string} filePath already resolved through fsguard
 * @param {'sha256' | 'md5'} algo
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<string>} lower-case hex
 */
export async function hashFile(filePath, algo = 'sha256', options = {}) {
  const hash = createHash(algo);
  const source = createReadStream(filePath, { signal: options.signal });
  await pipeline(source, hash);
  return hash.digest('hex');
}
