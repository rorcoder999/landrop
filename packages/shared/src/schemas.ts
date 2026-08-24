import { z } from 'zod';
import {
  ARCHIVE_FORMATS,
  CHECKSUM_ALGOS,
  CLIPBOARD_MODES,
  CONFLICT_DECISIONS,
  CONFLICT_POLICIES,
  DEFAULT_BIND_HOST,
  DEFAULT_RECENT_LIMIT,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_HIDDEN_FILE_PATTERNS,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_PORT,
  DEFAULT_SEARCH_LIMIT,
  DEFAULT_THUMB_WIDTH,
  DEFAULT_TRASH_DIR_NAME,
  DEVICE_PLATFORMS,
  PIN_LENGTH,
  MAX_CHUNK_SIZE,
  MAX_CLIPBOARD_TEXT,
  MAX_RECENT_LIMIT,
  MAX_REL_PATH_LENGTH,
  MAX_SEARCH_LIMIT,
  MIN_CHUNK_SIZE,
  SHARE_DEFAULT_EXPIRY_HOURS,
  SHARE_MAX_EXPIRY_HOURS,
  SYNC_MODES,
  ROOT_ID_PATTERN,
  SEARCH_TYPES,
  SORT_KEYS,
  SORT_ORDERS,
} from './constants.js';

/** A single whitelisted folder the server exposes. */
export const RootConfigSchema = z
  .object({
    id: z
      .string()
      .regex(
        ROOT_ID_PATTERN,
        'root id must start alphanumeric and contain only letters, digits, "-" or "_" (max 32)',
      ),
    label: z.string().min(1).max(64),
    path: z.string().min(1),
    writable: z.boolean().default(false),
  })
  .strict();

/**
 * The trash directory is created inside each root, so it has to be a single
 * plain segment — not a path, not a traversal.
 */
const TrashDirNameSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !/[\\/]/.test(v), 'trashDirName must be a single directory name')
  .refine((v) => !/^\.{1,2}$/.test(v), 'trashDirName must not be "." or ".."');

/**
 * `inbox` points at a folder inside a root, written as `<rootId>/<relative/path>`.
 * The root must exist and be writable; the folder itself is created on demand.
 */
const InboxSchema = z
  .string()
  .min(1)
  .refine((v) => !v.includes('\0'), 'inbox must not contain null bytes')
  .refine((v) => v.split(/[\\/]/).every((s) => s !== '..'), 'inbox must not contain ".." segments');

export const ConfigSchema = z
  .object({
    port: z.number().int().min(1).max(65535).default(DEFAULT_PORT),
    bindHost: z.string().min(1).default(DEFAULT_BIND_HOST),
    deviceName: z.string().min(1).max(64),
    roots: z.array(RootConfigSchema).min(1, 'configure at least one root'),
    inbox: InboxSchema.optional(),
    trashDirName: TrashDirNameSchema.default(DEFAULT_TRASH_DIR_NAME),
    maxUploadBytes: z.number().int().positive().default(DEFAULT_MAX_UPLOAD_BYTES),
    thumbnails: z.boolean().default(true),
    /**
     * Screen sharing is the one feature here that hands over more than files,
     * so it is off unless asked for, and controlling the desktop is a second
     * switch on top of watching it.
     */
    remoteDesktop: z
      .object({
        enabled: z.boolean().default(false),
        allowInput: z.boolean().default(false),
        /*
         * Defaults tuned for the LAN this app is built for (§0), not for a
         * worst case. Measured on a 1707x1067 desktop: 1600 wide at quality 70
         * costs ~24 ms a frame, so 15 fps is comfortably inside what one
         * PowerShell process can produce, at roughly 15 Mbps.
         *
         * Lower `maxWidth` first if the link is the constraint — it drops
         * bytes quadratically, where `quality` gives up detail linearly.
         */
        maxWidth: z.number().int().min(320).max(3840).default(1600),
        quality: z.number().int().min(20).max(95).default(70),
        /**
         * A ceiling to aim at, not a promise — see the README for what the
         * pipeline actually reaches and why.
         *
         * The cap was 30 and that was the binding constraint at small sizes:
         * 854 wide encodes in 1.7 ms and could go far faster than 30 if the
         * grab allowed. It does not, on this machine, but the number should
         * not be the thing stopping it.
         */
        fps: z.number().int().min(1).max(60).default(15),
        /**
         * Desktop audio, alongside the picture.
         *
         * The only switch here that defaults *on*, and the reason is what it
         * is a switch over: `enabled` is already false, so this cannot turn
         * anything on by itself — it only decides whether a desktop you have
         * already agreed to show also has sound. A muted screen share is the
         * surprising outcome, not the safe one.
         *
         * Nothing is captured until a viewer presses Sound, and the capture
         * stops with the last listener, so an unheard stream costs nothing.
         */
        audio: z.boolean().default(true),
      })
      .strict()
      .default({}),
    allowSharing: z.boolean().default(true),
    hiddenFilePatterns: z.array(z.string()).default([...DEFAULT_HIDDEN_FILE_PATTERNS]),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    cfg.roots.forEach((root, i) => {
      const key = root.id.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['roots', i, 'id'],
          message: `duplicate root id "${root.id}"`,
        });
      }
      seen.add(key);
    });

    if (cfg.inbox) {
      const rootId = cfg.inbox.split(/[\\/]/)[0] ?? '';
      if (!cfg.roots.some((r) => r.id.toLowerCase() === rootId.toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['inbox'],
          message: `inbox references unknown root "${rootId}"`,
        });
      }
    }
  });

