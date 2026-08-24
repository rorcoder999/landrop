import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  FavoriteBodySchema,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
  RecentQuerySchema,
} from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { parse } from '../lib/validate.js';

/** Favorites and recents (§4). The sidebar's other two lists. */
export default async function libraryRoutes(app) {
  app.get(
    '/api/favorites',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => ({ ok: true, data: app.landrop.favorites.list() }),
  );

  app.post(
    '/api/favorites',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parse(FavoriteBodySchema, request.body);
      const root = getRoot(app.landrop.config, body.root);
      const safe = await resolveSafe(root, body.path, { mustExist: true });

      const existing = app.landrop.favorites.findByPath(root.id, safe.rel);
      if (existing) {
        throw new LandropError(ErrorCode.ALREADY_FAVORITE, 'that is already a favorite');
      }

      const favorite = {
        id: randomUUID(),
        root: root.id,
        path: safe.rel,
        label:
          body.label ?? (safe.rel === '' ? root.label : path.basename(safe.real)),
        createdAt: Date.now(),
      };
      app.landrop.favorites.insert(favorite);

      reply.code(201);
      return { ok: true, data: favorite };
    },
  );

  app.delete(
    '/api/favorites/:id',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const favorite = app.landrop.favorites.get(request.params.id);
      if (!favorite) {
        throw new LandropError(ErrorCode.NOT_FOUND, 'no such favorite');
      }
      app.landrop.favorites.remove(favorite.id);
      return { ok: true, data: { id: favorite.id, removed: true } };
    },
  );

  app.get(
    '/api/recent',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const query = parse(RecentQuerySchema, request.query);
      const recents = app.landrop.recents.list(query.limit);

      // A recents list full of files that no longer exist is worse than an
      // empty one, so entries that have gone are dropped as they are read.
      const alive = [];
      for (const entry of recents) {
        try {
          const root = getRoot(app.landrop.config, entry.root);
          await resolveSafe(root, entry.path, { mustExist: true, resolveFinal: false });
          alive.push(entry);
        } catch {
          app.landrop.recents.remove(entry.root, entry.path);
        }
      }
      return { ok: true, data: alive };
    },
  );
}

/**
 * Record that something was opened. Called from the read routes rather than
 * exposed as an endpoint — a client should not have to remember to report.
 */
export async function recordRecent(app, { root, rel, real, deviceId }) {
  try {
    const stats = await fsp.lstat(real);
    app.landrop.recents.touch({
      root: root.id,
      path: rel,
      name: rel === '' ? root.label : path.basename(real),
      isDir: stats.isDirectory(),
      at: Date.now(),
      deviceId: deviceId ?? null,
    });
    // Bounded, so the table cannot grow forever.
    app.landrop.recents.trimTo(500);
  } catch {
    // Recording history must never fail the read it is recording.
  }
}
