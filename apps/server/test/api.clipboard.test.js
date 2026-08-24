import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, startTestServer } from './helpers/server.js';

let server;

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

const get = (url) => server.app.inject({ url });
const post = (url, payload) => server.app.inject({ method: 'POST', url, payload });

/* ================================================================== *
 * Clipboard (§4, §9)
 * ================================================================== */

describe('cross-device clipboard', () => {
  it('starts empty', async () => {
    const res = await get('/api/clipboard');
    expect(res.statusCode).toBe(200);
    expect(body(res).data).toBeNull();
  });

  it('carries file refs, and says which device put them there', async () => {
    const res = await post('/api/clipboard', {
      kind: 'files',
      items: [{ root: 'docs', path: 'notes.txt' }],
      mode: 'copy',
    });
    expect(res.statusCode).toBe(200);

    const { data } = body(await get('/api/clipboard'));
    expect(data).toMatchObject({
      kind: 'files',
      mode: 'copy',
      items: [{ root: 'docs', path: 'notes.txt' }],
      // Falls back to the paired device name, so the UI can attribute it.
      sourceDevice: 'Test-Device',
    });
    expect(data.updatedAt).toBeGreaterThan(0);
  });

  it('carries text, which is the point of copying on a phone', async () => {
    await post('/api/clipboard', { kind: 'text', items: ['ssh-rsa AAAA…'], mode: 'copy' });
    const { data } = body(await get('/api/clipboard'));
    expect(data.kind).toBe('text');
    expect(data.items).toEqual(['ssh-rsa AAAA…']);
  });

  it('remembers a cut, not just a copy', async () => {
    await post('/api/clipboard', {
      kind: 'files',
      items: [{ root: 'docs', path: 'notes.txt' }],
      mode: 'cut',
    });
    expect(body(await get('/api/clipboard')).data.mode).toBe('cut');
  });

  it('replaces rather than accumulating — there is one clipboard', async () => {
    await post('/api/clipboard', {
      kind: 'files',
      items: [{ root: 'docs', path: 'notes.txt' }],
    });
    await post('/api/clipboard', { kind: 'text', items: ['later'] });
    const { data } = body(await get('/api/clipboard'));
    expect(data.kind).toBe('text');
  });

  it('refuses a ref that does not resolve', async () => {
    // Putting an unreachable path on the clipboard only moves the failure to
    // whoever pastes it.
    const res = await post('/api/clipboard', {
      kind: 'files',
      items: [{ root: 'docs', path: 'ghost.txt' }],
    });
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('blocks traversal in a ref', async () => {
    const res = await post('/api/clipboard', {
      kind: 'files',
      items: [{ root: 'docs', path: '../../etc/passwd' }],
    });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('clears', async () => {
    await post('/api/clipboard', { kind: 'text', items: ['x'] });
    const res = await server.app.inject({ method: 'DELETE', url: '/api/clipboard' });
    expect(res.statusCode).toBe(200);
    expect(body(await get('/api/clipboard')).data).toBeNull();
  });

  it('survives a restart, because it lives in the database', async () => {
    await post('/api/clipboard', { kind: 'text', items: ['persisted'] });
    // Read straight from the repo, as a fresh process would.
    expect(server.clipboardRepo.get().items).toEqual(['persisted']);
  });

  it('is audited', async () => {
    await post('/api/clipboard', { kind: 'text', items: ['x'] });
    expect(server.auditRepo.recent(10).some((e) => e.action === 'clipboard.set')).toBe(true);
  });
});

/* ================================================================== *
 * Send to device (§4)
 * ================================================================== */

describe('send to device', () => {
  const pairAnother = async (name = 'Phone') =>
    body(
      await server.injectRaw({
        method: 'POST',
        url: '/api/pair/init',
        payload: { pin: server.pins.pin, deviceName: name, platform: 'android' },
      }),
    ).data;

  it('queues a push for another paired device', async () => {
    const phone = await pairAnother();
    const res = await post('/api/send', {
      toDeviceId: phone.deviceId,
      refs: [{ root: 'docs', path: 'notes.txt' }],
      note: 'for the trip',
    });

    expect(res.statusCode).toBe(202);
    const { data } = body(res);
    expect(data).toMatchObject({ toDeviceId: phone.deviceId, note: 'for the trip' });
    // Nothing is connected, so it waits rather than being lost.
    expect(data.deliveredNow).toBe(false);
  });

  it('holds it until the device asks, then lets it acknowledge', async () => {
    const phone = await pairAnother();
    await post('/api/send', {
      toDeviceId: phone.deviceId,
      refs: [{ root: 'docs', path: 'notes.txt' }],
    });

    const asPhone = (options) =>
      server.injectRaw({ ...options, headers: { authorization: `Bearer ${phone.token}` } });

    const pending = body(await asPhone({ url: '/api/sends' })).data;
    expect(pending).toHaveLength(1);
    expect(pending[0].fromDeviceName).toBe('Test-Device');

    const ack = await asPhone({ method: 'POST', url: `/api/sends/${pending[0].id}/ack` });
    expect(ack.statusCode).toBe(200);
    expect(body(await asPhone({ url: '/api/sends' })).data).toHaveLength(0);
  });

  it('does not let one device clear another device\'s queue', async () => {
    const phone = await pairAnother();
    const sent = body(
      await post('/api/send', {
        toDeviceId: phone.deviceId,
        refs: [{ root: 'docs', path: 'notes.txt' }],
      }),
    ).data;

    // The sender is not the recipient, so it cannot acknowledge.
    const res = await post(`/api/sends/${sent.id}/ack`, {});
    expect(res.statusCode).toBe(404);
    // Still waiting for the phone.
    expect(server.sendsRepo.pendingFor(phone.deviceId)).toHaveLength(1);
  });

  it('refuses an unknown or revoked device', async () => {
    const unknown = await post('/api/send', {
      toDeviceId: 'nobody',
      refs: [{ root: 'docs', path: 'notes.txt' }],
    });
    expect(unknown.statusCode).toBe(404);

    const phone = await pairAnother('Doomed');
    await server.app.inject({ method: 'DELETE', url: `/api/devices/${phone.deviceId}` });
    const revoked = await post('/api/send', {
      toDeviceId: phone.deviceId,
      refs: [{ root: 'docs', path: 'notes.txt' }],
    });
    expect(revoked.statusCode).toBe(404);
  });

  it('proves every ref before promising to deliver it', async () => {
    const phone = await pairAnother();
    const res = await post('/api/send', {
      toDeviceId: phone.deviceId,
      refs: [{ root: 'docs', path: '../../etc/passwd' }],
    });
    expect(res.statusCode).toBe(400);
    expect(server.sendsRepo.pendingFor(phone.deviceId)).toHaveLength(0);
  });
});

/* ================================================================== *
 * Favorites and recents (§4)
 * ================================================================== */

describe('favorites', () => {
  it('adds, lists and removes', async () => {
    const created = await post('/api/favorites', { root: 'docs', path: 'Sub' });
    expect(created.statusCode).toBe(201);
    expect(body(created).data).toMatchObject({ root: 'docs', path: 'Sub', label: 'Sub' });

    const list = body(await get('/api/favorites')).data;
    expect(list).toHaveLength(1);

    const removed = await server.app.inject({
      method: 'DELETE',
      url: `/api/favorites/${list[0].id}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(body(await get('/api/favorites')).data).toHaveLength(0);
  });

  it('takes a custom label, and defaults to the root label at the top', async () => {
    await post('/api/favorites', { root: 'docs', path: 'Sub', label: 'Work in progress' });
    await post('/api/favorites', { root: 'media', path: '' });
    const list = body(await get('/api/favorites')).data;
    expect(list.map((f) => f.label).sort()).toEqual(['Media', 'Work in progress']);
  });

  it('refuses a duplicate rather than silently making two', async () => {
    await post('/api/favorites', { root: 'docs', path: 'Sub' });
    const again = await post('/api/favorites', { root: 'docs', path: 'Sub' });
    expect(again.statusCode).toBe(409);
    expect(body(again).error.code).toBe(ErrorCode.ALREADY_FAVORITE);
  });

  it('refuses a path that does not exist', async () => {
    const res = await post('/api/favorites', { root: 'docs', path: 'nowhere' });
    expect(res.statusCode).toBe(404);
  });

  it('blocks traversal', async () => {
    const res = await post('/api/favorites', { root: 'docs', path: '../../etc' });
    expect(res.statusCode).toBe(400);
  });
});

describe('recents', () => {
  it('records a file when it is read', async () => {
    await get('/api/file?root=docs&path=notes.txt');
    // Recording is fire-and-forget, so give it a tick.
    await new Promise((resolve) => setTimeout(resolve, 50));

    const recents = body(await get('/api/recent')).data;
    expect(recents.some((entry) => entry.path === 'notes.txt')).toBe(true);
  });

  it('bumps rather than duplicating on a second read', async () => {
    await get('/api/file?root=docs&path=notes.txt');
    await new Promise((resolve) => setTimeout(resolve, 40));
    await get('/api/file?root=docs&path=notes.txt');
    await new Promise((resolve) => setTimeout(resolve, 40));

    const recents = body(await get('/api/recent')).data;
    expect(recents.filter((entry) => entry.path === 'notes.txt')).toHaveLength(1);
  });

  it('drops entries whose file has gone', async () => {
    // A recents list full of files that no longer exist is worse than an empty one.
    server.recentsRepo.touch({
      root: 'docs',
      path: 'vanished.txt',
      name: 'vanished.txt',
      isDir: false,
      at: Date.now(),
    });
    const recents = body(await get('/api/recent')).data;
    expect(recents.some((entry) => entry.path === 'vanished.txt')).toBe(false);
  });

  it('honours the limit', async () => {
    const res = await get('/api/recent?limit=1');
    expect(res.statusCode).toBe(200);
    expect(body(res).data.length).toBeLessThanOrEqual(1);
  });
});
