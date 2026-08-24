import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, startTestServer } from './helpers/server.js';

let server;

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

/** Pseudo-random but deterministic, so a byte-exact assertion means something. */
function payload(size, seed = 7) {
  const buf = Buffer.alloc(size);
  let x = seed;
  for (let i = 0; i < size; i += 1) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    buf[i] = x & 0xff;
  }
  return buf;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const init = (payloadBody) =>
  server.app.inject({ method: 'POST', url: '/api/upload/init', payload: payloadBody });

const putChunk = (id, index, buf) =>
  server.app.inject({
    method: 'PUT',
    url: `/api/upload/${id}/${index}`,
    payload: buf,
    headers: { 'content-type': 'application/octet-stream' },
  });

const done = (id, payloadBody = {}) =>
  server.app.inject({ method: 'POST', url: `/api/upload/${id}/done`, payload: payloadBody });

const status = (id) => server.app.inject({ url: `/api/upload/${id}` });

/** Slice `data` into chunk buffers of `chunkSize`. */
const sliceChunks = (data, chunkSize) => {
  const chunks = [];
  for (let offset = 0; offset < data.length; offset += chunkSize) {
    chunks.push(data.subarray(offset, Math.min(offset + chunkSize, data.length)));
  }
  return chunks;
};

describe('upload — happy path', () => {
  it('uploads a file in chunks and lands it byte-exact', async () => {
    const chunkSize = 64 * 1024;
    const data = payload(chunkSize * 3 + 1234);
    const chunks = sliceChunks(data, chunkSize);

    const started = body(
      await init({
        root: 'docs',
        path: 'Sub',
        name: 'upload.bin',
        size: data.length,
        chunkSize,
      }),
    ).data;

    expect(started.uploadId).toBeTruthy();
    expect(started.totalChunks).toBe(4);
    expect(started.receivedChunks).toEqual([]);

    for (const [index, chunk] of chunks.entries()) {
      const res = await putChunk(started.uploadId, index, chunk);
      expect(res.statusCode).toBe(200);
    }

    const finished = await done(started.uploadId);
    expect(finished.statusCode).toBe(200);
    const entry = body(finished).data;

    expect(entry).toMatchObject({ name: 'upload.bin', path: 'Sub/upload.bin', size: data.length });
    expect(entry.sha256).toBe(sha256(data));

    const landed = await fsp.readFile(path.join(server.docs, 'Sub', 'upload.bin'));
    expect(landed.equals(data)).toBe(true);
  });

  it('handles a zero-byte file', async () => {
    const started = body(
      await init({ root: 'docs', path: '', name: 'empty.bin', size: 0, chunkSize: 65536 }),
    ).data;
    expect(started.totalChunks).toBe(0);

    const entry = body(await done(started.uploadId)).data;
    expect(entry.size).toBe(0);
    expect(entry.sha256).toBe(sha256(Buffer.alloc(0)));
  });

  it('reports the chunk map as chunks arrive', async () => {
    const chunkSize = 64 * 1024;
    const data = payload(chunkSize * 3);
    const chunks = sliceChunks(data, chunkSize);
    const started = body(
      await init({ root: 'docs', path: '', name: 'partial.bin', size: data.length, chunkSize }),
    ).data;

    await putChunk(started.uploadId, 0, chunks[0]);
    await putChunk(started.uploadId, 2, chunks[2]);

    const seen = body(await status(started.uploadId)).data;
    expect(seen.receivedChunks).toEqual([0, 2]);
    expect(seen.receivedBytes).toBe(chunkSize * 2);
    expect(seen.completed).toBe(false);
  });

  it('keeps partial uploads out of the destination folder', async () => {
    const chunkSize = 64 * 1024;
    const data = payload(chunkSize * 2);
    const chunks = sliceChunks(data, chunkSize);
    const started = body(
      await init({ root: 'docs', path: '', name: 'inflight.bin', size: data.length, chunkSize }),
    ).data;
    await putChunk(started.uploadId, 0, chunks[0]);

    // Nothing appears until done: the final move is one atomic rename.
    const listed = body(await server.app.inject({ url: '/api/list?root=docs&showHidden=1' })).data;
    const names = listed.entries.map((e) => e.name);
    expect(names).not.toContain('inflight.bin');
    // ...and the chunk directory is never shown either.
    expect(names).not.toContain('.landrop-tmp');
  });
});

/* ================================================================== *
 * §13 / §15 — kill mid-transfer, resume, byte-exact
 * ================================================================== */

