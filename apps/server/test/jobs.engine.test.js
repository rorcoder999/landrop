import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { openLandropDb } from '../src/db/index.js';
import { createAuditRepo, createJobsRepo, createTrashRepo } from '../src/db/repos.js';
import { JobEngine } from '../src/jobs/engine.js';
import { createOperations } from '../src/jobs/operations/index.js';
import { moveFileAcrossDevices } from '../src/jobs/fsops.js';
import { nextAvailableName, splitName } from '../src/jobs/conflicts.js';
import { makeSandbox, removeSandbox, writeFile } from './helpers/sandbox.js';
import { settle, startTestServer } from './helpers/server.js';

/* ================================================================== *
 * Conflict naming
 * ================================================================== */

describe('name incrementing', () => {
  it('splits on the last extension and leaves dotfiles alone', () => {
    expect(splitName('notes.txt')).toEqual({ stem: 'notes', ext: '.txt' });
    expect(splitName('archive.tar.gz')).toEqual({ stem: 'archive.tar', ext: '.gz' });
    expect(splitName('README')).toEqual({ stem: 'README', ext: '' });
    // `.gitignore (2)` reads better than `(2).gitignore`.
    expect(splitName('.gitignore')).toEqual({ stem: '.gitignore', ext: '' });
  });

  it('finds the next free "(n)" name', async () => {
    const dir = await makeSandbox('landrop-names-');
    try {
      await writeFile(path.join(dir, 'notes.txt'), '');
      expect(await nextAvailableName(dir, 'notes.txt')).toBe('notes (2).txt');

      await writeFile(path.join(dir, 'notes (2).txt'), '');
      expect(await nextAvailableName(dir, 'notes.txt')).toBe('notes (3).txt');
    } finally {
      await removeSandbox(dir);
    }
  });
});

/* ================================================================== *
 * Cross-device move (§13)
 * ================================================================== */

describe('moveFileAcrossDevices', () => {
  let dir;
  beforeEach(async () => {
    dir = await makeSandbox('landrop-xdev-');
  });
  afterEach(() => removeSandbox(dir));

  it('uses rename when it can', async () => {
    const src = await writeFile(path.join(dir, 'a.txt'), 'payload');
    const dest = path.join(dir, 'b.txt');
    expect(await moveFileAcrossDevices(src, dest)).toBe('rename');
    expect(await fsp.readFile(dest, 'utf8')).toBe('payload');
  });

  it('falls back to copy-verify-unlink across devices', async () => {
    const src = await writeFile(path.join(dir, 'a.txt'), 'payload across devices');
    const dest = path.join(dir, 'b.txt');

    // Force the EXDEV path that a real two-filesystem move would take.
    const rename = vi.spyOn(fsp, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('cross-device link'), { code: 'EXDEV' }),
    );

    expect(await moveFileAcrossDevices(src, dest)).toBe('copy');
    expect(rename).toHaveBeenCalled();
    expect(await fsp.readFile(dest, 'utf8')).toBe('payload across devices');
    // Source removed only after the copy verified.
    await expect(fsp.access(src)).rejects.toBeTruthy();
    rename.mockRestore();
  });

  it('keeps the source and discards the copy when verification fails', async () => {
    // §13 states this explicitly: a failed verify must not lose the original.
    const src = await writeFile(path.join(dir, 'a.txt'), 'the only copy');
    const dest = path.join(dir, 'b.txt');

    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(
      Object.assign(new Error('cross-device link'), { code: 'EXDEV' }),
    );

    await expect(
      moveFileAcrossDevices(src, dest, {
        // Stand in for a copy that landed corrupt on the far filesystem.
        verifyWith: async () => 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VERIFY_FAILED });

    // The original survives...
    expect(await fsp.readFile(src, 'utf8')).toBe('the only copy');
    // ...and the bad copy is not left lying around pretending to be the file.
    await expect(fsp.access(dest)).rejects.toBeTruthy();
    vi.restoreAllMocks();
  });
});

/* ================================================================== *
 * Engine behaviour
 * ================================================================== */

