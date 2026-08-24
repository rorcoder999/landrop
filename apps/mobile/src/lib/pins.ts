/**
 * Offline pins (§9): files marked to keep on the phone, which re-verify by
 * mtime on reconnect.
 *
 * The reconciliation is pure and lives here so it can be tested without a
 * filesystem — deciding that a pinned file is "still current" when it is not
 * means silently serving stale bytes, which is the one thing a file manager
 * must never do.
 */

export interface PinnedFile {
  /** `root:path`, the identity of the pin. */
  key: string;
  root: string;
  path: string;
  name: string;
  /** Where the copy lives in app storage. */
  localUri: string;
  /** Size and mtime as of the last successful sync. */
  size: number;
  mtime: number;
  pinnedAt: number;
  syncedAt: number;
}

/** What the server currently says about a pinned path. */
export interface RemoteState {
  key: string;
  size: number;
  mtime: number;
}

export type PinVerdict =
  | { key: string; action: 'current' }
  | { key: string; action: 'refresh'; reason: 'changed' }
  | { key: string; action: 'drop'; reason: 'gone' };

/**
 * Filesystem timestamps are not precise, and the server reads a different clock
 * from the phone. §10 uses a 2-second tolerance for the same reason.
 */
export const MTIME_TOLERANCE_MS = 2000;

export function comparePin(pin: PinnedFile, remote: RemoteState | undefined): PinVerdict {
  // No longer on the server: the local copy is an orphan, not a cache.
  if (!remote) return { key: pin.key, action: 'drop', reason: 'gone' };

  // Size is exact and cheap; a difference is conclusive.
  if (remote.size !== pin.size) return { key: pin.key, action: 'refresh', reason: 'changed' };

  if (Math.abs(remote.mtime - pin.mtime) > MTIME_TOLERANCE_MS) {
    return { key: pin.key, action: 'refresh', reason: 'changed' };
  }

  return { key: pin.key, action: 'current' };
}

/**
 * Compare every pin against what the server reports.
 *
 * @param pins what the phone is holding
 * @param remote what the server says, keyed the same way
 */
export function reconcilePins(
  pins: readonly PinnedFile[],
  remote: ReadonlyMap<string, RemoteState>,
): PinVerdict[] {
  return pins.map((pin) => comparePin(pin, remote.get(pin.key)));
}

export const pinKey = (root: string, path: string): string => `${root}:${path}`;

/** Total bytes the pins occupy, for the settings screen. */
export const pinnedBytes = (pins: readonly PinnedFile[]): number =>
  pins.reduce((sum, pin) => sum + (Number.isFinite(pin.size) ? pin.size : 0), 0);
