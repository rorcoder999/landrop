/**
 * Public share links (§3.8, §4).
 *
 * `/s/:token` is the only unauthenticated way into the filesystem, so these
 * lean hard on what it must refuse: traversal out of the shared path, a
 * password bypass, an expired link, and enumeration of which tokens exist.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, startTestServer } from './helpers/server.js';

let server;

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

const post = (url, payload) => server.app.inject({ method: 'POST', url, payload });

/** Unauthenticated, as a stranger with the link would be. */
const publicGet = (url, headers = {}) => server.injectRaw({ url, headers });
const publicPost = (url, payload, headers = {}) =>
  server.injectRaw({
    method: 'POST',
    url,
    payload,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  });

const createShare = async (payload) => body(await post('/api/share', payload)).data;

/** Pull the unlock cookie out of a Set-Cookie header. */
const cookieFrom = (response) => {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value.split(';')[0] : '';
};

/* ================================================================== *
 * Managing links
 * ================================================================== */

describe('share management', () => {
  it('creates a link and returns its token exactly once', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt' });
    expect(share.token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(share).toMatchObject({
      root: 'docs',
      path: 'notes.txt',
      name: 'notes.txt',
      isDir: false,
      hasPassword: false,
      allowDownload: true,
      hits: 0,
      url: `/s/${share.token}`,
    });
    expect(share.expiresAt).toBeGreaterThan(Date.now());
  });

  it('never exposes the password hash', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt', password: 'hunter2' });
    expect(share.hasPassword).toBe(true);
    expect(JSON.stringify(share)).not.toContain('$2b$');

    const listed = body(await server.app.inject({ url: '/api/shares' })).data;
    expect(JSON.stringify(listed)).not.toContain('$2b$');
    // ...but it really is bcrypt underneath.
    expect(server.sharesRepo.get(share.token).passwordHash).toMatch(/^\$2[aby]\$/);
  });

  it('lists and revokes', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt' });
    expect(body(await server.app.inject({ url: '/api/shares' })).data).toHaveLength(1);

    const revoked = await server.app.inject({
      method: 'DELETE',
      url: `/api/shares/${share.token}`,
    });
    expect(revoked.statusCode).toBe(200);
    expect(body(await server.app.inject({ url: '/api/shares' })).data).toHaveLength(0);

    // The link dies with it.
    expect((await publicGet(`/s/${share.token}`)).statusCode).toBe(404);
  });

  it('accepts a link that never expires, but only when asked', async () => {
    const share = await createShare({
      root: 'docs',
      path: 'notes.txt',
      expiresInHours: null,
    });
    expect(share.expiresAt).toBeNull();
  });

  it('requires a token to manage links at all', async () => {
    expect((await server.injectRaw({ url: '/api/shares' })).statusCode).toBe(401);
  });

  it('blocks traversal when creating', async () => {
    const res = await post('/api/share', { root: 'docs', path: '../../etc/passwd' });
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('refuses when sharing is off in the config', async () => {
    const off = await startTestServer();
    try {
      await fsp.writeFile(
        off.configPath,
        JSON.stringify({
          deviceName: 'Test-Laptop',
          roots: [{ id: 'docs', label: 'Documents', path: './Documents', writable: true }],
          allowSharing: false,
        }),
      );
      await off.store.reload();

      const res = await off.app.inject({
        method: 'POST',
        url: '/api/share',
        payload: { root: 'docs', path: 'notes.txt' },
      });
      expect(res.statusCode).toBe(403);
      expect(body(res).error.code).toBe(ErrorCode.SHARING_DISABLED);
    } finally {
      await off.close();
    }
  });
});

/* ================================================================== *
 * The public page
 * ================================================================== */

describe('GET /s/:token', () => {
  it('serves a landing page to a stranger with no token', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt' });
    const res = await publicGet(`/s/${share.token}`);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch('text/html');
    expect(res.body).toContain('notes.txt');
    expect(res.body).toContain('Download');
    // A public page should not be indexed.
    expect(res.body).toContain('noindex');
  });

  it('downloads the shared file', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt' });
    const res = await publicGet(`/s/${share.token}/download`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('hello landrop');
    expect(res.headers['content-disposition']).toMatch(/^attachment;/);
  });

  it('counts hits, so the owner can see the link is being used', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt' });
    await publicGet(`/s/${share.token}`);
    await publicGet(`/s/${share.token}`);

    const listed = body(await server.app.inject({ url: '/api/shares' })).data;
    expect(listed[0].hits).toBeGreaterThanOrEqual(2);
    expect(listed[0].lastHitAt).toBeGreaterThan(0);
  });

  it('gives the same answer for a wrong token and an expired one', async () => {
    // Distinguishing them would let someone enumerate which tokens exist.
    const unknown = await publicGet('/s/definitely-not-a-token');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.body).toContain('not available');

    const share = await createShare({ root: 'docs', path: 'notes.txt', expiresInHours: 1 });
    server.db.run(
      'UPDATE shares SET expires_at = ? WHERE token = ?',
      Date.now() - 1000,
      share.token,
    );

    const expired = await publicGet(`/s/${share.token}`);
    expect(expired.statusCode).toBe(404);
    expect(expired.body).toContain('not available');
  });

  it('honours allowDownload: false', async () => {
    const share = await createShare({
      root: 'docs',
      path: 'notes.txt',
      allowDownload: false,
    });

    const page = await publicGet(`/s/${share.token}`);
    expect(page.body).toContain('turned off');

    const download = await publicGet(`/s/${share.token}/download`);
    expect(download.statusCode).toBe(403);
  });

  it('escapes the filename, because it is shown to strangers', async () => {
    // Windows forbids < > " in filenames, so the test uses the characters it
    // does allow that still break out of HTML: & and '.
    const hostile = "a&b'c.txt";
    await fsp.writeFile(path.join(server.docs, hostile), 'x');
    const share = await createShare({ root: 'docs', path: hostile });

    const res = await publicGet(`/s/${share.token}`);
    expect(res.body).toContain('a&amp;b&#39;c.txt');
    expect(res.body).not.toContain(hostile);
  });

  it('cannot be framed, which needs a real header not a meta tag', async () => {
    const share = await createShare({ root: 'docs', path: 'notes.txt' });
    const res = await publicGet(`/s/${share.token}`);
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});

