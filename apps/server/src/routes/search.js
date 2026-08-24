import { ErrorCode, RATE_LIMIT_LISTING, SearchQuerySchema } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { searchTree } from '../lib/search.js';
import { parse } from '../lib/validate.js';

/** Wait for the socket to drain, but give up the moment the client goes away. */
function drain(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      res.off('error', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
    res.once('error', done);
  });
}

/**
 * Streamed NDJSON, one event per line.
 *
 * The reply is hijacked and written straight to the socket. Fastify would
 * otherwise buffer the payload, and gzip would hold lines back until its window
 * filled — either of which defeats the point of streaming results as they are
 * found. It also gives exact control over cancellation.
 */
export default async function searchRoutes(app) {
  app.get(
    '/api/search',
    {
      config: {
        rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' },
        // gzip would hold lines back until its window filled, which is exactly
        // what streaming results as they are found must not do.
        compress: false,
      },
    },
    async (request, reply) => {
      // Validate and resolve *before* hijacking, so failures still get the
      // normal JSON error envelope and status code.
      const query = parse(SearchQuerySchema, request.query);
      const config = app.landrop.config;
      const root = getRoot(config, query.root);
      const safe = await resolveSafe(root, query.path, { mustExist: true });

      reply.hijack();
      const res = reply.raw;

      // Cancel the walk when the client goes away — but only then. `close` also
      // fires on an ordinary completed response, so the disconnect signal is
      // "closed *without* having finished writing".
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });

      const write = async (event) => {
        if (!res.writable) return false;
        if (!res.write(`${JSON.stringify(event)}\n`)) await drain(res);
        return res.writable;
      };

      try {
        for await (const event of searchTree({
          root,
          safe,
          config,
          canThumb: (kind) => app.landrop.thumbs.canThumb(kind),
          query,
          signal: controller.signal,
        })) {
          if (!(await write(event))) break;
        }
      } catch (err) {
        request.log.error({ err }, 'search failed');
        // Headers are long gone, so the only way to report this is in-band.
        await write({
          type: 'error',
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? 'search failed',
        });
      } finally {
        if (res.writable) res.end();
      }

      return reply;
    },
  );
}
