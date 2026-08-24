import type { z } from 'zod';
import type { ConfigSchema, RefSchema, RootConfigSchema } from './schemas.js';
import type {
  ClipboardKind,
  ClipboardMode,
  DevicePlatform,
  ErrorCode,
  FileKind,
  JobKind,
  JobState,
  Scope,
  SyncAction,
  SyncMode,
} from './constants.js';

/** Shape as written in landrop.config.json, before defaults are applied. */
export type RootConfigInput = z.input<typeof RootConfigSchema>;
export type LandropConfigInput = z.input<typeof ConfigSchema>;

/** Shape after Zod has applied defaults. */
export type RootConfig = z.output<typeof RootConfigSchema>;
export type LandropConfig = z.output<typeof ConfigSchema>;

export type Ref = z.output<typeof RefSchema>;

/**
 * A root once the server has expanded, resolved and realpath'd its path.
 * `realPath` is the only value fsguard ever compares against.
 */
export interface ResolvedRoot extends RootConfig {
  /** Exactly as written in the config file. */
  configuredPath: string;
  /** Absolute, symlink-free, no trailing separator. */
  realPath: string;
}

/** Config plus everything the server derived from it at load time. */
export interface ResolvedConfig extends Omit<LandropConfig, 'roots'> {
  roots: ResolvedRoot[];
  /** Absolute path of the landrop.config.json this was loaded from. */
  configPath: string;
  configDir: string;
  /** `inbox` split into a Ref, or null when unset. */
  inboxRef: Ref | null;
  /** Wall-clock time the config was last read. */
  loadedAt: number;
}

/** A client path that has been proven to live inside its root. */
export interface SafePath {
  root: ResolvedRoot;
  rootId: string;
  /** Canonical relative path, forward slashes, no leading slash. '' is the root. */
  rel: string;
  /** Naive join of root + rel, before symlink resolution. */
  abs: string;
  /** The path to actually hand to fs. Symlink-resolved and containment-checked. */
  real: string;
  writable: boolean;
}

/** What listing needs to know about a symlink without following it. */
export interface LinkInfo {
  rel: string;
  real: string;
  isSymlink: boolean;
  /** Raw link target as stored on disk, or null. */
  target: string | null;
  /** True when the link resolves outside its root — list it, never read it. */
  escapes: boolean;
  readable: boolean;
}

/** One row in a listing. §4. */
export interface Entry {
  name: string;
  /** Path relative to its root, forward slashes. */
  path: string;
  isDir: boolean;
  size: number;
  /** Epoch milliseconds. */
  mtime: number;
  ctime: number;
  mime: string;
  /** Lower-case, without the dot. '' for extensionless files. */
  ext: string;
  kind: FileKind;
  isSymlink: boolean;
  /** A thumbnail can be produced for this entry — not that one is cached. */
  hasThumb: boolean;
  /** Present only for symlinks: false means the target leaves the root. */
  readable?: boolean;
  childCount?: number;
  /**
   * Set when the entry could not be stat'd. It is still listed — a file the
   * server cannot read must never silently vanish from the user's view.
   */
  unreadableReason?: string;
}

export interface Breadcrumb {
  name: string;
  path: string;
}

/** GET /api/list */
export interface ListResult {
  root: string;
  path: string;
  entries: Entry[];
  /** Parent path within the root, or null at the root itself. */
  parent: string | null;
  breadcrumbs: Breadcrumb[];
  rootWritable: boolean;
  /** Entries removed by the hidden-file rules, for the "showing n of m" line. */
  hiddenCount: number;
}

/** GET /api/stat */
export interface StatResult extends Entry {
  /** Parent path within the root, or null at the root itself. */
  parent: string | null;
  birthtime: number;
  /** POSIX permission bits, for display only. */
  mode: number;
  /** Raw symlink target as stored on disk. */
  linkTarget: string | null;
  /** Only present when explicitly requested with ?hash=1. */
  sha256?: string;
}

/** GET /api/roots */
export interface RootInfo {
  id: string;
  label: string;
  writable: boolean;
}

/** One NDJSON line from GET /api/search. */
export type SearchEvent =
  | { type: 'result'; entry: Entry }
  | { type: 'done'; matched: number; scanned: number; truncated: boolean }
  | { type: 'error'; code: ErrorCode; message: string };

