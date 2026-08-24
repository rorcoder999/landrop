import {
  ClipboardBodySchema,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
} from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { parse } from '../lib/validate.js';

/**
 * The cross-device clipboard (§4, §9): copy on the phone, paste in the browser,
 * and the reverse.
 *
 * There is exactly one clipboard, shared by every paired device — which is the
 * whole point. It lives in the database rather than in memory so it survives a
 * restart, because "I copied that an hour ago" should still be true.
 */
export default async function clipboardRoutes(app) {
  app.get(
    '/api/clipboard',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => ({ ok: true, data: app.landrop.clipboard.get() }),
  );

  app.post(
    '/api/clipboard',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const body = parse(ClipboardBodySchema, request.body);

      // File refs are resolved before being stored. Putting an unreachable
      // path on the clipboard just moves the failure to whoever pastes it.
      if (body.kind === 'files') {
        for (const ref of body.items) {
          const root = getRoot(app.landrop.config, ref.root);
          await resolveSafe(root, ref.path, { mustExist: true, resolveFinal: false });
        }
      }

      const state = {
        kind: body.kind,
        mode: body.mode,
        items: body.items,
        // Falls back to the paired name, so the UI can say where it came from.
        sourceDevice: body.sourceDevice ?? request.device?.deviceName ?? null,
        updatedAt: Date.now(),
      };

      app.landrop.clipboard.set(state);
      app.landrop.audit.append({
        action: 'clipboard.set',
        paths: body.kind === 'files' ? body.items : [],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: { kind: body.kind, mode: body.mode, count: body.items.length },
      });

      // Every other device learns about it without asking.
      app.landrop.realtime?.broadcastClipboardUpdated(state);

      return { ok: true, data: state };
    },
  );

  app.delete(
    '/api/clipboard',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      app.landrop.clipboard.clear();
      app.landrop.audit.append({
        action: 'clipboard.clear',
        paths: [],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
      });
      app.landrop.realtime?.broadcastClipboardUpdated(null);
      return { ok: true, data: { cleared: true } };
    },
  );
}