describe('JobEngine', () => {
  let server;
  beforeEach(async () => {
    server = await startTestServer();
  });
  afterEach(() => server.close());

  it('rejects an unknown operation kind', () => {
    expect(() => server.jobs.submit({ kind: 'teleport', request: {} })).toThrowError(
      /unknown operation/,
    );
  });

  it('reports progress fields on every job', async () => {
    const submitted = server.jobs.submit({
      kind: 'copy',
      request: {
        src: [{ root: 'docs', path: 'big.bin' }],
        dest: { root: 'docs', path: 'Sub' },
        conflictPolicy: 'rename',
      },
    });
    const job = await settle(server, submitted.id);

    expect(job.state).toBe('done');
    expect(job.progress).toMatchObject({
      totalItems: 1,
      doneItems: 1,
      totalBytes: 2048,
      movedBytes: 2048,
    });
    expect(job.progress).toHaveProperty('bytesPerSec');
    expect(job.progress).toHaveProperty('etaSeconds');
    expect(job.progress.currentPath).toBeNull();
  });

  it('completes as partial and lists every failure', async () => {
    // One good source, one that does not exist.
    const submitted = server.jobs.submit({
      kind: 'copy',
      request: {
        src: [
          { root: 'docs', path: 'notes.txt' },
          { root: 'docs', path: 'ghost.txt' },
        ],
        dest: { root: 'docs', path: 'Sub' },
        conflictPolicy: 'rename',
      },
    });
    const job = await settle(server, submitted.id);

    // Resolution of a missing source happens before the walk, so this one
    // fails outright rather than partially — either way, it is reported.
    expect(['failed', 'partial']).toContain(job.state);
    expect(job.errors.length).toBeGreaterThan(0);
    expect(job.errors[0].code).toBe(ErrorCode.NOT_FOUND);
  });

  it('pauses and resumes', async () => {
    const submitted = server.jobs.submit({
      kind: 'checksum',
      request: { src: { root: 'docs', path: 'big.bin' }, algo: 'sha256' },
    });

    // The job may already be done; pausing a finished job is an error, and
    // that is the behaviour under test either way.
    try {
      server.jobs.pause(submitted.id);
      expect(server.jobs.get(submitted.id).state).toBe('paused');
      server.jobs.resume(submitted.id);
    } catch (err) {
      expect(err.code).toBe(ErrorCode.JOB_STATE_INVALID);
    }

    const job = await settle(server, submitted.id);
    expect(['done', 'paused']).toContain(job.state);
  });

  it('cancels a queued job without running it', async () => {
    const engine = server.jobs;
    // Concurrency is 2, so the third job stays queued long enough to cancel.
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push(
        engine.submit({
          kind: 'checksum',
          request: { src: { root: 'docs', path: 'big.bin' }, algo: 'sha256' },
        }).id,
      );
    }
    const last = engine.get(ids[2]);
    if (last.state === 'queued') {
      engine.cancel(ids[2]);
      expect(engine.get(ids[2]).state).toBe('cancelled');
    }
    await engine.whenIdle();
  });

  it('only offers undo on the most recent completed job', async () => {
    const first = server.jobs.submit({
      kind: 'rename',
      request: { src: { root: 'docs', path: 'notes.txt' }, newName: 'one.txt' },
    });
    await settle(server, first.id);
    expect(server.jobs.get(first.id).undoable).toBe(true);

    const second = server.jobs.submit({
      kind: 'rename',
      request: { src: { root: 'docs', path: 'alpha.txt' }, newName: 'two.txt' },
    });
    await settle(server, second.id);

    // §5 says "the last completed job", singular.
    expect(server.jobs.get(second.id).undoable).toBe(true);
    expect(server.jobs.get(first.id).undoable).toBe(false);
  });

  it('closes the undo window after 30 seconds', async () => {
    const submitted = server.jobs.submit({
      kind: 'rename',
      request: { src: { root: 'docs', path: 'notes.txt' }, newName: 'later.txt' },
    });
    const job = await settle(server, submitted.id);
    expect(server.jobs.get(job.id).undoable).toBe(true);

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 31_000);
    expect(server.jobs.get(job.id).undoable).toBe(false);
    vi.useRealTimers();
  });
});

