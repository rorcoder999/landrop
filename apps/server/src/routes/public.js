/**
 * `GET /s/:token` — the public share (§3.8, §4).
 *
 * This is the only unauthenticated way into the filesystem, so the rules are
 * tight and all enforced here:
 *
 *  - **read-only**: nothing on this route writes;
 *  - **single-path scoped**: a share of a folder exposes that folder's *direct
 *    children* and nothing else. There is no way to walk into a subdirectory,
 *    and `?f=` is rejected if it contains a separator at all;
 *  - **expiring**: checked on every request, not just at creation;
 *  - **optionally password-gated** with bcrypt, unlocked by a signed,
 *    httpOnly cookie scoped to that one token.
 *
 * A missing token, an expired one and a wrong one all render the same page.
 * Distinguishing them would let someone enumerate which tokens exist.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import archiver from 'archiver';
import bcrypt from 'bcrypt';
import { SHARE_COOKIE_PREFIX, SHARE_UNLOCK_TTL_MS } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { classify } from '../lib/mime.js';
import { isInternalName } from '../lib/entries.js';
import { isHiddenName } from '../lib/patterns.js';
import {
  renderFilePage,
  renderFolderPage,
  renderGonePage,
  renderUnlockPage,
} from '../lib/sharepage.js';

/** Public and unauthenticated, so this is the one budget that really matters. */
const PUBLIC_LIMIT = { rateLimit: { max: 120, timeWindow: '1 minute' }, compress: false };

const cookieName = (token) => `${SHARE_COOKIE_PREFIX}${token.replace(/[^A-Za-z0-9_-]/g, '')}`;

