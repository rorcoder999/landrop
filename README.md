# LANDROP

Self-hosted cross-device file manager. The laptop runs a server exposing whitelisted
folders; a phone and any browser on the network act as full clients. No cloud, no
account, no third-party storage.

Build order and full requirements live in [SPEC.md](SPEC.md).

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | `fsguard` + config loader + tests | **done** |
| 2 | Server: roots, list, stat, file with Range, thumbnails, search | **done** |
| 3 | Job engine, `/api/ops`, trash | **done** |
| 4 | Chunked resumable upload, zip download | **done** |
| 5 | Web client | **done** |
| 6 | Auth, pairing, mDNS, WebSocket | **done** |
| 7 | Expo app | **written, not run** — see below |
| 8 | Clipboard, send-to-device, share links | **done** |
| 9 | Sync engine, Tailscale | **done** |

Nothing beyond the current phase is scaffolded — no placeholder routes, no empty
directories waiting to be filled.

§15's two measurable claims have been measured on this machine rather than
argued from the design:

- **A 4 GiB upload survives a kill at 50% and resumes byte-exact.**
  512 chunks, `SIGKILL` at chunk 256, restart, rejoin by `clientId`, send the
  rest. The server's digest, a fresh hash of the file on disk, and one computed
  from the bytes that were generated all agree. `npm run verify:resume`.
- **A 50k-entry folder scrolls at 60fps.** 301 sampled frames, median 16.7 ms,
  p95 16.7 ms, with fewer than 100 row nodes in the DOM throughout.
  `e2e/scale.spec.ts`.

The one item still undemonstrated is phone→laptop push, because the Expo app has
never run on a device — see the mobile section.

## Requirements

Node 22.5 or newer, ESM only. Node 23.4+ is smoothest — see the SQLite note below.

### A substitution from the spec: SQLite

§1 specifies `better-sqlite3`. It could not be installed: recent majors ship no
prebuilt binary for current Node on Windows, and building from source needs a full
Visual Studio C++ toolchain. LANDROP uses Node's built-in `node:sqlite` instead —
no compiler, ever, and a nearly identical synchronous API.

The whole substitution lives in [driver.js](apps/server/src/db/driver.js). Swapping
back is an edit to `openDatabase` alone.

The cost is the Node floor: `node:sqlite` needs 22.5+, and is unflagged only from
23.4 onward. On 22.5–23.3 run the server with `--experimental-sqlite`.

## Setup

```bash
npm install
```

`@landrop/shared` is TypeScript; the server is plain ESM JavaScript that imports it.
Tests resolve the alias to source, so no build is needed to run them. Building is
only needed to run server code under plain `node`:

```bash
npm run build
```

## Running the server

```bash
npm start
```

On Windows, **double-click `start.bat`** instead. It runs from its own folder so
the config is found, installs dependencies on a first run, and leaves the window
open — the banner it prints holds the address and PIN the phone needs.

One caveat if you launch it from a command prompt rather than by double-clicking:
type `start.bat` **with the extension**, or `.\start.bat`. Bare `start` is a cmd
built-in and wins over the file.

It prints its LAN address, the tailnet address when one exists, and every root
with its read/write flag.

**The address in the banner is the one to type into a phone** — never
`localhost`, which on a phone means the phone. Link-local `169.254.x.x`
addresses are filtered out before the banner picks one: an adapter that never
got a DHCP lease still reports an address and still enumerates as "up", and a
logged-out Tailscale adapter is the usual culprit — it would otherwise be
offered ahead of the working Wi-Fi. If no routable address exists at all the
banner says so rather than inventing one.

Endpoints available now:

| Endpoint | Notes |
|---|---|
| `GET /healthz` | Unauthenticated reachability check |
| `GET /api/roots` | Sidebar source; never exposes on-disk paths |
| `GET /api/list` | `root, path, sort, order, showHidden`; gzip-compressed |
| `GET /api/stat` | Full metadata; `hash=1` adds sha256, off by default |
| `GET/HEAD /api/file` | Range requests (206), `If-Range`, `If-None-Match`, 416 |
| `GET /api/thumb` | Cached WebP, `w=` snapped to a fixed ladder |
| `GET /api/search` | Streamed NDJSON, cancellable, filter by type/size/date |
| `POST /api/ops/*` | copy, move, rename, mkdir, newfile, delete, duplicate, compress, extract, checksum |
| `GET /api/ops` | Active jobs plus the last 50 finished |
| `POST /api/ops/:id/…` | `cancel`, `pause`, `resume`, `decision`, `undo` |
| `GET/POST /api/trash` | List, `restore`, `empty` |
| `GET /api/activity` | The §3.7 audit trail, read back; read-only |
| `POST /api/upload/init` | Starts or rejoins a chunked upload |
| `PUT /api/upload/:id/:n` | One raw chunk |
| `GET /api/upload/:id` | Received-chunk map, for resuming |
| `POST /api/upload/:id/done` | Assemble, fsync, atomic rename |
| `DELETE /api/upload/:id` | Abort and clean up |
| `POST /api/download/zip` | Streamed zip, no temp file |

### Uploads

Chunks land in `.landrop-tmp/<uploadId>/` inside the destination root, so the final
move is a same-filesystem rename — atomic regardless of file size.

**Which chunks have arrived is read from the chunk directory, never from the
database.** The two can always diverge, since the process can die between the write
and the commit, and a row claiming a chunk that is not on disk assembles a corrupt
file. For that to be trustworthy a chunk must never exist half-written, so each is
written to `<n>.part.tmp` and renamed to `<n>.part` only once it is complete and the
right length.

A client that was killed and lost its `uploadId` passes the same `clientId` to
`init` and gets its session back, with the chunk map. Partial uploads are collected
after 24 h — swept at boot and hourly.

### Operations

Every operation runs as a job and returns `202` with a job id. Poll
`GET /api/ops/:id` for `{ state, progress, errors, conflict, undoable }`;
live push arrives with the WebSocket in Phase 6.

Conflicts follow the five policies in §5. With `ask`, the job parks at
`awaiting_decision` and publishes the conflicting pair; answer it with
`POST /api/ops/:id/decision` taking `{ decision, applyToAll }`.

