import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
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

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

/* ================================================================== *
 * Creating things
 * ================================================================== */

describe('mkdir and newfile', () => {
  it('creates a folder and a file', async () => {
    const dir = await runOp(server, 'mkdir', { dest: { root: 'docs', path: '' }, name: 'New' });
    expect(dir.job.state).toBe('done');
    expect(await there('New')).toBe(true);

    const file = await runOp(server, 'newfile', {
      dest: { root: 'docs', path: 'New' },
      name: 'note.md',
    });
    expect(file.job.state).toBe('done');
    expect(await read('New/note.md')).toBe('');
  });

  it('refuses a name that already exists', async () => {
    const { job } = await runOp(server, 'mkdir', {
      dest: { root: 'docs', path: '' },
      name: 'Sub',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ALREADY_EXISTS);
  });

  it('refuses a name containing a path separator', async () => {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/ops/mkdir',
      payload: { dest: { root: 'docs', path: '' }, name: '../escape' },
    });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });

  it('refuses to write to a read-only root', async () => {
    const { job } = await runOp(server, 'mkdir', {
      dest: { root: 'media', path: '' },
      name: 'nope',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ROOT_READONLY);
  });
});

/* ================================================================== *
 * Rename
 * ================================================================== */

describe('rename', () => {
  it('renames a file and can be undone', async () => {
    const { job } = await runOp(server, 'rename', {
      src: { root: 'docs', path: 'notes.txt' },
      newName: 'renamed.txt',
    });
    expect(job.state).toBe('done');
    expect(await there('renamed.txt')).toBe(true);
    expect(await there('notes.txt')).toBe(false);
    expect(job.undoable).toBe(true);

    const undo = await server.app.inject({
      method: 'POST',
      url: `/api/ops/${job.id}/undo`,
    });
    expect(undo.statusCode).toBe(202);
    await settle(server, body(undo).data.id);

    expect(await there('notes.txt')).toBe(true);
    expect(await there('renamed.txt')).toBe(false);
  });

  it('refuses to rename onto an existing name', async () => {
    const { job } = await runOp(server, 'rename', {
      src: { root: 'docs', path: 'notes.txt' },
      newName: 'alpha.txt',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ALREADY_EXISTS);
  });
});

/* ================================================================== *
 * Copy and move
 * ================================================================== */

describe('copy', () => {
  it('copies a file into a folder, leaving the original', async () => {
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: 'Sub' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('done');
    expect(await read('Sub/notes.txt')).toBe('hello landrop');
    expect(await there('notes.txt')).toBe(true);
    expect(job.progress.totalItems).toBe(1);
    expect(job.progress.doneItems).toBe(1);
  });

  it('copies a whole tree', async () => {
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'docs', path: 'Sub' }],
      dest: { root: 'docs', path: 'Pictures' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('done');
    expect(await read('Pictures/Sub/deep.txt')).toBe('deep');
    expect(await read('Pictures/Sub/nested/leaf.txt')).toBe('leaf');
  });

  it('is not undoable', async () => {
    // §5: copy and overwrite are not undoable, and the UI must say so.
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: 'Sub' },
      conflictPolicy: 'rename',
    });
    expect(job.undoable).toBe(false);

    const undo = await server.app.inject({ method: 'POST', url: `/api/ops/${job.id}/undo` });
    expect(undo.statusCode).toBe(409);
    expect(body(undo).error.code).toBe(ErrorCode.NOT_UNDOABLE);
  });

  it('rejects copying a folder into its own descendant before moving bytes', async () => {
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'docs', path: 'Sub' }],
      dest: { root: 'docs', path: 'Sub/nested' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.E_RECURSIVE_COPY);
    // Nothing was written.
    expect(await there('Sub/nested/Sub')).toBe(false);
  });

  it('copies across roots', async () => {
    // media is read-only, so copy the other way: read from media into docs.
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'media', path: 'clip.mp4' }],
      dest: { root: 'docs', path: 'Sub' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('done');
    expect(await read('Sub/clip.mp4')).toBe('not really a video');
  });

  it('refuses to copy into a read-only root', async () => {
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'media', path: '' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ROOT_READONLY);
  });

  it('blocks traversal in a ref', async () => {
    const { job } = await runOp(server, 'copy', {
      src: [{ root: 'docs', path: '../../etc/passwd' }],
      dest: { root: 'docs', path: 'Sub' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.INVALID_PATH);
  });
});

