# LANDROP — Build Specification

> **How to use this file:** save it as `SPEC.md` in an empty project folder, open Claude Code there, and start with:
> `Read SPEC.md in full. Confirm the stack, then build Phase 1 only. Do not scaffold later phases.`
> After each phase: `Phase N is verified. Build Phase N+1 per SPEC.md.`

---

## 0. Mission

Build **LANDROP** — a self-hosted cross-device file manager. The laptop runs a server exposing whitelisted folders. A phone (Expo app) and any browser on the network act as full clients: browse, preview, copy, cut, paste, move, rename, delete, restore, compress, extract, upload, download, stream, search, and sync — in both directions. Works on LAN with zero configuration, and over any network via Tailscale.

No cloud. No account. No third-party storage. The user's files never leave hardware they own.

---

## 1. Locked technical decisions

Do not substitute these without asking.

| Layer | Choice |
|---|---|
| Runtime | Node 20+, ESM only, no CommonJS |
| Server | Fastify 4 + `@fastify/websocket`, `@fastify/static`, `@fastify/multipart`, `@fastify/rate-limit` |
| Job queue | In-process, own implementation. No Redis, no BullMQ |
| DB | `better-sqlite3` — single `landrop.db` for devices, jobs, favorites, recents, shares, sync index |
| Thumbnails | `sharp` (images), `ffmpeg` via `fluent-ffmpeg` if binary present, else graceful skip |
| Archives | `archiver` (write), `node-stream-zip` + `tar` (read) |
| Discovery | `bonjour-service`, service type `_landrop._tcp` |
| Auth | Device-scoped JWT (`jose`), 90-day expiry, server-side revocation table |
| Web client | React 18 + Vite + TypeScript, `@tanstack/react-virtual`, `zustand` for state. No component library — hand-built |
| Mobile | Expo SDK 51+ dev build (**not** Expo Go), TypeScript, `expo-router`, `react-native-zeroconf`, `expo-file-system`, `expo-media-library`, `expo-document-picker`, `expo-sharing` |
| Shared | `packages/shared` — API types + Zod schemas imported by server, web, and mobile |
| Tests | `vitest` (server + shared), `@playwright/test` (web) |

Monorepo with npm workspaces:

```
landrop/
  packages/shared/      types.ts, schemas.ts, constants.ts
  apps/server/          src/{routes,lib,jobs,db}/
  apps/web/             src/{components,views,hooks,store,styles}/
  apps/mobile/          app/, components/, lib/
  landrop.config.json
  SPEC.md
```

---

## 2. Configuration

`landrop.config.json` at repo root, hot-reloaded on change:

```json
{
  "port": 7420,
  "bindHost": "0.0.0.0",
  "deviceName": "Rizwan-Laptop",
  "roots": [
    { "id": "docs",  "label": "Documents", "path": "/home/r/Documents", "writable": true },
    { "id": "media", "label": "Media",     "path": "/home/r/Videos",    "writable": false }
  ],
  "inbox": "docs/_Inbox",
  "trashDirName": ".landrop-trash",
  "maxUploadBytes": 21474836480,
  "thumbnails": true,
  "allowSharing": true,
  "hiddenFilePatterns": [".DS_Store", "Thumbs.db", "*.tmp"]
}
```

On boot the server prints: LAN URL, tailnet URL if present, a terminal QR code of the pairing URL, and the 6-digit pairing PIN (rotates every 5 minutes).

---

## 3. Security model — non-negotiable

Implement `apps/server/src/lib/fsguard.js` **first**, before any route.

1. Every incoming `(rootId, relPath)` pair resolves through `resolveSafe()`: `path.resolve(root.path, relPath)`, then `fs.realpath` on the deepest existing ancestor, then assert the result starts with `realpath(root.path) + path.sep`. Anything else → `403 PATH_ESCAPE`.
2. Reject raw: null bytes, `..` segments after normalisation, absolute paths in the `path` param, Windows drive prefixes, and UNC paths.
3. Symlinks are resolved, never followed blindly. A symlink pointing outside its root is listed but not readable.
4. Writes (`upload`, `mkdir`, `rename`, `move`, `delete`, `extract`, `save`) require `root.writable === true` → else `403 ROOT_READONLY`.
5. Every request except `/api/pair/*` and `/healthz` requires `Authorization: Bearer <deviceJWT>`. Token carries `deviceId`, `deviceName`, `scopes`.
6. Rate limits: pairing 5/min/IP, ops 60/min/device, listing 300/min/device.
7. All mutating operations append to an audit log (`ops_log` table): timestamp, deviceId, action, paths, result.
8. Public share links are a separate unauthenticated route `/s/:token`, read-only, single-path scoped, expiring, optionally password-gated with bcrypt.

