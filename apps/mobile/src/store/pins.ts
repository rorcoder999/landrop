/**
 * Offline pins (§9): the store that puts `lib/pins.ts` to work.
 *
 * The pure half — deciding whether a held copy is still current — already lives
 * in `lib/pins.ts` and is unit-tested. This is the side-effecting half: the
 * download, the local file, the index, and the reconcile pass that runs when a
 * server comes back.
 *
 * Two rules shape it:
 *
 *  - **The index is per server.** A pin is `root:path` on *one* machine; the
 *    same path on a different laptop is a different file, and merging them
 *    would serve one machine's bytes for the other's path.
 *  - **A file that failed verification is dropped, never served.** A stale
 *    offline copy that still looks available is worse than no copy at all, so
 *    `refresh` re-downloads and `drop` deletes rather than marking anything
 *    "probably fine".
 */

import { create } from 'zustand';
import * as FileSystem from 'expo-file-system';
import type { Connection } from '../api/client.ts';
import { api, fileUrl } from '../api/client.ts';
import {
  pinKey,
  pinnedBytes,
  reconcilePins,
  type PinnedFile,
  type RemoteState,
} from '../lib/pins.ts';

/** One folder per server key, so forgetting a server can delete the lot. */
const PINS_DIR = `${FileSystem.documentDirectory}pins/`;
const indexPath = (serverKey: string) => `${PINS_DIR}${safe(serverKey)}/index.json`;
const filesDir = (serverKey: string) => `${PINS_DIR}${safe(serverKey)}/files/`;

const safe = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '_');

/**
 * The name a pinned copy takes on disk. Derived from the key rather than the
 * file's own name so that two pins with the same basename in different folders
 * cannot land on top of each other.
 */
const localName = (pin: { root: string; path: string; name: string }) => {
  const dot = pin.name.lastIndexOf('.');
  const ext = dot > 0 ? pin.name.slice(dot) : '';
  return `${safe(pinKey(pin.root, pin.path))}${ext}`;
};

export interface PinProgress {
  key: string;
  /** 0..1, or null while the server has not said how big the file is. */
  fraction: number | null;
}

interface PinsState {
  serverKey: string | null;
  pins: PinnedFile[];
  /** Downloads in flight, so a row can show progress and refuse a second tap. */
  working: PinProgress[];
  /** Set while a reconcile pass is running, for the settings screen. */
  checking: boolean;

  /** Point the store at a server and read its index. Safe to call repeatedly. */
  open(serverKey: string): Promise<void>;
  isPinned(root: string, path: string): boolean;
  pin(connection: Connection, entry: { root: string; path: string; name: string }): Promise<void>;
  unpin(key: string): Promise<void>;
  /** Re-verify every pin against the server, refreshing or dropping as needed. */
  reconcile(connection: Connection): Promise<void>;
  /** Forgetting a server takes its offline copies with it. */
  forgetServer(serverKey: string): Promise<void>;
  totalBytes(): number;
}

async function readIndex(serverKey: string): Promise<PinnedFile[]> {
  try {
    const raw = await FileSystem.readAsStringAsync(indexPath(serverKey));
    return JSON.parse(raw) as PinnedFile[];
  } catch {
    // No index yet, or an unreadable one — either way there is nothing held.
    return [];
  }
}

async function writeIndex(serverKey: string, pins: PinnedFile[]): Promise<void> {
  try {
    await FileSystem.makeDirectoryAsync(filesDir(serverKey), { intermediates: true });
    await FileSystem.writeAsStringAsync(indexPath(serverKey), JSON.stringify(pins));
  } catch {
    // Storage full or unwritable. The pins in memory still work for this
    // session; they just will not survive a relaunch.
  }
}

async function removeQuietly(uri: string): Promise<void> {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    /* already gone */
  }
}