Deletes go to trash unless `permanent: true`. Trash lives inside the root the item
came from, and each entry records its original path so a restore is exact — never a
silent rename. The web client's **Trash** in the sidebar lists what is held, names
where each item came back to, restores a chosen subset, and gates emptying behind
a typed `DELETE` once it holds more than ten items or a gigabyte, per §5.
Move, rename and delete are undoable for 30 seconds via
`POST /api/ops/:id/undo`; copy and overwrite are not, and the UI has to say so
before running them.

Two endpoints go beyond §4's list, because §5 requires behaviour that has to be
reachable somehow: `/decision` (answering an `ask` conflict) and `/undo`.

## Pairing

Every route except `/api/pair/*`, `/healthz` and `/s/*` requires a device token.
On boot the server prints a QR code and a 6-digit PIN that rotates every 5
minutes; the previous PIN keeps working for a further minute so it cannot rotate
out from under someone typing it.

Enter the PIN in the browser, or scan the QR — it opens
`/pair?pin=…` with the field already filled. Tokens last 90 days and are checked
against a server-side revocation table on **every** request, so unpairing a
device from `Paired devices` cuts it off immediately rather than at expiry.

Media URLs (`/api/file`, `/api/thumb`) also accept `?token=` because an
`<img src>` cannot carry an Authorization header.

## Live updates

`WS /ws` replaces polling. Job progress, completions and `fs.changed` are pushed;
the transfer bay only falls back to polling if the socket cannot be held.

Filesystem watching is scoped to the directory a client is actually viewing and
reference-counted across clients — watching whole roots recursively would mean a
watch handle per file on a 50k-entry tree. Events are debounced 250 ms.

### Thumbnails

Images work through `sharp`. Video thumbnails need `ffmpeg` on `PATH`; without
it they skip gracefully — `hasThumb` reports `false` and `/api/thumb` answers
`THUMB_UNAVAILABLE` rather than failing. The cache lives in
`.landrop-cache/thumbs`, is keyed by path + mtime + size + width, and evicts
least-recently-used above 500 MB.

## Web client

```bash
npm run build:web   # then npm start serves it at the same origin
npm run dev:web     # or Vite on :7421, proxying the API to :7420
```

React 18 + Vite + TypeScript, `@tanstack/react-virtual`, `zustand`, no component
library. Fonts are bundled rather than fetched from a CDN — LANDROP has to look
right on a LAN with no internet.

Three views (list, grid, gallery), full selection model including marquee drag,
the §6 context menu, every keyboard shortcut with a `?` sheet, drag & drop
(internal move/copy, OS files to upload, drops onto sidebar roots), quick-look
preview with an editable CodeMirror 6, and the Transfer Bay.

`Ctrl+K` opens the **command palette**: every panel, every file operation, every
root and every recent folder, reached by typing what the thing is called rather
than remembering where it lives. Matching is subsequence-based like an editor's
— `dlz` finds "Download as zip", `audit` finds "Open activity" through its
keywords. Commands that cannot run right now are listed and disabled with the
reason, the same rule §6 sets for the context menu.

**Batch rename** (`Batch rename…` in the context menu, or the palette) applies
find/replace, a prefix, a suffix, numbering and extension-lowercasing across a
selection, and shows every old → new pair before anything runs. Collisions are
refused up front: two files resolving to one name would silently destroy one of
them, and no server-side conflict policy can catch it.

`Ctrl+,` opens **Settings**, split in two on purpose: the top half is this
browser's — theme, view, density, hidden files, a column reset — and every
control writes straight through to the same persisted prefs the toolbar uses, so
there is no Apply button. The bottom half is the server's, and it is read-only:
roots, upload ceiling and thumbnail support come from `landrop.config.json` on
the machine holding the files, and a browser that could rewrite that over the
network would be a browser that could hand itself a new root. It names the file
to edit instead.

Markdown opens rendered, with a **Rendered / Source** toggle in the preview head;
the source half is the same editable CodeMirror every other text file gets. List
columns **sort, resize, re-order and hide**, and all four are persisted —
drag a column's trailing edge to resize, drag its header onto another to move
it, right-click the header to choose which are shown.

### On a phone

The browser is how a phone actually reaches LANDROP today, so the web client
adapts to a coarse pointer rather than assuming a mouse. Everything below is
scoped to `(pointer: coarse)`, so a desktop keeps §8's drafting density exactly
as specified.

- **A tap opens.** Touch has no double-click worth using — the browser reserves
  the second tap for zoom. Selecting is reached the way mobile file managers do
  it: long-press → **Select**, after which taps toggle until nothing is selected.
- **A long press opens the context menu**, which is §6's "right-click /
  long-press" and the *only* way to reach rename, share, delete or send-to-device
  on a phone. It cancels on movement or scroll, so it never fires mid-scroll.
- **Every touch target clears 44px.** Rows go to 48, icon buttons and nav items
  to 44. Measured before the work: 24 controls were under it.
- **The toolbar was 142px of an 812px screen** — three wrapped rows, because the
  search field always held one of its own. Search is a button at phone widths and
  the field appears when asked for; the toolbar is 101px.
- **Columns drop when there is no room** — Name and Size survive, Modified and
  Type do not.
- **Safe-area insets** keep the sidebar out from under the notch and the transfer
  bay off the home indicator.

`e2e/mobile.spec.ts` runs all of this under real touch emulation.

### The markdown renderer

`apps/web/src/lib/markdown.ts` is hand-rolled rather than a dependency, and the
reason is the threat model: its output goes through `dangerouslySetInnerHTML`.
Every run of author text is escaped before it is emitted, raw HTML in a document
is never passed through — it renders as the characters that were typed — and
every URL is screened before it reaches an `href` or `src`, so `javascript:`,
`data:` and protocol-relative targets cannot appear. Relative links and images
resolve against the document's own folder and become `/api/file` URLs; a target
that would climb out of the root is rendered inert. Covered by 37 unit tests, of
which the escaping ones are load-bearing.

Deliberately absent from it: reference links, footnotes, and HTML blocks.

### Themes

Four, chosen in Settings or cycled with the sidebar button. Light is the
default per §8, and the OS `prefers-color-scheme` is deliberately not
auto-followed — only an explicit choice is remembered.

**Light** and **Dark** are §8's drafting themes. **Glass** and **Glass dark**
are opt-in: they change the *material* — frosted, layered, translucent surfaces
over a soft gradient — while keeping the cyanotype accent, the 1px rules and the
mono numerals, so it reads as the same app in a different light.

