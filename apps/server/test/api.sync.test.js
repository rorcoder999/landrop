/**
 * Sync pairs end to end (§10) — the planner against a real filesystem.
 *
 * The sandbox's two roots stand in for the two sides of a pair.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, settle, startTestServer } from './helpers/server.js';

let server;
let mediaWritable;

beforeEach(async () => {
  // The default fixture has a read-only media root; sync needs both sides
  // writable, so this variant makes them both writable.
  server = await startTestServer();
  await fsp.writeFile(
    server.configPath,
    JSON.stringify({
      deviceName: 'Test-Laptop',
      roots: [
        { id: 'docs', label: 'Documents', path: './Documents', writable: true },
        { id: 'media', label: 'Media', path: './Media', writable: true },
      ],
      hiddenFilePatterns: ['*.tmp', 'Thumbs.db'],
    }),
  );
  await server.store.reload();
  mediaWritable = true;
});

afterEach(() => server.close());

const post = (url, payload) => server.app.inject({ method: 'POST', url, payload });
const get = (url) => server.app.inject({ url });

const makePair = async (overrides = {}) =>
  body(
    await post('/api/sync', {
      name: 'Docs to Media',
      localRoot: 'docs',
      localPath: 'Sub',
      remoteRoot: 'media',
      remotePath: '',
      mode: 'two-way',
      ...overrides,
    }),
  ).data;

const planOf = async (id) => body(await post(`/api/sync/${id}/plan`, {})).data;

const runPair = async (id) => {
  const res = await post(`/api/sync/${id}/run`, {});
  expect(res.statusCode).toBe(202);
  return settle(server, body(res).data.id);
};

const listMedia = async () => (await fsp.readdir(server.media)).sort();

/* ================================================================== *
 * Managing pairs
 * ================================================================== */

