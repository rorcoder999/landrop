/**
 * Remembered servers and their device tokens (§9: "remembers paired servers and
 * auto-connects").
 *
 * Tokens go in SecureStore — the Keychain on iOS, EncryptedSharedPreferences on
 * Android — because a device token is a credential for everything on someone's
 * computer. The non-secret half (address, name, when it was last used) sits in
 * a plain JSON blob alongside it so the discover list can render before any
 * secure read completes.
 */

import { create } from 'zustand';
import * as SecureStore from 'expo-secure-store';
import type { Connection } from '../api/client.ts';
import { buildBaseUrl, serverKey, type ServerAddress } from '../lib/pairing.ts';

const INDEX_KEY = 'landrop.servers';
const tokenKey = (key: string) => `landrop.token.${key.replace(/[^A-Za-z0-9._-]/g, '_')}`;

export interface SavedServer {
  key: string;
  host: string;
  port: number;
  /** The server's own deviceName, which is what the user recognises. */
  name: string;
  deviceId: string;
  pairedAt: number;
  lastUsedAt: number;
}

interface ServersState {
  servers: SavedServer[];
  activeKey: string | null;
  token: string | null;
  loaded: boolean;

  load(): Promise<void>;
  remember(input: {
    address: ServerAddress;
    name: string;
    deviceId: string;
    token: string;
  }): Promise<void>;
  connect(key: string): Promise<boolean>;
  disconnect(): void;
  forget(key: string): Promise<void>;
  connection(): Connection | null;
  active(): SavedServer | null;
}

async function readIndex(): Promise<SavedServer[]> {
  try {
    const raw = await SecureStore.getItemAsync(INDEX_KEY);
    return raw ? (JSON.parse(raw) as SavedServer[]) : [];
  } catch {
    return [];
  }
}

async function writeIndex(servers: SavedServer[]): Promise<void> {
  try {
    await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify(servers));
  } catch {
    // A phone with no secure store is a phone that has to pair each launch.
  }
}

export const useServers = create<ServersState>((set, get) => ({
  servers: [],
  activeKey: null,
  token: null,
  loaded: false,

  async load() {
    const servers = await readIndex();
    set({ servers, loaded: true });

    // §9: auto-connect to the most recently used server.
    const mostRecent = [...servers].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0];
    if (mostRecent) await get().connect(mostRecent.key);
  },

  async remember({ address, name, deviceId, token }) {
    const key = serverKey(address);
    const now = Date.now();
    const entry: SavedServer = {
      key,
      host: address.host,
      port: address.port,
      name,
      deviceId,
      pairedAt: now,
      lastUsedAt: now,
    };

    // Re-pairing the same server replaces its entry rather than duplicating it.
    const servers = [...get().servers.filter((server) => server.key !== key), entry];
    await writeIndex(servers);
    try {
      await SecureStore.setItemAsync(tokenKey(key), token);
    } catch {
      /* the session lasts as long as the process */
    }
    set({ servers, activeKey: key, token });
  },

  async connect(key) {
    const server = get().servers.find((candidate) => candidate.key === key);
    if (!server) return false;

    let token: string | null = null;
    try {
      token = await SecureStore.getItemAsync(tokenKey(key));
    } catch {
      token = null;
    }
    if (!token) {
      // The entry outlived its credential; pairing again is the only way back.
      set({ activeKey: null, token: null });
      return false;
    }

    const servers = get().servers.map((candidate) =>
      candidate.key === key ? { ...candidate, lastUsedAt: Date.now() } : candidate,
    );
    await writeIndex(servers);
    set({ servers, activeKey: key, token });
    return true;
  },

  disconnect() {
    set({ activeKey: null, token: null });
  },

  async forget(key) {
    const servers = get().servers.filter((server) => server.key !== key);
    await writeIndex(servers);
    try {
      await SecureStore.deleteItemAsync(tokenKey(key));
    } catch {
      /* nothing to remove */
    }
    set({
      servers,
      ...(get().activeKey === key ? { activeKey: null, token: null } : {}),
    });
  },

  connection() {
    const { activeKey, token, servers } = get();
    const server = servers.find((candidate) => candidate.key === activeKey);
    if (!server) return null;
    return { baseUrl: buildBaseUrl(server.host, server.port), token };
  },

  active() {
    const { activeKey, servers } = get();
    return servers.find((candidate) => candidate.key === activeKey) ?? null;
  },
}));
