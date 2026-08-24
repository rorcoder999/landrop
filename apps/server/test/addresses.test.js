/**
 * Which addresses the boot banner is allowed to offer, and how the watcher
 * behaves on paths the OS refuses.
 *
 * Both of these are here because of one real report: a root at `C:\` printed a
 * pairing URL of `http://169.254.83.107:7420` — an address no other device can
 * route to — and then buried the banner under a stack trace for every system
 * file on the drive.
 */

import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  isLinkLocal,
  isTailnetAddress,
  pickAddresses,
  preferredHost,
} from '../src/lib/addresses.js';

const iface = (address, name = 'Wi-Fi', internal = false) => ({
  name,
  entry: { address, family: 'IPv4', internal },
});

/** Shapes the object `os.networkInterfaces()` returns. */
function interfaces(...entries) {
  const out = {};
  for (const { name, entry } of entries) {
    out[name] = [...(out[name] ?? []), entry];
  }
  return out;
}

describe('address classification', () => {
  it('recognises the Tailscale CGNAT range', () => {
    expect(isTailnetAddress('100.101.102.103')).toBe(true);
    expect(isTailnetAddress('100.64.0.1')).toBe(true);
    expect(isTailnetAddress('100.127.255.254')).toBe(true);
    // Outside 100.64.0.0/10 — ordinary public space, not a tailnet.
    expect(isTailnetAddress('100.63.255.255')).toBe(false);
    expect(isTailnetAddress('100.128.0.1')).toBe(false);
    expect(isTailnetAddress('192.168.1.5')).toBe(false);
  });

  it('recognises the link-local range Windows self-assigns', () => {
    expect(isLinkLocal('169.254.83.107')).toBe(true);
    expect(isLinkLocal('169.254.0.1')).toBe(true);
    expect(isLinkLocal('169.253.0.1')).toBe(false);
    expect(isLinkLocal('192.168.29.170')).toBe(false);
  });
});

describe('pickAddresses', () => {
  it('drops loopback and internal interfaces', () => {
    const found = pickAddresses(interfaces(iface('127.0.0.1', 'Loopback', true)));
    expect(found).toEqual([]);
  });

  it('drops a self-assigned 169.254 address', () => {
    // The whole point: an unconnected adapter reports an address like any
    // other, and offering it sends someone to type a dead URL into a phone.
    const found = pickAddresses(interfaces(iface('169.254.83.107')));
    expect(found).toEqual([]);
  });

  it('keeps a real LAN address alongside a dead one', () => {
    const found = pickAddresses(
      interfaces(iface('169.254.83.107', 'Ethernet'), iface('192.168.29.170', 'Wi-Fi')),
    );
    expect(found).toEqual([{ name: 'Wi-Fi', address: '192.168.29.170', tailnet: false }]);
  });

  it('marks a tailnet address as one', () => {
    const found = pickAddresses(interfaces(iface('100.101.102.103', 'Tailscale')));
    expect(found[0]).toMatchObject({ address: '100.101.102.103', tailnet: true });
  });
});

describe('preferredHost', () => {
  it('prefers the tailnet address, which works from any network', () => {
    const found = pickAddresses(
      interfaces(iface('192.168.29.170', 'Wi-Fi'), iface('100.101.102.103', 'Tailscale')),
    );
    expect(preferredHost(found)).toBe('100.101.102.103');
  });

  it('falls back to the LAN address', () => {
    expect(preferredHost(pickAddresses(interfaces(iface('192.168.29.170'))))).toBe('192.168.29.170');
  });

  it('falls back to localhost only when nothing is reachable', () => {
    // Which is honest: with no routable address, this machine really is the
    // only place the URL works, and the banner says so.
    expect(preferredHost(pickAddresses(interfaces(iface('169.254.83.107'))))).toBe('localhost');
  });
});

describe('watcher errors', () => {
  /** Builds a RealtimeHub watcher error handler over a fake logger. */
  async function attach() {
    const { RealtimeHub } = await import('../src/lib/realtime.js');
    const logger = { warn: vi.fn(), debug: vi.fn() };
    const hub = new RealtimeHub({
      configStore: { current: { roots: [] }, on() {} },
      logger,
    });
    return { hub, logger };
  }

  it('says nothing about paths the OS refuses to watch', async () => {
    const { hub, logger } = await attach();
    const watcher = new EventEmitter();
    hub.attachWatcherDiagnostics(watcher, 'c:');

    // Exactly what a root at C:\ produces, every boot.
    for (const code of ['EPERM', 'EACCES', 'ENOENT', 'EBUSY', 'ENOTDIR']) {
      watcher.emit('error', Object.assign(new Error(`${code}: nope`), { code }));
    }

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledTimes(5);
  });

  it('still reports an error that is not simply a refusal', async () => {
    const { hub, logger } = await attach();
    const watcher = new EventEmitter();
    hub.attachWatcherDiagnostics(watcher, 'c:');

    watcher.emit('error', Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }));
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