describe('sync pairs', () => {
  it('creates, lists, patches and removes a pair', async () => {
    expect(mediaWritable).toBe(true);
    const pair = await makePair();
    expect(pair).toMatchObject({
      name: 'Docs to Media',
      localRoot: 'docs',
      mode: 'two-way',
      propagateDeletes: false,
      enabled: true,
    });

    expect(body(await get('/api/sync')).data).toHaveLength(1);

    const patched = body(
      await server.app.inject({
        method: 'PATCH',
        url: `/api/sync/${pair.id}`,
        payload: { enabled: false, mode: 'push' },
      }),
    ).data;
    expect(patched).toMatchObject({ enabled: false, mode: 'push' });

    const removed = await server.app.inject({
      method: 'DELETE',
      url: `/api/sync/${pair.id}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(body(await get('/api/sync')).data).toHaveLength(0);
  });

  it('refuses a pair whose sides contain one another', async () => {
    // Syncing a folder with its own parent would copy it into itself.
    const res = await post('/api/sync', {
      name: 'Recursive',
      localRoot: 'docs',
      localPath: '',
      remoteRoot: 'docs',
      remotePath: 'Sub',
    });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.SYNC_PAIR_OVERLAPS);
  });

  it('refuses a pair that would write to a read-only root', async () => {
    // Put media back to read-only for this one check.
    await fsp.writeFile(
      server.configPath,
      JSON.stringify({
        deviceName: 'Test-Laptop',
        roots: [
          { id: 'docs', label: 'Documents', path: './Documents', writable: true },
          { id: 'media', label: 'Media', path: './Media', writable: false },
        ],
      }),
    );
    await server.store.reload();

    const res = await post('/api/sync', {
      name: 'Into read-only',
      localRoot: 'docs',
      localPath: 'Sub',
      remoteRoot: 'media',
      remotePath: '',
      mode: 'push',
    });
    expect(res.statusCode).toBe(403);
    expect(body(res).error.code).toBe(ErrorCode.ROOT_READONLY);
  });

  it('accepts a pull into a writable root from a read-only one', async () => {
    await fsp.writeFile(
      server.configPath,
      JSON.stringify({
        deviceName: 'Test-Laptop',
        roots: [
          { id: 'docs', label: 'Documents', path: './Documents', writable: true },
          { id: 'media', label: 'Media', path: './Media', writable: false },
        ],
      }),
    );
    await server.store.reload();

    // Pulling only writes locally, so a read-only source is fine.
    const res = await post('/api/sync', {
      name: 'From read-only',
      localRoot: 'docs',
      localPath: 'Sub',
      remoteRoot: 'media',
      remotePath: '',
      mode: 'pull',
    });
    expect(res.statusCode).toBe(201);
  });

  it('404s an unknown pair', async () => {
    const res = await post('/api/sync/nope/plan', {});
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.SYNC_PAIR_NOT_FOUND);
  });
});

/* ================================================================== *
 * The dry-run (§10)
 * ================================================================== */

describe('dry run', () => {
  it('shows the whole plan and changes nothing', async () => {
    const pair = await makePair();
    const before = await listMedia();

    const plan = await planOf(pair.id);
    expect(plan.dryRun).toBe(true);
    expect(plan.summary.copy).toBeGreaterThan(0);

    // Every entry says what it will do and why, in words.
    for (const entry of plan.entries) {
      expect(entry).toHaveProperty('path');
      expect(entry).toHaveProperty('action');
      expect(typeof entry.reason).toBe('string');
    }

    // Nothing moved.
    expect(await listMedia()).toEqual(before);
  });

  it('reports nothing left to do once the pair is in step', async () => {
    const pair = await makePair();
    await runPair(pair.id);

    const plan = await planOf(pair.id);
    expect(plan.summary.copy).toBe(0);
    expect(plan.summary.conflict).toBe(0);
    expect(plan.summary.delete).toBe(0);
  });
});

/* ================================================================== *
 * Running
 * ================================================================== */

describe('running a pair', () => {
  it('copies both ways and reports as a job', async () => {
    const pair = await makePair();
    const job = await runPair(pair.id);

    expect(job.state).toBe('done');
    expect(job.kind).toBe('sync');

    // docs/Sub had deep.txt and nested/leaf.txt; media had clip.mp4.
    expect(await listMedia()).toContain('deep.txt');
    expect(await fsp.readFile(path.join(server.media, 'deep.txt'), 'utf8')).toBe('deep');
    expect(await fsp.readFile(path.join(server.media, 'nested', 'leaf.txt'), 'utf8')).toBe('leaf');
    expect(
      await fsp.readFile(path.join(server.docs, 'Sub', 'clip.mp4'), 'utf8'),
    ).toBe('not really a video');
  });

  it('is idempotent: a second pass moves nothing', async () => {
    const pair = await makePair();
    await runPair(pair.id);
    const after = await listMedia();

    const second = await runPair(pair.id);
    expect(second.state).toBe('done');
    expect(second.progress.totalItems).toBe(0);
    expect(await listMedia()).toEqual(after);
  });

  it('records the run on the pair', async () => {
    const pair = await makePair();
    await runPair(pair.id);

    const [stored] = body(await get('/api/sync')).data;
    expect(stored.lastRunAt).toBeGreaterThan(0);
    expect(stored.lastResult).toMatchObject({ pairId: pair.id });
  });

  it('refuses to run a paused pair', async () => {
    const pair = await makePair({ enabled: false });
    const res = await post(`/api/sync/${pair.id}/run`, {});
    expect(res.statusCode).toBe(400);
  });
});

/* ================================================================== *
 * Deletions and conflicts — the parts that lose data if wrong
 * ================================================================== */

describe('deletions', () => {
  it('leaves the other side alone by default', async () => {
    const pair = await makePair();
    await runPair(pair.id);
    expect(await listMedia()).toContain('deep.txt');

    await fsp.rm(path.join(server.docs, 'Sub', 'deep.txt'));
    const plan = await planOf(pair.id);
    expect(plan.entries.find((entry) => entry.path === 'deep.txt')).toMatchObject({
      action: 'skip',
    });

    await runPair(pair.id);
    // §10: deletions do not propagate unless enabled.
    expect(await listMedia()).toContain('deep.txt');
  });

  it('propagates when the pair says so', async () => {
    const pair = await makePair({ propagateDeletes: true });
    await runPair(pair.id);
    expect(await listMedia()).toContain('deep.txt');

    await fsp.rm(path.join(server.docs, 'Sub', 'deep.txt'));
    await runPair(pair.id);
    expect(await listMedia()).not.toContain('deep.txt');
  });
});

describe('conflicts', () => {
  it('keeps both versions and never overwrites silently', async () => {
    const pair = await makePair();
    await runPair(pair.id);

    // Edit the same file on both sides, remote more recently.
    const localFile = path.join(server.docs, 'Sub', 'deep.txt');
    const remoteFile = path.join(server.media, 'deep.txt');
    await fsp.writeFile(localFile, 'edited on the laptop');
    await fsp.writeFile(remoteFile, 'edited on the other side, later');

    const old = new Date(Date.now() - 60_000);
    await fsp.utimes(localFile, old, old);

    const plan = await planOf(pair.id);
    const entry = plan.entries.find((item) => item.path === 'deep.txt');
    expect(entry.action).toBe('conflict');
    expect(entry.conflictName).toMatch(/^deep \(conflict from .+ \d{4}-\d{2}-\d{2}\)\.txt$/);

    await runPair(pair.id);

    // The newer version won...
    expect(await fsp.readFile(localFile, 'utf8')).toBe('edited on the other side, later');
    // ...and the older one survives under a name that says where it came from.
    const preserved = (await fsp.readdir(path.join(server.docs, 'Sub'))).find((name) =>
      name.includes('conflict from'),
    );
    expect(preserved).toBeTruthy();
    expect(
      await fsp.readFile(path.join(server.docs, 'Sub', preserved), 'utf8'),
    ).toBe('edited on the laptop');
  });
});

/* ================================================================== *
 * One-way modes
 * ================================================================== */

describe('one-way pairs', () => {
  it('push never writes to the local side', async () => {
    const pair = await makePair({ mode: 'push' });
    await runPair(pair.id);

    expect(await listMedia()).toContain('deep.txt');
    // media's own clip.mp4 did not come back the other way.
    expect(await fsp.readdir(path.join(server.docs, 'Sub'))).not.toContain('clip.mp4');
  });

  it('pull never writes to the remote side', async () => {
    const pair = await makePair({ mode: 'pull' });
    await runPair(pair.id);

    expect(await fsp.readdir(path.join(server.docs, 'Sub'))).toContain('clip.mp4');
    expect(await listMedia()).not.toContain('deep.txt');
  });
});

/* ================================================================== *
 * Auth
 * ================================================================== */

describe('sync is not public', () => {
  it('needs a device token like everything else', async () => {
    for (const url of ['/api/sync']) {
      expect((await server.injectRaw({ url })).statusCode).toBe(401);
    }
  });
});