**Write vitest tests covering at minimum:** `../../etc/passwd`, `..%2f..%2fetc`, `/etc/passwd`, `docs/../../secret`, symlink-to-outside, null byte, deeply nested legitimate path, unicode filename, path exactly equal to root, and path that is a prefix-sibling of root (`/home/r/Documents-private`). Every one must be blocked except the legitimate cases.

---

## 4. API surface

All responses `{ ok: true, data }` or `{ ok: false, error: { code, message, detail? } }`. Codes are a shared enum in `packages/shared`.

### Pairing & devices

```
POST   /api/pair/init         { pin, deviceName, platform } -> { deviceId, token }
GET    /api/devices           -> list of paired devices, last seen
DELETE /api/devices/:id       revoke
GET    /api/me                -> device info + server capabilities
```

### Browsing

```
GET /api/roots
GET /api/list?root=&path=&sort=&order=&showHidden=
        -> { entries: Entry[], parent, breadcrumbs, rootWritable }
GET /api/stat?root=&path=     -> full metadata + sha256 (on demand only)
GET /api/search?root=&path=&q=&type=&minSize=&maxSize=&modifiedAfter=&limit=
        -> streamed NDJSON results, cancellable
GET /api/recent?limit=
GET /api/favorites   POST /api/favorites   DELETE /api/favorites/:id
```

`Entry` = `{ name, path, isDir, size, mtime, ctime, mime, ext, isSymlink, hasThumb, childCount? }`

### Reading

```
GET /api/file?root=&path=       stream, MUST support HTTP Range (206) for video/audio seeking
GET /api/thumb?root=&path=&w=   cached JPEG/WebP, keyed by path+mtime+size
GET /api/text?root=&path=       UTF-8 text for editor/preview, 5 MB cap, encoding sniffed
PUT /api/text                   { root, path, content, expectedMtime } — 409 on stale
POST /api/download/zip          { root, paths[] } -> streamed zip, no temp file on disk
```

### Uploading (chunked + resumable)

```
POST   /api/upload/init      { root, path, name, size, chunkSize, clientId } -> { uploadId, receivedChunks[] }
PUT    /api/upload/:id/:n    raw chunk body
POST   /api/upload/:id/done  { conflictPolicy } -> final Entry
DELETE /api/upload/:id       abort + cleanup
GET    /api/upload/:id       -> received chunk map (for resume after app kill)
```

Chunks land in `.landrop-tmp/<uploadId>/`, assembled on `done`, `fsync`, then atomic rename. Partial uploads garbage-collected after 24 h.

### File operations — all async jobs

```
POST /api/ops/copy      { src: Ref[], dest: Ref, conflictPolicy }
POST /api/ops/move      { src: Ref[], dest: Ref, conflictPolicy }
POST /api/ops/rename    { src: Ref, newName }
POST /api/ops/mkdir     { dest: Ref, name }
POST /api/ops/newfile   { dest: Ref, name }
POST /api/ops/delete    { src: Ref[], permanent: boolean }
POST /api/ops/duplicate { src: Ref[] }
POST /api/ops/compress  { src: Ref[], dest: Ref, name, format: "zip"|"tar.gz" }
POST /api/ops/extract   { src: Ref, dest: Ref, intoSubfolder: boolean }
POST /api/ops/checksum  { src: Ref, algo: "sha256"|"md5" }
GET  /api/ops/:jobId
POST /api/ops/:jobId/cancel | /pause | /resume
GET  /api/ops                     active + last 50 finished
```

`Ref = { root, path }`. **Copy and move work across roots.** Same-filesystem move uses `fs.rename`; cross-device falls back to copy-then-verify-then-unlink.

### Trash

```
GET  /api/trash
POST /api/trash/restore { ids[] }
POST /api/trash/empty
```

Trash stores original path in a sidecar row so restore is exact. Trash lives inside the root it came from.

### Cross-device clipboard & push

```
GET  /api/clipboard
POST /api/clipboard   { kind: "files"|"text", items, mode: "copy"|"cut", sourceDevice }
DELETE /api/clipboard
POST /api/send        { toDeviceId, refs[] }   push notification to another device
```

### Sharing

```
POST   /api/share   { root, path, expiresInHours, password?, allowDownload }
GET    /api/shares
DELETE /api/shares/:token
GET    /s/:token                     public landing page + download
```

### Realtime

