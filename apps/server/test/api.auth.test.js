import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode, PIN_GRACE_MS, PIN_ROTATE_MS } from '@landrop/shared';
import { PinManager } from '../src/lib/auth.js';
import { body, startTestServer } from './helpers/server.js';

let server;

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

const pair = (payload) =>
  server.injectRaw({ method: 'POST', url: '/api/pair/init', payload });

/* ================================================================== *
 * The PIN
 * ================================================================== */

describe('PinManager', () => {
  it('produces a six-digit PIN', () => {
    const pins = new PinManager();
    expect(pins.pin).toMatch(/^\d{6}$/);
    expect(pins.verify(pins.pin)).toBe(true);
    expect(pins.verify('000000')).toBe(pins.pin === '000000');
  });

  it('accepts the previous PIN briefly after rotating', () => {
    // Rotating out from under someone carefully typing what they read is a bug,
    // not security.
    let now = 1_000_000;
    const pins = new PinManager({ now: () => now });
    const first = pins.pin;

    pins.rotate();
    expect(pins.pin).not.toBe(first);
    expect(pins.verify(first)).toBe(true);

    now += PIN_GRACE_MS + 1;
    expect(pins.verify(first)).toBe(false);
    expect(pins.verify(pins.pin)).toBe(true);
  });

  it('reports how long the current PIN has left', () => {
    let now = 0;
    const pins = new PinManager({ now: () => now });
    expect(pins.expiresInMs).toBe(PIN_ROTATE_MS);
    now += PIN_ROTATE_MS / 2;
    expect(pins.expiresInMs).toBe(PIN_ROTATE_MS / 2);
  });
});

/* ================================================================== *
 * Pairing
 * ================================================================== */

describe('POST /api/pair/init', () => {
  it('issues a token for the right PIN', async () => {
    const res = await pair({ pin: server.pins.pin, deviceName: 'Phone', platform: 'ios' });
    expect(res.statusCode).toBe(201);

    const data = body(res).data;
    expect(data.deviceId).toBeTruthy();
    expect(data.token.split('.')).toHaveLength(3); // a JWS, not an opaque blob
    expect(data.serverName).toBe('Test-Laptop');
    expect(data.expiresAt).toBeGreaterThan(Date.now());
  });

  it('refuses a wrong PIN without saying why', async () => {
    const wrong = server.pins.pin === '000000' ? '111111' : '000000';
    const res = await pair({ pin: wrong, deviceName: 'Attacker', platform: 'web' });
    expect(res.statusCode).toBe(401);
    expect(body(res).error.code).toBe(ErrorCode.PAIRING_REJECTED);
    // No device was created.
    expect(server.devicesRepo.list().some((d) => d.name === 'Attacker')).toBe(false);
  });

  it('records both the accepted and the refused attempt', async () => {
    // §3.7: the audit log is how you find out someone was guessing.
    await pair({ pin: '000000', deviceName: 'Guess', platform: 'web' }).catch(() => {});
    const entries = server.auditRepo.recent(20).filter((e) => e.action === 'pair.init');
    expect(entries.some((e) => e.result === 'done')).toBe(true);
    expect(entries.some((e) => e.result === 'denied')).toBe(true);
  });

  it('validates the PIN shape before checking it', async () => {
    for (const pin of ['12345', '1234567', 'abcdef', '']) {
      const res = await pair({ pin, deviceName: 'Phone', platform: 'web' });
      expect(res.statusCode, pin).toBe(400);
      expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
    }
  });

  it('requires a device name', async () => {
    const res = await pair({ pin: server.pins.pin, deviceName: '  ', platform: 'web' });
    expect(res.statusCode).toBe(400);
  });
});

/* ================================================================== *
 * The token gate (§3.5)
 * ================================================================== */