describe('upload — resume after a kill', () => {
  it('resumes from the chunk map and matches sha256 exactly', async () => {
    const chunkSize = 256 * 1024;
    const data = payload(chunkSize * 8, 99); // 2 MiB in 8 chunks
    const chunks = sliceChunks(data, chunkSize);

    const started = body(
      await init({
        root: 'docs',
        path: '',
        name: 'big-upload.bin',
        size: data.length,
        chunkSize,
        clientId: 'phone-abc-123',
      }),
    ).data;

    // Send half, then the client dies.
    for (let i = 0; i < 4; i += 1) await putChunk(started.uploadId, i, chunks[i]);

    // It comes back having forgotten the uploadId, and re-inits with the same
    // clientId. The server hands back the same session and what it already has.
    const resumed = body(
      await init({
        root: 'docs',
        path: '',
        name: 'big-upload.bin',
        size: data.length,
        chunkSize,
        clientId: 'phone-abc-123',
      }),
    ).data;

    expect(resumed.uploadId).toBe(started.uploadId);
    expect(resumed.receivedChunks).toEqual([0, 1, 2, 3]);
    expect(resumed.receivedBytes).toBe(chunkSize * 4);

    // Send only what is missing.
    const missing = [...Array(resumed.totalChunks).keys()].filter(
      (i) => !resumed.receivedChunks.includes(i),
    );
    expect(missing).toEqual([4, 5, 6, 7]);
    for (const i of missing) await putChunk(resumed.uploadId, i, chunks[i]);

    const entry = body(await done(resumed.uploadId)).data;
    expect(entry.sha256).toBe(sha256(data));

    const landed = await fsp.readFile(path.join(server.docs, 'big-upload.bin'));
    expect(landed.length).toBe(data.length);
    expect(landed.equals(data)).toBe(true);
  });

  it('survives a torn chunk write, because only complete chunks count', async () => {
    const chunkSize = 64 * 1024;
    const data = payload(chunkSize * 2);
    const chunks = sliceChunks(data, chunkSize);
    const started = body(
      await init({ root: 'docs', path: '', name: 'torn.bin', size: data.length, chunkSize }),
    ).data;

    await putChunk(started.uploadId, 0, chunks[0]);

    // Simulate a process killed mid-write: a stray .part.tmp on disk.
    const root = server.store.getRoot('docs');
    const dir = path.join(root.realPath, '.landrop-tmp', started.uploadId);
    await fsp.writeFile(path.join(dir, '00000001.part.tmp'), chunks[1].subarray(0, 100));

    // The half-written chunk is not counted as received.
    expect(body(await status(started.uploadId)).data.receivedChunks).toEqual([0]);

    // Completing now must refuse rather than assemble a short file.
    const premature = await done(started.uploadId);
    expect(premature.statusCode).toBe(409);
    expect(body(premature).error.code).toBe(ErrorCode.UPLOAD_INCOMPLETE);

    // Retrying the chunk properly finishes the job, byte-exact.
    await putChunk(started.uploadId, 1, chunks[1]);
    const entry = body(await done(started.uploadId)).data;
    expect(entry.sha256).toBe(sha256(data));
    expect((await fsp.readFile(path.join(server.docs, 'torn.bin'))).equals(data)).toBe(true);
  });

  it('does not adopt another client\'s session', async () => {
    const chunkSize = 64 * 1024;
    const first = body(
      await init({
        root: 'docs',
        path: '',
        name: 'shared-name.bin',
        size: chunkSize,
        chunkSize,
        clientId: 'phone-A',
      }),
    ).data;
    const second = body(
      await init({
        root: 'docs',
        path: '',
        name: 'shared-name.bin',
        size: chunkSize,
        chunkSize,
        clientId: 'laptop-B',
      }),
    ).data;

    expect(second.uploadId).not.toBe(first.uploadId);
  });
});

/* ================================================================== *
 * Refusals
 * ================================================================== */

describe('upload — refusals', () => {
  it('rejects a chunk of the wrong length', async () => {
    const chunkSize = 64 * 1024;
    const started = body(
      await init({ root: 'docs', path: '', name: 'short.bin', size: chunkSize, chunkSize }),
    ).data;

    const res = await putChunk(started.uploadId, 0, payload(1000));
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.UPLOAD_INVALID);
    // Nothing was recorded, so a retry is clean.
    expect(body(await status(started.uploadId)).data.receivedChunks).toEqual([]);
  });

  it('rejects a chunk index outside the range', async () => {
    const chunkSize = 64 * 1024;
    const started = body(
      await init({ root: 'docs', path: '', name: 'oob.bin', size: chunkSize, chunkSize }),
    ).data;

    const res = await putChunk(started.uploadId, 9, payload(chunkSize));
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.UPLOAD_INVALID);
  });

  it('rejects an unknown upload id', async () => {
    const res = await status('not-an-upload');
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.UPLOAD_NOT_FOUND);
  });

  it('refuses a file larger than maxUploadBytes', async () => {
    const res = await init({
      root: 'docs',
      path: '',
      name: 'huge.bin',
      size: 21474836481, // one byte over the configured default
      chunkSize: 65536,
    });
    expect(res.statusCode).toBe(413);
    expect(body(res).error.code).toBe(ErrorCode.TOO_LARGE);
  });

  it('refuses a read-only root', async () => {
    const res = await init({
      root: 'media',
      path: '',
      name: 'nope.bin',
      size: 10,
      chunkSize: 65536,
    });
    expect(res.statusCode).toBe(403);
    expect(body(res).error.code).toBe(ErrorCode.ROOT_READONLY);
  });

  it('blocks traversal in the destination', async () => {
    const res = await init({
      root: 'docs',
      path: '../../etc',
      name: 'evil.bin',
      size: 10,
      chunkSize: 65536,
    });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('rejects a name that is a path', async () => {
    const res = await init({
      root: 'docs',
      path: '',
      name: '../escape.bin',
      size: 10,
      chunkSize: 65536,
    });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });

  it('refuses a missing destination folder up front, not after the bytes', async () => {
    const res = await init({
      root: 'docs',
      path: 'nowhere',
      name: 'x.bin',
      size: 10,
      chunkSize: 65536,
    });
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.NOT_FOUND);
  });
});