describe('move', () => {
  it('moves a file and removes the source', async () => {
    const { job } = await runOp(server, 'move', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: 'Sub' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('done');
    expect(await read('Sub/notes.txt')).toBe('hello landrop');
    expect(await there('notes.txt')).toBe(false);
  });

  it('moves a whole tree', async () => {
    const { job } = await runOp(server, 'move', {
      src: [{ root: 'docs', path: 'Sub' }],
      dest: { root: 'docs', path: 'Pictures' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('done');
    expect(await read('Pictures/Sub/nested/leaf.txt')).toBe('leaf');
    expect(await there('Sub')).toBe(false);
  });

  it('treats pasting into the source folder as a no-op, not an error', async () => {
    // §5, verbatim.
    const { job } = await runOp(server, 'move', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: '' },
      conflictPolicy: 'ask',
    });
    expect(job.state).toBe('done');
    expect(job.errors).toEqual([]);
    expect(await read('notes.txt')).toBe('hello landrop');
  });

  it('is undoable, putting every item back where it came from', async () => {
    const { job } = await runOp(server, 'move', {
      src: [
        { root: 'docs', path: 'notes.txt' },
        { root: 'docs', path: 'Sub/deep.txt' },
      ],
      dest: { root: 'docs', path: 'Pictures' },
      conflictPolicy: 'rename',
    });
    expect(job.state).toBe('done');
    expect(job.undoable).toBe(true);
    expect(await there('Pictures/notes.txt')).toBe(true);
    expect(await there('Pictures/deep.txt')).toBe(true);

    const undo = await server.app.inject({ method: 'POST', url: `/api/ops/${job.id}/undo` });
    const undone = await settle(server, body(undo).data.id);
    expect(undone.state).toBe('done');

    // Each went back to its own folder, not to a common one.
    expect(await read('notes.txt')).toBe('hello landrop');
    expect(await read('Sub/deep.txt')).toBe('deep');
    expect(await there('Pictures/notes.txt')).toBe(false);
  });
});

describe('duplicate', () => {
  it('produces "file (2).ext" beside the original', async () => {
    const { job } = await runOp(server, 'duplicate', {
      src: [{ root: 'docs', path: 'notes.txt' }],
    });
    expect(job.state).toBe('done');
    expect(await read('notes (2).txt')).toBe('hello landrop');
    expect(await read('notes.txt')).toBe('hello landrop');
  });

  it('increments on repeat', async () => {
    await runOp(server, 'duplicate', { src: [{ root: 'docs', path: 'notes.txt' }] });
    await runOp(server, 'duplicate', { src: [{ root: 'docs', path: 'notes.txt' }] });
    expect(await there('notes (2).txt')).toBe(true);
    expect(await there('notes (3).txt')).toBe(true);
  });
});

/* ================================================================== *
 * Conflict policy matrix (§13)
 * ================================================================== */

describe('conflict policies', () => {
  beforeEach(async () => {
    // A destination that already holds a file of the same name, with a
    // deliberately older timestamp so keepNewer has something to compare.
    await fsp.mkdir(path.join(server.docs, 'Target'), { recursive: true });
    await fsp.writeFile(path.join(server.docs, 'Target', 'notes.txt'), 'OLD TARGET');
    const old = new Date(Date.now() - 3_600_000);
    await fsp.utimes(path.join(server.docs, 'Target', 'notes.txt'), old, old);
  });

  const copyInto = (policy) =>
    runOp(server, 'copy', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: 'Target' },
      conflictPolicy: policy,
    });

  it('skip leaves the target untouched', async () => {
    const { job } = await copyInto('skip');
    expect(job.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('OLD TARGET');
  });

  it('overwrite replaces the target', async () => {
    const { job } = await copyInto('overwrite');
    expect(job.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('hello landrop');
  });

  it('rename writes alongside as "notes (2).txt"', async () => {
    const { job } = await copyInto('rename');
    expect(job.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('OLD TARGET');
    expect(await read('Target/notes (2).txt')).toBe('hello landrop');
  });

  it('keepNewer overwrites when the source is newer', async () => {
    const { job } = await copyInto('keepNewer');
    expect(job.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('hello landrop');
  });

  it('keepNewer skips when the target is newer', async () => {
    const future = new Date(Date.now() + 3_600_000);
    await fsp.utimes(path.join(server.docs, 'Target', 'notes.txt'), future, future);
    const { job } = await copyInto('keepNewer');
    expect(job.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('OLD TARGET');
  });

  it('ask parks the job and publishes the conflicting pair', async () => {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/ops/copy',
      payload: {
        src: [{ root: 'docs', path: 'notes.txt' }],
        dest: { root: 'docs', path: 'Target' },
        conflictPolicy: 'ask',
      },
    });
    const jobId = body(res).data.id;
    const parked = await settle(server, jobId);

    expect(parked.state).toBe('awaiting_decision');
    expect(parked.conflict.source).toMatchObject({ root: 'docs', path: 'notes.txt' });
    expect(parked.conflict.target).toMatchObject({ root: 'docs', path: 'Target/notes.txt' });
    expect(parked.conflict.renameTo).toBe('notes (2).txt');

    const decided = await server.app.inject({
      method: 'POST',
      url: `/api/ops/${jobId}/decision`,
      payload: { decision: 'overwrite' },
    });
    expect(decided.statusCode).toBe(200);

    const done = await settle(server, jobId);
    expect(done.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('hello landrop');
  });

  it('applyToAll answers every later conflict without asking again', async () => {
    await fsp.writeFile(path.join(server.docs, 'Target', 'alpha.txt'), 'OLD ALPHA');

    const res = await server.app.inject({
      method: 'POST',
      url: '/api/ops/copy',
      payload: {
        src: [
          { root: 'docs', path: 'notes.txt' },
          { root: 'docs', path: 'alpha.txt' },
        ],
        dest: { root: 'docs', path: 'Target' },
        conflictPolicy: 'ask',
      },
    });
    const jobId = body(res).data.id;
    await settle(server, jobId);

    await server.app.inject({
      method: 'POST',
      url: `/api/ops/${jobId}/decision`,
      payload: { decision: 'skip', applyToAll: true },
    });

    const done = await settle(server, jobId);
    expect(done.state).toBe('done');
    expect(await read('Target/notes.txt')).toBe('OLD TARGET');
    expect(await read('Target/alpha.txt')).toBe('OLD ALPHA');
  });

  it('answering cancel stops the job', async () => {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/ops/copy',
      payload: {
        src: [{ root: 'docs', path: 'notes.txt' }],
        dest: { root: 'docs', path: 'Target' },
        conflictPolicy: 'ask',
      },
    });
    const jobId = body(res).data.id;
    await settle(server, jobId);

    await server.app.inject({
      method: 'POST',
      url: `/api/ops/${jobId}/decision`,
      payload: { decision: 'cancel' },
    });

    const done = await settle(server, jobId);
    expect(done.state).toBe('cancelled');
    expect(await read('Target/notes.txt')).toBe('OLD TARGET');
  });

  it('rejects a decision for a job that is not waiting', async () => {
    const { job } = await runOp(server, 'duplicate', {
      src: [{ root: 'docs', path: 'notes.txt' }],
    });
    const res = await server.app.inject({
      method: 'POST',
      url: `/api/ops/${job.id}/decision`,
      payload: { decision: 'skip' },
    });
    expect(res.statusCode).toBe(409);
    expect(body(res).error.code).toBe(ErrorCode.JOB_STATE_INVALID);
  });
});

/* ================================================================== *
 * Checksum
 * ================================================================== */

describe('checksum', () => {
  it('reports the digest as the job result', async () => {
    const { job } = await runOp(server, 'checksum', {
      src: { root: 'docs', path: 'notes.txt' },
      algo: 'sha256',
    });
    expect(job.state).toBe('done');
    expect(job.result.hex).toBe(createHash('sha256').update('hello landrop').digest('hex'));
    expect(job.result.algo).toBe('sha256');
  });

  it('supports md5', async () => {
    const { job } = await runOp(server, 'checksum', {
      src: { root: 'docs', path: 'notes.txt' },
      algo: 'md5',
    });
    expect(job.result.hex).toBe(createHash('md5').update('hello landrop').digest('hex'));
  });

  it('refuses a folder', async () => {
    const { job } = await runOp(server, 'checksum', { src: { root: 'docs', path: 'Sub' } });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.IS_DIRECTORY);
  });
});

/* ================================================================== *
 * Job control and listing
 * ================================================================== */

describe('job control', () => {
  it('lists active and finished jobs', async () => {
    const { job } = await runOp(server, 'duplicate', {
      src: [{ root: 'docs', path: 'notes.txt' }],
    });
    const res = await server.app.inject({ url: '/api/ops' });
    expect(res.statusCode).toBe(200);
    const { active, finished } = body(res).data;
    expect(active).toEqual([]);
    expect(finished.some((f) => f.id === job.id)).toBe(true);
  });

  it('reports one job by id', async () => {
    const { job } = await runOp(server, 'duplicate', {
      src: [{ root: 'docs', path: 'notes.txt' }],
    });
    const res = await server.app.inject({ url: `/api/ops/${job.id}` });
    expect(body(res).data).toMatchObject({ id: job.id, kind: 'duplicate', state: 'done' });
  });

  it('404s an unknown job', async () => {
    const res = await server.app.inject({ url: '/api/ops/not-a-job' });
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.JOB_NOT_FOUND);
  });

  it('refuses to cancel a finished job', async () => {
    const { job } = await runOp(server, 'duplicate', {
      src: [{ root: 'docs', path: 'notes.txt' }],
    });
    const res = await server.app.inject({ method: 'POST', url: `/api/ops/${job.id}/cancel` });
    expect(res.statusCode).toBe(409);
    expect(body(res).error.code).toBe(ErrorCode.JOB_STATE_INVALID);
  });

  it('cancels a job parked on a conflict', async () => {
    await fsp.mkdir(path.join(server.docs, 'Target'), { recursive: true });
    await fsp.writeFile(path.join(server.docs, 'Target', 'notes.txt'), 'OLD');

    const res = await server.app.inject({
      method: 'POST',
      url: '/api/ops/copy',
      payload: {
        src: [{ root: 'docs', path: 'notes.txt' }],
        dest: { root: 'docs', path: 'Target' },
        conflictPolicy: 'ask',
      },
    });
    const jobId = body(res).data.id;
    await settle(server, jobId);

    const cancelled = await server.app.inject({
      method: 'POST',
      url: `/api/ops/${jobId}/cancel`,
    });
    expect(cancelled.statusCode).toBe(200);
    expect((await settle(server, jobId)).state).toBe('cancelled');
  });

  it('records every operation in the audit log', async () => {
    // §3.7
    await runOp(server, 'duplicate', { src: [{ root: 'docs', path: 'notes.txt' }] });
    const entries = server.auditRepo.recent(10);
    expect(entries.some((e) => e.action === 'ops.duplicate' && e.result === 'accepted')).toBe(true);
    expect(entries.some((e) => e.action === 'ops.duplicate' && e.result === 'done')).toBe(true);
  });
});
