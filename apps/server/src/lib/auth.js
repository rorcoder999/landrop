/**
 * Pairing and device tokens (§1, §3.5).
 *
 * Two things are deliberately separated:
 *
 *  - the **PIN** proves you are standing in front of the server's terminal (or
 *    have scanned its QR). It rotates every five minutes and is never stored.
 *  - the **token** is what a paired device carries afterwards. It is a signed
 *    JWT with a 90-day expiry, and it is checked against a server-side
 *    revocation table on *every* request — an expiry alone cannot un-pair a
 *    stolen phone.
 *
 * The signing key is persisted, so restarting the server does not sign every
 * paired device out.
 */

import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import {
  DEFAULT_SCOPES,
  ErrorCode,
  PIN_GRACE_MS,
  PIN_LENGTH,
  PIN_ROTATE_MS,
  TOKEN_TTL_DAYS,
} from '@landrop/shared';
import { LandropError } from './errors.js';

const KEY_SETTING = 'jwt.key';
const ISSUER = 'landrop';
const AUDIENCE = 'landrop-device';

/** Constant-time compare of two PINs, to keep timing out of the guess loop. */
function pinsMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

const randomPin = () =>
  String(randomInt(0, 10 ** PIN_LENGTH)).padStart(PIN_LENGTH, '0');

/**
 * §2: a 6-digit PIN that rotates every 5 minutes.
 *
 * The previous PIN stays valid for a short grace period. Rotating out from
 * under someone who is carefully typing what they read is a bug, not security.
 */
export class PinManager {
  #current;
  #previous = null;
  #previousUntil = 0;
  #rotatedAt;
  #timer = null;
  #now;

  constructor({ now = () => Date.now() } = {}) {
    this.#now = now;
    this.#current = randomPin();
    this.#rotatedAt = this.#now();
  }

  get pin() {
    return this.#current;
  }

  /** Milliseconds until the next rotation, for the banner. */
  get expiresInMs() {
    return Math.max(0, PIN_ROTATE_MS - (this.#now() - this.#rotatedAt));
  }

  rotate() {
    this.#previous = this.#current;
    this.#previousUntil = this.#now() + PIN_GRACE_MS;
    this.#current = randomPin();
    this.#rotatedAt = this.#now();
    return this.#current;
  }

  verify(candidate) {
    if (pinsMatch(candidate, this.#current)) return true;
    if (this.#previous && this.#now() < this.#previousUntil) {
      return pinsMatch(candidate, this.#previous);
    }
    return false;
  }

  /** @param {(pin: string) => void} [onRotate] */
  start(onRotate) {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      onRotate?.(this.rotate());
    }, PIN_ROTATE_MS);
    this.#timer.unref?.();
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

/**
 * Issues and verifies device tokens.
 */
export class TokenService {
  #key;
  #devices;

  /**
   * @param {object} args
   * @param {ReturnType<import('../db/repos.js').createSettingsRepo>} args.settings
   * @param {ReturnType<import('../db/repos.js').createDevicesRepo>} args.devices
   */
  constructor({ settings, devices }) {
    this.#devices = devices;

    let stored = settings.get(KEY_SETTING);
    if (!stored) {
      // 256 bits, generated once and kept. Losing it un-pairs every device,
      // which is the correct failure mode if the database is replaced.
      stored = randomBytes(32).toString('base64');
      settings.set(KEY_SETTING, stored);
    }
    this.#key = Buffer.from(stored, 'base64');
  }

  /**
   * @returns {Promise<{ token: string, expiresAt: number }>}
   */
  async issue({ deviceId, deviceName, scopes = DEFAULT_SCOPES }) {
    const expiresAt = Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
    const token = await new SignJWT({ deviceName, scopes })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(deviceId)
      .setJti(randomUUID())
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt / 1000))
      .sign(this.#key);

    return { token, expiresAt };
  }

  /**
   * HMAC a short opaque value with the same server key.
   *
   * Used for the share-unlock cookie, which is not a device token: it proves
   * only that this browser answered one share's password, and must not be
   * usable as a credential anywhere else.
   */
  signValue(value, ttlMs) {
    const expires = Date.now() + ttlMs;
    const payload = `${value}.${expires}`;
    const mac = createHmac('sha256', this.#key).update(payload).digest('base64url');
    return `${payload}.${mac}`;
  }

  /** @returns {string | null} the original value, or null if invalid/expired. */
  verifyValue(signed) {
    if (typeof signed !== 'string') return null;
    const parts = signed.split('.');
    if (parts.length !== 3) return null;

    const [value, expiresRaw, mac] = parts;
    const expires = Number(expiresRaw);
    if (!Number.isFinite(expires) || Date.now() > expires) return null;

    const expected = createHmac('sha256', this.#key)
      .update(`${value}.${expiresRaw}`)
      .digest('base64url');
    // Constant time, so a forged cookie cannot be tuned byte by byte.
    if (mac.length !== expected.length) return null;
    if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;

    return value ?? null;
  }

  /**
   * Verify a token and the device behind it.
   *
   * @returns {Promise<{ deviceId: string, deviceName: string, scopes: string[] }>}
   * @throws {LandropError} UNAUTHORIZED
   */
  async verify(token) {
    if (typeof token !== 'string' || token.length === 0) {
      throw new LandropError(ErrorCode.UNAUTHORIZED, 'this request needs a device token');
    }

    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.#key, {
        issuer: ISSUER,
        audience: AUDIENCE,
      }));
    } catch (err) {
      const expired = err?.code === 'ERR_JWT_EXPIRED';
      throw new LandropError(
        ErrorCode.UNAUTHORIZED,
        expired ? 'that device token has expired; pair again' : 'that device token is not valid',
      );
    }

    const deviceId = payload.sub;
    // A valid signature is not enough: the device must still be paired. This is
    // what makes DELETE /api/devices/:id take effect at once.
    const device = deviceId ? this.#devices.get(deviceId) : null;
    if (!device) {
      throw new LandropError(ErrorCode.UNAUTHORIZED, 'that device is no longer paired');
    }
    if (device.revoked) {
      throw new LandropError(ErrorCode.UNAUTHORIZED, 'that device has been revoked');
    }

    return {
      deviceId: device.id,
      deviceName: device.name,
      scopes: device.scopes,
    };
  }
}

/** Read a bearer token from a header, or a `token` query parameter. */
export function tokenFromRequest(request) {
  const header = request.headers?.authorization;
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  // WebSockets cannot carry custom headers from a browser, so /ws accepts the
  // token in the query string instead.
  const queryToken = request.query?.token;
  return typeof queryToken === 'string' ? queryToken : null;
}
