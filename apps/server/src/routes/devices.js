import {
  DEFAULT_CHUNK_SIZE,
  ErrorCode,
  PROTOCOL_VERSION,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
} from '@landrop/shared';
import { LandropError } from '../lib/errors.js';

const toPublicDevice = (device, currentId) => ({
  id: device.id,
  name: device.name,
  platform: device.platform,
  scopes: device.scopes,
  pairedAt: device.pairedAt,
  lastSeen: device.lastSeen,
  revoked: device.revoked,
  current: device.id === currentId,
});

export default async function deviceRoutes(app) {
  app.get(
    '/api/devices',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => ({
      ok: true,
      data: app.landrop.devices
        .list()
        .map((device) => toPublicDevice(device, request.device?.deviceId)),
    }),
  );

  app.delete(
    '/api/devices/:id',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const { id } = request.params;
      const device = app.landrop.devices.get(id);
      if (!device) {
        throw new LandropError(ErrorCode.DEVICE_NOT_FOUND, `no device "${id}"`);
      }

      app.landrop.devices.revoke(id, Date.now());
      app.landrop.audit.append({
        action: 'device.revoke',
        paths: [],
        result: 'done',
        deviceId: request.device?.deviceId ?? null,
        detail: { revoked: id, name: device.name },
      });

      // Cut any live socket it holds; the token is already dead for HTTP.
      app.landrop.realtime?.disconnectDevice(id);

      return { ok: true, data: { id, revoked: true } };
    },
  );

  /** §4: device info plus server capabilities, so a client need not probe. */
  app.get(
    '/api/me',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const config = app.landrop.config;
      const device = app.landrop.devices.get(request.device.deviceId);

      return {
        ok: true,
        data: {
          device: toPublicDevice(device, device.id),
          capabilities: {
            version: PROTOCOL_VERSION,
            deviceName: config.deviceName,
            thumbnails: app.landrop.thumbs.enabled,
            videoThumbnails: app.landrop.thumbs.hasVideoSupport,
            sharing: config.allowSharing,
            maxUploadBytes: config.maxUploadBytes,
            // Off unless landrop.config.json enables it, so the client knows
            // whether to offer the panel at all rather than probing.
            screen: app.landrop.screen?.capabilities() ?? {
              available: false,
              allowInput: false,
              audio: false,
            },
            chunkSize: DEFAULT_CHUNK_SIZE,
            roots: config.roots.map((root) => ({
              id: root.id,
              label: root.label,
              writable: root.writable === true,
            })),
          },
        },
      };
    },
  );
}