Glass follows one hard rule, and it was measured rather than assumed:
**frost the chrome, tint the canvas.** A live `backdrop-filter` anywhere over
the scrolling file list doubles frame time — 33.3 ms against a 16.7 ms budget —
even on a contentless pseudo-element behind it, because Chromium re-evaluates
the backdrop whenever anything in the stacking context scrolls. The sidebar,
transfer bay, dialogs, menus and toasts carry a real blur; the region holding
the list carries a translucent gradient instead. There was never anything to
blur there — what sits behind it is a static gradient — so the result looks the
same and costs nothing. `e2e/appearance.spec.ts` asserts both halves.

Frost is decoration and is dropped entirely when the platform says so:
`prefers-reduced-transparency`, `prefers-contrast: more`, and browsers without
`backdrop-filter` all get flat opaque surfaces in the same palette. Contrast is
not traded for the effect — `apps/web/test/contrast.test.ts` parses the real
tokens file and holds body text to AAA and muted text and the accent to AA,
measuring floating panels against the worst backdrop they can have and chrome
against the ground it provably sits on.

## Sharing, clipboard and send-to-device

One clipboard is shared by every paired device — copy on the phone, paste in the
browser. It lives in the database, so "I copied that an hour ago" is still true
after a restart, and `clipboard.updated` pushes it to everyone over the socket.

`POST /api/send` pushes files to another paired device. "Push notification" means
over the live WebSocket, not APNs or FCM — those need platform credentials and a
relay LANDROP deliberately does not have. A device that is asleep gets the push
when it reconnects, because sends are persisted until acknowledged.

**Public links** (`/s/:token`) are the only unauthenticated way into the
filesystem, so they are narrow by construction: read-only, scoped to a single
path, expiring, and optionally password-gated with bcrypt. A shared folder
exposes its *direct children only* — `?f=` is rejected outright if it contains a
separator. A missing token, an expired one and a revoked one all render the same
page, so the endpoint cannot be used to enumerate which tokens exist.

## Sync (§10)

Named folder pairs, each `push`, `pull` or `two-way`, run as jobs so they report
progress in the transfer bay. **Sync** in the sidebar is the front end for all of
it: create a pair between two roots, preview, run, pause, remove.

The panel is shaped by §10's dry-run rule, so **Run does not exist until you have
previewed**. A pair's row offers Preview, Pause and Remove and nothing else; the
Run button lives on the plan you have just read, and the plan states its totals
up front — how many copies, how many deletions, how many conflicts, how many
bytes — with deletions and conflicts in the signal colour. No-ops are collapsed
behind a toggle rather than dropped, because §10 wants the whole picture.

```
POST /api/sync/:id/plan   # the dry-run: the full plan, nothing touched
POST /api/sync/:id/run    # execute it
```

§10 says always offer a dry-run, so the plan is a first-class response and
running is a separate, deliberate call. Every entry carries a plain-English
reason, including the no-ops — someone approving a sync needs to see what will
be *left alone* too.

The delta compares size and mtime with a **2-second tolerance**, because
filesystems disagree about timestamp precision and without it every file across
a FAT32 boundary looks changed on every pass.

A SQLite index records what was on each side at the end of the last pass. That
is what makes this a sync rather than a mirror: without it you cannot tell
"created over here" from "deleted over there", and every two-way pass either
resurrects deleted files forever or loses them.

- **Deletions do not propagate** unless enabled per pair — and the index entry is
  kept when they don't, so a deletion stays a stable no-op instead of flipping to
  "new on the other side" and copying the file back.
- **Two-way conflicts keep both versions.** The newer one wins and is copied
  across; the older is preserved as
  `name (conflict from <device> 2026-07-27).ext`. Never an overwrite, never a
  silent loss.

### A deviation from §10

§10 describes pairs as `{ localRoot+path, remoteDeviceId+root+path }` — device to
device. That cannot work in the architecture §0 specifies: the laptop runs the
server and a phone is a *client*, so there is nothing on the phone to sync from.

Pairs therefore link two paths the server can reach (two roots, e.g. Documents ↔
an external drive). The `remote_device_id` column exists and is validated as
unimplemented, so federation can be added without a migration.

## Mobile app (Expo)

```bash
cd apps/mobile
npm install
npm run build:apk        # release APK, built locally — see below
```

That produces a signed, installable APK at:

```
apps/mobile/android/app/build/outputs/apk/release/app-release.apk
```

Copy it to the phone and open it. Android will ask you to allow installing from
this source, because the APK is self-signed rather than store-delivered.

For iteration, a dev client is still the faster loop:

```bash
npm run android          # builds and installs onto a connected device
npm start                # Metro, against the dev client — not Expo Go
```

**§9 requires a development build.** `react-native-zeroconf` is native code, so
the app cannot run in Expo Go. Without a dev build, discovery is unavailable and
the Discover screen says so; manual address entry and everything else still work.

### Building the APK

`npm run build:apk` runs `expo prebuild` and then Gradle's `assembleRelease`. It
needs a JDK and an Android SDK with **platform 35, build-tools 35, NDK
27.1.12297006 and CMake 3.22.1** — the NDK and CMake are not optional, because
`react-native-reanimated` compiles its own C++ rather than shipping a prebuilt
archive. `scripts/check-android-env.mjs` verifies all of that up front and names
whatever is missing, rather than letting Gradle fail forty seconds later with a
stack trace.

`apps/mobile/android/` is generated and **gitignored**. Nothing in it should be
hand-edited: the next `expo prebuild --clean` throws the directory away and
writes it again. Anything the native project needs belongs in `app.json` or in a
config plugin under `plugins/` — which is where release signing lives.

### Signing

Release builds are signed with a keystore in `apps/mobile/credentials/`, which
is gitignored along with the password file beside it.
`plugins/with-release-signing.js` copies the keystore into the generated project
and rewrites the release `signingConfig` on every prebuild. Without that file
the build still succeeds, using the debug key, and the plugin warns that it did.

**Keep the keystore.** Android refuses to install an update signed with a
different key, so losing it means the app can only ever be reinstalled fresh,
never upgraded.

### Windows build quirks

Three failures cost real time to diagnose here. `npm run build:apk` works around
all three; they are written down because the error messages name none of their
causes, and because anyone building with plain `gradlew` will meet them.

