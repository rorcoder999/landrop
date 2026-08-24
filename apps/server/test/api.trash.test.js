import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, runOp, settle, startTestServer } from './helpers/server.js';

let server;
const read = (rel) => fsp.readFile(path.join(server.docs, rel), 'utf8');
const there = async (rel) =>
  fsp
    .access(path.join(server.docs, rel))
    .then(() => true)
    .catch(() => false);

const trashList = async () => body(await server.app.inject({ url: '/api/trash' })).data;

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

describe('delete to trash', () => {
  it('moves the file out of the tree and records where it came from', async () => {
    const { job } = await runOp(server, 'delete', {
      src: [{ root: 'docs', path: 'Sub/deep.txt' }],
    });
    expect(job.state).toBe('done');
    expect(await there('Sub/deep.txt')).toBe(false);

    const items = await trashList();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      root: 'docs',
      originalPath: 'Sub/deep.txt',
      name: 'deep.txt',
      isDir: false,
    });
    expect(items[0].deletedAt).toBeGreaterThan(0);
  });

  it('never exposes where the trash keeps the bytes', async () => {
    await runOp(server, 'delete', { src: [{ root: 'docs', path: 'notes.txt' }] });
    const items = await trashList();
    expect(items[0].storedPath).toBeUndefined();
  });

  it('hides the trash folder from listings', async () => {
    await runOp(server, 'delete', { src: [{ root: 'docs', path: 'notes.txt' }] });
    const listed = body(await server.app.inject({ url: '/api/list?root=docs&showHidden=1' })).data;
    expect(listed.entries.map((e) => e.name)).not.toContain('.landrop-trash');
  });

  it('refuses to operate on the trash folder as if it were ordinary', async () => {
    await runOp(server, 'delete', { src: [{ root: 'docs', path: 'notes.txt' }] });
    const { job } = await runOp(server, 'delete', {
      src: [{ root: 'docs', path: '.landrop-trash' }],
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.INVALID_PATH);
  });

  it('restores to the exact original path', async () => {
    // §13: delete -> restore -> exact original path.
    const before = await read('Sub/nested/leaf.txt');
    await runOp(server, 'delete', { src: [{ root: 'docs', path: 'Sub/nested/leaf.txt' }] });
    expect(await there('Sub/nested/leaf.txt')).toBe(false);

    const items = await trashList();
    const restore = await server.app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      payload: { ids: [items[0].id] },
    });
    expect(restore.statusCode).toBe(202);
    const job = await settle(server, body(restore).data.id);

    expect(job.state).toBe('done');
    expect(await read('Sub/nested/leaf.txt')).toBe(before);
    expect(await trashList()).toHaveLength(0);
  });

  it('restores a whole folder with its contents', async () => {
    await runOp(server, 'delete', { src: [{ root: 'docs', path: 'Sub' }] });
    expect(await there('Sub')).toBe(false);

    const items = await trashList();
    expect(items[0].isDir).toBe(true);

    const restore = await server.app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      payload: { ids: [items[0].id] },
    });
    await settle(server, body(restore).data.id);

    expect(await read('Sub/nested/leaf.txt')).toBe('leaf');
  });

  it('refuses to restore over something that took the path back', async () => {
    await runOp(server, 'delete', { src: [{ root: 'docs', path: 'notes.txt' }] });
    await fsp.writeFile(path.join(server.docs, 'notes.txt'), 'a different file now');

    const items = await trashList();
    const restore = await server.app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      payload: { ids: [items[0].id] },
    });
    const job = await settle(server, body(restore).data.id);

    // Restore is exact or it is an error — never a silent rename.
    expect(job.state).toBe('partial');
    expect(job.errors[0].code).toBe(ErrorCode.ALREADY_EXISTS);
    expect(await read('notes.txt')).toBe('a different file now');
    expect(await trashList()).toHaveLength(1);
  });

  it('is undoable within the window', async () => {
    const { job } = await runOp(server, 'delete', {
      src: [{ root: 'docs', path: 'notes.txt' }],
    });
    expect(job.undoable).toBe(true);

    const undo = await server.app.inject({ method: 'POST', url: `/api/ops/${job.id}/undo` });
    await settle(server, body(undo).data.id);

    expect(await read('notes.txt')).toBe('hello landrop');
    expect(await trashList()).toHaveLength(0);
  });

  it('empties the trash', async () => {
    await runOp(server, 'delete', {
      src: [
        { root: 'docs', path: 'notes.txt' },
        { root: 'docs', path: 'alpha.txt' },
      ],
    });
    expect(await trashList()).toHaveLength(2);

    const empty = await server.app.inject({ method: 'POST', url: '/api/trash/empty' });
    expect(empty.statusCode).toBe(202);
    const job = await settle(server, body(empty).data.id);

    expect(job.state).toBe('done');
    expect(await trashList()).toHaveLength(0);
    const trashDir = path.join(server.docs, '.landrop-trash');
    expect(await fsp.readdir(trashDir).catch(() => [])).toEqual([]);
  });
});

describe('permanent delete', () => {
  it('removes without going through the trash and cannot be undone', async () => {
    const { job } = await runOp(server, 'delete', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      permanent: true,
    });
    expect(job.state).toBe('done');
    expect(await there('notes.txt')).toBe(false);
    expect(await trashList()).toHaveLength(0);
    expect(job.undoable).toBe(false);
  });

  it('refuses on a read-only root', async () => {
    const { job } = await runOp(server, 'delete', {
      src: [{ root: 'media', path: 'clip.mp4' }],
      permanent: true,
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ROOT_READONLY);
  });
});