/** `{ root, path }` — how every API call names a file or folder. */
export const RefSchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    path: z.string().default(''),
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Operation bodies (§4)
 *
 * A filename is not a path: `newName`, `mkdir` and `compress` names must be a
 * single segment. Anything containing a separator or a dot-segment is rejected
 * here, before fsguard ever sees it, so the error names the real problem.
 * ------------------------------------------------------------------ */

const NameSchema = z
  .string()
  .min(1, 'name is required')
  .max(255, 'name is too long')
  .refine((v) => !/[\\/]/.test(v), 'name must not contain a path separator')
  .refine((v) => v !== '.' && v !== '..', 'name must not be "." or ".."')
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'name must not contain control characters')
  .refine((v) => v.trim() === v, 'name must not start or end with whitespace');

const ConflictPolicySchema = z.enum(CONFLICT_POLICIES).default('ask');
const SrcListSchema = z.array(RefSchema).min(1, 'select at least one item').max(10_000);

export const CopyBodySchema = z
  .object({ src: SrcListSchema, dest: RefSchema, conflictPolicy: ConflictPolicySchema })
  .strict();

export const MoveBodySchema = CopyBodySchema;

export const RenameBodySchema = z.object({ src: RefSchema, newName: NameSchema }).strict();

export const MkdirBodySchema = z.object({ dest: RefSchema, name: NameSchema }).strict();

export const NewFileBodySchema = z.object({ dest: RefSchema, name: NameSchema }).strict();

export const DeleteBodySchema = z
  .object({
    src: SrcListSchema,
    /** §5: deletes go to trash unless this is explicitly true. */
    permanent: z.boolean().default(false),
  })
  .strict();

export const DuplicateBodySchema = z.object({ src: SrcListSchema }).strict();

export const CompressBodySchema = z
  .object({
    src: SrcListSchema,
    dest: RefSchema,
    name: NameSchema,
    format: z.enum(ARCHIVE_FORMATS).default('zip'),
    conflictPolicy: ConflictPolicySchema,
  })
  .strict();

export const ExtractBodySchema = z
  .object({
    src: RefSchema,
    dest: RefSchema,
    intoSubfolder: z.boolean().default(true),
    conflictPolicy: ConflictPolicySchema,
  })
  .strict();

export const ChecksumBodySchema = z
  .object({ src: RefSchema, algo: z.enum(CHECKSUM_ALGOS).default('sha256') })
  .strict();

/** Answer to a job sitting at `awaiting_decision`. */
export const DecisionBodySchema = z
  .object({
    decision: z.enum(CONFLICT_DECISIONS),
    /** Apply to every remaining conflict in this job without asking again. */
    applyToAll: z.boolean().default(false),
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Uploads and downloads (§4)
 * ------------------------------------------------------------------ */

export const UploadInitBodySchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    /** Destination *folder*, relative to the root. */
    path: z.string().max(MAX_REL_PATH_LENGTH).default(''),
    name: NameSchema,
    size: z.number().int().nonnegative(),
    chunkSize: z
      .number()
      .int()
      .min(MIN_CHUNK_SIZE)
      .max(MAX_CHUNK_SIZE)
      .default(DEFAULT_CHUNK_SIZE),
    /**
     * Stable per-file id chosen by the client. It is what lets a phone that was
     * killed mid-transfer find its own half-finished upload again without
     * having kept the uploadId.
     */
    clientId: z.string().min(1).max(128).optional(),
  })
  .strict();