**`Unable to establish loopback connection`, before any task runs.** Gradle
talks to its own daemon through a `Selector`, and on Windows `Selector.open()`
builds its wakeup pipe from an AF_UNIX socket created in the temp directory. On
this machine `%LOCALAPPDATA%\Temp` rejects that bind with `EINVAL` — plain TCP
loopback is fine, which is what makes the message so misleading. Running Gradle
with `TEMP`/`TMP` pointed at any other directory fixes it. Note that
`org.gradle.jvmargs` cannot deliver the equivalent system property: Gradle
forwards only a fixed whitelist of `-D` values to the daemon and silently drops
the rest.

**`ninja: error: mkdir(…): No such file or directory`, or `Filename longer than
260 characters`.** CMake mangles each source file's absolute path into its
object path, which for `react-native-safe-area-context` reaches about 350
characters from a checkout this deep. `LongPathsEnabled` in the registry is
necessary but not sufficient — a process must also be long-path aware in its
manifest, and the ninja bundled with Android's CMake 3.22.1 is not. Installing
`cmake;3.31.6` and pointing the build at it is the fix; the first form of the
error, from the older ninja, does not mention path length at all.

**`Unable to resolve module zod`, only in a release build.** `@landrop/shared`
imports `zod`, which npm hoists to the monorepo root — outside
`packages/shared`. Metro refuses to read files outside the project root and its
watch folders even when `nodeModulesPaths` can resolve them, so the root
`node_modules` has to be watched too. `metro.config.js` does this now. The dev
server never hit it because it had never bundled `@landrop/shared` for release.

`apps/mobile` is deliberately **not** an npm workspace. Metro resolves from a
single `node_modules` tree, and hoisting React Native's peer graph into the root
conflicts with the web client's React. It installs on its own and consumes
`@landrop/shared` through a `file:` dependency, with `metro.config.js` pointing
at the monorepo.

`apps/mobile` is deliberately **not** an npm workspace. Metro resolves from a
single `node_modules` tree, and hoisting React Native's peer graph into the root
conflicts with the web client's React. It installs on its own and consumes
`@landrop/shared` through a `file:` dependency, with `metro.config.js` pointing
at the monorepo.

### Verified, and not

**Verified.** The Android app compiles and packages: `npm run build:apk`
produces a signed 58 MB release APK (`dev.landrop.app`, versionCode 1, minSdk
24, targetSdk 35, `arm64-v8a` + `armeabi-v7a`), and `apksigner verify` confirms
the LANDROP release key. Getting there means the whole chain works — Metro
bundles every screen, Hermes compiles the bundle, the codegen runs, and
reanimated's C++ builds against the NDK. It also typechecks against the real
Expo SDK 52 types, and the consequential logic is unit-tested: QR parsing (which
decides where a device token gets sent), resumable-chunk arithmetic (which
decides whether a resumed upload is byte-exact), and offline-pin reconciliation
(which decides whether the phone serves stale bytes).

**Not verified.** The APK **has not been installed on a phone and run.** No
device has been attached to this machine, so nothing below the compiler has been
exercised: no screen has been rendered, no server has been paired with from a
phone, no byte has moved phone→laptop. A build that succeeds proves the app is
well-formed, not that it works. Discovery in particular is worth a sceptical
first look — `react-native-zeroconf` is the one dependency whose behaviour is
entirely runtime, and §9's mDNS path has never executed.

iOS remains unbuilt: it needs a Mac.

### A deviation from §8: the phone has its own design system

The web client still implements §8 as written — the flat "drafting" palette,
4px corners, hairline rules. The phone deliberately does not.

§8 was drawn for a mouse and a large window, where dense 34px rows and text-only
controls are efficient. On a phone held at arm's length, in the dark, half of
what makes that design good stops applying: rows have to clear a thumb, controls
have to be findable without reading, and a flat light-grey sheet has no way to
signal which layer is on top. `src/theme.ts` replaces it with a layered one — a
coloured ground, translucent glass surfaces blurred over it, one accent gradient
carrying every primary action, and a bottom tab bar putting all three
destinations in thumb reach.

Two of §8's rules survive unchanged, because they are about reading rather than
fashion: every number sits in tabular figures so counters do not jitter while a
transfer runs, and the signal colour means trouble and nothing else.

`SPEC.md` §8 is therefore accurate for `apps/web` and out of date for
`apps/mobile`. The palettes, spacing scale, radii and depth presets the phone
actually uses are defined and commented in `apps/mobile/src/theme.ts`, which is
the source of truth for the app.

Blur is not free. `GlassPane` takes real `BlurView` only when asked for it,
because Android's implementation redraws the region beneath it every frame —
fine for chrome that stays put (header, tab bar, sheets), wasteful for the
hundred rows of a file list, which get a plain translucent fill that looks the
same at rest.

### Offline pins

Long-press a file → **Keep offline**. `src/store/pins.ts` downloads it into
per-server app storage and records the size and mtime from the same read the
bytes came from; reaching the browser on a later launch reconciles every pin
against the server through the tested `src/lib/pins.ts` verdicts. Settings lists
what is held, its total size, and offers a manual re-check.

Two rules it does not bend: the index is **per server**, because `root:path` on
one laptop is not the same file as on another; and a pin that fails verification
is **deleted before** it is re-fetched, so a stale copy is never reachable, not
even for the seconds a refresh takes. Forgetting a server deletes its copies.

### PDFs

A PDF opens in the system's own in-app browser — `SFSafariViewController` on
iOS, a Custom Tab on Android — both of which render PDFs natively. The `/api/file`
URL already carries its own `?token=`, so nothing else has to be handed across.
The alternative was bundling a second copy of pdf.js into a React Native app to
redraw what the platform already draws better.

### Gaps against §9

- **The share target is Android-only.** `app.json` declares `SEND` and
  `SEND_MULTIPLE` intent filters. iOS needs a native Share Extension: a second
  build target, an app group to hand the payload across, and Swift in the
  target. `app.json` cannot express any of that — it needs a config plugin — and
  none of it can be verified without a Mac and a provisioning profile, so it is
  named here rather than written blind.

## Screen sharing and remote control

Not in SPEC.md — added on request. **Off by default, and it is the one feature
here that hands over more than files**, so it is opt-in twice:

```json
{
  "remoteDesktop": {
    "enabled": true,
    "allowInput": false,
    "audio": true,
    "maxWidth": 1280,
    "quality": 60,
    "fps": 30
  }
}
```

