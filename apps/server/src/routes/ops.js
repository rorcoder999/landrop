import {
  ChecksumBodySchema,
  CompressBodySchema,
  CopyBodySchema,
  DecisionBodySchema,
  DeleteBodySchema,
  DuplicateBodySchema,
  ExtractBodySchema,
  MkdirBodySchema,
  MoveBodySchema,
  NewFileBodySchema,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
  RenameBodySchema,
} from '@landrop/shared';
import { describePaths } from '../lib/refs.js';
import { parse } from '../lib/validate.js';

/** The ten operation endpoints from §4, each validated by its shared schema. */
const OPERATIONS = [
  ['copy', CopyBodySchema],
  ['move', MoveBodySchema],
  ['rename', RenameBodySchema],
  ['mkdir', MkdirBodySchema],
  ['newfile', NewFileBodySchema],
  ['delete', DeleteBodySchema],
  ['duplicate', DuplicateBodySchema],
  ['compress', CompressBodySchema],
  ['extract', ExtractBodySchema],
  ['checksum', ChecksumBodySchema],
];

const opsLimit = { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } };



export default async function opsRoutes(app) {
  for (const [kind, schema] of OPERATIONS) {
    app.post(`/api/ops/${kind}`, { config: opsLimit }, async (request, reply) => {
      const parsed = parse(schema, request.body);

      // Audited on acceptance as well as completion: a request that was made
      // and then failed still happened, and §3.7 wants the record either way.
      app.landrop.audit.append({
        action: `ops.${kind}`,
        paths: describePaths(parsed),
        result: 'accepted',
      });

      const job = app.landrop.jobs.submit({ kind, request: parsed });
      // The work has been accepted, not completed.
      reply.code(202);
      return { ok: true, data: job };
    });
  }

  app.get(
    '/api/ops',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => ({ ok: true, data: app.landrop.jobs.list() }),
  );

  app.get(
    '/api/ops/:jobId',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => ({ ok: true, data: app.landrop.jobs.get(request.params.jobId) }),
  );

  for (const action of ['cancel', 'pause', 'resume']) {
    app.post(`/api/ops/:jobId/${action}`, { config: opsLimit }, async (request) => ({
      ok: true,
      data: app.landrop.jobs[action](request.params.jobId),
    }));
  }

  /** §5: the client answers a conflict with { decision, applyToAll }. */
  app.post('/api/ops/:jobId/decision', { config: opsLimit }, async (request) => {
    const body = parse(DecisionBodySchema, request.body);
    return { ok: true, data: app.landrop.jobs.decide(request.params.jobId, body) };
  });

  /** §5: reversible operations can be undone for 30 seconds. */
  app.post('/api/ops/:jobId/undo', { config: opsLimit }, async (request, reply) => {
    const job = app.landrop.jobs.undo(request.params.jobId);
    app.landrop.audit.append({
      action: 'ops.undo',
      paths: [],
      result: 'accepted',
      detail: { of: request.params.jobId, as: job.id },
    });
    reply.code(202);
    return { ok: true, data: job };
  });
}
