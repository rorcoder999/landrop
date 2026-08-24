import { randomUUID } from 'node:crypto';
import { ErrorCode, RATE_LIMIT_LISTING, RATE_LIMIT_OPS, SendBodySchema } from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { parse } from '../lib/validate.js';

/**
 * Push files to another paired device (§4).
 *
 * "Push notification" here means over the live WebSocket, not APNs or FCM —
 * those need platform credentials and a relay LANDROP deliberately does not
 * have. A device that is asleep gets the push when it reconnects, because the
 * send is persisted until acknowledged rather than fired and forgotten.
 */
export default async function sendRoutes(app) {
  app.post(
    '/api/send',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parse(SendBodySchema, request.body);
      const { devices, sends, realtime, audit } = app.landrop;

      const target = devices.get(body.toDeviceId);
      if (!target || target.revoked) {
        throw new LandropError(
          ErrorCode.DEVICE_NOT_FOUND,
          'that device is not paired with this server',
        );
      }

      // Prove every ref before promising to deliver it.
      for (const ref of body.refs) {
        const root = getRoot(app.landrop.config, ref.root);
        await resolveSafe(root, ref.path, { mustExist: true, resolveFinal: false });
      }

      const send = {
        id: randomUUID(),
        toDeviceId: target.id,
        fromDeviceId: request.device?.deviceId ?? null,
        refs: body.refs,
        note: body.note ?? null,
        createdAt: Date.now(),
      };
      sends.insert(send);

      const payload = {
        ...send,
        fromDeviceName: request.device?.deviceName ?? null,
        deliveredAt: null,
      };
      const reached = realtime?.sendToDevice(target.id, payload) ?? 0;

      audit.append({
        action: 'send',
        paths: body.refs,
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: { to: target.id, connections: reached },
      });

      reply.code(202);
      return {
        ok: true,
        data: { ...payload, deliveredNow: reached > 0 },
      };
    },
  );

  /** What this device was sent while it was away. */
  app.get(
    '/api/sends',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const pending = app.landrop.sends.pendingFor(request.device.deviceId);
      const named = pending.map((send) => ({
        ...send,
        fromDeviceName: send.fromDeviceId
          ? (app.landrop.devices.get(send.fromDeviceId)?.name ?? null)
          : null,
      }));
      return { ok: true, data: named };
    },
  );

  app.post(
    '/api/sends/:id/ack',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const send = app.landrop.sends.get(request.params.id);
      // Only the recipient may acknowledge, or one device could clear another's
      // queue.
      if (!send || send.toDeviceId !== request.device.deviceId) {
        throw new LandropError(ErrorCode.NOT_FOUND, 'no such delivery');
      }
      app.landrop.sends.acknowledge(send.id, Date.now());
      return { ok: true, data: { id: send.id, acknowledged: true } };
    },
  );
}