`enabled` lets a paired device *watch* the desktop. `allowInput` is a separate
switch that lets it *drive* the pointer and keyboard — including anything
already signed in on that machine. Watching does not imply controlling, and the
viewer still has to press **Take control** deliberately after connecting;
Escape releases it. Every session start and stop goes to the activity log, and
the server prints a line in its own terminal while someone is watching, so
whoever is sitting at the machine can see it.

`audio` is the one switch here that defaults **on**, and it is safe that way
round because it cannot be reached without `enabled`: it does not decide
whether the desktop is shared, only whether an already-shared desktop is
silent. Nothing is captured until a viewer presses **Sound**, the capture stops
with the last listener, and the terminal says so while it runs.

**Windows only, and DPI-aware.** The capture process declares
`PER_MONITOR_AWARE_V2` before anything measures the screen. Without it Windows
lies to a process about the size of the desktop — a 2560x1600 panel at 150%
scaling reports as 1707x1067 — and `CopyFromScreen` then copies that many pixels
from the top-left, so **44% of the screen is captured and the rest silently is
not**, while the pointer maps across a coordinate space that does not match the
picture. Both symptoms, one cause. `apps/server/test/screen.test.js` asserts the
capture agrees with a DPI-aware measurement of the same desktop.

Capture is `System.Drawing.Graphics.CopyFromScreen` driven
from one long-lived PowerShell process — no native npm module (this machine has
no C++ toolchain) and no ffmpeg. On macOS and Linux the panel reports
unsupported rather than pretending.

### Where the frame time goes

Everything below was measured on this machine, at 2560x1600, because every
number in this pipeline was wrong when it was reasoned about instead.

| | 2560 wide | 1600 | 1280 | 854 |
|---|---|---|---|---|
| grab | 39 ms | 56 ms | 49 ms | 48 ms |
| encode | 11.4 | 4.9 | 3.5 | 1.7 |
| **frames sent** | **10.5/s** | **10.9/s** | **12–18/s** | **15/s** |

**The grab is the wall, and it is not the encode.** Reading the framebuffer
back costs ~40 ms and does not get one millisecond cheaper for a smaller
output, because the same 16 MB crosses the bus either way. Encoding — the thing
`quality` controls — is 2 to 11 ms of a 50 ms frame. So `maxWidth` and
`quality` buy *bytes*, not frame rate, and anyone chasing fps by lowering them
is turning the wrong dial.

Three things were done about it.

**Frames the desktop did not change are not sent.** Almost every frame of a
desktop is identical to the one before — nobody types 20 times a second — and
each of those cost a full scale and a full encode to deliver a picture the
viewer already had. Hashing the frame first costs **0.5 ms**. On a static
screen at 1280 wide asking for 30 fps: **94% of frames skipped, and bandwidth
falls from ~14 Mbps to 0.067 Mbps** — a 200x reduction. A frame still goes out
every two seconds regardless, so a dropped one cannot leave anybody looking at
a stale desktop, and joining a still screen shows it immediately.

That hash cost 4.5 ms in its first version and could not be made faster by
sampling *fewer* pixels, which made no sense until the cause turned up:
`LockBits` was asked for `Format32bppRgb` on a `Format32bppArgb` bitmap, and
GDI+ answers a mismatched request by converting the whole surface first. All
4.5 ms was that conversion. Locking in the bitmap's own format takes 0.00014 ms.

**The scale happens during the grab.** `CopyFromScreen` reads the whole
framebuffer back and GDI+ then scales it; `StretchBlt` from the screen DC asks
the driver to scale during the blit. At 1280 wide that is 54.7 ms → 48.1 ms,
and the picture is the same one — mean absolute difference **1.4 of 255**, with
a slightly *larger* JPEG, meaning marginally more detail survived. `HALFTONE`
rather than the 33 ms `COLORONCOLOR`, which drops rows instead of averaging
them, and dropping every other row of text is how text stops being readable.

An earlier benchmark said StretchBlt was half the speed of GDI+. That was a
correct measurement of the wrong thing — it ran between two *memory* DCs, where
there is no 16 MB readback to avoid and therefore nothing to win. At 1:1 there
is nothing to resample either, and asking `HALFTONE` to do it anyway made the
whole-desktop case *slower* than before until a plain `BitBlt` branch was added
for that case.

**A still desktop is polled less often.** Skipping an unchanged frame saves the
encode but not the grab, and there is no notification for "the screen changed"
— the only way to know is to look. After two seconds of nothing this looks ten
times a second instead of thirty, and returns to full rate on the first frame
that differs or the first input event, whichever comes first. The cost is up to
100 ms before movement after an idle spell is noticed, paid once.

**Quality moves the scaler, not just the JPEG.** JPEG quality was 3 ms of a
40 ms frame — a dial that gave up detail and bought almost no frames. The
scaler is where the time is. Measured interleaved at 2560x1600 into 1280x800,
medians of 25 rounds:

```
CopyFromScreen + GDI+ scale (the original) ... 42.5 ms
StretchBlt HALFTONE .......................... 37.3 ms
StretchBlt COLORONCOLOR ...................... 24.2 ms
```

`COLORONCOLOR` drops rows and columns instead of averaging them, so text picks
up aliasing — but it is 35% faster than `HALFTONE` and faster even than a 1:1
copy, because it moves fewer pixels. That is a real trade rather than a
mistake, so **Low** takes it and **Med** / **High** do not. Low is roughly a
third more frames, not slightly smaller ones.

**A frame is dropped when the socket is behind, and that rule has to scale.**
It did not, and it was the single biggest cause of a low frame rate. The limit
was a flat 256 KB, written when a frame was 51 KB and four really did fit
inside it. At 2560 wide and quality 75 a frame is **334 KB** — so one frame in
flight already exceeded the limit and the *next* one was dropped every time,
whatever the link was doing. A capture producing 20 fps delivered under 10, and
every dial made it worse: turning quality up made frames bigger, which made
them drop more often. The threshold is two of the frame actually in hand now.
Measured through the hub against a link that drains at a fixed rate:

| | produced | delivered |
|---|---|---|
| 2560 q75, 100 Mbps | 20.6 fps | **20.5 fps** (100%) |
| 2560 q75, 40 Mbps | 18.8 fps | 15.3 fps (81%, link-limited) |
| 1280 q70, 40 Mbps | 18.4 fps | **18.3 fps** (99%) |
| 1280 q45, fast scaler | 22.3 fps | **22.3 fps** (100%) |