/* ------------------------------------------------------------------ *
 * Jobs (§5)
 * ------------------------------------------------------------------ */

/** Exactly the fields §5 requires every job to report. */
export interface JobProgress {
  totalBytes: number;
  movedBytes: number;
  totalItems: number;
  doneItems: number;
  currentPath: string | null;
  bytesPerSec: number;
  etaSeconds: number | null;
}

/** One item that failed. A `partial` job lists every one of these. */
export interface JobError {
  root: string;
  path: string;
  code: ErrorCode | string;
  message: string;
}

/** The pair a job is blocked on when `conflictPolicy` is "ask". */
export interface ConflictPrompt {
  /** What is being written. */
  source: { root: string; path: string; size: number; mtime: number; isDir: boolean };
  /** What is already there. */
  target: { root: string; path: string; size: number; mtime: number; isDir: boolean };
  /** The name `rename` would produce, so the UI can show it before choosing. */
  renameTo: string;
}

export interface Job {
  id: string;
  kind: JobKind;
  state: JobState;
  /**
   * What the job is acting on, in one line, for the transfer bay's
   * "source -> destination". Multi-item operations collapse to a count.
   */
  summary: { from: string; to: string };
  progress: JobProgress;
  errors: JobError[];
  /** Set while `state === "awaiting_decision"`. */
  conflict: ConflictPrompt | null;
  /** Operation-specific payload — e.g. the digest from a checksum job. */
  result: unknown;
  /** True while this job is the last completed one and inside the 30s window. */
  undoable: boolean;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface JobListResult {
  active: Job[];
  finished: Job[];
}

/* ------------------------------------------------------------------ *
 * Devices (§4)
 * ------------------------------------------------------------------ */

export interface DeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
  scopes: Scope[];
  pairedAt: number;
  lastSeen: number;
  revoked: boolean;
  /** True for the device making the request, so the UI can say "this device". */
  current?: boolean;
}

/** POST /api/pair/init */
export interface PairResult {
  deviceId: string;
  token: string;
  expiresAt: number;
  deviceName: string;
  serverName: string;
}

/** What a server can do, so a client does not have to probe. */
/** What the server will let a client do with the desktop itself. */
export interface ScreenCapabilities {
  available: boolean;
  allowInput: boolean;
  /** Whether the desktop's sound can be streamed with the picture. */
  audio?: boolean;
  running?: boolean;
  viewers?: number;
  /** How many of those viewers are listening. */
  listeners?: number;
  platform?: string;
  /** Plain words for why it is unavailable, shown as-is. */
  reason?: string | null;
}

/** The shape of the PCM arriving beside the frames. */
export interface ScreenAudioFormat {
  /** Whatever the endpoint mixes at — usually 48000. */
  rate: number;
  channels: number;
}

/** One display the server could capture, or `all` for the whole desktop. */
export interface ScreenMonitor {
  id: string;
  label: string;
  width: number;
  height: number;
  primary?: boolean;
}

/**
 * What the capture is actually managing, measured rather than configured.
 *
 * Every number in this pipeline was wrong when it was reasoned about instead
 * of measured, so the panel shows the real ones. `capture` is the one worth
 * watching: it is the framebuffer readback, it does not shrink when the output
 * does, and it is the floor under any frame rate this can reach.
 */
export interface ScreenStats {
  fps: number;
  /** Frames the desktop had not changed since, so nothing was sent. */
  skipped: number;
  /** Megabits per second actually leaving the machine. */
  mbps: number;
  captureMs: number;
  encodeMs: number;
}

export interface ServerCapabilities {
  version: number;
  deviceName: string;
  thumbnails: boolean;
  videoThumbnails: boolean;
  sharing: boolean;
  maxUploadBytes: number;
  chunkSize: number;
  roots: RootInfo[];
  screen?: ScreenCapabilities;
}

/** GET /api/me */
export interface MeResult {
  device: DeviceInfo;
  capabilities: ServerCapabilities;
}

/* ------------------------------------------------------------------ *
 * Clipboard, sends and shares (§4)
 * ------------------------------------------------------------------ */