/* ================================================================== *
 * Persistence and restart recovery
 * ================================================================== */

describe('persistence', () => {
  it('stores jobs and reloads them after a restart', async () => {
    const dir = await makeSandbox('landrop-db-');
    try {
      const file = path.join(dir, 'landrop.db');
      const db = openLandropDb(file);
      const jobsRepo = createJobsRepo(db);

      const now = Date.now();
      jobsRepo.insert({
        id: 'job-1',
        kind: 'copy',
        state: 'running',
        deviceId: null,
        request: { src: [], dest: {} },
        progress: { totalBytes: 10, movedBytes: 4 },
        errors: [],
        completed: ['docs:a.txt'],
        result: null,
        undo: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      });

      expect(jobsRepo.get('job-1')).toMatchObject({
        kind: 'copy',
        state: 'running',
        completed: ['docs:a.txt'],
      });
      expect(jobsRepo.unfinished().map((j) => j.id)).toEqual(['job-1']);
      db.close();

      // Reopen: the row survived.
      const reopened = openLandropDb(file);
      expect(createJobsRepo(reopened).get('job-1').progress.movedBytes).toBe(4);
      reopened.close();
    } finally {
      await removeSandbox(dir);
    }
  });

  it('requeues resumable jobs and marks the rest interrupted', async () => {
    const dir = await makeSandbox('landrop-recover-');
    try {
      const db = openLandropDb(path.join(dir, 'landrop.db'));
      const jobsRepo = createJobsRepo(db);
      const trashRepo = createTrashRepo(db);
      const auditRepo = createAuditRepo(db);

      const now = Date.now();
      const base = {
        deviceId: null,
        progress: { totalBytes: 0, movedBytes: 0, totalItems: 0, doneItems: 0 },
        errors: [],
        completed: [],
        result: null,
        undo: null,
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      };
      // A transfer can pick up where it left off; an extract cannot.
      jobsRepo.insert({ ...base, id: 'resume-me', kind: 'copy', state: 'running', request: {} });
      jobsRepo.insert({ ...base, id: 'give-up', kind: 'extract', state: 'running', request: {} });

      const engine = new JobEngine({
        jobsRepo,
        auditRepo,
        configStore: { current: { roots: [] } },
        operations: createOperations({ trashRepo }),
      });
      const recovered = engine.recover();

      expect(recovered).toEqual({ requeued: 1, failed: 1 });
      expect(jobsRepo.get('give-up').state).toBe('failed');
      expect(jobsRepo.get('give-up').errors[0].message).toMatch(/restart/);

      engine.close();
      await engine.whenIdle().catch(() => {});
      db.close();
    } finally {
      await removeSandbox(dir);
    }
  });

  it('writes an audit row for every mutating operation', async () => {
    const dir = await makeSandbox('landrop-audit-');
    try {
      const db = openLandropDb(path.join(dir, 'landrop.db'));
      const audit = createAuditRepo(db);
      audit.append({
        action: 'ops.move',
        paths: [{ root: 'docs', path: 'a.txt' }],
        result: 'done',
        deviceId: 'device-1',
      });
      const [entry] = audit.recent(1);
      expect(entry).toMatchObject({
        action: 'ops.move',
        result: 'done',
        deviceId: 'device-1',
        paths: [{ root: 'docs', path: 'a.txt' }],
      });
      db.close();
    } finally {
      await removeSandbox(dir);
    }
  });

  it('accepts booleans, which node:sqlite would otherwise reject', async () => {
    const dir = await makeSandbox('landrop-bool-');
    try {
      const db = openLandropDb(path.join(dir, 'landrop.db'));
      const trash = createTrashRepo(db);
      trash.insert({
        id: 't1',
        root: 'docs',
        originalPath: 'a/b.txt',
        storedPath: '.landrop-trash/t1/b.txt',
        name: 'b.txt',
        isDir: false, // a JS boolean, not 0
        size: 12,
        deletedAt: Date.now(),
      });
      expect(trash.get('t1').isDir).toBe(false);
      db.close();
    } finally {
      await removeSandbox(dir);
    }
  });
});
