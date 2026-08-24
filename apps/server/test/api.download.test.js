import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import StreamZip from 'node-stream-zip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, startTestServer } from './helpers/server.js';

let server;

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

const zipOf = (payload) =>
  server.app.inject({ method: 'POST', url: '/api/download/zip', payload });

/** Write the response body to a temp file and read the archive back. */
async function readZip(response) {
  const file = path.join(
    await fsp.mkdtemp(path.join(os.tmpdir(), 'landrop-zip-')),
    'download.zip',
  );
  await fsp.writeFile(file, response.rawPayload);
  const zip = new StreamZip.async({ file });
  try {
    const entries = Object.values(await zip.entries());
    const contents = {};
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      contents[entry.name] = (await zip.entryData(entry.name)).toString('utf8');
    }
    return contents;
  } finally {
    await zip.close();
    await fsp.rm(path.dirname(file), { recursive: true, force: true });
  }
}

describe('POST /api/download/zip', () => {
  it('streams a zip of a single file', async () => {
    const res = await zipOf({ root: 'docs', paths: ['notes.txt'] });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('attachment;');
    expect(res.headers['content-disposition']).toContain('notes.txt.zip');

    expect(await readZip(res)).toEqual({ 'notes.txt': 'hello landrop' });
  });

  it('zips several files together', async () => {
    const res = await zipOf({ root: 'docs', paths: ['notes.txt', 'alpha.txt', 'zebra.md'] });
    expect(res.statusCode).toBe(200);
    expect(await readZip(res)).toEqual({
      'notes.txt': 'hello landrop',
      'alpha.txt': 'alpha',
      'zebra.md': '# zebra',
    });
  });

  it('zips a folder recursively, keeping its structure', async () => {
    const res = await zipOf({ root: 'docs', paths: ['Sub'] });
    expect(res.statusCode).toBe(200);
    expect(await readZip(res)).toEqual({
      'Sub/deep.txt': 'deep',
      'Sub/nested/leaf.txt': 'leaf',
    });
  });

  it('honours an explicit archive name', async () => {
    const res = await zipOf({ root: 'docs', paths: ['notes.txt'], name: 'selection.zip' });
    expect(res.headers['content-disposition']).toContain('selection.zip');
  });

  it('names a multi-item archive after the root', async () => {
    const res = await zipOf({ root: 'docs', paths: ['notes.txt', 'alpha.txt'] });
    expect(res.headers['content-disposition']).toContain('Documents.zip');
  });

  it('downloads from a read-only root', async () => {
    // Reading is not writing.
    const res = await zipOf({ root: 'media', paths: ['clip.mp4'] });
    expect(res.statusCode).toBe(200);
    expect(await readZip(res)).toEqual({ 'clip.mp4': 'not really a video' });
  });

  it('is never gzipped on top of being a zip', async () => {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/download/zip',
      payload: { root: 'docs', paths: ['notes.txt'] },
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('leaves no temp file behind', async () => {
    // §4: streamed, with no temp file on disk.
    await zipOf({ root: 'docs', paths: ['Sub'] });
    const listed = body(await server.app.inject({ url: '/api/list?root=docs&showHidden=1' })).data;
    expect(listed.entries.map((e) => e.name)).not.toContain('.landrop-tmp');
    const names = await fsp.readdir(server.docs);
    expect(names.filter((n) => n.endsWith('.zip'))).toEqual([]);
  });

  it('rejects traversal before writing any of the response', async () => {
    const res = await zipOf({ root: 'docs', paths: ['notes.txt', '../../etc/passwd'] });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('reports a missing path as a clean 404, not a truncated archive', async () => {
    const res = await zipOf({ root: 'docs', paths: ['ghost.txt'] });
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('rejects an unknown root', async () => {
    const res = await zipOf({ root: 'nope', paths: ['notes.txt'] });
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.ROOT_NOT_FOUND);
  });

  it('rejects an empty selection', async () => {
    const res = await zipOf({ root: 'docs', paths: [] });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });

  it('records the download in the audit log', async () => {
    await zipOf({ root: 'docs', paths: ['notes.txt'] });
    const entries = server.auditRepo.recent(10);
    expect(entries.some((e) => e.action === 'download.zip')).toBe(true);
  });
});

/**
 * The same archive as a plain URL.
 *
 * A POST cannot be a download: `fetch` has to read the whole response before
 * anything is saved, so a folder was assembled into a Blob in the tab's memory
 * before the browser could write a byte. A GET is a navigation — the browser
 * streams it to disk, shows progress, and the page holds none of it.
 */
describe('GET /api/download/zip', () => {
  const get = (search) =>
    server.app.inject({ method: 'GET', url: `/api/download/zip?${search}` });

  it('zips a folder from a plain URL', async () => {
    const res = await get('root=docs&path=Sub');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('Sub.zip');
    // Byte-for-byte the same job as the POST, just reachable by navigation.
    expect(await readZip(res)).toEqual(
      await readZip(await zipOf({ root: 'docs', paths: ['Sub'] })),
    );
  });

  it('takes a repeated path parameter as a list', async () => {
    // A URL has no arrays; repeating the key is how it says one.
    const res = await get('root=docs&path=notes.txt&path=alpha.txt');
    expect(res.statusCode).toBe(200);
    const contents = await readZip(res);
    expect(Object.keys(contents).sort()).toEqual(['alpha.txt', 'notes.txt']);
  });

  it('honours an explicit name', async () => {
    const res = await get('root=docs&path=notes.txt&name=chosen.zip');
    expect(res.headers['content-disposition']).toContain('chosen.zip');
  });

  it('refuses traversal exactly as the POST does', async () => {
    const res = await get(`root=docs&path=${encodeURIComponent('../secrets.txt')}`);
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('rejects an empty selection', async () => {
    const res = await get('root=docs');
    expect(res.statusCode).toBe(400);
  });

  it('needs a token like everything else', async () => {
    // The whole reason downloads were broken: the client sent none. This route
    // is reachable by navigation, so it is the one most likely to be tried
    // without one.
    const res = await server.injectRaw({ method: 'GET', url: '/api/download/zip?root=docs&path=notes.txt' });
    expect(res.statusCode).toBe(401);
  });
});