The 81% row is the rule working as intended: 2560 at quality 75 is **56 Mbps**,
and a link that cannot carry it should drop frames rather than fall behind.

**What would actually raise the ceiling** is not on the table here: the
framebuffer readback is a GDI limit, and getting past it means the Desktop
Duplication API, which is DXGI, which is a native module, which is the C++
toolchain this project does not have. That is the same wall that decided the
JPEG encoder and the SQLite driver.

For a slow link, lower **`maxWidth` first**: bytes fall roughly with the square
of the width, where `quality` trades detail away linearly. 854 wide at quality
40 is about 3 Mbps.

### What the panel can do

**Five controls in the bar, and everything else behind More.** The bar holds
what you reach for *while watching* — **Control**, **Sound**, **Full**, then
the readout, **More** and **Close**. Under 560px the labels drop and the icons
carry it.

That is a rebuild, not a preference. The first version put all twelve controls
in one flex row, and the readout — a 60-character stats string — wrapped to
three lines while the buttons overflowed off the right edge. Measured:

| | old bar | new bar | old chrome | new chrome |
|---|---|---|---|---|
| laptop 1440 | 58px | **45px** | 11% | **10%** |
| phone 390 | 118px | **45px** | 20% | **10%** |
| phone landscape | 118px | **37px** | 31% | **10%** |

The controls pushed off the edge on a phone were Close and Take control, which
are the two nobody can do without. `e2e/screen-chrome.spec.ts` measures the bar
at six shapes and holds chrome to 15% of the panel; the old design fails it at
20% and 31%.

Behind **More** — a popover on a laptop, a bottom sheet on a phone, where the
thumb is:

- **Fit / Actual size** — scale the desktop into the panel, or show real pixels and scroll.
- **Pointer: Trackpad / Direct** — shown only while controlling.
- **Low / Medium / High** — quality, live. Low takes the fast scaler too, which
  is where the frames come from; see the table above.
- **Display** — capture one monitor instead of the whole virtual desktop.
  Hidden on a single-display machine, where `all` *is* that display. The
  pointer is confined to the shared display, because normalised coordinates are
  relative to whatever is on screen.
- **Pause sharing** — stops the capture at the source, for everyone watching.
  Deliberately not a client-side "stop drawing": the point of it is "do not
  show my screen for a minute", which is worth very little if it only stops
  showing it to one of three people. The last frame stays behind a scrim, since
  that is the truth of what was there when sharing stopped.
- **Clipboard — send mine to it / copy its clipboard here.** The thing you want
  about a minute after taking control and cannot otherwise have: a browser
  cannot reach the far machine's clipboard, and Ctrl+V on this one pastes into
  this one. Behind control rather than behind watching, because whoever can
  drive that keyboard can already read anything on the machine, and whoever can
  only watch agreed to be seen and not read.
- **Save this frame** — the current frame is already a JPEG; this downloads it.
- The full readout and a line saying what the pointer currently does.

The readout is measured rather than configured: frames per second as the
*client* counted them, bytes per frame, Mbps, how many frames were skipped
because nothing changed, and how long a grab is taking. The last one is the
number worth watching and the one nothing else can see. The bar shows only
`18 fps`; the rest is in the menu, because a stats string is not worth a row of
picture.

### Full screen actually means full screen

It did not. The bar and the hint row stayed in the layout, so on a 390px-tall
phone in landscape a third of "full screen" was still chrome — in the one shape
people actually hold a phone to look at a desktop, and the one where it
mattered most.

The stage is the whole panel now and the bar floats over it, translucent, so
hiding it costs the picture nothing. It hides itself after 2.6 seconds the way
a video player's does, and comes back on movement in the top 56px — not on any
movement at all, because while controlling every pointer event is aimed at the
far desktop and a bar reappearing under the pointer would be worse than no bar.
A small handle shows where to reach for it. The touch key bar floats too, over
the bottom edge, so it costs no picture until it is needed.

### Sizing, pointing and phones

**The viewer picks the resolution.** It reports how many device pixels of width
it can actually show and the capture re-scales live; with several watching, the
capture runs at the widest anyone asked for. A phone asking for 640 takes
**22 KB a frame instead of 114 KB** — measured — and a laptop still gets every
pixel. It re-asks on resize and on `orientationchange`, so turning a phone to
landscape roughly doubles the detail it receives.

**Two ways to point.** *Direct* maps the touch to the desktop absolutely, which
is exact but only as precise as the surface it is drawn on — a 1707px desktop
shown 375px wide gives 4.5 desktop pixels per finger pixel, so a close button is
a coin toss. *Trackpad* moves the pointer **by** a delta instead, scaled by how
much desktop each client pixel covers, so a slow drag places it on anything and
a tap is a click where it already is. Touch defaults to trackpad; a mouse stays
direct. Verified exact at ±0 px on deltas of 40,25 / −15,60 / 3,−2.

**The trackpad is accelerated, like every real one.** A linear delta forces one
choice between two incompatible jobs: fine enough to hit a close button means a
dozen swipes to cross the screen, coarse enough to cross the screen means the
close button is unhittable. Speed separates them — people move slowly when
aiming and quickly when travelling — so a slow drag runs at **0.45×** and a
flick at **2.8×**, on a squared curve so ordinary aiming stays in the quiet end.
The sub-1× half only works because the capture keeps the fractions: a third of
a pixel per event is accumulated rather than rounded to nothing, which is what
makes single-pixel placement possible from a phone at all.

**The gestures a trackpad has.** Two fingers scroll. Two fingers tapped
together are a right-click, which is the only route to a context menu from a
phone. A tap followed straight by a press holds the button down — tap-and-drag,
the twenty-year-old way to move a window without a button — and so does holding
still for half a second.

**A phone can now type.** It could not before, and this was invisible rather
than obviously broken: a soft keyboard does not open unless something editable
has focus, so `keydown` never fired and every keystroke went nowhere. There is
a hidden field behind the panel for the keyboard to open against, and its
`beforeinput` is what is read — because Android reports nearly every character
as `key: 'Unidentified'` and replaces whole words at once with predictive text.
The text itself is sent, not the keys.

### The key bar, and the shortcuts nothing else can send

Along the bottom while you are controlling. On touch it carries what no soft
keyboard has — Escape, Tab, arrows, Delete, Home, End, and Ctrl / Alt / Shift /
Win as *latching* modifiers, so Ctrl+C is two taps.