export const UploadDoneBodySchema = z
  .object({ conflictPolicy: z.enum(CONFLICT_POLICIES).default('rename') })
  .strict();

/* ------------------------------------------------------------------ *
 * Pairing (§4)
 * ------------------------------------------------------------------ */

export const PairInitBodySchema = z
  .object({
    /** Six digits, as printed on the server's terminal. */
    pin: z
      .string()
      .trim()
      .regex(new RegExp(`^\\d{${PIN_LENGTH}}$`), `the PIN is ${PIN_LENGTH} digits`),
    deviceName: z.string().trim().min(1).max(64),
    platform: z.enum(DEVICE_PLATFORMS).default('other'),
  })
  .strict();

/** One frame from a client over the WebSocket. */
export const ClientMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('watch.subscribe'),
      root: z.string().regex(ROOT_ID_PATTERN),
      path: z.string().max(MAX_REL_PATH_LENGTH).default(''),
    })
    .strict(),
  z
    .object({
      type: z.literal('watch.unsubscribe'),
      root: z.string().regex(ROOT_ID_PATTERN).optional(),
      path: z.string().max(MAX_REL_PATH_LENGTH).optional(),
    })
    .strict(),
  z.object({ type: z.literal('ping') }).strict(),

  /*
   * Screen sharing. Frames travel as binary on the same socket; these are the
   * control messages beside them.
   *
   * Pointer coordinates are normalised 0..1 rather than pixels: the client is
   * looking at a scaled JPEG and has no idea what the real desktop resolution
   * is, and sending pixels would put the pointer in the wrong place the moment
   * either side resized.
   */
  z.object({ type: z.literal('screen.start') }).strict(),
  z.object({ type: z.literal('screen.stop') }).strict(),
  /**
   * How many pixels of width this viewer can actually show. The capture runs
   * at the largest width any viewer asked for — see ScreenShare.requestWidth.
   */
  z.object({ type: z.literal('screen.size'), width: z.number().int().min(320).max(3840) }).strict(),
  /**
   * Turn desktop audio on or off for this viewer alone. One capture is shared
   * the way the picture is, and it runs only while somebody is listening.
   */
  z.object({ type: z.literal('screen.audio'), on: z.boolean() }).strict(),
  /**
   * The far machine's clipboard.
   *
   * `push` sets it from this viewer's, `pull` asks for it back. Both need
   * `allowInput`: whoever can drive that keyboard can already read anything on
   * the machine, but somebody who can only *watch* agreed to be seen and not
   * read, and the clipboard is exactly the kind of thing a password manager
   * puts there for thirty seconds.
   */
  z
    .object({
      type: z.literal('screen.clipboard'),
      action: z.enum(['push', 'pull']),
      text: z.string().max(65_536).optional(),
    })
    .strict(),
  /**
   * Settings that belong to the capture rather than to a viewer.
   *
   * There is one capture for everybody, so these are shared the way the
   * picture is: the last person to change one changes it for everyone
   * watching. That is deliberate for `paused`, which is "stop showing my
   * screen" and would be worth very little if it only stopped showing it to
   * one of three people.
   */
  z
    .object({
      type: z.literal('screen.settings'),
      quality: z.number().int().min(20).max(95).optional(),
      /** A display id from `screen.state`, or `all`. */
      monitor: z.string().max(64).optional(),
      paused: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('screen.input'),
      do: z.enum(['move', 'nudge', 'down', 'up', 'wheel', 'key', 'text', 'release']),
      x: z.number().min(0).max(1).optional(),
      y: z.number().min(0).max(1).optional(),
      /** 0 left, 1 middle, 2 right, 3 and 4 the side buttons. */
      button: z.number().int().min(0).max(4).optional(),
      /**
       * Relative movement, in desktop pixels, for trackpad mode.
       *
       * Fractional on purpose: the viewer applies an acceleration curve, and
       * below the slow end of it a careful drag moves less than a pixel per
       * event. The server accumulates the remainder rather than rounding it
       * away, which is what makes single-pixel placement possible at all.
       */
      dx: z.number().min(-8000).max(8000).optional(),
      dy: z.number().min(-8000).max(8000).optional(),
      /** Wheel movement in Windows notches x120, vertical then horizontal. */
      delta: z.number().int().min(-3000).max(3000).optional(),
      hdelta: z.number().int().min(-3000).max(3000).optional(),
      key: z.string().max(24).optional(),
      /**
       * `KeyboardEvent.code` — the physical key, independent of layout.
       *
       * `key` alone cannot serve both jobs: it is the character the layout
       * produces, which is what typing needs and what a shortcut must not use.
       * Ctrl+C on a French keyboard reports `key: 'c'` and `code: 'KeyC'`; on a
       * Dvorak one the same physical key reports `key: 'j'`. The server types
       * from `key` and binds shortcuts from `code`.
       */
      code: z.string().max(24).optional(),
      /**
       * Which modifiers the viewer believes are held: 1 shift, 2 control,
       * 4 alt, 8 meta.
       *
       * Sent with every key so the server can reconcile rather than replay. A
       * modifier's keyup is the event most likely to be lost — Alt+Tab moves
       * focus out of the page and the up never arrives — and a modifier stuck
       * down on someone else's desktop is not a small bug.
       */
      mods: z.number().int().min(0).max(15).optional(),
      /**
       * A run of characters to type, for a soft keyboard or an IME.
       *
       * A phone does not report keys. Android's keyboard sends every ordinary
       * character as `Unidentified`, and predictive text replaces whole words
       * at once, so there is nothing to map to a virtual-key code — the text
       * itself is the only faithful thing to send.
       */
      text: z.string().max(256).optional(),
      state: z.enum(['down', 'up']).optional(),
    })
    .strict(),
]);