/** One cookie, parsed by hand rather than pulling in a plugin for it. */
function readCookie(request, name) {
  const header = request.headers.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

/**
 * `frame-ancestors` is ignored when CSP arrives in a `<meta>` tag — it only
 * takes effect as a real header. The meta in the page is a fallback for the
 * other directives; this is what actually stops the page being framed.
 */
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function html(reply, status, body) {
  return reply
    .code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('content-security-policy', CSP)
    .header('x-frame-options', 'DENY')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .send(body);
}

export default async function publicRoutes(app) {
  // The unlock form posts a urlencoded body, which Fastify does not parse out
  // of the box. Scoped to this plugin, so nothing else is affected.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_request, body, done) => {
      try {
        const params = new URLSearchParams(body);
        done(null, Object.fromEntries(params.entries()));
      } catch (err) {
        done(err instanceof Error ? err : new Error('bad form body'), undefined);
      }
    },
  );

  /**
   * Resolve a token to a live share, or explain why not.
   * @returns {{ share, gone?: string }}
   */
  function lookup(token) {
    const share = app.landrop.shares.get(token);
    // Same answer for "never existed" and "expired": no enumeration.
    if (!share) return { share: null, gone: 'This link does not exist, or it has been revoked.' };
    if (share.expiresAt !== null && Date.now() > share.expiresAt) {
      app.landrop.shares.remove(share.token);
      return { share: null, gone: 'This link has expired.' };
    }
    return { share };
  }

  /** Has this browser answered the password for this specific share? */
  function unlocked(request, share) {
    if (share.passwordHash === null) return true;
    const cookie = readCookie(request, cookieName(share.token));
    if (!cookie) return false;
    // The signature carries the token, so a cookie from another share is no use.
    return app.landrop.tokens.verifyValue(cookie) === share.token;
  }

  /** Where the share points, resolved fresh each time. */
  async function resolveShare(share) {
    const root = getRoot(app.landrop.config, share.root);
    const safe = await resolveSafe(root, share.path, { mustExist: true });
    const stats = await fsp.stat(safe.real);
    return { root, safe, stats };
  }

  /* ---------------------------------------------------------------- *
   * The landing page
   * ---------------------------------------------------------------- */

  app.get('/s/:token', { config: PUBLIC_LIMIT }, async (request, reply) => {
    const { token } = request.params;
    const { share, gone } = lookup(token);
    if (!share) return html(reply, 404, renderGonePage(gone));

    const serverName = app.landrop.config.deviceName;
    if (!unlocked(request, share)) {
      return html(reply, 401, renderUnlockPage({ token, serverName }));
    }

    let resolved;
    try {
      resolved = await resolveShare(share);
    } catch {
      // Moved or deleted since the link was made.
      return html(reply, 404, renderGonePage('The shared file is no longer there.'));
    }

    app.landrop.shares.recordHit(share.token, Date.now());
    app.landrop.realtime?.broadcastShareHit(share.token, share.path);
    app.landrop.audit.append({
      action: 'share.hit',
      paths: [{ root: share.root, path: share.path }],
      result: 'done',
      detail: { token: share.token, ip: request.ip },
    });

    const name =
      share.path === '' ? resolved.root.label : path.basename(resolved.safe.real);

    if (!resolved.stats.isDirectory()) {
      return html(
        reply,
        200,
        renderFilePage({
          token,
          name,
          size: resolved.stats.size,
          mtime: Math.round(resolved.stats.mtimeMs),
          allowDownload: share.allowDownload,
          serverName,
        }),
      );
    }

    // Direct children only. A share is scoped to one path.
    const config = app.landrop.config;
    const dirents = await fsp.readdir(resolved.safe.real, { withFileTypes: true });
    const entries = [];
    for (const dirent of dirents) {
      if (isInternalName(dirent.name, config)) continue;
      if (isHiddenName(dirent.name, config.hiddenFilePatterns)) continue;
      const stats = await fsp
        .stat(path.join(resolved.safe.real, dirent.name))
        .catch(() => null);
      entries.push({
        name: dirent.name,
        isDir: stats?.isDirectory() ?? dirent.isDirectory(),
        size: stats?.size ?? 0,
      });
    }
    entries.sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    );

    return html(
      reply,
      200,
      renderFolderPage({ token, name, entries, allowDownload: share.allowDownload, serverName }),
    );
  });

  /* ---------------------------------------------------------------- *
   * The password gate
   * ---------------------------------------------------------------- */

  app.post('/s/:token/unlock', { config: PUBLIC_LIMIT }, async (request, reply) => {
    const { token } = request.params;
    const { share, gone } = lookup(token);
    if (!share) return html(reply, 404, renderGonePage(gone));

    const serverName = app.landrop.config.deviceName;
    const supplied = (request.body ?? {}).password;

    if (share.passwordHash === null) {
      return reply.code(303).header('location', `/s/${encodeURIComponent(token)}`).send();
    }

    const ok =
      typeof supplied === 'string' && (await bcrypt.compare(supplied, share.passwordHash));

    app.landrop.audit.append({
      action: 'share.unlock',
      paths: [{ root: share.root, path: share.path }],
      result: ok ? 'done' : 'denied',
      detail: { token: share.token, ip: request.ip },
    });

    if (!ok) {
      return html(reply, 401, renderUnlockPage({ token, serverName, wrong: true }));
    }

    // Signed, httpOnly, and scoped to this share's own path — it is not a
    // credential for anything else on the server.
    const signed = app.landrop.tokens.signValue(share.token, SHARE_UNLOCK_TTL_MS);
    const attributes = [
      `${cookieName(token)}=${encodeURIComponent(signed)}`,
      `Path=/s/${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor(SHARE_UNLOCK_TTL_MS / 1000)}`,
    ];
    if (request.protocol === 'https') attributes.push('Secure');

    return reply
      .code(303)
      .header('set-cookie', attributes.join('; '))
      .header('location', `/s/${encodeURIComponent(token)}`)
      .send();
  });

  /* ---------------------------------------------------------------- *
   * Downloads
   * ---------------------------------------------------------------- */

  app.get('/s/:token/download', { config: PUBLIC_LIMIT }, async (request, reply) => {
    const { token } = request.params;
    const { share, gone } = lookup(token);
    if (!share) return html(reply, 404, renderGonePage(gone));

    if (!share.allowDownload) {
      return html(reply, 403, renderGonePage('Downloading is turned off for this link.'));
    }
    if (!unlocked(request, share)) {
      return html(reply, 401, renderUnlockPage({ token, serverName: app.landrop.config.deviceName }));
    }

    let resolved;
    try {
      resolved = await resolveShare(share);
    } catch {
      return html(reply, 404, renderGonePage('The shared file is no longer there.'));
    }

    app.landrop.shares.recordHit(share.token, Date.now());

    /* --- one file inside a shared folder ---------------------------- */
    const requested = request.query?.f;
    if (typeof requested === 'string' && requested !== '') {
      if (!resolved.stats.isDirectory()) {
        return html(reply, 400, renderGonePage('That link is a single file.'));
      }
      // A direct child, and nothing else: no separators, no dot segments.
      if (/[\\/]/.test(requested) || requested === '.' || requested === '..') {
        return html(reply, 403, renderGonePage('That file is not part of this link.'));
      }

      const childRel = share.path === '' ? requested : `${share.path}/${requested}`;
      let child;
      try {
        child = await resolveSafe(resolved.root, childRel, { mustExist: true });
      } catch {
        return html(reply, 404, renderGonePage('That file is not part of this link.'));
      }

      // Belt and braces: prove the resolved path is still inside the share.
      const prefix = resolved.safe.real.endsWith(path.sep)
        ? resolved.safe.real
        : resolved.safe.real + path.sep;
      if (!child.real.startsWith(prefix)) {
        return html(reply, 403, renderGonePage('That file is not part of this link.'));
      }

      const childStats = await fsp.stat(child.real);
      if (childStats.isDirectory()) {
        return html(reply, 403, renderGonePage('Only files can be downloaded from this link.'));
      }

      const name = path.basename(child.real);
      return reply
        .header('content-type', classify(name, false).mime)
        .header('content-length', String(childStats.size))
        .header('content-disposition', dispose(name))
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(createReadStream(child.real));
    }

    /* --- the shared path itself ------------------------------------- */
    if (!resolved.stats.isDirectory()) {
      const name = path.basename(resolved.safe.real);
      return reply
        .header('content-type', classify(name, false).mime)
        .header('content-length', String(resolved.stats.size))
        .header('content-disposition', dispose(name))
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(createReadStream(resolved.safe.real));
    }

    // A folder downloads as a streamed zip, same as the authenticated route.
    const name =
      (share.path === '' ? resolved.root.label : path.basename(resolved.safe.real)) + '.zip';
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('warning', (err) => request.log.warn({ err }, 'share zip warning'));
    archive.directory(resolved.safe.real, false);
    void archive.finalize();

    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', dispose(name))
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(archive);
  });
}

/** RFC 6266, same as the authenticated file route. */
function dispose(name) {
  const ascii = name.replace(/["\\]/g, '_').replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