**It is there on a laptop too**, which it was not at first, and the reason is
not convenience. Three different things eat a shortcut before it can be
forwarded, and between them they take most of the ones that matter on Windows:

- **The OS takes some first.** Win, Win+D, Win+E and Alt+Tab are handled by
  your *local* window manager. The page is never told they happened, so
  `preventDefault` has nothing to prevent — press Win on a laptop and your own
  Start menu opens, not the one you are looking at.
- **The browser takes others.** Ctrl+W closes the tab, Ctrl+N opens a window,
  Alt+F4 closes the browser. A page cannot cancel any of them.
- **Windows refuses one on the far side.** Ctrl+Alt+Del is the secure attention
  sequence: only a privileged process can raise it, and no amount of SendInput
  will. It is listed in the menu, disabled, with the reason — "it is missing"
  is a worse answer than "nothing can send this".

So **⊞ Start** and **Alt+Tab** sit in the bar, and **Shortcuts** opens the rest:
Show desktop, File Explorer, Task Manager, Snip, Close window, Screenshot, and
Lock that machine. Verified against a live desktop: pressing Start really does
open Start on the far end — the foreground window becomes
`Windows.UI.Core.CoreWindow` — and Escape closes it again.

Every shortcut ends by releasing its modifiers, and there is a test for exactly
that. A combo that stops after its own keyup leaves Alt or Win held down on
somebody else's machine, and everything they type afterwards becomes a menu
accelerator.

**Keys are typed as characters, and shortcuts are bound to positions.** These
are different things and conflating them was three separate bugs. `Shift+1` on
a UK keyboard reports `key: '!'`, whose code point is 33, which as a virtual
key is PageUp — so every shifted symbol pressed some other key. `Ctrl+C` on
Dvorak reports `key: 'j'` and copied nothing. And `é` cannot be *pressed* on a
US-layout server at all. So an ordinary character goes in through
`KEYEVENTF_UNICODE`, which ignores the server's layout completely, and a
shortcut goes by `KeyboardEvent.code`, which is the physical key. AltGr —
Ctrl+Alt together — is deliberately not treated as a shortcut, because on most
of Europe it is how `@` and `€` are typed.

**Modifiers are reconciled, not replayed.** Every key carries a bitmask of what
the viewer believes is held, and the server compares rather than replays. The
event most likely to go missing is exactly a modifier's release — Alt+Tab moves
focus out of the page and the keyup for Alt is delivered somewhere else — and
Alt stuck down on someone's desktop turns every later keystroke into a menu
accelerator. Everything held is also released when the tab loses focus, when
control is released, and when the panel closes.

**Input is injected with `SendInput`.** The old `keybd_event` could not carry a
scan code — which games read and nothing else — could not set the extended-key
bit, so the arrow keys were the *numpad* arrows and did whatever NumLock
happened to say, and could not deliver two events atomically. Movement is the
one exception and still uses `SetCursorPos`: `SendInput`'s absolute mode
quantises the desktop to 65535 steps, and the ±0 px above is worth keeping.
A refused injection — UIPI blocks a normal process from reaching an elevated
window — now says so in the log instead of looking like a dead pointer.

**Scrolling is calibrated.** It was `Math.round(-deltaY) * 2`, which is wrong
twice: Chrome's 100-pixel notch became 200 Windows units where a notch is 120,
so everything scrolled 67% too far, and a precision touchpad reporting 7 pixels
at a time had each event rounded on its own, so a slow scroll travelled
measurably less far than a fast one over the same distance. Units are converted
per `deltaMode` — pixels, lines or pages — with the rounding remainder carried,
and horizontal scrolling works now too.

**Pointer latency is no longer tied to the frame rate.** The capture loop read
its commands once per frame, so at 15 fps a click waited up to 66 ms behind the
picture it was aimed at and the pointer moved in visible steps. Commands are
pumped every 2 ms through the wait between frames instead. That needed
`timeBeginPeriod(1)`: Windows idles its timer at 15.6 ms, which had also been
quietly costing frame rate — a 20 fps stream asking for a 50 ms gap was getting
62 ms and running at 16. The viewer's side batches to one message per animation
frame, summing rather than sampling, so nothing is lost on a fast flick.

**A locked screen no longer ends the session.** `CopyFromScreen` throws
whenever the process cannot reach the input desktop, which happens every time
the workstation locks or a UAC prompt moves the user to the secure desktop.
That exception used to kill the capture for good. The frame is skipped now, the
picture freezes — which is exactly what is true — and it resumes by itself.

**Fit shows the whole desktop, whatever shape the viewer is.** A 16:10 desktop
letterboxes left and right on a landscape phone and top and bottom on a portrait
one, and is never cropped or stretched. `e2e/screen-fit.spec.ts` measures the
rendered picture against the box that clips it at seven device shapes — two
laptops, a desktop, a tablet, and phones in both orientations.

**1:1** shows real pixels instead, and lets the stage scroll and pinch — which
is how you read small text on a phone.

**Full screen** is what makes landscape on a phone work: the panel chrome plus
the browser's own bars leave almost nothing of 375px of height for a wide
desktop. In full screen the stage takes everything, and below 460px of height in
landscape the footer hides too.

Frames travel as binary on the WebSocket that already exists, and a frame is
**dropped rather than queued** when a viewer's socket is behind: a slow link
wants the current screen, not an ever-growing replay of an old one.

### Sound

Press **Sound** in the panel and the desktop's audio comes with the picture.

It is **WASAPI loopback**, which reads what the playback endpoint is already
playing — the desktop's own sound, not a microphone. Nothing on the machine is
recorded that is not already coming out of the speakers. The COM interfaces are
declared by hand in the C# that `Add-Type` compiles in memory, for the same
reason the video capture is `CopyFromScreen`: no ffmpeg on this machine and no
C++ toolchain to build a native module with, so what is left is what ships with
Windows. It is a separate process from the video capture, so a stalled frame
cannot stall the audio and sound can be switched on and off without restarting
the picture.

Measured here: **48 kHz stereo, 1.5 Mbps**, about 8% of what the video costs at
full resolution. It is uncompressed s16 PCM because there is no encoder
available; the dial is the Sound button rather than a bitrate, and an unheard
stream costs nothing because the capture does not run. An idle endpoint
produces no packets at all.

Anything above stereo is folded down before it is sent — a 7.1 mix is four
times the bytes to reach two speakers on a phone — with the centre channel
mixed into both fronts at the conventional −3 dB, without which dialogue
disappears entirely.