/* ------------------------------------------------------------------ *
 * Clipboard, send and shares (§4)
 * ------------------------------------------------------------------ */

export const ClipboardBodySchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('files'),
        items: z.array(RefSchema).min(1).max(10_000),
        mode: z.enum(CLIPBOARD_MODES).default('copy'),
        sourceDevice: z.string().max(64).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('text'),
        items: z.array(z.string().max(MAX_CLIPBOARD_TEXT)).min(1).max(16),
        mode: z.enum(CLIPBOARD_MODES).default('copy'),
        sourceDevice: z.string().max(64).optional(),
      })
      .strict(),
  ]);

export const SendBodySchema = z
  .object({
    toDeviceId: z.string().min(1).max(64),
    refs: z.array(RefSchema).min(1).max(1000),
    /** Optional one-line note shown with the push. */
    note: z.string().max(256).optional(),
  })
  .strict();

export const ShareCreateBodySchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    path: z.string().max(MAX_REL_PATH_LENGTH).default(''),
    /** Null means it never expires, which has to be asked for explicitly. */
    expiresInHours: z
      .number()
      .int()
      .positive()
      .max(SHARE_MAX_EXPIRY_HOURS)
      .nullable()
      .default(SHARE_DEFAULT_EXPIRY_HOURS),
    password: z.string().min(4).max(128).optional(),
    allowDownload: z.boolean().default(true),
  })
  .strict();

export const ShareUnlockBodySchema = z
  .object({ password: z.string().min(1).max(128) })
  .strict();

export const FavoriteBodySchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    path: z.string().max(MAX_REL_PATH_LENGTH).default(''),
    label: z.string().min(1).max(64).optional(),
  })
  .strict();

export const RecentQuerySchema = z
  .object({
    limit: z.coerce.number().int().positive().max(MAX_RECENT_LIMIT).default(DEFAULT_RECENT_LIMIT),
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Sync (§10)
 * ------------------------------------------------------------------ */

export const SyncPairBodySchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    localRoot: z.string().regex(ROOT_ID_PATTERN),
    localPath: z.string().max(MAX_REL_PATH_LENGTH).default(''),
    remoteRoot: z.string().regex(ROOT_ID_PATTERN),
    remotePath: z.string().max(MAX_REL_PATH_LENGTH).default(''),
    mode: z.enum(SYNC_MODES).default('two-way'),
    /** §10: deletions do not propagate unless explicitly enabled per pair. */
    propagateDeletes: z.boolean().default(false),
    enabled: z.boolean().default(true),
  })
  .strict();