/** The one clipboard the whole network shares. */
export interface ClipboardState {
  kind: ClipboardKind;
  mode: ClipboardMode;
  /** Refs when kind is "files", strings when it is "text". */
  items: Ref[] | string[];
  /** Name of the device that put it there, for "copied on Rizwan-Phone". */
  sourceDevice: string | null;
  updatedAt: number;
}

/** One push from another device, waiting to be acknowledged. */
export interface SendItem {
  id: string;
  toDeviceId: string;
  fromDeviceId: string | null;
  fromDeviceName: string | null;
  refs: Ref[];
  note: string | null;
  createdAt: number;
  deliveredAt: number | null;
}

/** A public link. The token is the credential, so it is only shown on create. */
export interface ShareInfo {
  token: string;
  root: string;
  path: string;
  name: string;
  isDir: boolean;
  /** True when a password is set; the hash itself never leaves the server. */
  hasPassword: boolean;
  allowDownload: boolean;
  expiresAt: number | null;
  createdAt: number;
  createdBy: string | null;
  hits: number;
  lastHitAt: number | null;
  /** Absolute path a client can copy, e.g. `/s/AbC123`. */
  url: string;
}

export interface Favorite {
  id: string;
  root: string;
  path: string;
  label: string;
  createdAt: number;
}

export interface RecentEntry {
  root: string;
  path: string;
  name: string;
  isDir: boolean;
  at: number;
}

/* ------------------------------------------------------------------ *
 * Realtime (§4)
 * ------------------------------------------------------------------ */

export type ServerMessage =
  | { type: 'ready'; deviceId: string }
  | { type: 'pong' }
  | { type: 'fs.changed'; root: string; path: string }
  | { type: 'job.progress'; job: Job }
  | { type: 'job.done'; job: Job }
  | { type: 'job.failed'; job: Job }
  | { type: 'clipboard.updated'; clipboard: ClipboardState | null }
  | { type: 'device.joined'; device: DeviceInfo }
  | { type: 'device.left'; deviceId: string }
  | { type: 'share.hit'; token: string; path: string }
  | { type: 'send.received'; send: SendItem }
  /**
   * Screen sharing state. The frames themselves are binary on the same
   * socket — they are not modelled here because they carry no JSON at all.
   */
  | {
      type: 'screen.state';
      running: boolean;
      allowInput?: boolean;
      audio?: boolean;
      /** The displays that could be captured, once the capture has said.  */
      monitors?: ScreenMonitor[];
      monitor?: string;
      quality?: number;
      paused?: boolean;
      reason?: string | null;
    }
  /** Measured throughput, roughly every two seconds while a capture runs. */
  | { type: 'screen.stats'; stats: ScreenStats }
  /** The far machine's clipboard, in answer to a `pull`. */
  | { type: 'screen.clipboard'; text: string }
  /**
   * Where the far machine's pointer is, normalised 0..1 across the captured
   * region — the same frame of reference input arrives in, so neither side
   * has to know the other's resolution.
   */
  | { type: 'screen.cursor'; x: number; y: number; visible: boolean }
  /**
   * Desktop audio. The samples are binary beside the frames; this says whether
   * they are coming and how to read them.
   */
  | {
      type: 'screen.audio';
      streaming: boolean;
      format?: ScreenAudioFormat | null;
      reason?: string | null;
    };

export type ClientMessage =
  | { type: 'watch.subscribe'; root: string; path: string }
  | { type: 'watch.unsubscribe'; root?: string; path?: string }
  | { type: 'ping' }
  | { type: 'screen.start' }
  | { type: 'screen.stop' }
  | { type: 'screen.size'; width: number }
  | { type: 'screen.audio'; on: boolean }
  | { type: 'screen.settings'; quality?: number; monitor?: string; paused?: boolean }
  | { type: 'screen.clipboard'; action: 'push' | 'pull'; text?: string }
  | {
      type: 'screen.input';
      do: 'move' | 'nudge' | 'down' | 'up' | 'wheel' | 'key' | 'text' | 'release';
      /** Normalised 0..1, never pixels — see the schema for why. */
      x?: number;
      y?: number;
      button?: number;
      /** Relative movement in desktop pixels, fractional, for trackpad mode. */
      dx?: number;
      dy?: number;
      /** Wheel notches x120, vertical then horizontal. */
      delta?: number;
      hdelta?: number;
      key?: string;
      /** The physical key, for shortcuts that must not depend on layout. */
      code?: string;
      /** 1 shift, 2 control, 4 alt, 8 meta. */
      mods?: number;
      /** A run of characters from a soft keyboard or IME. */
      text?: string;
      state?: 'down' | 'up';
    };

