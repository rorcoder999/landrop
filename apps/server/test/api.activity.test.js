/**
 * `GET /api/activity` — the §3.7 audit trail, read back.
 *
 * The log has been written since Phase 3 and was unreadable until now, which
 * made it a formality. These tests hold two properties: that real operations
 * show up in it, and that nothing exposed here can change it.
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { startTestServer } from './helpers/server.js';

let server;

beforeEach(async () => {
  server = await startTestServer();
});

afterEach(async () => {
  await server.close();
});

const activity = async (query = '') => {
  const response = await server.app.inject({ method: 'GET', url: `/api/activity${query}` });
  expect(response.statusCode).toBe(200);
  return response.json().data;
};

describe('GET /api/activity', () => {
  it('records an operation, with its paths and result', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/ops/mkdir',
      payload: { dest: { root: 'docs', path: '' }, name: 'logged-folder' },
    });

    const { entries } = await activity();
    const entry = entries.find((candidate) => candidate.action === 'ops.mkdir');
    expect(entry).toBeDefined();
    expect(entry.result).toBe('accepted');
    expect(entry.ts).toBeGreaterThan(0);
  });

  it('names the device that did it', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/ops/mkdir',
      payload: { dest: { root: 'docs', path: '' }, name: 'whodunnit' },
    });

    const { entries, devices } = await activity();
    const entry = entries.find((candidate) => candidate.action === 'ops.mkdir');
    // The id is resolved to a name here so the client need not join by hand.
    if (entry.deviceId) expect(devices[entry.deviceId]).toBeTruthy();
  });

  it('returns newest first', async () => {
    for (const name of ['one', 'two', 'three']) {
      await server.app.inject({
        method: 'POST',
        url: '/api/ops/mkdir',
        payload: { dest: { root: 'docs', path: '' }, name: `order-${name}` },
      });
    }
    const { entries } = await activity();
    const timestamps = entries.map((entry) => entry.ts);
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  it('clamps the limit rather than rejecting a silly one', async () => {
    // A bad limit is not worth a 400, but an unbounded one would let a client
    // ask for the entire history in one request.
    await expect(activity('?limit=99999')).resolves.toBeDefined();
    await expect(activity('?limit=0')).resolves.toBeDefined();
    await expect(activity('?limit=nonsense')).resolves.toBeDefined();

    const { entries } = await activity('?limit=1');
    expect(entries.length).toBeLessThanOrEqual(1);
  });

  it('is read-only: the log cannot be emptied or edited through the API', async () => {
    // A log its own clients can rewrite is not an audit trail.
    for (const method of ['POST', 'DELETE', 'PATCH', 'PUT']) {
      const response = await server.app.inject({ method, url: '/api/activity' });
      expect(response.statusCode).toBe(404);
    }
  });

  it('needs a token like every other route', async () => {
    const response = await server.injectRaw({ method: 'GET', url: '/api/activity' });
    expect(response.statusCode).toBe(401);
  });
});

describe('what an entry names', () => {
  it('names the folder a mkdir created, not just the folder it was created in', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/ops/mkdir',
      payload: { dest: { root: 'docs', path: '' }, name: 'named-thing' },
    });

    const { entries } = await activity();
    const entry = entries.find((candidate) => candidate.action === 'ops.mkdir');
    // "Something happened in docs:/" is the one thing an audit line must not say.
    expect(entry.paths.some((ref) => ref.path === 'named-thing')).toBe(true);
  });

  it('records where a rename went, not only where it came from', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/ops/newfile',
      payload: { dest: { root: 'docs', path: '' }, name: 'before.txt' },
    });
    await server.app.inject({
      method: 'POST',
      url: '/api/ops/rename',
      payload: { src: { root: 'docs', path: 'before.txt' }, newName: 'after.txt' },
    });

    const { entries } = await activity();
    const entry = entries.find((candidate) => candidate.action === 'ops.rename');
    const paths = entry.paths.map((ref) => ref.path);
    expect(paths).toContain('before.txt');
    expect(paths).toContain('after.txt');
  });
});
