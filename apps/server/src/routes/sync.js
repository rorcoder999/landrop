import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
  SyncPairBodySchema,
  SyncPairPatchSchema,
} from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { planPair, resolvePair } from '../sync/engine.js';

/**
 * Sync pairs (§10).
 *
 * The important route here is `/plan`: §10 says always offer a dry-run and
 * show the full plan before executing, so the plan is a first-class response
 * and running is a separate, deliberate call.
 */
export default async function syncRoutes(app) {
  const requirePair = (id) => {
    const pair = app.landrop.sync.getPair(id);
    if (!pair) throw new LandropError(ErrorCode.SYNC_PAIR_NOT_FOUND, `no sync pair "${id}"`);
    return pair;
  };

  app.get(
    '/api/sync',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => ({ ok: true, data: app.landrop.sync.listPairs() }),
  );

  app.post(
    '/api/sync',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parse(SyncPairBodySchema, request.body);

      const pair = {
        id: randomUUID(),
        ...body,
        remoteDeviceId: null,
        createdAt: Date.now(),
      };

      // Prove both sides resolve, are writable where the mode needs them, and
      // do not overlap — before a pair exists that cannot possibly run.
      await resolvePair(app.landrop.config, pair);

      app.landrop.sync.insertPair(pair);
      app.landrop.audit.append({
        action: 'sync.create',
        paths: [
          { root: pair.localRoot, path: pair.localPath },
          { root: pair.remoteRoot, path: pair.remotePath },
        ],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: { id: pair.id, mode: pair.mode },
      });

      reply.code(201);
      return { ok: true, data: app.landrop.sync.getPair(pair.id) };
    },
  );

  app.patch(
    '/api/sync/:id',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      requirePair(request.params.id);
      const patch = parse(SyncPairPatchSchema, request.body);
      return { ok: true, data: app.landrop.sync.updatePair(request.params.id, patch) };
    },
  );

  app.delete(
    '/api/sync/:id',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const pair = requirePair(request.params.id);
      app.landrop.sync.removePair(pair.id);
      app.landrop.audit.append({
        action: 'sync.remove',
        paths: [],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: { id: pair.id },
      });
      return { ok: true, data: { id: pair.id, removed: true } };
    },
  );

  /** §10's dry-run: the full plan, and nothing touched. */
  app.post(
    '/api/sync/:id/plan',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const pair = requirePair(request.params.id);
      const { entries, summary } = await planPair({
        config: app.landrop.config,
        pair,
        syncRepo: app.landrop.sync,
        deviceName: app.landrop.config.deviceName,
      });

      return {
        ok: true,
        data: {
          pairId: pair.id,
          dryRun: true,
          summary,
          // The whole plan, in order, including what will be left alone — a
          // person approving a sync needs to see the no-ops too.
          entries,
        },
      };
    },
  );

  app.post(
    '/api/sync/:id/run',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const pair = requirePair(request.params.id);
      if (!pair.enabled) {
        throw new LandropError(ErrorCode.BAD_REQUEST, `"${pair.name}" is paused`);
      }

      app.landrop.audit.append({
        action: 'sync.run',
        paths: [
          { root: pair.localRoot, path: pair.localPath },
          { root: pair.remoteRoot, path: pair.remotePath },
        ],
        result: 'accepted',
        deviceId: request.device?.deviceId ?? null,
        detail: { id: pair.id },
      });

      const job = app.landrop.jobs.submit({
        kind: 'sync',
        request: { pairId: pair.id, name: pair.name },
      });
      reply.code(202);
      return { ok: true, data: job };
    },
  );
}
