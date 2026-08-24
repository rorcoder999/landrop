/**
 * Zeroconf discovery (§9).
 *
 * `react-native-zeroconf` is native code, which is why §9 says LANDROP needs a
 * dev build and will not run in Expo Go. The import is guarded so that a JS-only
 * environment (Expo Go, or a unit test) degrades to "no servers found" rather
 * than crashing on launch — manual IP entry still works there.
 */

import { MDNS_SERVICE_TYPE } from '@landrop/shared';
import { DEFAULT_PORT } from './pairing.ts';

export interface DiscoveredServer {
  /** `host:port`, matching `serverKey` so a found server can be recognised. */
  key: string;
  name: string;
  host: string;
  port: number;
}

type Listener = (servers: DiscoveredServer[]) => void;

interface ZeroconfLike {
  scan(type: string, protocol: string, domain?: string): void;
  stop(): void;
  removeDeviceListeners?(): void;
  on(event: string, handler: (...args: unknown[]) => void): void;
  removeAllListeners?(): void;
}

interface ZeroconfService {
  name?: string;
  fullName?: string;
  host?: string;
  port?: number;
  addresses?: string[];
  txt?: Record<string, string>;
}

function loadZeroconf(): ZeroconfLike | null {
  try {
    // Required lazily: importing it in Expo Go throws, and the Discover screen
    // should still offer manual entry there.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const module = require('react-native-zeroconf') as { default: new () => ZeroconfLike };
    return new module.default();
  } catch {
    return null;
  }
}

/** Prefer an IPv4 address; a link-local IPv6 is rarely what a phone can use. */
function pickAddress(service: ZeroconfService): string | null {
  const addresses = service.addresses ?? [];
  const ipv4 = addresses.find((address) => /^\d+\.\d+\.\d+\.\d+$/.test(address));
  return ipv4 ?? addresses[0] ?? service.host ?? null;
}

export class ServerDiscovery {
  #zeroconf: ZeroconfLike | null = null;
  #found = new Map<string, DiscoveredServer>();
  #listeners = new Set<Listener>();
  #scanning = false;

  /** False when the native module is missing, i.e. running under Expo Go. */
  get available(): boolean {
    return this.#zeroconf !== null || loadZeroconf() !== null;
  }

  get scanning(): boolean {
    return this.#scanning;
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    listener([...this.#found.values()]);
    return () => this.#listeners.delete(listener);
  }

  #emit(): void {
    const servers = [...this.#found.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const listener of this.#listeners) listener(servers);
  }

  start(): boolean {
    if (this.#scanning) return true;

    this.#zeroconf ??= loadZeroconf();
    if (!this.#zeroconf) return false;

    this.#zeroconf.on('resolved', (raw) => {
      const service = raw as ZeroconfService;
      const host = pickAddress(service);
      const port = service.port ?? DEFAULT_PORT;
      if (!host) return;

      const key = `${host.toLowerCase()}:${port}`;
      this.#found.set(key, {
        key,
        // The TXT record carries the server's own deviceName.
        name: service.txt?.name ?? service.name ?? host,
        host,
        port,
      });
      this.#emit();
    });

    this.#zeroconf.on('remove', (raw) => {
      const name = String(raw);
      for (const [key, server] of this.#found) {
        if (server.name === name) this.#found.delete(key);
      }
      this.#emit();
    });

    this.#zeroconf.on('error', () => {
      // A phone with multicast blocked is common; manual entry covers it.
    });

    this.#found.clear();
    this.#emit();
    this.#zeroconf.scan(MDNS_SERVICE_TYPE, 'tcp', 'local.');
    this.#scanning = true;
    return true;
  }

  stop(): void {
    if (!this.#zeroconf) return;
    try {
      this.#zeroconf.stop();
      this.#zeroconf.removeAllListeners?.();
    } catch {
      /* already stopped */
    }
    this.#scanning = false;
  }
}

export const discovery = new ServerDiscovery();
