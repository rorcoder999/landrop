import { RATE_LIMIT_LISTING } from '@landrop/shared';

/**
 * The §3.7 audit trail, read back.
 *
 * Every mutating route already appends to `ops_log`; until now nothing could
 * read it, which made the log a write-only formality. On a server whose roots
 * can be an entire drive, "what was touched, by which device, and did it
 * succeed" is the question the log exists to answer.
 *
 * Read-only by design. There is no endpoint to delete or edit entries: a log
 * that its own clients can rewrite is not an audit trail.
 */
export default async function activityRoutes(app) {
  app.get(
    '/api/activity',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const raw = Number(request.query?.limit ?? 200);
      // Clamped rather than rejected: a bad limit is not worth a 400, and an
      // unbounded one would let a client ask for the whole history at once.
      const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 500) : 200;

      const entries = app.landrop.audit.recent(limit);

      // Resolve device ids to names here: every entry carries one, and the
      // alternative is the client fetching /api/devices and joining by hand.
      const devices = {};
      for (const device of app.landrop.devices.list()) {
        devices[device.id] = device.name;
      }

      return { ok: true, data: { entries, devices } };
    },
  );
}
