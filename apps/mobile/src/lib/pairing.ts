/**
 * Turning what a user scanned, typed or was handed into a server address.
 *
 * Deliberately free of any React Native import so it can be tested directly —
 * this is the code that decides where the app sends a device token, and getting
 * it wrong means sending a credential to the wrong host.
 */

export interface ServerAddress {
  /** Host or IP, without scheme or port. */
  host: string;
  port: number;
  /** `http://host:port`, ready to prefix an API path. */
  baseUrl: string;
}

export interface ScannedPairing extends ServerAddress {
  /** Present when the QR carried one, which the server's does. */
  pin: string | null;
}

export const DEFAULT_PORT = 7420;

/** IPv6 literals must keep their brackets in a URL. */
const isIpv6 = (host: string) => host.includes(':') && !host.startsWith('[');

export function buildBaseUrl(host: string, port: number): string {
  const authority = isIpv6(host) ? `[${host}]` : host;
  return `http://${authority}:${port}`;
}

/**
 * Accepts what a person would plausibly type: `10.0.0.5`,
 * `10.0.0.5:7420`, `http://10.0.0.5:7420`, `laptop.local`.
 *
 * @returns null when it cannot be read as an address at all.
 */
export function parseServerAddress(input: string): ServerAddress | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;

  // Give it a scheme so the URL parser will accept a bare host:port.
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === '') return null;

  const port = url.port === '' ? DEFAULT_PORT : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  return { host, port, baseUrl: buildBaseUrl(host, port) };
}

/**
 * Read the URL behind the server's terminal QR code.
 *
 * The server prints `http://<host>:<port>/pair?pin=123456`. A `landrop://pair`
 * deep link carries the same query, so both shapes are accepted.
 *
 * @returns null when this is not a LANDROP pairing URL, which is the answer for
 *   every other QR code in the world — scanning a Wi-Fi code must not pair.
 */
export function parsePairingUrl(raw: string): ScannedPairing | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const scheme = url.protocol.replace(':', '').toLowerCase();

  if (scheme === 'landrop') {
    // landrop://pair?h=10.0.0.5&p=7420&pin=123456 — the host lives in `h`,
    // because `landrop://pair` already spends the URL's host slot on "pair".
    const host = url.searchParams.get('h') ?? '';
    if (host === '') return null;

    const port = Number(url.searchParams.get('p') ?? DEFAULT_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

    return {
      host,
      port,
      baseUrl: buildBaseUrl(host, port),
      pin: normalisePin(url.searchParams.get('pin')),
    };
  }

  if (scheme !== 'http' && scheme !== 'https') return null;
  // Only a /pair URL is a pairing URL. Any other page on the server is not.
  if (url.pathname.replace(/\/+$/, '') !== '/pair') return null;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === '') return null;
  const port = url.port === '' ? (scheme === 'https' ? 443 : DEFAULT_PORT) : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  return {
    host,
    port,
    baseUrl: buildBaseUrl(host, port),
    pin: normalisePin(url.searchParams.get('pin')),
  };
}

/** A PIN is six digits or it is nothing; a partial one is not worth carrying. */
export function normalisePin(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/\D/g, '');
  return digits.length === 6 ? digits : null;
}

/** Stable identity for a remembered server, so re-pairing replaces rather than duplicates. */
export const serverKey = (address: ServerAddress): string =>
  `${address.host.toLowerCase()}:${address.port}`;