```
WS /ws
  server -> client: fs.changed, job.progress, job.done, job.failed,
                    clipboard.updated, device.joined, device.left, share.hit
  client -> server: watch.subscribe { root, path }, watch.unsubscribe, ping
```

Filesystem watching via `chokidar`, debounced 250 ms, scoped to directories a client is actively viewing.

---

## 5. Operation semantics — get these exactly right

**Conflict policy** applies to copy, move, upload, extract: `"ask" | "skip" | "rename" | "overwrite" | "keepNewer"`. When `"ask"`, the job pauses at state `awaiting_decision` and emits the conflicting pair over WS; the client answers with `{ decision, applyToAll }`. `"rename"` produces `file (2).ext`, incrementing.

**Cut/paste** is a move. The cut source stays visible but renders at 45% opacity until the paste completes or the clipboard is cleared. Pasting into the same directory as the cut source is a no-op, not an error.

**Copy into itself** — copying a folder into its own descendant must be detected and rejected with `E_RECURSIVE_COPY` before any bytes move.

**Every job** reports `{ id, kind, state, totalBytes, movedBytes, totalItems, doneItems, currentPath, bytesPerSec, etaSeconds, errors[] }`. Jobs are resumable across server restart where the operation allows it. A job with per-item failures completes as `partial` and lists every failure — it never silently drops files.

**Deletes default to trash.** Permanent delete requires an explicit flag and a typed confirmation in the UI for more than 10 items or more than 1 GB.

**Undo:** the last completed job is undoable for 30 seconds where reversible (move → move back, delete → restore from trash, rename → rename back). Copy and overwrite are not undoable and the UI must say so before executing.

---

## 6. Web UI specification

### Layout

Three regions, CSS grid, fully responsive down to 360 px.

```
┌──────────┬──────────────────────────────────────────┐
│          │  breadcrumb / search / view / sort       │
│ sidebar  ├──────────────────────────────────────────┤
│          │                                          │
│ roots    │   FILE PANE (list · grid · gallery)      │
│ favs     │   virtualised, 50k entries at 60fps      │
│ recent   │                                          │
│ trash    │                                          │
│ devices  ├──────────────────────────────────────────┤
│          │  ▸ TRANSFER BAY  (persistent, collapsible)│
└──────────┴──────────────────────────────────────────┘
```

On mobile widths the sidebar becomes a slide-over and the transfer bay collapses to a single-line summary that expands on tap.

### Views

- **List** — name, size, modified, type. Resizable, sortable, re-orderable columns; column choice persisted.
- **Grid** — thumbnails, 3 density steps.
- **Gallery** — large previews, keyboard-navigable, for image/video folders.

### Selection

Click, `Ctrl/Cmd+click` toggle, `Shift+click` range, `Ctrl+A` all, `Esc` clear, marquee drag-select on empty space. Selection count and total size shown in the status line.

### Context menu (right-click / long-press)

Open · Open in new tab · Preview · **Copy** · **Cut** · **Paste** · Paste into folder · Duplicate · Rename · Move to… · Copy to… · Compress… · Extract here · Delete · Delete permanently · Download · Download as zip · Copy path · Copy public link · Send to device ▸ · Add to favorites · Properties

Menu items disable — never hide — when unavailable, with a tooltip saying why.

### Keyboard shortcuts (full set, discoverable via `?`)

```
Ctrl/Cmd+C copy      Ctrl+X cut        Ctrl+V paste
F2 rename            Delete → trash    Shift+Delete permanent
Ctrl+A select all    Ctrl+D duplicate  Ctrl+Z undo last op
Ctrl+F search here   Ctrl+Shift+F search all roots
Enter open           Backspace / Alt+← up a level
Alt+→ forward        Ctrl+N new folder  Ctrl+Shift+N new file
Ctrl+1/2/3 list/grid/gallery            Ctrl+H toggle hidden
Space quick-look     Ctrl+I properties  Ctrl+U upload
J/K or ↑↓ move       Home/End           / focus search
Ctrl+, settings      ? shortcut sheet
```

### Drag & drop

- OS files onto the pane → upload to current folder
- Internal drag onto a folder row → move (hold `Alt` → copy); folder row highlights and auto-expands after 800 ms hover
- Drag onto a sidebar root or favorite → move/copy there
- Drag out of the browser → native download where the platform supports it

### Preview / quick-look

Images (pan + zoom + rotate), video and audio (native player, seeks via Range), PDF (`pdf.js`), text and code (`CodeMirror 6`, syntax-highlighted, **editable and saveable**), Markdown (rendered + source toggle), archives (list contents without extracting), fallback card with size, type, and download for everything else. `←`/`→` steps through siblings without closing.

