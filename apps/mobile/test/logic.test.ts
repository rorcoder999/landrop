/**
 * The parts of the Expo app that can be tested without a device.
 *
 * Deliberately narrow: QR parsing decides where a credential gets sent, chunk
 * planning decides whether a resumed 4 GB upload is byte-exact, and pin
 * reconciliation decides whether the phone serves stale bytes. Everything else
 * in the app is screens, and screens need a device.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PORT,
  buildBaseUrl,
  normalisePin,
  parsePairingUrl,
  parseServerAddress,
  serverKey,
} from '../src/lib/pairing.ts';
import {
  chunkCount,
  chunkRange,
  clientIdFor,
  receivedBytes,
  remainingChunks,
} from '../src/lib/chunks.ts';
import { MTIME_TOLERANCE_MS, comparePin, pinKey, reconcilePins } from '../src/lib/pins.ts';

/* ================================================================== *
 * Addresses
 * ================================================================== */

describe('parseServerAddress', () => {
  it('accepts what a person would actually type', () => {
    expect(parseServerAddress('10.0.0.5')).toMatchObject({
      host: '10.0.0.5',
      port: DEFAULT_PORT,
      baseUrl: `http://10.0.0.5:${DEFAULT_PORT}`,
    });
    expect(parseServerAddress('10.0.0.5:8080')).toMatchObject({ port: 8080 });
    expect(parseServerAddress('http://10.0.0.5:7420')).toMatchObject({ host: '10.0.0.5' });
    expect(parseServerAddress('  laptop.local  ')).toMatchObject({ host: 'laptop.local' });
  });

  it('keeps IPv6 literals bracketed in the URL', () => {
    const address = parseServerAddress('http://[fe80::1]:7420');
    expect(address?.host).toBe('fe80::1');
    expect(address?.baseUrl).toBe('http://[fe80::1]:7420');
  });

  it('rejects what is not an address', () => {
    for (const input of ['', '   ', 'http://', ':7420', '10.0.0.5:0', '10.0.0.5:99999']) {
      expect(parseServerAddress(input), input).toBeNull();
    }
  });

  it('gives a server one identity, so re-pairing replaces rather than duplicates', () => {
    const a = parseServerAddress('10.0.0.5:7420');
    const b = parseServerAddress('http://10.0.0.5:7420');
    expect(serverKey(a!)).toBe(serverKey(b!));
  });
});

/* ================================================================== *
 * The QR code
 * ================================================================== */

describe('parsePairingUrl', () => {
  it('reads the URL the server prints', () => {
    // This is the exact shape from the boot banner.
    expect(parsePairingUrl('http://10.216.222.221:7420/pair?pin=624594')).toEqual({
      host: '10.216.222.221',
      port: 7420,
      baseUrl: 'http://10.216.222.221:7420',
      pin: '624594',
    });
  });

  it('reads the deep-link form', () => {
    expect(parsePairingUrl('landrop://pair?h=10.0.0.5&p=7420&pin=111222')).toMatchObject({
      host: '10.0.0.5',
      port: 7420,
      pin: '111222',
    });
  });

  it('accepts a pairing URL with no PIN in it', () => {
    expect(parsePairingUrl('http://10.0.0.5:7420/pair')).toMatchObject({
      host: '10.0.0.5',
      pin: null,
    });
  });

  it('refuses every other QR code in the world', () => {
    // Scanning a Wi-Fi code or a payment link must not start pairing.
    for (const raw of [
      '',
      'not a url',
      'WIFI:S:MyNetwork;T:WPA;P:hunter2;;',
      'https://example.com/',
      // The right server, but not the pairing page.
      'http://10.0.0.5:7420/api/list?root=docs',
      'http://10.0.0.5:7420/',
      'landrop://pair?pin=123456',
    ]) {
      expect(parsePairingUrl(raw), raw).toBeNull();
    }
  });

  it('tolerates a trailing slash on /pair', () => {
    expect(parsePairingUrl('http://10.0.0.5:7420/pair/?pin=999888')?.pin).toBe('999888');
  });
});

describe('normalisePin', () => {
  it('takes six digits and nothing else', () => {
    expect(normalisePin('123456')).toBe('123456');
    expect(normalisePin('12 34 56')).toBe('123456');
    expect(normalisePin('12345')).toBeNull();
    expect(normalisePin('1234567')).toBeNull();
    expect(normalisePin(null)).toBeNull();
  });
});

describe('buildBaseUrl', () => {
  it('brackets IPv6 and leaves IPv4 alone', () => {
    expect(buildBaseUrl('10.0.0.5', 7420)).toBe('http://10.0.0.5:7420');
    expect(buildBaseUrl('fe80::1', 7420)).toBe('http://[fe80::1]:7420');
  });
});

