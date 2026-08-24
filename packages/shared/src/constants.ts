/**
 * Values shared verbatim by server, web and mobile.
 * Phase 1 scope: config defaults and the error codes fsguard can raise.
 */

/** Bumped when the wire format changes in a way a client must notice. */
export const PROTOCOL_VERSION = 1;

export const DEFAULT_PORT = 7420;
export const DEFAULT_BIND_HOST = '0.0.0.0';
export const DEFAULT_TRASH_DIR_NAME = '.landrop-trash';
export const DEFAULT_MAX_UPLOAD_BYTES = 21_474_836_480; // 20 GiB
export const DEFAULT_HIDDEN_FILE_PATTERNS = ['.DS_Store', 'Thumbs.db', '*.tmp'];

/** Longest `path` query parameter accepted from a client, in UTF-16 units. */
export const MAX_REL_PATH_LENGTH = 4096;
/** Longest single path segment accepted. Matches the common ext4/NTFS limit. */
export const MAX_PATH_SEGMENT_LENGTH = 255;

/** Root ids appear in URLs and share tokens, so keep them terse and safe. */
export const ROOT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/** Directories LANDROP owns. Never listed, never searched, never traversed into. */
export const INTERNAL_DIR_NAMES = ['.landrop-tmp', '.landrop-cache'];

/** Coarse classification driving icons, preview choice and search filters. */
export const FileKind = {
  DIR: 'dir',
  IMAGE: 'image',
  VIDEO: 'video',
  AUDIO: 'audio',
  PDF: 'pdf',
  TEXT: 'text',
  CODE: 'code',
  ARCHIVE: 'archive',
  OTHER: 'other',
} as const;
export type FileKind = (typeof FileKind)[keyof typeof FileKind];

