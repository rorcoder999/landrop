import { RATE_LIMIT_LISTING, RATE_LIMIT_OPS, TrashRestoreBodySchema } from '@landrop/shared';
import { parse } from '../lib/validate.js';

const opsLimit = { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } };

export default async function trashRoutes(app) {
  app.get(
    '/api/trash',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => ({
      ok: true,
      // storedPath is where LANDROP keeps it, which is nobody's business but
      // the server's; the client needs where it came from.
      data: app.landrop.trash.list().map(({ storedPath, jobId, ...item }) => item),
    }),
  );

  app.post('/api/trash/restore', { config: opsLimit }, async (request, reply) => {
    const body = parse(TrashRestoreBodySchema, request.body);
    app.landrop.audit.append({ action: 'trash.restore', paths: [], result: 'accepted' });
    const job = app.landrop.jobs.submit({ kind: 'restore', request: body });
    reply.code(202);
    return { ok: true, data: job };
  });

  app.post('/api/trash/empty', { config: opsLimit }, async (_request, reply) => {
    app.landrop.audit.append({ action: 'trash.empty', paths: [], result: 'accepted' });
    const job = app.landrop.jobs.submit({ kind: 'trash_empty', request: {} });
    reply.code(202);
    return { ok: true, data: job };
  });
}
