import fsp from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { ErrorCode, FileQuerySchema, RATE_LIMIT_READ } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { LandropError } from '../lib/errors.js';
import { classify } from '../lib/mime.js';
import { parse } from '../lib/validate.js';
import { recordRecent } from './library.js';
import {
  contentRange,
  etagFor,
  ifRangeMatches,
  parseRangeHeader,
  unsatisfiedRange,
} from '../lib/range.js';

/**
 * RFC 6266 filename. The ASCII `filename=` is a fallback for old clients; the
 * `filename*=` form is what carries a name like `文件.txt` intact.
 */
function contentDisposition(name, asAttachment) {
  const ascii = name.replace(/["\\]/g, '_').replace(/[^\x20-\x7e]/g, '_');
  const kind = asAttachment ? 'attachment' : 'inline';
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export default async function fileRoutes(app) {
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/file',
    config: {
      rateLimit: { max: RATE_LIMIT_READ, timeWindow: '1 minute' },
      // Never compress this route. Media is already compressed, and re-encoding
      // a 206 would invalidate the Content-Length and Content-Range that the
      // client is relying on to seek.
      compress: false,
    },
    handler: async (request, reply) => {
      const query = parse(FileQuerySchema, request.query);
      const root = getRoot(app.landrop.config, query.root);
      const safe = await resolveSafe(root, query.path, { mustExist: true });

      const stats = await fsp.stat(safe.real);
      if (stats.isDirectory()) {
        throw new LandropError(
          ErrorCode.IS_DIRECTORY,
          `"${safe.rel}" is a folder. Use /api/download/zip to download it.`,
        );
      }

      // Opening a file is what makes it "recent" (§4). Fire-and-forget: the
      // history is a convenience and must never delay or fail the read.
      void recordRecent(app, {
        root,
        rel: safe.rel,
        real: safe.real,
        deviceId: request.device?.deviceId,
      });

      const size = stats.size;
      const name = path.basename(safe.real);
      const etag = etagFor(size, stats.mtimeMs);
      const { mime } = classify(name, false);

      reply
        .header('accept-ranges', 'bytes')
        .header('etag', etag)
        .header('last-modified', new Date(stats.mtimeMs).toUTCString())
        // Files are private to the device; revalidate rather than trusting age.
        .header('cache-control', 'private, no-cache')
        .header('content-type', mime)
        .header('content-disposition', contentDisposition(name, query.download))
        // Content-Type is trusted from our own table; stop browsers guessing.
        .header('x-content-type-options', 'nosniff');

      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }

      // A Range against a representation the client no longer holds must be
      // ignored, or it stitches bytes from two versions into one file.
      const rangeHeader = ifRangeMatches(request.headers['if-range'], etag, stats.mtimeMs)
        ? request.headers.range
        : undefined;
      const range = parseRangeHeader(rangeHeader, size);

      if (range.kind === 'unsatisfiable') {
        // The file headers are already set; this response is JSON, not the
        // file, so the content headers have to be reset or Fastify refuses to
        // serialise an object as application/octet-stream.
        reply
          .code(416)
          .header('content-range', unsatisfiedRange(size))
          .header('content-type', 'application/json; charset=utf-8')
          .removeHeader('content-disposition');
        return {
          ok: false,
          error: {
            code: ErrorCode.RANGE_NOT_SATISFIABLE,
            message: `range is outside the file, which is ${size} bytes`,
          },
        };
      }

      const isPartial = range.kind === 'range';
      const start = isPartial ? range.start : 0;
      const end = isPartial ? range.end : Math.max(0, size - 1);
      const length = isPartial ? range.length : size;

      reply.code(isPartial ? 206 : 200).header('content-length', String(length));
      if (isPartial) reply.header('content-range', contentRange(start, end, size));

      // Answer HEAD on the raw socket: Fastify would rewrite Content-Length to
      // 0 for an empty body, but HEAD must report the length a GET would send.
      if (request.method === 'HEAD') {
        reply.hijack();
        reply.raw.writeHead(reply.statusCode, reply.getHeaders());
        reply.raw.end();
        return reply;
      }

      if (size === 0) return reply.send('');

      return reply.send(createReadStream(safe.real, { start, end }));
    },
  });
}
