/**
 * Chunked, resumable uploads.
 *
 * The design turns on one decision: **which chunks have arrived is read from
 * the chunk directory, never from the database.** A row claiming a chunk that
 * is not on disk assembles a corrupt file, and the two can always diverge — the
 * process can die between the write and the commit. The filesystem is the only
 * thing that knows what actually landed, so it is the only thing asked.
 *
 * For that to be trustworthy a chunk file must never exist in a partial state,
 * so each one is written to `<n>.part.tmp` and renamed to `<n>.part` only once
 * it is complete and the right length. A rename is atomic; a half-written
 * `.part.tmp` left by a kill is ignored and overwritten on the retry.
 *
 * Chunks live in `.landrop-tmp/<uploadId>/` *inside the destination root*, so
 * the final move into place is a same-filesystem rename — atomic, and instant
 * regardless of file size.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import {
  ErrorCode,
  UPLOAD_TMP_DIR_NAME,
  UPLOAD_TTL_MS,
} from '@landrop/shared';
import { LandropError } from './errors.js';
import { assertWritable, getRoot, resolveSafe } from './fsguard.js';
import { planTarget } from '../jobs/conflicts.js';
import { classify } from './mime.js';

const CHUNK_SUFFIX = '.part';
const PENDING_SUFFIX = '.part.tmp';

/** Zero-padded so a lexical readdir is also numeric order. */
const chunkFileName = (index) => `${String(index).padStart(8, '0')}${CHUNK_SUFFIX}`;

const joinRel = (parent, name) => (parent ? `${parent}/${name}` : name);

export class UploadManager {
  #repo;
  #configStore;

  constructor({ uploadsRepo, configStore }) {
    this.#repo = uploadsRepo;
    this.#configStore = configStore;
  }