### Inline editing

Rename is inline on the row with the extension pre-deselected. Text editing opens in the preview pane with a dirty indicator, `Ctrl+S` to save, and stale-write detection via `expectedMtime` → conflict dialog offering Overwrite / Save a copy / Discard.

### Search

Debounced 200 ms, streams results as they arrive with a live count and a cancel button, filter chips for type / size / date, and a "search everywhere" toggle that spans all roots.

### Upload

Drop zone, file picker, folder picker (`webkitdirectory`), and paste-from-clipboard (`Ctrl+V` with image data creates a timestamped PNG). Per-file progress in the transfer bay, pause/resume/retry, automatic resume after a refresh via `localStorage` upload IDs.

---

## 7. Signature element — the Transfer Bay

This is the one thing the app is remembered by. Build it with more care than anything else.

A persistent rail along the bottom. Every active operation is a **strip** — modelled on an air-traffic-control paper flight strip: a fixed-height horizontal card, left-aligned operation glyph, source path → destination path in the mono face, live byte counter and rate right-aligned in tabular figures, and a **hairline progress rule that fills along the strip's own bottom border** rather than a separate progress bar. Strips stack newest-on-top, at most four visible with a `+n more` roll-up.

- Paused strips desaturate to ink-30%.
- Failed strips flip their left edge to the signal colour and expose Retry / Skip / Show error.
- Completed strips hold for 4 seconds showing the final duration and rate, then slide out.
- The whole bay collapses to a one-line aggregate: `3 operations · 1.2 GB · 04:11 remaining`.

Motion budget: strip entry/exit only, 180 ms, `cubic-bezier(.2,.7,.3,1)`. Nothing else in the app animates except hover states and the preview overlay fade. Respect `prefers-reduced-motion` — replace slides with instant state changes.

---

## 8. Design system

**Direction: engineering drawing.** The reference is a drafting table and a cyanotype print, not a consumer cloud app. Dense, precise, quiet, with every number in a tabular mono face. Ship both themes; light is the default.

Do **not** produce: warm cream + high-contrast serif + terracotta accent; near-black + a single acid-green accent; hairline-ruled newspaper columns. Those are current AI-design defaults and they are not this brief.

```css
/* Light — "drafting" */
--ground:    #E9E7E0;   /* paper */
--panel:     #F7F6F2;   /* work surface */
--rule:      #C6C3B8;   /* pencil rule */
--ink:       #14181B;   /* primary text */
--ink-muted: #5C6469;
--cyano:     #1E4E8C;   /* primary action, selection, links */
--cyano-wash:#C9D6E8;   /* selection fill, drop target */
--signal:    #B84A16;   /* in-flight transfers, destructive confirm */

/* Dark — "night bench" */
--ground:    #131619;
--panel:     #1A1F23;
--rule:      #2C3339;
--ink:       #E6E4DD;
--ink-muted: #8A9299;
--cyano:     #6FA3E0;
--cyano-wash:#1E3550;
--signal:    #E2743C;
```

**Type**

- Display / headers / eyebrows — **Archivo**, weight 600, slightly expanded, `letter-spacing: .04em`, uppercase for eyebrows only
- Body / UI — **IBM Plex Sans**, 400/500, `14px` base, `1.45` line height
- Data — **IBM Plex Mono**, `font-variant-numeric: tabular-nums`, used for every size, path, timestamp, checksum, and byte counter without exception

**Geometry** — 4 px radius maximum, 1 px rules in `--rule`, no shadows anywhere except the preview overlay and context menu (single soft `0 8px 24px rgba(20,24,27,.18)`). 8 px spacing scale. Row height 34 px in list view.

**Quality floor, unannounced:** responsive to 360 px, visible `:focus-visible` outlines in `--cyano`, full keyboard operability, `aria-live` on the transfer bay, `prefers-reduced-motion` honoured, contrast ≥ 4.5:1 throughout.

### Interface copy

Active voice, sentence case, no exclamation marks, no apologies. A control names exactly what happens and keeps that name through the flow — the button says **Move**, the toast says **Moved**.

- Empty folder: `Nothing here yet.` + `Upload files` and `New folder` actions
- No search results: `No matches for "backup" in Documents.` + `Search all roots`
- Disconnected: `Lost connection to Rizwan-Laptop. Retrying…` with a live retry counter
- Read-only root: `Media is read-only. Change it in landrop.config.json to allow writes.`
- Permission failure: name the file and the reason, offer Skip / Retry / Skip all

---

## 9. Mobile app (Expo)

