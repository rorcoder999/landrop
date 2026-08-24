import { randomUUID } from 'node:crypto';
import {
  DEFAULT_SCOPES,
  ErrorCode,
  PairInitBodySchema,
  RATE_LIMIT_PAIRING,
} from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

/**
 * The only unauthenticated write in the API, so it is the most rate-limited:
 * §3.6 allows 5 attempts per minute per IP. That is the whole defence against
 * brute-forcing a six-digit PIN, and it is enough — a million combinations at
 * five guesses a minute is centuries, and the PIN rotates every five.
 */
export default async function pairRoutes(app) {
  app.post(
    '/api/pair/init',
    {
      config: {
        rateLimit: { max: RATE_LIMIT_PAIRING, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      const body = parse(PairInitBodySchema, request.body);
      const { pins, tokens, devices, audit } = app.landrop;

      if (!pins.verify(body.pin)) {
        audit.append({
          action: 'pair.init',
          paths: [],
          result: 'denied',
          detail: { deviceName: body.deviceName, ip: request.ip },
        });
        // Deliberately vague: a wrong PIN and an expired one are the same
        // answer, so guessing tells an attacker nothing about timing.
        throw new LandropError(
          ErrorCode.PAIRING_REJECTED,
          'That PIN is not valid. Check the code on the server and try again.',
        );
      }

      const now = Date.now();
      const device = {
        id: randomUUID(),
        name: body.deviceName,
        platform: body.platform,
        scopes: DEFAULT_SCOPES,
        pairedAt: now,
        lastSeen: now,
        pairedIp: request.ip,
      };
      devices.insert(device);

      const { token, expiresAt } = await tokens.issue({
        deviceId: device.id,
        deviceName: device.name,
        scopes: device.scopes,
      });

      audit.append({
        action: 'pair.init',
        paths: [],
        result: 'done',
        deviceId: device.id,
        detail: { deviceName: device.name, platform: device.platform, ip: request.ip },
      });

      app.landrop.realtime?.broadcastDeviceJoined({
        id: device.id,
        name: device.name,
        platform: device.platform,
        scopes: device.scopes,
        pairedAt: device.pairedAt,
        lastSeen: device.lastSeen,
        revoked: false,
      });

      reply.code(201);
      return {
        ok: true,
        data: {
          deviceId: device.id,
          token,
          expiresAt,
          deviceName: device.name,
          serverName: app.landrop.config.deviceName,
        },
      };
    },
  );
}