/* ================================================================== *
 * Conflicts, abort and garbage collection
 * ================================================================== */

describe('upload — conflicts', () => {
  const uploadOver = async (policy) => {
    const chunkSize = 64 * 1024;
    const data = Buffer.from('the uploaded version');
    const started = body(
      await init({ root: 'docs', path: '', name: 'notes.txt', size: data.length, chunkSize }),
    ).data;
    await putChunk(started.uploadId, 0, data);
    return done(started.uploadId, { conflictPolicy: policy });
  };

  it('renames by default rather than clobbering', async () => {
    const res = await uploadOver('rename');
    expect(res.statusCode).toBe(200);
    expect(body(res).data.name).toBe('notes (2).txt');
    expect(await fsp.readFile(path.join(server.docs, 'notes.txt'), 'utf8')).toBe('hello landrop');
  });

  it('overwrites when told to', async () => {
    const res = await uploadOver('overwrite');
    expect(res.statusCode).toBe(200);
    expect(await fsp.readFile(path.join(server.docs, 'notes.txt'), 'utf8')).toBe(
      'the uploaded version',
    );
  });

  it('reports the conflict when the policy is ask', async () => {
    // There is no job to park, so the prompt comes back as a 409 the client
    // answers by calling done again with a real decision.
    const res = await uploadOver('ask');
    expect(res.statusCode).toBe(409);
    expect(body(res).error.code).toBe(ErrorCode.ALREADY_EXISTS);
    expect(body(res).error.detail.renameTo).toBe('notes (2).txt');
    expect(await fsp.readFile(path.join(server.docs, 'notes.txt'), 'utf8')).toBe('hello landrop');
  });

  it('skip refuses and cleans up', async () => {
    const res = await uploadOver('skip');
    expect(res.statusCode).toBe(409);
    expect(await fsp.readFile(path.join(server.docs, 'notes.txt'), 'utf8')).toBe('hello landrop');
  });
});

describe('upload — abort and sweep', () => {
  it('aborts and deletes the chunks', async () => {
    const chunkSize = 64 * 1024;
    const started = body(
      await init({ root: 'docs', path: '', name: 'abort.bin', size: chunkSize, chunkSize }),
    ).data;
    await putChunk(started.uploadId, 0, payload(chunkSize));

    const root = server.store.getRoot('docs');
    const dir = path.join(root.realPath, '.landrop-tmp', started.uploadId);
    expect(await fsp.readdir(dir)).toHaveLength(1);

    const res = await server.app.inject({
      method: 'DELETE',
      url: `/api/upload/${started.uploadId}`,
    });
    expect(res.statusCode).toBe(200);
    await expect(fsp.access(dir)).rejects.toBeTruthy();
    expect((await status(started.uploadId)).statusCode).toBe(404);
  });

  it('collects partial uploads older than the TTL', async () => {
    const chunkSize = 64 * 1024;
    const started = body(
      await init({ root: 'docs', path: '', name: 'stale.bin', size: chunkSize, chunkSize }),
    ).data;
    await putChunk(started.uploadId, 0, payload(chunkSize));

    // Nothing collected while it is fresh.
    expect(await server.uploads.sweep()).toMatchObject({ sessions: 0 });

    // §4: 24 h later it goes.
    const swept = await server.uploads.sweep({ now: Date.now() + 25 * 60 * 60 * 1000 });
    expect(swept.sessions).toBe(1);
    expect((await status(started.uploadId)).statusCode).toBe(404);
  });

  it('collects orphaned chunk folders with no session row', async () => {
    const root = server.store.getRoot('docs');
    const orphan = path.join(root.realPath, '.landrop-tmp', 'left-behind');
    await fsp.mkdir(orphan, { recursive: true });
    await fsp.writeFile(path.join(orphan, '00000000.part'), 'junk');

    const swept = await server.uploads.sweep();
    expect(swept.orphans).toBe(1);
    await expect(fsp.access(orphan)).rejects.toBeTruthy();
  });
});
