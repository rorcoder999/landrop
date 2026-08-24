import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, startTestServer } from './helpers/server.js';

let server;
const get = (url) => server.app.inject({ method: 'GET', url });

beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

describe('GET /healthz', () => {
  it('answers without authentication', async () => {
    const res = await get('/healthz');
    expect(res.statusCode).toBe(200);
    expect(body(res).data.deviceName).toBe('Test-Laptop');
  });
});

describe('GET /api/roots', () => {
  it('lists roots with their write flag', async () => {
    const res = await get('/api/roots');
    expect(res.statusCode).toBe(200);
    expect(body(res).data).toEqual([
      { id: 'docs', label: 'Documents', writable: true },
      { id: 'media', label: 'Media', writable: false },
    ]);
  });

  it('never exposes where the roots are on disk', async () => {
    const res = await get('/api/roots');
    expect(res.body).not.toContain(server.sandbox);
    expect(res.body).not.toContain('realPath');
  });
});

describe('GET /api/list', () => {
  it('lists a root with folders first', async () => {
    const res = await get('/api/list?root=docs');
    expect(res.statusCode).toBe(200);
    const { data } = body(res);

    const names = data.entries.map((e) => e.name);
    expect(names.slice(0, 2)).toEqual(['Pictures', 'Sub']);
    expect(names).toContain('notes.txt');
    expect(data.parent).toBeNull();
    expect(data.breadcrumbs).toEqual([{ name: 'Documents', path: '' }]);
    expect(data.rootWritable).toBe(true);
  });

  it('hides dotfiles and configured patterns, and counts them', async () => {
    const { data } = body(await get('/api/list?root=docs'));
    const names = data.entries.map((e) => e.name);
    expect(names).not.toContain('.hidden.txt');
    expect(names).not.toContain('scratch.tmp');
    expect(data.hiddenCount).toBe(2);
  });

  it('reveals them with showHidden', async () => {
    const { data } = body(await get('/api/list?root=docs&showHidden=1'));
    const names = data.entries.map((e) => e.name);
    expect(names).toContain('.hidden.txt');
    expect(names).toContain('scratch.tmp');
    expect(data.hiddenCount).toBe(0);
  });

  it('treats showHidden=false as false, not as a truthy string', async () => {
    const { data } = body(await get('/api/list?root=docs&showHidden=false'));
    expect(data.entries.map((e) => e.name)).not.toContain('.hidden.txt');
  });

  it('classifies entries', async () => {
    const { data } = body(await get('/api/list?root=docs'));
    const notes = data.entries.find((e) => e.name === 'notes.txt');
    expect(notes).toMatchObject({
      path: 'notes.txt',
      isDir: false,
      size: 13,
      mime: 'text/plain',
      ext: 'txt',
      kind: 'text',
      isSymlink: false,
      hasThumb: false, // thumbnails are off in this server
    });
    expect(notes.mtime).toBeGreaterThan(0);

    const sub = data.entries.find((e) => e.name === 'Sub');
    expect(sub).toMatchObject({ isDir: true, size: 0, kind: 'dir' });
  });

  it('descends into a subfolder and builds breadcrumbs', async () => {
    const { data } = body(await get('/api/list?root=docs&path=Sub/nested'));
    expect(data.entries.map((e) => e.name)).toEqual(['leaf.txt']);
    expect(data.parent).toBe('Sub');
    expect(data.breadcrumbs).toEqual([
      { name: 'Documents', path: '' },
      { name: 'Sub', path: 'Sub' },
      { name: 'nested', path: 'Sub/nested' },
    ]);
  });

  it('sorts by size and by name, descending, keeping folders first', async () => {
    const bySize = body(await get('/api/list?root=docs&sort=size&order=desc')).data.entries;
    expect(bySize[0].isDir).toBe(true);
    const files = bySize.filter((e) => !e.isDir);
    expect(files[0].name).toBe('big.bin');
    expect(files.map((f) => f.size)).toEqual([...files.map((f) => f.size)].sort((a, b) => b - a));

    const byName = body(await get('/api/list?root=docs&order=desc')).data.entries;
    expect(byName[0].isDir).toBe(true);
    expect(byName.filter((e) => !e.isDir)[0].name).toBe('zebra.md');
  });

  it('reports a read-only root as read-only', async () => {
    const { data } = body(await get('/api/list?root=media'));
    expect(data.rootWritable).toBe(false);
    expect(data.entries.map((e) => e.name)).toEqual(['clip.mp4']);
  });

  it('blocks traversal', async () => {
    for (const bad of ['../../etc/passwd', '/etc/passwd', '..%2f..%2fetc', 'Sub/../../secret']) {
      const res = await get(`/api/list?root=docs&path=${encodeURIComponent(bad)}`);
      expect(res.statusCode, bad).toBe(400);
      expect(body(res).error.code, bad).toBe(ErrorCode.INVALID_PATH);
    }
  });

  it('rejects an unknown root', async () => {
    const res = await get('/api/list?root=nope');
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.ROOT_NOT_FOUND);
  });

  it('rejects listing a file as a folder', async () => {
    const res = await get('/api/list?root=docs&path=notes.txt');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.NOT_A_DIRECTORY);
  });

  it('reports a missing folder as not found', async () => {
    const res = await get('/api/list?root=docs&path=nowhere');
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('rejects an unrecognised query parameter', async () => {
    const res = await get('/api/list?root=docs&sortt=name');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });

  it('rejects an out-of-range sort key', async () => {
    const res = await get('/api/list?root=docs&sort=colour');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });
});