export const SyncPairPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    mode: z.enum(SYNC_MODES).optional(),
    propagateDeletes: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const TextQuerySchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    path: z.string().max(MAX_REL_PATH_LENGTH).optional().default(''),
  })
  .strict();

export const TextSaveBodySchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    path: z.string().min(1).max(MAX_REL_PATH_LENGTH),
    content: z.string(),
    /**
     * The mtime the editor loaded. A mismatch means someone else wrote the file
     * meanwhile, and the save is refused with 409 rather than silently winning.
     */
    expectedMtime: z.number().int().nonnegative(),
  })
  .strict();

export const DownloadZipBodySchema = z
  .object({
    root: z.string().regex(ROOT_ID_PATTERN),
    paths: z.array(z.string().max(MAX_REL_PATH_LENGTH)).min(1).max(10_000),
    /** Optional archive filename; one is derived from the selection if absent. */
    name: NameSchema.optional(),
  })
  .strict();

export const TrashRestoreBodySchema = z
  .object({ ids: z.array(z.string().min(1)).min(1).max(10_000) })
  .strict();

/* ------------------------------------------------------------------ *
 * Query schemas
 *
 * Query strings arrive as strings, so these coerce. `z.coerce.boolean()`
 * is useless here — it is just truthiness, so the string "false" would
 * come back `true`. Hence the explicit preprocessor.
 * ------------------------------------------------------------------ */

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);
const FALSY = new Set(['0', 'false', 'no', 'off', '']);

const boolQuery = (fallback: boolean) =>
  z.preprocess((v) => {
    if (v === undefined || v === null) return fallback;
    if (typeof v === 'boolean') return v;
    const s = String(v).toLowerCase();
    if (TRUTHY.has(s)) return true;
    if (FALSY.has(s)) return false;
    return v; // fall through to z.boolean() and fail with a clear message
  }, z.boolean());

const rootQuery = z.string().regex(ROOT_ID_PATTERN, 'unknown or malformed root id');
/** Left unvalidated here on purpose — fsguard owns path syntax. */
const pathQuery = z.string().max(MAX_REL_PATH_LENGTH).optional().default('');

export const ListQuerySchema = z
  .object({
    root: rootQuery,
    path: pathQuery,
    sort: z.enum(SORT_KEYS).default('name'),
    order: z.enum(SORT_ORDERS).default('asc'),
    showHidden: boolQuery(false),
  })
  .strict();

export const StatQuerySchema = z
  .object({
    root: rootQuery,
    path: pathQuery,
    /** sha256 is opt-in: §12 keeps listing from ever blocking on hashing. */
    hash: boolQuery(false),
  })
  .strict();

/**
 * `<img src>`, `<video src>` and a download anchor cannot set an Authorization
 * header, so these two routes also accept the device token in the query string.
 * The auth hook reads it; the schema only has to stop `.strict()` rejecting it.
 */
const tokenQuery = z.string().optional();

export const FileQuerySchema = z
  .object({
    root: rootQuery,
    path: pathQuery,
    /** Content-Disposition: attachment instead of inline. */
    download: boolQuery(false),
    token: tokenQuery,
  })
  .strict();

export const ThumbQuerySchema = z
  .object({
    root: rootQuery,
    path: pathQuery,
    w: z.coerce.number().int().positive().max(4096).default(DEFAULT_THUMB_WIDTH),
    token: tokenQuery,
  })
  .strict();

export const SearchQuerySchema = z
  .object({
    root: rootQuery,
    path: pathQuery,
    q: z.string().min(1, 'q is required').max(256),
    type: z.enum(SEARCH_TYPES).default('any'),
    minSize: z.coerce.number().int().nonnegative().optional(),
    maxSize: z.coerce.number().int().nonnegative().optional(),
    modifiedAfter: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().positive().max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT),
    showHidden: boolQuery(false),
  })
  .strict()
  .refine(
    (v) => v.minSize === undefined || v.maxSize === undefined || v.minSize <= v.maxSize,
    { message: 'minSize must not exceed maxSize', path: ['minSize'] },
  );