/* ================================================================== *
 * Shared folders — single-path scoped
 * ================================================================== */

describe('a shared folder', () => {
  it('lists its direct children only', async () => {
    const share = await createShare({ root: 'docs', path: 'Sub' });
    const res = await publicGet(`/s/${share.token}`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('deep.txt');
    expect(res.body).toContain('nested');
    // The child of a subdirectory is not on the page.
    expect(res.body).not.toContain('leaf.txt');
  });

  it('downloads one child by name', async () => {
    const share = await createShare({ root: 'docs', path: 'Sub' });
    const res = await publicGet(`/s/${share.token}/download?f=deep.txt`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('deep');
  });

  it('zips the whole folder', async () => {
    const share = await createShare({ root: 'docs', path: 'Sub' });
    const res = await publicGet(`/s/${share.token}/download`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    // PK zip magic.
    expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
  });

  it('refuses to walk out of the shared folder', async () => {
    const share = await createShare({ root: 'docs', path: 'Sub' });

    for (const f of [
      '../notes.txt',
      '..%2Fnotes.txt',
      'nested/leaf.txt',
      '../../etc/passwd',
      '/etc/passwd',
      '..',
    ]) {
      const res = await publicGet(`/s/${share.token}/download?f=${encodeURIComponent(f)}`);
      expect([403, 404], f).toContain(res.statusCode);
      expect(res.body, f).not.toBe('hello landrop');
      expect(res.body, f).not.toBe('leaf');
    }
  });

  it('refuses to download a subdirectory as a file', async () => {
    const share = await createShare({ root: 'docs', path: 'Sub' });
    const res = await publicGet(`/s/${share.token}/download?f=nested`);
    expect(res.statusCode).toBe(403);
  });

  it('hides internal and hidden entries from the public listing', async () => {
    const share = await createShare({ root: 'docs', path: '' });
    const res = await publicGet(`/s/${share.token}`);
    expect(res.body).not.toContain('.hidden.txt');
    expect(res.body).not.toContain('scratch.tmp');
    expect(res.body).not.toContain('.landrop-trash');
  });
});

/* ================================================================== *
 * The password gate
 * ================================================================== */

describe('a password-gated share', () => {
  const locked = () =>
    createShare({ root: 'docs', path: 'notes.txt', password: 'correct horse' });

  it('shows the gate rather than the file', async () => {
    const share = await locked();
    const res = await publicGet(`/s/${share.token}`);

    expect(res.statusCode).toBe(401);
    expect(res.body).toContain('needs a password');
    expect(res.body).not.toContain('Download');
  });

  it('refuses the download until it is unlocked', async () => {
    const share = await locked();
    const res = await publicGet(`/s/${share.token}/download`);
    expect(res.statusCode).toBe(401);
    expect(res.body).not.toBe('hello landrop');
  });

  it('rejects the wrong password without hinting', async () => {
    const share = await locked();
    const res = await publicPost(`/s/${share.token}/unlock`, 'password=wrong');
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain('not right');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('unlocks with the right password and then serves the file', async () => {
    const share = await locked();
    const unlock = await publicPost(
      `/s/${share.token}/unlock`,
      `password=${encodeURIComponent('correct horse')}`,
    );

    expect(unlock.statusCode).toBe(303);
    const cookie = cookieFrom(unlock);
    expect(cookie).toContain('landrop_s_');

    const setCookie = Array.isArray(unlock.headers['set-cookie'])
      ? unlock.headers['set-cookie'][0]
      : unlock.headers['set-cookie'];
    // The cookie is not readable by script and is scoped to this share alone.
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain(`Path=/s/${share.token}`);

    const page = await publicGet(`/s/${share.token}`, { cookie });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('notes.txt');

    const download = await publicGet(`/s/${share.token}/download`, { cookie });
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe('hello landrop');
  });

  it('will not accept a forged or borrowed cookie', async () => {
    const first = await locked();
    const second = await createShare({
      root: 'docs',
      path: 'alpha.txt',
      password: 'another one',
    });

    const unlock = await publicPost(
      `/s/${first.token}/unlock`,
      `password=${encodeURIComponent('correct horse')}`,
    );
    const cookie = cookieFrom(unlock);

    // A made-up value.
    expect(
      (await publicGet(`/s/${first.token}`, { cookie: `landrop_s_${first.token}=forged` }))
        .statusCode,
    ).toBe(401);

    // The real cookie from a *different* share, renamed onto this one. The
    // signature carries the token, so it does not transfer.
    const stolen = cookie.replace(first.token, second.token);
    expect((await publicGet(`/s/${second.token}`, { cookie: stolen })).statusCode).toBe(401);
  });

  it('records both the accepted and the refused attempt', async () => {
    const share = await locked();
    await publicPost(`/s/${share.token}/unlock`, 'password=wrong');
    await publicPost(
      `/s/${share.token}/unlock`,
      `password=${encodeURIComponent('correct horse')}`,
    );

    const entries = server.auditRepo.recent(20).filter((e) => e.action === 'share.unlock');
    expect(entries.some((e) => e.result === 'denied')).toBe(true);
    expect(entries.some((e) => e.result === 'done')).toBe(true);
  });
});
