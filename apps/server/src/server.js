/**
 * Assembles the Fastify instance. Kept separate from index.js so tests can
 * build a server against a temporary config without binding a port.
 */

import path from 'node:path';
import { existsSync } from 'node:fs';
import Fastify from 'fastify';
import compress from '@fastify/compress';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { ErrorCode, PUBLIC_PATH_PREFIXES, WS_PATH } from '@landrop/shared';
import { LandropError } from './lib/errors.js';
import { tokenFromRequest } from './lib/auth.js';
import activityRoutes from './routes/activity.js';
import clipboardRoutes from './routes/clipboard.js';
import deviceRoutes from './routes/devices.js';
import libraryRoutes from './routes/library.js';
import pairRoutes from './routes/pair.js';
import publicRoutes from './routes/public.js';
import sendRoutes from './routes/send.js';
import shareRoutes from './routes/shares.js';
import syncRoutes from './routes/sync.js';
import wsRoutes from './routes/ws.js';
import fileRoutes from './routes/file.js';
import healthRoutes from './routes/health.js';
import downloadRoutes from './routes/download.js';
import listRoutes from './routes/list.js';
import opsRoutes from './routes/ops.js';
import uploadRoutes from './routes/upload.js';
import rootsRoutes from './routes/roots.js';
import searchRoutes from './routes/search.js';
import statRoutes from './routes/stat.js';
import textRoutes from './routes/text.js';
import thumbRoutes from './routes/thumb.js';
import trashRoutes from './routes/trash.js';

/**
 * @param {object} args
 * @param {import('./lib/config.js').ConfigStore} args.configStore
 * @param {import('./lib/thumbs.js').ThumbCache} args.thumbs
 * @param {import('./jobs/engine.js').JobEngine} args.jobs
 * @param {ReturnType<import('./db/repos.js').createTrashRepo>} args.trash
 * @param {ReturnType<import('./db/repos.js').createAuditRepo>} args.audit
 * @param {boolean | object} [args.logger]
 */
export async function buildServer({
  configStore,
  thumbs,
  jobs,
  trash,
  audit,
  uploads,
  devices,
  tokens,
  pins,
  realtime,
  screen = null,
  clipboard,
  sends,
  shares,
  favorites,
  recents,
  sync,
  webRoot,
  logger = false,
}) {
  const app = Fastify({
    logger,
    // HEAD is declared explicitly on /api/file, where it needs to report the
    // Content-Length a GET would send rather than Fastify's rewritten 0.
    exposeHeadRoutes: false,
    disableRequestLogging: !logger,
  });

  app.decorate('landrop', {
    configStore,
    thumbs,
    jobs,
    trash,
    audit,
    uploads,
    devices,
    tokens,
    pins,
    realtime,
    screen,
    clipboard,
    sends,
    shares,
    favorites,
    recents,
    sync,
    /** Always read through, so a hot config reload takes effect immediately. */
    get config() {
      return configStore.current;
    },
  });

  await app.register(websocket, {
    options: { maxPayload: 64 * 1024 },
  });

  await app.register(rateLimit, {
    // Off by default; every route states its own budget, because a listing and
    // a video scrub have nothing in common.
    global: false,
    // §3.6 counts ops and listings per *device*. Falling back to IP covers
    // pairing, which by definition has no device yet.
    keyGenerator: (request) => request.device?.deviceId ?? request.ip,
    errorResponseBuilder: (_request, context) => ({
      ok: false,
      error: {
        code: ErrorCode.RATE_LIMITED,
        message: `Too many requests. Try again in ${context.after}.`,
      },
    }),
  });

  // §12: listings are gzip-compressed. The streaming and binary routes opt out
  // individually via `config.compress = false`.
  await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ['br', 'gzip', 'deflate'],
  });

  /**
   * §3.5: everything except /api/pair/*, /healthz and /s/* needs a device token.
   *
   * One hook rather than a per-route decorator, so a route added later is
   * protected by default. Forgetting to opt in is a bug that leaks files;
   * forgetting to opt out is a 401 someone notices immediately.
   */
  app.addHook('onRequest', async (request, reply) => {
    const url = request.url.split('?')[0] ?? '';

    // The WebSocket authenticates inside its own handler: closing the socket
    // with a status code tells the client far more than a failed handshake.
    if (url === WS_PATH) return;
    if (PUBLIC_PATH_PREFIXES.some((prefix) => url.startsWith(prefix))) return;
    // The web client itself is not behind the token; it is what asks for one.
    if (!url.startsWith('/api')) return;

    let device;
    try {
      device = await tokens.verify(tokenFromRequest(request));
    } catch (err) {
      const error = err instanceof LandropError ? err : null;
      return reply.code(401).send({
        ok: false,
        error: {
          code: ErrorCode.UNAUTHORIZED,
          message: error?.message ?? 'this request needs a device token',
        },
      });
    }

    request.device = device;
    // Cheap enough per request, and it is what makes "last seen" honest.
    devices.touch(device.deviceId, Date.now());
  });

  app.setErrorHandler((err, request, reply) => {
    // A handler may already have set file headers before throwing. An error is
    // always a JSON envelope, so the content headers are reset first.
    reply.header('content-type', 'application/json; charset=utf-8');
    reply.removeHeader('content-disposition');
    reply.removeHeader('content-length');

    if (err instanceof LandropError) {
      return reply.code(err.status).send(err.toResponse());
    }
    if (err?.validation) {
      return reply.code(400).send({
        ok: false,
        error: { code: ErrorCode.BAD_REQUEST, message: err.message },
      });
    }
    // Anything unrecognised is a bug. Log the detail, return none of it — an
    // error message is a fine place to accidentally leak a host path.
    request.log.error({ err }, 'unhandled error');
    return reply.code(500).send({
      ok: false,
      error: { code: ErrorCode.INTERNAL, message: 'Something went wrong on the server.' },
    });
  });

  // Registered before the not-found handler, because that handler falls back to
  // index.html and therefore needs `reply.sendFile` to already exist.
  const serveWeb = Boolean(webRoot) && existsSync(path.join(webRoot, 'index.html'));
  if (serveWeb) {
    await app.register(fastifyStatic, { root: webRoot, prefix: '/', index: 'index.html' });
  }

  // Fastify permits exactly one of these per prefix, so it has to cover both
  // cases: a single-page app owns its own routing, and any non-API path that is
  // not a real file must return index.html rather than a 404.
  app.setNotFoundHandler((request, reply) => {
    if (serveWeb && request.method === 'GET' && !request.url.startsWith('/api')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({
      ok: false,
      error: {
        code: ErrorCode.NOT_FOUND,
        message: `No route for ${request.method} ${request.url}`,
      },
    });
  });

  await app.register(healthRoutes);
  await app.register(pairRoutes);
  await app.register(deviceRoutes);
  await app.register(wsRoutes);
  await app.register(rootsRoutes);
  await app.register(listRoutes);
  await app.register(statRoutes);
  await app.register(textRoutes);
  await app.register(fileRoutes);
  await app.register(thumbRoutes);
  await app.register(searchRoutes);
  await app.register(opsRoutes);
  await app.register(trashRoutes);
  await app.register(uploadRoutes);
  await app.register(downloadRoutes);
  await app.register(clipboardRoutes);
  await app.register(sendRoutes);
  await app.register(shareRoutes);
  await app.register(libraryRoutes);
  await app.register(syncRoutes);
  await app.register(activityRoutes);
  // Unauthenticated by design (§3.8), and the only such route that reads files.
  await app.register(publicRoutes);

  return app;
}