Requires a dev build — `react-native-zeroconf` does not run in Expo Go. Configure `eas.json` with a `development` profile in Phase 6.

**Screens:** Discover → Browse → Preview → Transfers → Settings.

- **Discover** — zeroconf scan lists LAN servers by `deviceName`; manual IP entry; QR scan for pairing; remembers paired servers and auto-connects.
- **Browse** — same list/grid views, pull-to-refresh, long-press for the full context menu in a bottom sheet, multi-select mode via long-press, breadcrumb chips.
- **Preview** — image pinch-zoom, video with Range streaming, PDF, text.
- **Downloads** — save to app storage, or to Photos/Downloads via `expo-media-library`, or straight to the OS share sheet.
- **Push to laptop** — document picker (multi), photo picker (multi), plus a **share-target** so the phone's own share sheet can send into LANDROP from any app. Uploads go to the configured inbox, chunked and resumable, continuing in the background.
- **Offline pins** — mark files to keep locally; they re-verify by mtime on reconnect.
- **Cross-device clipboard** — copy on the phone, paste in the browser, and the reverse.

All operation endpoints are shared with the web client. The mobile app is a full peer, not a viewer.

---

## 10. Sync engine (Phase 8)

Named folder pairs, each `{ localRoot+path, remoteDeviceId+root+path, mode }` where mode is `push | pull | two-way`.

Index in SQLite: path, size, mtime, sha256 (computed lazily, only on conflict). Delta pass compares size and mtime with a 2-second tolerance for filesystem granularity. Two-way conflicts produce `name (conflict from Rizwan-Phone 2026-07-27).ext` — never an overwrite, never a silent loss.

Deletions do **not** propagate unless explicitly enabled per pair. Always offer `--dry-run` and show the full plan before executing.

---

## 11. Remote access (Phase 9)

Document Tailscale setup in the README: install on both devices, bind the server to the tailnet interface, issue HTTPS via `tailscale cert`, and confirm mDNS discovery falls back to the saved tailnet hostname when no LAN peer is found. Do not build a custom relay, do not require port forwarding, and do not use dynamic DNS.

---

## 12. Performance targets

- Directory with 50,000 entries: first paint under 400 ms, scroll stays at 60 fps (virtualised rows, thumbnails lazy-loaded only when in view)
- LAN transfer must reach at least 80% of raw `scp` throughput on the same hardware
- Thumbnail cache on disk keyed by `path+mtime+size`, generated in a worker pool sized to `cpus-1`, evicted LRU above 500 MB
- Listing responses gzip-compressed; `stat` is separate from `list` so a listing never blocks on hashing

---

## 13. Testing requirements

- `fsguard` — the full traversal matrix from §3, no exceptions
- Conflict policy matrix — all five policies × copy/move/upload/extract
- Upload resume — kill mid-transfer, resume, assert byte-exact sha256
- Cross-root move on differing filesystems — assert copy-verify-unlink and that the source survives a failed verify
- Recursive-copy rejection
- Trash round-trip: delete → restore → exact original path
- Playwright: pair, browse, multi-select, cut, paste into another root, watch the transfer bay, undo

---

## 14. Build order

Build and verify one phase at a time. Do not scaffold ahead.

1. `fsguard` + config loader + tests. Nothing else.
2. Server: roots, list, stat, file with Range, thumbnails, search.
3. Job engine + all `/api/ops` endpoints + trash. Conflict handling complete.
4. Chunked resumable upload + zip download.
5. Web client: layout, three views, selection, context menu, keyboard shortcuts, drag & drop, preview, transfer bay. Full design system applied.
6. Auth: pairing PIN, QR, device JWTs, revocation. mDNS advertisement. WebSocket live updates.
7. Expo app: discovery, pairing, browse, preview, download, upload queue, share target.
8. Cross-device clipboard, send-to-device, public share links.
9. Sync engine, then Tailscale documentation.

## 15. Definition of done

- [ ] No path outside a configured root is reachable by any endpoint, proven by tests
- [ ] Copy, cut, paste, move, rename, duplicate, delete, restore, compress, extract all work within and across roots, from web and mobile
- [ ] A 4 GB file uploads, survives an app kill at 50%, and resumes to a byte-exact match
- [ ] A 50k-entry folder scrolls smoothly
- [ ] Every destructive action is either undoable for 30 seconds or gated behind typed confirmation
- [ ] The app is fully operable from the keyboard alone
- [ ] Phone and laptop each push files to the other with no manual IP entry on the same LAN
- [ ] It still works over Tailscale from mobile data with no config change