describe('GET /api/stat', () => {
  it('returns full metadata for a file', async () => {
    const { data } = body(await get('/api/stat?root=docs&path=notes.txt'));
    expect(data).toMatchObject({
      name: 'notes.txt',
      path: 'notes.txt',
      isDir: false,
      size: 13,
      mime: 'text/plain',
      kind: 'text',
      parent: '',
      linkTarget: null,
    });
    expect(data.birthtime).toBeGreaterThan(0);
    expect(data.sha256).toBeUndefined();
  });

  it('computes sha256 only when asked', async () => {
    const { data } = body(await get('/api/stat?root=docs&path=notes.txt&hash=1'));
    const expected = createHash('sha256').update('hello landrop').digest('hex');
    expect(data.sha256).toBe(expected);
  });

  it('describes the root itself using its configured label', async () => {
    const { data } = body(await get('/api/stat?root=docs&path='));
    expect(data.name).toBe('Documents');
    expect(data.isDir).toBe(true);
    expect(data.parent).toBeNull();
    expect(data.childCount).toBeGreaterThan(0);
  });

  it('counts children of a folder', async () => {
    const { data } = body(await get('/api/stat?root=docs&path=Sub'));
    expect(data.isDir).toBe(true);
    expect(data.childCount).toBe(2);
  });

  it('refuses to hash a folder', async () => {
    const res = await get('/api/stat?root=docs&path=Sub&hash=1');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.IS_DIRECTORY);
  });

  it('blocks traversal', async () => {
    const res = await get('/api/stat?root=docs&path=../../etc/passwd');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });
});

describe('error envelope', () => {
  it('returns the shared shape for an unknown route', async () => {
    const res = await get('/api/does-not-exist');
    expect(res.statusCode).toBe(404);
    expect(body(res)).toMatchObject({ ok: false, error: { code: ErrorCode.NOT_FOUND } });
  });
});

describe('compression', () => {
  it('gzips a listing when the client accepts it', async () => {
    // Threshold is 1 KB, so ask for hidden files too and make it worth gzipping.
    const res = await server.app.inject({
      method: 'GET',
      url: '/api/list?root=docs&showHidden=1',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
  });
});