describe('authentication', () => {
  it('refuses every API route without a token', async () => {
    const routes = [
      '/api/roots',
      '/api/list?root=docs',
      '/api/stat?root=docs&path=notes.txt',
      '/api/file?root=docs&path=notes.txt',
      '/api/thumb?root=docs&path=notes.txt',
      '/api/search?root=docs&q=x',
      '/api/ops',
      '/api/trash',
      '/api/me',
      '/api/devices',
    ];
    for (const url of routes) {
      const res = await server.injectRaw({ url });
      expect(res.statusCode, url).toBe(401);
      expect(body(res).error.code, url).toBe(ErrorCode.UNAUTHORIZED);
    }
  });

  it('refuses mutating routes without a token', async () => {
    const res = await server.injectRaw({
      method: 'POST',
      url: '/api/ops/mkdir',
      payload: { dest: { root: 'docs', path: '' }, name: 'nope' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('leaves /healthz open, because it is how a client checks reachability', async () => {
    const res = await server.injectRaw({ url: '/healthz' });
    expect(res.statusCode).toBe(200);
  });

  it('rejects a malformed or forged token', async () => {
    for (const token of ['nonsense', 'a.b.c', `${server.paired.token}tampered`]) {
      const res = await server.injectRaw({
        url: '/api/roots',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode, token).toBe(401);
    }
  });

  it('ignores a non-bearer Authorization header', async () => {
    const res = await server.injectRaw({
      url: '/api/roots',
      headers: { authorization: `Basic ${server.paired.token}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('accepts a valid token', async () => {
    const res = await server.injectRaw({
      url: '/api/roots',
      headers: { authorization: `Bearer ${server.paired.token}` },
    });
    expect(res.statusCode).toBe(200);
  });
});

/* ================================================================== *
 * Devices and revocation
 * ================================================================== */

describe('devices', () => {
  it('reports the caller as the current device', async () => {
    const res = await server.app.inject({ url: '/api/devices' });
    const devices = body(res).data;
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      name: 'Test-Device',
      platform: 'web',
      revoked: false,
      current: true,
    });
  });

  it('describes itself and the server through /api/me', async () => {
    const { data } = body(await server.app.inject({ url: '/api/me' }));
    expect(data.device.name).toBe('Test-Device');
    expect(data.capabilities).toMatchObject({
      deviceName: 'Test-Laptop',
      sharing: true,
    });
    expect(data.capabilities.roots.map((r) => r.id)).toEqual(['docs', 'media']);
    expect(data.capabilities.maxUploadBytes).toBeGreaterThan(0);
  });

  it('revokes a device and its token stops working immediately', async () => {
    // §1: a server-side revocation table, so this does not wait 90 days.
    const second = body(
      await pair({ pin: server.pins.pin, deviceName: 'Old Phone', platform: 'android' }),
    ).data;

    const asSecond = (url) =>
      server.injectRaw({ url, headers: { authorization: `Bearer ${second.token}` } });

    expect((await asSecond('/api/roots')).statusCode).toBe(200);

    const revoked = await server.app.inject({
      method: 'DELETE',
      url: `/api/devices/${second.deviceId}`,
    });
    expect(revoked.statusCode).toBe(200);

    const after = await asSecond('/api/roots');
    expect(after.statusCode).toBe(401);
    expect(body(after).error.message).toMatch(/revoked/);
  });

  it('keeps a revoked device listed rather than deleting it', async () => {
    const second = body(
      await pair({ pin: server.pins.pin, deviceName: 'Gone', platform: 'other' }),
    ).data;
    await server.app.inject({ method: 'DELETE', url: `/api/devices/${second.deviceId}` });

    const devices = body(await server.app.inject({ url: '/api/devices' })).data;
    const gone = devices.find((device) => device.id === second.deviceId);
    // The audit log still refers to it, so the row is a tombstone.
    expect(gone).toBeTruthy();
    expect(gone.revoked).toBe(true);
  });

  it('404s an unknown device', async () => {
    const res = await server.app.inject({ method: 'DELETE', url: '/api/devices/nope' });
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.DEVICE_NOT_FOUND);
  });

  it('updates last seen as the device is used', async () => {
    const before = server.devicesRepo.get(server.paired.deviceId).lastSeen;
    await new Promise((resolve) => setTimeout(resolve, 12));
    await server.app.inject({ url: '/api/roots' });
    expect(server.devicesRepo.get(server.paired.deviceId).lastSeen).toBeGreaterThan(before);
  });

  it('survives a restart, because the signing key is persisted', async () => {
    // Losing the key would sign every paired device out on every restart.
    const { TokenService } = await import('../src/lib/auth.js');
    const { createDevicesRepo, createSettingsRepo } = await import('../src/db/repos.js');

    const fresh = new TokenService({
      settings: createSettingsRepo(server.db),
      devices: createDevicesRepo(server.db),
    });
    const claims = await fresh.verify(server.paired.token);
    expect(claims.deviceId).toBe(server.paired.deviceId);
  });
});
