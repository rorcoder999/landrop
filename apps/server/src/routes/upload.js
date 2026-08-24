import {
  ErrorCode,
  MAX_CHUNK_SIZE,
  RATE_LIMIT_OPS,
  RATE_LIMIT_READ,
  UploadDoneBodySchema,
  UploadInitBodySchema,
} from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

const opsLimit = { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } };

export default async function uploadRoutes(app) {
  /**
   * Chunk bodies are raw bytes. The parser hands back the request stream
   * untouched so it can be piped to disk — buffering an 8 MiB chunk per
   * concurrent upload would be pure waste, and a 64 MiB one is a memory hazard.
   */
  app.addContentTypeParser(
    'application/octet-stream',
    (_request, payload, done) => done(null, payload),
  );
  // Some clients send no Content-Type at all on a raw PUT.
  app.addContentTypeParser('*', (_request, payload, done) => done(null, payload));

  app.post('/api/upload/init', { config: opsLimit }, async (request) => {
    const body = parse(UploadInitBodySchema, request.body);
    const status = await app.landrop.uploads.init(body);

    app.landrop.audit.append({
      action: 'upload.init',
      paths: [{ root: body.root, path: body.path }],
      result: 'accepted',
      detail: { name: body.name, size: body.size, uploadId: status.uploadId },
    });

    return { ok: true, data: status };
  });

  /** §4: the received-chunk map, which is how a killed client resumes. */
  app.get(
    '/api/upload/:id',
    { config: { rateLimit: { max: RATE_LIMIT_READ, timeWindow: '1 minute' } } },
    async (request) => ({ ok: true, data: await app.landrop.uploads.status(request.params.id) }),
  );

  app.put(
    '/api/upload/:id/:n',
    {
      config: {
        // A 4 GB file at 8 MiB chunks is 512 requests. The ops budget would
        // throttle a single ordinary upload.
        rateLimit: { max: RATE_LIMIT_READ, timeWindow: '1 minute' },
        compress: false,
      },
      bodyLimit: MAX_CHUNK_SIZE,
    },
    async (request) => {
      const index = Number(request.params.n);
      if (!Number.isInteger(index)) {
        throw new LandropError(ErrorCode.UPLOAD_INVALID, 'chunk index must be an integer');
      }
      const result = await app.landrop.uploads.receiveChunk(
        request.params.id,
        index,
        request.body,
      );
      return { ok: true, data: result };
    },
  );

  app.post('/api/upload/:id/done', { config: opsLimit }, async (request) => {
    const body = parse(UploadDoneBodySchema, request.body ?? {});
    const entry = await app.landrop.uploads.complete(request.params.id, body);

    app.landrop.audit.append({
      action: 'upload.done',
      paths: [{ root: entry.root ?? '', path: entry.path }],
      result: 'done',
      detail: { size: entry.size, sha256: entry.sha256 },
    });

    return { ok: true, data: entry };
  });

  app.delete('/api/upload/:id', { config: opsLimit }, async (request) => {
    const result = await app.landrop.uploads.abort(request.params.id);
    app.landrop.audit.append({ action: 'upload.abort', paths: [], result: 'done' });
    return { ok: true, data: result };
  });
}