/* ================================================================== *
 * Resumable upload arithmetic
 * ================================================================== */

describe('chunk planning', () => {
  it('counts chunks, with a short last one', () => {
    expect(chunkCount(0, 1000)).toBe(0);
    expect(chunkCount(1, 1000)).toBe(1);
    expect(chunkCount(1000, 1000)).toBe(1);
    expect(chunkCount(1001, 1000)).toBe(2);
    expect(chunkCount(2500, 1000)).toBe(3);
  });

  it('produces ranges that tile the file exactly', () => {
    const size = 2500;
    const chunkSize = 1000;
    const ranges = [0, 1, 2].map((index) => chunkRange(index, size, chunkSize));

    expect(ranges[0]).toEqual({ index: 0, start: 0, end: 1000, length: 1000 });
    expect(ranges[2]).toEqual({ index: 2, start: 2000, end: 2500, length: 500 });

    // No gaps, no overlaps, no missing tail.
    expect(ranges.reduce((sum, range) => sum + range.length, 0)).toBe(size);
    for (let i = 1; i < ranges.length; i += 1) {
      expect(ranges[i]!.start).toBe(ranges[i - 1]!.end);
    }
  });

  it('refuses an out-of-range index rather than inventing a range', () => {
    expect(() => chunkRange(3, 2500, 1000)).toThrow(RangeError);
    expect(() => chunkRange(-1, 2500, 1000)).toThrow(RangeError);
  });

  it('sends only what the server is missing', () => {
    const missing = remainingChunks(2500, 1000, [0, 2]);
    expect(missing.map((plan) => plan.index)).toEqual([1]);
    expect(missing[0]).toMatchObject({ start: 1000, end: 2000 });
  });

  it('reports nothing left when the server has it all', () => {
    expect(remainingChunks(2500, 1000, [0, 1, 2])).toEqual([]);
  });

  it('counts received bytes, ignoring indices the server should not have sent', () => {
    expect(receivedBytes(2500, 1000, [0, 1])).toBe(2000);
    expect(receivedBytes(2500, 1000, [2])).toBe(500);
    expect(receivedBytes(2500, 1000, [0, 0, 1])).toBe(2000); // duplicates
    expect(receivedBytes(2500, 1000, [9, -1])).toBe(0); // nonsense
  });

  it('gives the same client id across restarts', () => {
    // A random id would start a second server-side session and re-send
    // everything, which defeats resuming entirely.
    const args = { root: 'docs', path: 'Inbox', name: 'video.mp4', size: 4e9, modifiedAt: 17 };
    expect(clientIdFor(args)).toBe(clientIdFor({ ...args }));
    expect(clientIdFor(args)).not.toBe(clientIdFor({ ...args, size: 4e9 + 1 }));
  });
});

/* ================================================================== *
 * Offline pins
 * ================================================================== */

describe('pin reconciliation', () => {
  const pin = {
    key: pinKey('docs', 'a/b.txt'),
    root: 'docs',
    path: 'a/b.txt',
    name: 'b.txt',
    localUri: 'file:///pins/b.txt',
    size: 100,
    mtime: 1_700_000_000_000,
    pinnedAt: 1,
    syncedAt: 1,
  };

  it('leaves an unchanged file alone', () => {
    expect(comparePin(pin, { key: pin.key, size: 100, mtime: pin.mtime })).toEqual({
      key: pin.key,
      action: 'current',
    });
  });

  it('tolerates sub-second clock differences between phone and server', () => {
    const verdict = comparePin(pin, {
      key: pin.key,
      size: 100,
      mtime: pin.mtime + MTIME_TOLERANCE_MS - 1,
    });
    expect(verdict.action).toBe('current');
  });

  it('refreshes when the file really changed', () => {
    expect(
      comparePin(pin, { key: pin.key, size: 100, mtime: pin.mtime + 60_000 }).action,
    ).toBe('refresh');
    // A size change is conclusive even at the same timestamp.
    expect(comparePin(pin, { key: pin.key, size: 101, mtime: pin.mtime }).action).toBe(
      'refresh',
    );
  });

  it('drops a pin whose file is gone, rather than serving an orphan', () => {
    expect(comparePin(pin, undefined)).toEqual({
      key: pin.key,
      action: 'drop',
      reason: 'gone',
    });
  });

  it('reconciles a whole set', () => {
    const other = { ...pin, key: pinKey('docs', 'c.txt'), path: 'c.txt' };
    const verdicts = reconcilePins(
      [pin, other],
      new Map([[pin.key, { key: pin.key, size: 100, mtime: pin.mtime }]]),
    );
    expect(verdicts.map((verdict) => verdict.action)).toEqual(['current', 'drop']);
  });
});