/* ------------------------------------------------------------------ *
 * Uploads (§4)
 * ------------------------------------------------------------------ */

/** What POST /api/upload/init and GET /api/upload/:id both return. */
export interface UploadStatus {
  uploadId: string;
  root: string;
  /** Destination folder, relative to the root. */
  path: string;
  name: string;
  size: number;
  chunkSize: number;
  totalChunks: number;
  /**
   * Indices already on disk and complete. A client resuming after being killed
   * sends only what is missing from this list.
   */
  receivedChunks: number[];
  receivedBytes: number;
  createdAt: number;
  updatedAt: number;
  /** True once the file has been assembled and moved into place. */
  completed: boolean;
}

/** POST /api/upload/:id/done — the final entry, plus a digest of what landed. */
export interface UploadResult extends Entry {
  /** sha256 of the assembled file, computed during assembly. */
  sha256: string;
}

/* ------------------------------------------------------------------ *
 * Trash (§4)
 * ------------------------------------------------------------------ */

export interface TrashItem {
  id: string;
  root: string;
  /** Where it came from, so restore is exact. */
  originalPath: string;
  name: string;
  isDir: boolean;
  size: number;
  deletedAt: number;
}

/* ------------------------------------------------------------------ *
 * Sync (§10)
 * ------------------------------------------------------------------ */

/**
 * A sync pair as the server stores it.
 *
 * `remoteDeviceId` is always null today: §10 describes device-to-device pairs,
 * but in §0's architecture the phone is a client with nothing to sync *from*,
 * so a pair links two paths this server can reach. The column exists so
 * federation needs no migration — `resolvePair` rejects a non-null value
 * explicitly rather than pretending to support it.
 */
export interface SyncPair {
  id: string;
  name: string;
  localRoot: string;
  localPath: string;
  remoteDeviceId: string | null;
  remoteRoot: string;
  remotePath: string;
  mode: SyncMode;
  /** §10: deletions never propagate unless a pair opts in. */
  propagateDeletes: boolean;
  enabled: boolean;
  createdAt: number;
  lastRunAt: number | null;
  lastResult: unknown | null;
}

/** One line of a dry-run plan. */
export interface SyncPlanEntry {
  /** Relative to the pair's root on both sides. */
  path: string;
  action: SyncAction;
  direction: 'local->remote' | 'remote->local' | null;
  side: 'local' | 'remote' | null;
  /** Plain words, written to be read by whoever approves the run. */
  reason: string;
  bytes: number;
  /** The name the losing copy takes, when the action is a conflict. */
  conflictName?: string;
}

export type SyncSummary = Record<SyncAction, number> & {
  total: number;
  bytes: number;
};

/** POST /api/sync/:id/plan — §10 requires this before anything is touched. */
export interface SyncPlanResult {
  pairId: string;
  dryRun: true;
  summary: SyncSummary;
  /** Every entry in order, including the no-ops — approving needs the whole picture. */
  entries: SyncPlanEntry[];
}

/* ------------------------------------------------------------------ *
 * Activity — the §3.7 audit trail, read back
 * ------------------------------------------------------------------ */

/**
 * One line of the operations log.
 *
 * Every mutating route appends one of these. `GET /api/activity` is the only
 * way to read them: on a server whose roots can be as wide as a whole drive,
 * "what was touched, by which device, and did it succeed" is not a debugging
 * luxury.
 */
export interface ActivityEntry {
  id: number;
  ts: number;
  /** Null for anything done before pairing, or by the server itself. */
  deviceId: string | null;
  /** Dotted, e.g. `ops.move`, `share.create`, `trash.empty`. */
  action: string;
  paths: Ref[];
  result: 'accepted' | 'done' | 'partial' | 'failed' | 'denied' | string;
  detail: unknown | null;
}

/** GET /api/activity */
export interface ActivityResult {
  entries: ActivityEntry[];
  /** Device id → its name, so the view need not fetch devices separately. */
  devices: Record<string, string>;
}

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  detail?: unknown;
}

export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: ApiErrorBody };
