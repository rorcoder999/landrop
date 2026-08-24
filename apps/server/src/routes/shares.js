import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import {
  ErrorCode,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
  SHARE_TOKEN_BYTES,
  ShareCreateBodySchema,
} from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { parse } from '../lib/validate.js';

/** Work factor for bcrypt. 10 is ~50ms, which is the right shape for a gate. */
const BCRYPT_ROUNDS = 10;

const newToken = () => randomBytes(SHARE_TOKEN_BYTES).toString('base64url');

export function toPublicShare(share, name, isDir) {
  return {
    token: share.token,
    root: share.root,
    path: share.path,
    name,
    isDir,
    hasPassword: share.passwordHash !== null,
    allowDownload: share.allowDownload,
    expiresAt: share.expiresAt,
    createdAt: share.createdAt,
    createdBy: share.createdBy,
    hits: share.hits,
    lastHitAt: share.lastHitAt,
    url: `/s/${share.token}`,
  };
}

export default async function shareRoutes(app) {
  /** Creating a link is the only place the token is worth returning in full. */
  app.post(
    '/api/share',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const config = app.landrop.config;
      if (!config.allowSharing) {
        throw new LandropError(
          ErrorCode.SHARING_DISABLED,
          'Sharing is off. Set "allowSharing": true in landrop.config.json to turn it on.',
        );
      }

      const body = parse(ShareCreateBodySchema, request.body);
      const root = getRoot(config, body.root);
      const safe = await resolveSafe(root, body.path, { mustExist: true });
      const stats = await fsp.stat(safe.real);

      const share = {
        token: newToken(),
        root: root.id,
        path: safe.rel,
        // §3.8: optionally password-gated with bcrypt.
        passwordHash: body.password ? await bcrypt.hash(body.password, BCRYPT_ROUNDS) : null,
        allowDownload: body.allowDownload,
        expiresAt:
          body.expiresInHours === null ? null : Date.now() + body.expiresInHours * 3600_000,
        createdAt: Date.now(),
        createdBy: request.device?.deviceId ?? null,
        hits: 0,
        lastHitAt: null,
      };
      app.landrop.shares.insert(share);

      app.landrop.audit.append({
        action: 'share.create',
        paths: [{ root: root.id, path: safe.rel }],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: {
          token: share.token,
          hasPassword: share.passwordHash !== null,
          expiresAt: share.expiresAt,
        },
      });

      reply.code(201);
      return {
        ok: true,
        data: toPublicShare(
          share,
          safe.rel === '' ? root.label : path.basename(safe.real),
          stats.isDirectory(),
        ),
      };
    },
  );

  app.get(
    '/api/shares',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => {
      // Expired links are swept on read, so the list is never a museum of dead
      // tokens the user still thinks are live.
      app.landrop.shares.pruneExpired(Date.now());

      const shares = [];
      for (const share of app.landrop.shares.list()) {
        let name = share.path === '' ? share.root : path.basename(share.path);
        let isDir = false;
        try {
          const root = getRoot(app.landrop.config, share.root);
          const safe = await resolveSafe(root, share.path, { mustExist: true });
          isDir = (await fsp.stat(safe.real)).isDirectory();
          if (share.path === '') name = root.label;
        } catch {
          // The file was moved or deleted after the link was made. The link is
          // still listed so it can be revoked; it simply will not resolve.
        }
        shares.push(toPublicShare(share, name, isDir));
      }
      return { ok: true, data: shares };
    },
  );

  app.delete(
    '/api/shares/:token',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const share = app.landrop.shares.get(request.params.token);
      if (!share) {
        throw new LandropError(ErrorCode.SHARE_NOT_FOUND, 'no such link');
      }
      app.landrop.shares.remove(share.token);
      app.landrop.audit.append({
        action: 'share.revoke',
        paths: [{ root: share.root, path: share.path }],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: { token: share.token },
      });
      return { ok: true, data: { token: share.token, revoked: true } };
    },
  );
}
