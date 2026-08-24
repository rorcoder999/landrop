import fsp from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { ErrorCode, RATE_LIMIT_READ, ThumbQuerySchema } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { LandropError } from '../lib/errors.js';
import { classify } from '../lib/mime.js';
import { parse } from '../lib/validate.js';
import { THUMB_CONTENT_TYPE } from '../lib/thumbs.js';

export default async function thumbRoutes(app) {
  app.get(
    '/api/thumb',
    {
      config: {
        rateLimit: { max: RATE_LIMIT_READ, timeWindow: '1 minute' },
        // WebP is already compressed; gzipping it only burns CPU.
        compress: false,
      },
    },
    async (request, reply) => {
      const query = parse(ThumbQuerySchema, request.query);
      const root = getRoot(app.landrop.config, query.root);
      const safe = await resolveSafe(root, query.path, { mustExist: true });

      const stats = await fsp.stat(safe.real);
      const { kind } = classify(path.basename(safe.real), stats.isDirectory());

      let result;
      try {
        result = await app.landrop.thumbs.get({
          rootId: root.id,
          rel: safe.rel,
          real: safe.real,
          mtimeMs: stats.mtimeMs,
          size: stats.size,
          width: query.w,
          kind,
        });
      } catch (err) {
        // A corrupt or truncated image is a property of the file, not a server
        // fault. Report "no thumbnail", log the reason, do not return a 500.
        request.log.warn({ err, path: safe.rel }, 'thumbnail generation failed');
        result = null;
      }

      if (!result) {
        throw new LandropError(
          ErrorCode.THUMB_UNAVAILABLE,
          `no thumbnail for "${path.basename(safe.rel)}"`,
        );
      }

      // The cache key already contains mtime and size, so this exact URL can
      // never refer to different bytes later — safe to mark immutable.
      return reply
        .header('content-type', result.contentType ?? THUMB_CONTENT_TYPE)
        .header('cache-control', 'private, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        .header('x-landrop-thumb', result.cached ? 'hit' : 'miss')
        .send(createReadStream(result.file));
    },
  );
}