export const usePins = create<PinsState>((set, get) => ({
  serverKey: null,
  pins: [],
  working: [],
  checking: false,

  async open(serverKey) {
    if (get().serverKey === serverKey) return;
    set({ serverKey, pins: [], working: [] });
    set({ pins: await readIndex(serverKey) });
  },

  isPinned(root, path) {
    const key = pinKey(root, path);
    return get().pins.some((pin) => pin.key === key);
  },

  async pin(connection, entry) {
    const serverKey = get().serverKey;
    if (!serverKey) return;

    const key = pinKey(entry.root, entry.path);
    if (get().pins.some((pin) => pin.key === key)) return;
    if (get().working.some((job) => job.key === key)) return;

    set((state) => ({ working: [...state.working, { key, fraction: null }] }));

    try {
      // Ask first: the size and mtime recorded now are what every later
      // verification compares against, so they must come from the same read
      // that the bytes did, not from a stale listing.
      const stat = await api.stat(connection, entry.root, entry.path);
      await FileSystem.makeDirectoryAsync(filesDir(serverKey), { intermediates: true });
      const target = `${filesDir(serverKey)}${localName(entry)}`;

      const download = FileSystem.createDownloadResumable(
        fileUrl(connection, entry.root, entry.path),
        target,
        {},
        (progress) => {
          const fraction =
            progress.totalBytesExpectedToWrite > 0
              ? progress.totalBytesWritten / progress.totalBytesExpectedToWrite
              : null;
          set((state) => ({
            working: state.working.map((job) => (job.key === key ? { key, fraction } : job)),
          }));
        },
      );

      const result = await download.downloadAsync();
      if (!result || result.status !== 200) throw new Error('the server refused that download');

      const pinned: PinnedFile = {
        key,
        root: entry.root,
        path: entry.path,
        name: entry.name,
        localUri: result.uri,
        size: stat.size,
        mtime: stat.mtime,
        pinnedAt: Date.now(),
        syncedAt: Date.now(),
      };
      const pins = [...get().pins.filter((pin) => pin.key !== key), pinned];
      set({ pins });
      await writeIndex(serverKey, pins);
    } finally {
      set((state) => ({ working: state.working.filter((job) => job.key !== key) }));
    }
  },

  async unpin(key) {
    const serverKey = get().serverKey;
    if (!serverKey) return;
    const going = get().pins.find((pin) => pin.key === key);
    if (going) await removeQuietly(going.localUri);
    const pins = get().pins.filter((pin) => pin.key !== key);
    set({ pins });
    await writeIndex(serverKey, pins);
  },

  async reconcile(connection) {
    const serverKey = get().serverKey;
    const pins = get().pins;
    if (!serverKey || pins.length === 0) return;

    set({ checking: true });
    try {
      // One stat per pin. A pin that the server no longer knows about answers
      // with an error, which is itself the answer: it is gone.
      const remote = new Map<string, RemoteState>();
      await Promise.all(
        pins.map(async (pin) => {
          try {
            const stat = await api.stat(connection, pin.root, pin.path);
            remote.set(pin.key, { key: pin.key, size: stat.size, mtime: stat.mtime });
          } catch {
            /* absent from the map means gone */
          }
        }),
      );

      for (const verdict of reconcilePins(pins, remote)) {
        const pin = pins.find((candidate) => candidate.key === verdict.key);
        if (!pin) continue;
        if (verdict.action === 'current') continue;

        // Both remaining verdicts start by dropping the copy on disk: a stale
        // file must never be reachable, even for the seconds a refresh takes.
        await get().unpin(pin.key);
        if (verdict.action === 'refresh') {
          try {
            await get().pin(connection, pin);
          } catch {
            // Offline again mid-refresh. The pin is gone rather than stale,
            // which is the safe end of that trade.
          }
        }
      }
    } finally {
      set({ checking: false });
    }
  },

  async forgetServer(serverKey) {
    // The credential is gone, so the bytes are unverifiable from here on.
    await removeQuietly(`${PINS_DIR}${safe(serverKey)}`);
    if (get().serverKey === serverKey) set({ serverKey: null, pins: [], working: [] });
  },

  totalBytes() {
    return pinnedBytes(get().pins);
  },
}));