export const SORT_KEYS = ['name', 'size', 'mtime', 'type'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** `type=` filter accepted by /api/search. */
export const SEARCH_TYPES = [
  'any',
  'file',
  'dir',
  'image',
  'video',
  'audio',
  'pdf',
  'text',
  'code',
  'archive',
] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export const DEFAULT_SEARCH_LIMIT = 500;
export const MAX_SEARCH_LIMIT = 5000;

/**
 * Thumbnail widths are snapped to this ladder. An open `w=` would let a caller
 * fill the cache with thousands of near-identical renders of the same file.
 */
export const THUMB_WIDTHS = [96, 128, 192, 256, 384, 512, 768, 1024];
export const DEFAULT_THUMB_WIDTH = 256;
/** §12: evict LRU above 500 MB. */
export const THUMB_CACHE_MAX_BYTES = 500 * 1024 * 1024;

/* ------------------------------------------------------------------ *
 * Pairing and devices (§3, §4)
 * ------------------------------------------------------------------ */

/** §1: device-scoped JWTs expire after 90 days. */
export const TOKEN_TTL_DAYS = 90;

/** §2: the 6-digit pairing PIN rotates every 5 minutes. */
export const PIN_ROTATE_MS = 5 * 60 * 1000;
export const PIN_LENGTH = 6;

/**
 * The previous PIN keeps working briefly after a rotation. Without this, a PIN
 * read off the terminal and typed carefully is rejected for no reason the user
 * can see.
 */
export const PIN_GRACE_MS = 60 * 1000;

/** mDNS service type (§1). `bonjour-service` adds the underscores itself. */
export const MDNS_SERVICE_TYPE = 'landrop';

/**
 * The URL behind the terminal QR code (§2).
 *
 * An ordinary http URL rather than a custom scheme, so a phone's camera app
 * can open it directly into the web client with the PIN already filled in.
 * The Expo app parses the same shape in Phase 7.
 */
export function pairingUrl({
  host,
  port,
  pin,
}: {
  host: string;
  port: number;
  pin: string;
}): string {
  return `http://${host}:${port}/pair?pin=${encodeURIComponent(pin)}`;
}

export const DEVICE_PLATFORMS = ['web', 'ios', 'android', 'desktop', 'other'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/**
 * Token scopes. Everything paired today gets the full set; the field exists so
 * a read-only or single-root device can be issued later without a token format
 * change.
 */
export const SCOPES = ['read', 'write', 'admin'] as const;
export type Scope = (typeof SCOPES)[number];
export const DEFAULT_SCOPES: Scope[] = ['read', 'write', 'admin'];

/** Routes reachable without a token (§3.5). */
export const PUBLIC_PATH_PREFIXES = ['/api/pair/', '/healthz', '/s/'];

/* ------------------------------------------------------------------ *
 * Clipboard, sends and shares (§4)
 * ------------------------------------------------------------------ */

export const CLIPBOARD_KINDS = ['files', 'text'] as const;
export type ClipboardKind = (typeof CLIPBOARD_KINDS)[number];

export const CLIPBOARD_MODES = ['copy', 'cut'] as const;
export type ClipboardMode = (typeof CLIPBOARD_MODES)[number];

/** Longest text the cross-device clipboard will carry. */
export const MAX_CLIPBOARD_TEXT = 64 * 1024;

/**
 * 16 random bytes, base64url. A share token is the only thing standing between
 * a public URL and the file behind it, so it has to be unguessable — 128 bits
 * is well past what a network can be made to enumerate.
 */
export const SHARE_TOKEN_BYTES = 16;

export const SHARE_DEFAULT_EXPIRY_HOURS = 24;
export const SHARE_MAX_EXPIRY_HOURS = 24 * 365;

/** How the unlock cookie for a password-gated share is named and scoped. */
export const SHARE_COOKIE_PREFIX = 'landrop_s_';
export const SHARE_UNLOCK_TTL_MS = 6 * 60 * 60 * 1000;

/** §4: GET /api/recent?limit= */
export const DEFAULT_RECENT_LIMIT = 50;
export const MAX_RECENT_LIMIT = 500;

/* ------------------------------------------------------------------ *
 * Sync (§10)
 * ------------------------------------------------------------------ */

export const SYNC_MODES = ['push', 'pull', 'two-way'] as const;
export type SyncMode = (typeof SYNC_MODES)[number];

/**
 * §10: the delta pass compares size and mtime with a 2-second tolerance.
 *
 * Filesystems disagree about timestamp precision — FAT32 stores 2-second
 * granularity, and a copy across filesystems can land a second off. Without
 * the tolerance every such file looks changed on every pass.
 */
export const SYNC_MTIME_TOLERANCE_MS = 2000;

/** What one path in a sync plan is going to have done to it. */
export const SYNC_ACTIONS = [
  'copy',
  'delete',
  'conflict',
  'skip',
  'unchanged',
] as const;
export type SyncAction = (typeof SYNC_ACTIONS)[number];

export const SYNC_SIDES = ['local', 'remote'] as const;
export type SyncSide = (typeof SYNC_SIDES)[number];

/* ------------------------------------------------------------------ *
 * Realtime (§4)
 * ------------------------------------------------------------------ */

export const WS_PATH = '/ws';

/** server -> client */
export const ServerEvent = {
  FS_CHANGED: 'fs.changed',
  JOB_PROGRESS: 'job.progress',
  JOB_DONE: 'job.done',
  JOB_FAILED: 'job.failed',
  CLIPBOARD_UPDATED: 'clipboard.updated',
  DEVICE_JOINED: 'device.joined',
  DEVICE_LEFT: 'device.left',
  SHARE_HIT: 'share.hit',
  /** Not in §4's list, but a client needs to know its subscribe landed. */
  READY: 'ready',
  PONG: 'pong',
  /**
   * Also not in §4's list. POST /api/send has to reach the other device
   * somehow, and this is the only live channel there is.
   */
  SEND_RECEIVED: 'send.received',
  /** Screen sharing: state changes. The frames themselves are binary. */
  SCREEN_STATE: 'screen.state',
  /**
   * Desktop audio: whether it is streaming and in what format. The samples
   * themselves are binary, beside the frames.
   */
  SCREEN_AUDIO: 'screen.audio',
  /** Measured throughput, so the panel shows real numbers rather than settings. */
  SCREEN_STATS: 'screen.stats',
  /** The far machine's clipboard, in answer to a pull. */
  SCREEN_CLIPBOARD: 'screen.clipboard',
  /**
   * Where the far machine's pointer is.
   *
   * Sent as its own message rather than drawn into the picture, because a
   * screen grab does not contain the cursor and never has — `StretchBlt` from
   * the screen DC copies the framebuffer, and Windows composites the pointer
   * above it. Drawing it in would work and would cost a frame every time the
   * pointer moved over a desktop that was otherwise still; two numbers cost
   * nothing and can move at their own rate.
   */
  SCREEN_CURSOR: 'screen.cursor',
} as const;
export type ServerEvent = (typeof ServerEvent)[keyof typeof ServerEvent];

/** client -> server */
export const ClientEvent = {
  WATCH_SUBSCRIBE: 'watch.subscribe',
  WATCH_UNSUBSCRIBE: 'watch.unsubscribe',
  SCREEN_START: 'screen.start',
  SCREEN_STOP: 'screen.stop',
  SCREEN_SIZE: 'screen.size',
  SCREEN_INPUT: 'screen.input',
  SCREEN_AUDIO: 'screen.audio',
  SCREEN_SETTINGS: 'screen.settings',
  SCREEN_CLIPBOARD: 'screen.clipboard',
  PING: 'ping',
} as const;
export type ClientEvent = (typeof ClientEvent)[keyof typeof ClientEvent];

/** §4: filesystem watching is debounced 250 ms. */
export const FS_WATCH_DEBOUNCE_MS = 250;

/* ------------------------------------------------------------------ *
 * Desktop audio
 * ------------------------------------------------------------------ */

/**
 * Audio packets are tagged. Video frames are not.
 *
 * Both travel as binary on the one WebSocket, so a reader has to tell them
 * apart. Prefixing every JPEG would have been the tidy answer and was not
 * taken: it changes the video path, its tests and the mobile client for the
 * sake of the newer, rarer stream. Audio carries four bytes a JPEG can never
 * begin with instead — every JPEG starts `FF D8 FF` — so the video path is
 * byte-for-byte what it was.
 */
export const SCREEN_AUDIO_MAGIC = 'LNDA';

/**
 * Signed 16-bit little-endian, interleaved, at whatever rate the endpoint
 * mixes at — the rate and channel count arrive in `screen.audio` before the
 * first packet.
 *
 * Uncompressed on purpose. There is no encoder on this machine (no ffmpeg, no
 * C++ toolchain — the same constraint that shaped the video capture), and the
 * cost is one that a LAN can pay: 48 kHz stereo is 1.5 Mbps against the video's
 * 18. The dial is the Sound button, not a bitrate — nothing is captured at all
 * until a viewer asks to hear it.
 */
export const SCREEN_AUDIO_BYTES_PER_SAMPLE = 2;

/* ------------------------------------------------------------------ *
 * Uploads (§4)
 * ------------------------------------------------------------------ */

/**
 * 8 MiB balances two failure modes: small chunks mean thousands of round trips
 * on a 4 GB file, large ones mean re-sending a lot after a dropped connection.
 */
export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;
export const MIN_CHUNK_SIZE = 64 * 1024;
export const MAX_CHUNK_SIZE = 64 * 1024 * 1024;

/** §4: partial uploads are garbage-collected after 24 h. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** Where partial uploads live, inside the destination root. */
export const UPLOAD_TMP_DIR_NAME = '.landrop-tmp';

/** §4: the text editor refuses anything larger than this. */
export const MAX_TEXT_BYTES = 5 * 1024 * 1024;

/* ------------------------------------------------------------------ *
 * Jobs
 * ------------------------------------------------------------------ */

export const JOB_KINDS = [
  'copy',
  'move',
  'rename',
  'mkdir',
  'newfile',
  'delete',
  'duplicate',
  'compress',
  'extract',
  'checksum',
  /** Restoring from trash moves real bytes, so it is a job like any other. */
  'restore',
  'trash_empty',
  /** §10: a sync pass, so it reports progress like any other operation. */
  'sync',
  /**
   * Internal. Moves an explicit list of from -> to pairs, which is what undoing
   * a move requires: the items may have come from several different folders,
   * and each has to go back to its own. Not reachable from any route.
   */
  'move_pairs',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JobState = {
  QUEUED: 'queued',
  RUNNING: 'running',
  PAUSED: 'paused',
  /** Blocked on a conflict the client must answer (§5). */
  AWAITING_DECISION: 'awaiting_decision',
  DONE: 'done',
  /** Finished, but some items failed. Never a silent drop — see `errors`. */
  PARTIAL: 'partial',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
} as const;
export type JobState = (typeof JobState)[keyof typeof JobState];

export const TERMINAL_JOB_STATES: JobState[] = [
  JobState.DONE,
  JobState.PARTIAL,
  JobState.FAILED,
  JobState.CANCELLED,
];

export const CONFLICT_POLICIES = ['ask', 'skip', 'rename', 'overwrite', 'keepNewer'] as const;
export type ConflictPolicy = (typeof CONFLICT_POLICIES)[number];

/** What a client may answer when a job is `awaiting_decision`. */
export const CONFLICT_DECISIONS = ['skip', 'rename', 'overwrite', 'keepNewer', 'cancel'] as const;
export type ConflictDecision = (typeof CONFLICT_DECISIONS)[number];

export const ARCHIVE_FORMATS = ['zip', 'tar.gz'] as const;
export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number];

export const CHECKSUM_ALGOS = ['sha256', 'md5'] as const;
export type ChecksumAlgo = (typeof CHECKSUM_ALGOS)[number];

/** §5: the last completed job is undoable for 30 seconds. */
export const UNDO_WINDOW_MS = 30_000;

/** §4: GET /api/ops returns active jobs plus the last 50 finished. */
export const JOB_HISTORY_LIMIT = 50;

/** Job kinds whose effect can be reversed (§5). Copy and overwrite cannot. */
export const UNDOABLE_KINDS: JobKind[] = ['move', 'rename', 'delete'];

/**
 * §5: permanent delete needs typed confirmation in the UI beyond these.
 * Exported so the web and mobile clients apply the same threshold.
 */
export const CONFIRM_ITEM_THRESHOLD = 10;
export const CONFIRM_BYTE_THRESHOLD = 1024 * 1024 * 1024;

/** §3.6 — per minute. Keyed by IP until devices exist in Phase 6. */
export const RATE_LIMIT_LISTING = 300;
export const RATE_LIMIT_OPS = 60;
export const RATE_LIMIT_PAIRING = 5;
/**
 * Reads are not listings: scrubbing a video fires a burst of Range requests and
 * a grid of thumbnails is one request per tile, so the listing budget would
 * throttle ordinary use.
 */
export const RATE_LIMIT_READ = 2000;

/**
 * Every error the API can return. Clients switch on `code`, never on `message`.
 * Grows one phase at a time — only codes reachable today are listed.
 */
export const ErrorCode = {
  /** Query or body failed schema validation. */
  BAD_REQUEST: 'BAD_REQUEST',
  /** Malformed input: null bytes, `..`, drive prefixes, encoded separators. */
  INVALID_PATH: 'INVALID_PATH',
  /** The path resolved outside its configured root. */
  PATH_ESCAPE: 'PATH_ESCAPE',
  /** Symlink cycle encountered while resolving. */
  SYMLINK_LOOP: 'SYMLINK_LOOP',
  /** The OS refused to resolve or read an ancestor. */
  ACCESS_DENIED: 'ACCESS_DENIED',
  /** No root with that id in landrop.config.json. */
  ROOT_NOT_FOUND: 'ROOT_NOT_FOUND',
  /** Write attempted against a root configured `writable: false`. */
  ROOT_READONLY: 'ROOT_READONLY',
  /** Path is inside a root but nothing is there. */
  NOT_FOUND: 'NOT_FOUND',
  /** Asked to read a directory as a file. */
  IS_DIRECTORY: 'IS_DIRECTORY',
  /** Asked to list a file as a directory. */
  NOT_A_DIRECTORY: 'NOT_A_DIRECTORY',
  /** Range header asked for bytes past the end of the file. */
  RANGE_NOT_SATISFIABLE: 'RANGE_NOT_SATISFIABLE',
  /** No thumbnail can be produced: wrong kind, disabled, or ffmpeg absent. */
  THUMB_UNAVAILABLE: 'THUMB_UNAVAILABLE',
  /** Rate limit exceeded. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** Copying or moving a folder into its own descendant. Named by §5. */
  E_RECURSIVE_COPY: 'E_RECURSIVE_COPY',
  /** No job with that id. */
  JOB_NOT_FOUND: 'JOB_NOT_FOUND',
  /** cancel/pause/resume/decide asked of a job in the wrong state. */
  JOB_STATE_INVALID: 'JOB_STATE_INVALID',
  /** The target already exists and the policy does not permit replacing it. */
  ALREADY_EXISTS: 'ALREADY_EXISTS',
  /** A filename that cannot be used: empty, a separator, `.`, `..`, reserved. */
  INVALID_NAME: 'INVALID_NAME',
  /** Archive format not supported for reading or writing. */
  UNSUPPORTED_ARCHIVE: 'UNSUPPORTED_ARCHIVE',
  /** An archive entry tried to write outside the extraction directory. */
  ARCHIVE_ESCAPE: 'ARCHIVE_ESCAPE',
  /** This job cannot be undone, or its 30-second window has closed. */
  NOT_UNDOABLE: 'NOT_UNDOABLE',
  /** Verification after a cross-device copy did not match. */
  VERIFY_FAILED: 'VERIFY_FAILED',
  /** No trash entry with that id. */
  TRASH_NOT_FOUND: 'TRASH_NOT_FOUND',
  /** No upload session with that id, or it was garbage-collected. */
  UPLOAD_NOT_FOUND: 'UPLOAD_NOT_FOUND',
  /** Chunk index out of range, wrong length, or the session is finished. */
  UPLOAD_INVALID: 'UPLOAD_INVALID',
  /** Larger than maxUploadBytes in landrop.config.json. */
  TOO_LARGE: 'TOO_LARGE',
  /** Not every chunk arrived, so there is nothing to assemble yet. */
  UPLOAD_INCOMPLETE: 'UPLOAD_INCOMPLETE',
  /** The file changed since the editor loaded it (§6 stale-write detection). */
  STALE_WRITE: 'STALE_WRITE',
  /** Not decodable as text, or past the 5 MB editor cap. */
  NOT_TEXT: 'NOT_TEXT',
  /** No token, malformed token, expired token, or a revoked device. */
  UNAUTHORIZED: 'UNAUTHORIZED',
  /** Authenticated, but this device's scopes do not cover the request. */
  FORBIDDEN: 'FORBIDDEN',
  /** The pairing PIN was wrong or has rotated away. */
  PAIRING_REJECTED: 'PAIRING_REJECTED',
  /** No device with that id. */
  DEVICE_NOT_FOUND: 'DEVICE_NOT_FOUND',
  /** No share with that token. */
  SHARE_NOT_FOUND: 'SHARE_NOT_FOUND',
  /** The share's expiry has passed. */
  SHARE_EXPIRED: 'SHARE_EXPIRED',
  /** The share is password-gated and no valid unlock was presented. */
  SHARE_LOCKED: 'SHARE_LOCKED',
  /** allowSharing is false in landrop.config.json. */
  SHARING_DISABLED: 'SHARING_DISABLED',
  /** That path is already a favorite. */
  ALREADY_FAVORITE: 'ALREADY_FAVORITE',
  /** No sync pair with that id. */
  SYNC_PAIR_NOT_FOUND: 'SYNC_PAIR_NOT_FOUND',
  /** The two sides of a pair overlap, so syncing them would recurse. */
  SYNC_PAIR_OVERLAPS: 'SYNC_PAIR_OVERLAPS',
  /** landrop.config.json is missing, unparseable or semantically wrong. */
  CONFIG_INVALID: 'CONFIG_INVALID',
  /** Anything unexpected. */
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** HTTP status each code maps to when returned from a route. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  INVALID_PATH: 400,
  IS_DIRECTORY: 400,
  NOT_A_DIRECTORY: 400,
  RANGE_NOT_SATISFIABLE: 416,
  THUMB_UNAVAILABLE: 404,
  RATE_LIMITED: 429,
  E_RECURSIVE_COPY: 400,
  JOB_NOT_FOUND: 404,
  JOB_STATE_INVALID: 409,
  ALREADY_EXISTS: 409,
  INVALID_NAME: 400,
  UNSUPPORTED_ARCHIVE: 400,
  ARCHIVE_ESCAPE: 403,
  NOT_UNDOABLE: 409,
  VERIFY_FAILED: 500,
  TRASH_NOT_FOUND: 404,
  UPLOAD_NOT_FOUND: 404,
  UPLOAD_INVALID: 400,
  TOO_LARGE: 413,
  UPLOAD_INCOMPLETE: 409,
  STALE_WRITE: 409,
  NOT_TEXT: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  PAIRING_REJECTED: 401,
  DEVICE_NOT_FOUND: 404,
  SHARE_NOT_FOUND: 404,
  SHARE_EXPIRED: 410,
  SHARE_LOCKED: 401,
  SHARING_DISABLED: 403,
  ALREADY_FAVORITE: 409,
  SYNC_PAIR_NOT_FOUND: 404,
  SYNC_PAIR_OVERLAPS: 400,
  PATH_ESCAPE: 403,
  SYMLINK_LOOP: 403,
  ACCESS_DENIED: 403,
  ROOT_NOT_FOUND: 404,
  ROOT_READONLY: 403,
  NOT_FOUND: 404,
  CONFIG_INVALID: 500,
  INTERNAL: 500,
};