In the browser each packet becomes a short `AudioBuffer` scheduled at the
moment the previous one ends, with a **120 ms** jitter budget. Playing each
packet on arrival instead would click at every seam, because 20 ms packets do
not arrive 20 ms apart. Audio that falls more than 400 ms behind is dropped
rather than queued, on the same reasoning as the frames: live matters more than
complete. Buffers are created at the *stream's* sample rate and the browser
resamples, so there is no resampler in either the capture or the client.

Packets carry a four-byte `LNDA` tag and frames do not — a JPEG always starts
`FF D8 FF`, so nothing can be mistaken for the other, and the video path is
byte-for-byte what it was.

If the default playback device changes mid-stream — headphones going in — the
capture exits and is restarted once against whatever the new default is.

## Remote access over Tailscale (§11)

LANDROP has no relay, needs no port forwarding, and uses no dynamic DNS. To reach
your files from mobile data, put both devices on the same tailnet.

### 1. Install Tailscale on both devices

Install on the machine running LANDROP and on the phone, and sign both into the
same tailnet: <https://tailscale.com/download>. Confirm they can see each other:

```bash
tailscale status
```

Each device gets a stable `100.x.y.z` address and a name like
`rizwan-laptop.tail1234.ts.net`. That address does not change when you move
between networks, which is the whole point.

### 2. Bind the server to the tailnet interface

By default `landrop.config.json` binds `0.0.0.0`, which already includes the
tailnet address — nothing to change if you also want LAN access. LANDROP prints
the tailnet URL at boot when it finds one:

```
  lan        http://192.168.1.24:7420   (Wi-Fi)
  tailnet    http://100.101.102.103:7420
```

To serve **only** over the tailnet — no LAN exposure at all — bind that address:

```json
{ "bindHost": "100.101.102.103", "port": 7420 }
```

LANDROP detects a tailnet address by the CGNAT range Tailscale allocates from
(`100.64.0.0/10`), so no configuration tells it which interface is which.

### 3. HTTPS with `tailscale cert`

Plain HTTP is acceptable inside a tailnet — the traffic is already encrypted
end-to-end by WireGuard. Use HTTPS anyway if you want the browser to stop
warning, or if you want the clipboard and camera APIs that need a secure context:

```bash
tailscale cert rizwan-laptop.tail1234.ts.net
```

That writes a real, publicly-trusted certificate and key to the working
directory. LANDROP does not terminate TLS itself; put it behind
`tailscale serve`, which is the least moving parts:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:7420
```

The app is then at `https://rizwan-laptop.tail1234.ts.net`. The WebSocket follows
automatically — the client picks `wss:` whenever the page is served over HTTPS.

> Do **not** run `tailscale funnel` unless you genuinely mean to publish to the
> whole internet. Funnel exposes the service publicly; `serve` keeps it inside
> the tailnet, which is what LANDROP is for.

### 4. Discovery falls back to the tailnet name

mDNS (`_landrop._tcp`) is link-local: it works on the LAN and never over
Tailscale. That is expected, and the app is built for it — each paired server is
remembered by address, so when no LAN peer answers a discovery scan the phone
still lists the servers it knows and connects to the saved address.

The practical setup is to pair once on the LAN, then **edit that saved server's
address to the tailnet name** so it resolves from anywhere. A device token is not
tied to an address, so the pairing survives the change.

**Not verified:** the failover has not been exercised on a real device — see the
mobile section. The saved-server reconnect path is implemented and typechecked,
but no phone has been taken off the LAN to prove it.

## Tests

```bash
npm test            # server + shared + the web client's pure logic, vitest
npm run test:mobile # the Expo app's pure logic
npm run test:e2e    # web, Playwright (builds the client first)
npm run test:all    # everything
```

### The long check: `verify:resume`

```bash
npm run verify:resume                  # 4 GiB, the §15 figure — minutes
npm run verify:resume -- --size 128MiB # the same run, in seconds
```

`scripts/resume-check.mjs` is §15's third item run for real: it starts the real
server over a throwaway sandbox, pairs the way a browser does, sends half the
chunks, `SIGKILL`s the process mid-transfer, restarts it, asks which chunks
actually landed, sends the rest, and compares the digest the server computed
during assembly *and* a fresh hash of the file on disk against one computed from
the bytes it generated. Any mismatch fails loudly.

It is not part of `test:all` because 4 GiB takes minutes and 8 GB of disk. Run it
after touching anything in `apps/server/src/lib/uploads.js`.

### The scale check

`e2e/scale.spec.ts` builds a 50k-entry folder, confirms the listing renders a
screenful of rows rather than 50k nodes, and samples rAF deltas while sweeping
the whole scroll height twice. It asserts the *median* frame against the 16.7 ms
budget rather than the worst one: a slow machine moves the tail, a
virtualisation regression moves the median.

### Windows: file symlink tests

Creating a *file* symlink on Windows needs elevation or Developer Mode, so those
cases skip on a stock machine and report as skipped rather than passing silently.
Directory escapes are still covered — they use NTFS junctions, which need no
privilege — so the path-escape rule itself is verified either way.

To run the full matrix, turn on Developer Mode (Settings → System → For developers →
Developer Mode), then re-run `npm test`.

## Configuration

`landrop.config.json` at the repo root. Root paths may be absolute, relative to the
config file, or start with `~`.

```json
{
  "deviceName": "Rizwan-Laptop",
  "roots": [
    { "id": "docs", "label": "Documents", "path": "~/Documents", "writable": true },
    { "id": "media", "label": "Media", "path": "~/Videos", "writable": false }
  ],
  "inbox": "docs/_Inbox"
}
```

Loading is deliberately strict. The server refuses to start on an unknown key, a
duplicate root id, a root path that does not exist or is not a directory, roots that
contain one another, or an inbox in a read-only root. Which folders are exposed is a
security question, so a typo fails loudly instead of quietly exposing the wrong thing.

The file is hot-reloaded. A reload that fails validation is discarded and the previous
good config stays live — a bad edit can neither open the server up nor take it down
mid-transfer.

## Security

Every client path becomes a real path through `apps/server/src/lib/fsguard.js`, and
only through there. See the header comment in that file for the guarantee and the
reasoning behind each rule.

Nothing in this codebase may call `path.join(root, req.query.path)` or hand a client
string to `fs` directly.