  get #config() {
    return this.#configStore.current;
  }

  /** Absolute path of an upload's chunk directory. */
  #sessionDir(upload) {
    const root = getRoot(this.#config, upload.root);
    return path.join(root.realPath, UPLOAD_TMP_DIR_NAME, upload.id);
  }

  /**
   * Begin, or rejoin, an upload.
   *
   * @returns {Promise<import('@landrop/shared').UploadStatus>}
   */
  async init(body, { deviceId = null } = {}) {
    const config = this.#config;
    const root = getRoot(config, body.root);
    assertWritable(root);

    if (body.size > config.maxUploadBytes) {
      throw new LandropError(
        ErrorCode.TOO_LARGE,
        `${body.name} is larger than the ${config.maxUploadBytes} byte limit set in landrop.config.json`,
        { size: body.size, limit: config.maxUploadBytes },
      );
    }

    // The destination folder must exist and be a real folder before we accept
    // a single byte — failing at `done` after a 4 GB transfer is unforgivable.
    const dest = await resolveSafe(root, body.path, { mustExist: true });
    const destStats = await fsp.stat(dest.real);
    if (!destStats.isDirectory()) {
      throw new LandropError(ErrorCode.NOT_A_DIRECTORY, `"${dest.rel || '/'}" is not a folder`);
    }
    // Prove the eventual target is inside the root too, before starting.
    await resolveSafe(root, joinRel(dest.rel, body.name), { resolveFinal: false });

    const totalChunks = body.size === 0 ? 0 : Math.ceil(body.size / body.chunkSize);

    // A client that was killed and lost its uploadId rejoins by clientId.
    if (body.clientId) {
      const existing = this.#repo.findResumable({
        clientId: body.clientId,
        root: root.id,
        destPath: dest.rel,
        name: body.name,
        size: body.size,
        chunkSize: body.chunkSize,
      });
      if (existing) {
        await fsp.mkdir(this.#sessionDir(existing), { recursive: true });
        return this.status(existing.id);
      }
    }

    const now = Date.now();
    const upload = {
      id: randomUUID(),
      root: root.id,
      destPath: dest.rel,
      name: body.name,
      size: body.size,
      chunkSize: body.chunkSize,
      totalChunks,
      clientId: body.clientId ?? null,
      deviceId,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    await fsp.mkdir(this.#sessionDir(upload), { recursive: true });
    this.#repo.insert(upload);
    return this.status(upload.id);
  }

  #require(id) {
    const upload = this.#repo.get(id);
    if (!upload) {
      throw new LandropError(
        ErrorCode.UPLOAD_NOT_FOUND,
        'that upload is unknown or has already been cleaned up',
      );
    }
    return upload;
  }

  /** How long chunk `index` must be. The last one is short. */
  #expectedChunkLength(upload, index) {
    const start = index * upload.chunkSize;
    return Math.min(upload.chunkSize, upload.size - start);
  }

  /** Read the chunk directory — the single source of truth. */
  async #receivedChunks(upload) {
    const dir = this.#sessionDir(upload);
    const names = await fsp.readdir(dir).catch(() => []);
    const received = [];
    for (const name of names) {
      if (!name.endsWith(CHUNK_SUFFIX) || name.endsWith(PENDING_SUFFIX)) continue;
      const index = Number(name.slice(0, -CHUNK_SUFFIX.length));
      if (!Number.isInteger(index) || index < 0 || index >= upload.totalChunks) continue;
      received.push(index);
    }
    return received.sort((a, b) => a - b);
  }

  /** @returns {Promise<import('@landrop/shared').UploadStatus>} */
  async status(id) {
    const upload = this.#require(id);
    const receivedChunks = await this.#receivedChunks(upload);
    const receivedBytes = receivedChunks.reduce(
      (sum, index) => sum + this.#expectedChunkLength(upload, index),
      0,
    );

    return {
      uploadId: upload.id,
      root: upload.root,
      path: upload.destPath,
      name: upload.name,
      size: upload.size,
      chunkSize: upload.chunkSize,
      totalChunks: upload.totalChunks,
      receivedChunks,
      receivedBytes,
      createdAt: upload.createdAt,
      updatedAt: upload.updatedAt,
      completed: upload.completedAt !== null,
    };
  }

  /**
   * Store one chunk, streamed straight to disk.
   *
   * @param {string} id
   * @param {number} index
   * @param {import('node:stream').Readable} source raw request body
   */
  async receiveChunk(id, index, source) {
    const upload = this.#require(id);
    if (upload.completedAt !== null) {
      throw new LandropError(ErrorCode.UPLOAD_INVALID, 'that upload is already finished');
    }
    if (!Number.isInteger(index) || index < 0 || index >= upload.totalChunks) {
      throw new LandropError(
        ErrorCode.UPLOAD_INVALID,
        `chunk ${index} is outside this upload's range of 0..${upload.totalChunks - 1}`,
      );
    }

    const dir = this.#sessionDir(upload);
    await fsp.mkdir(dir, { recursive: true });

    const expected = this.#expectedChunkLength(upload, index);
    const finalPath = path.join(dir, chunkFileName(index));
    const pendingPath = path.join(dir, `${String(index).padStart(8, '0')}${PENDING_SUFFIX}`);

    let written = 0;
    try {
      await pipeline(
        source,
        async function* limit(chunks) {
          for await (const chunk of chunks) {
            written += chunk.length;
            if (written > expected) {
              throw new LandropError(
                ErrorCode.UPLOAD_INVALID,
                `chunk ${index} is longer than the declared ${expected} bytes`,
              );
            }
            yield chunk;
          }
        },
        createWriteStream(pendingPath),
      );

      if (written !== expected) {
        throw new LandropError(
          ErrorCode.UPLOAD_INVALID,
          `chunk ${index} was ${written} bytes, expected ${expected}`,
        );
      }

      // Only now does the chunk become visible to #receivedChunks.
      await fsp.rename(pendingPath, finalPath);
    } catch (err) {
      await fsp.rm(pendingPath, { force: true });
      throw err;
    }

    this.#repo.touch(id, Date.now());
    return { index, size: written };
  }

  /**
   * Assemble the chunks, fsync, and move the result into place.
   *
   * @returns {Promise<import('@landrop/shared').UploadResult>}
   */
  async complete(id, { conflictPolicy = 'rename' } = {}) {
    const upload = this.#require(id);
    if (upload.completedAt !== null) {
      throw new LandropError(ErrorCode.UPLOAD_INVALID, 'that upload is already finished');
    }

    const received = await this.#receivedChunks(upload);
    if (received.length !== upload.totalChunks) {
      const missing = [];
      for (let i = 0; i < upload.totalChunks; i += 1) {
        if (!received.includes(i)) missing.push(i);
      }
      throw new LandropError(
        ErrorCode.UPLOAD_INCOMPLETE,
        `${missing.length} of ${upload.totalChunks} chunks are still missing`,
        { missing: missing.slice(0, 100) },
      );
    }

    const config = this.#config;
    const root = getRoot(config, upload.root);
    assertWritable(root);

    const dir = this.#sessionDir(upload);
    const assembled = path.join(dir, 'assembled');

    // Concatenate, hashing as we go so verification is free.
    //
    // One pipeline over a generator that walks every chunk, rather than one
    // pipeline per chunk into a shared stream with `{ end: false }`. The
    // per-chunk form leaks a listener onto the destination each time round —
    // harmless at 16 chunks, a warning and 512 dead listeners on a 4 GB file.
    const hash = createHash('sha256');
    const output = createWriteStream(assembled);
    const totalChunks = upload.totalChunks;
    try {
      await pipeline(async function* concatenate() {
        for (let index = 0; index < totalChunks; index += 1) {
          const source = createReadStream(path.join(dir, chunkFileName(index)));
          for await (const bytes of source) {
            hash.update(bytes);
            yield bytes;
          }
        }
      }, output);
    } catch (err) {
      output.destroy();
      throw err;
    }

    // §4: fsync before the rename, so a power cut cannot leave a file that
    // exists in the directory but whose contents never reached the platter.
    const handle = await fsp.open(assembled, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }

    const actualSize = (await fsp.stat(assembled)).size;
    if (actualSize !== upload.size) {
      await fsp.rm(assembled, { force: true });
      throw new LandropError(
        ErrorCode.UPLOAD_INVALID,
        `assembled ${actualSize} bytes but ${upload.size} were declared`,
      );
    }

    // Resolve the destination name only now — the folder may have changed
    // while a long upload was in flight.
    const destDir = await resolveSafe(root, upload.destPath, { mustExist: true });
    const plan = await planTarget({
      destDirReal: destDir.real,
      name: upload.name,
      srcStat: {
        isDirectory: () => false,
        isSymbolicLink: () => false,
        size: upload.size,
        mtimeMs: Date.now(),
      },
      policy: conflictPolicy,
      // There is no job to park, so `ask` is answered by the route with a 409
      // carrying the prompt; the client re-calls done with a real decision.
      ask: async (prompt) => {
        throw new LandropError(
          ErrorCode.ALREADY_EXISTS,
          `"${upload.name}" already exists in that folder`,
          prompt,
        );
      },
      srcRef: { root: upload.root, path: upload.name },
      destRootId: root.id,
      destRel: destDir.rel,
    });

    if (plan.action === 'skip') {
      await this.abort(id);
      throw new LandropError(
        ErrorCode.ALREADY_EXISTS,
        `"${upload.name}" already exists and the upload was skipped`,
      );
    }

    const target = await resolveSafe(root, joinRel(destDir.rel, plan.name), {
      resolveFinal: false,
    });
    if (plan.action === 'overwrite') {
      await fsp.rm(target.real, { recursive: true, force: true });
    }

    // Same filesystem, so this is atomic: the file appears complete or not at all.
    await fsp.rename(assembled, target.real);

    this.#repo.complete(id, Date.now());
    await fsp.rm(dir, { recursive: true, force: true });

    const stats = await fsp.lstat(target.real);
    const { ext, mime, kind } = classify(plan.name, false);

    return {
      name: plan.name,
      path: target.rel,
      isDir: false,
      size: stats.size,
      mtime: Math.round(stats.mtimeMs),
      ctime: Math.round(stats.ctimeMs),
      mime,
      ext,
      kind,
      isSymlink: false,
      hasThumb: false,
      sha256: hash.digest('hex'),
    };
  }

  /** Abandon an upload and delete whatever arrived. */
  async abort(id) {
    const upload = this.#require(id);
    await fsp.rm(this.#sessionDir(upload), { recursive: true, force: true }).catch(() => {});
    this.#repo.remove(id);
    return { uploadId: id, aborted: true };
  }

  /**
   * §4: partial uploads are garbage-collected after 24 h.
   * Also sweeps chunk directories with no row at all, which is what a database
   * restored from a backup would leave behind.
   */
  async sweep({ ttlMs = UPLOAD_TTL_MS, now = Date.now() } = {}) {
    const removed = { sessions: 0, orphans: 0 };

    for (const upload of this.#repo.staleBefore(now - ttlMs)) {
      await fsp.rm(this.#sessionDir(upload), { recursive: true, force: true }).catch(() => {});
      this.#repo.remove(upload.id);
      removed.sessions += 1;
    }

    const known = new Set(this.#repo.all().map((upload) => upload.id));
    for (const root of this.#config.roots) {
      if (!root.writable) continue;
      const tmpDir = path.join(root.realPath, UPLOAD_TMP_DIR_NAME);
      const names = await fsp.readdir(tmpDir).catch(() => []);
      for (const name of names) {
        if (known.has(name)) continue;
        await fsp.rm(path.join(tmpDir, name), { recursive: true, force: true }).catch(() => {});
        removed.orphans += 1;
      }
    }

    return removed;
  }
}
