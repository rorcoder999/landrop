# LANDROP — handoff

Everything a fresh session needs to pick this up. Read this, then [SPEC.md](SPEC.md).

**Status:** all nine phases of §14 are built. 729 tests pass, 6 skipped.
**Location:** `C:\Users\you\Documents\claude\landrop`
**Platform this was built on:** Windows 11, Node 24.18.0, PowerShell.

---

## 1. Start here

```bash
cd landrop
npm install
cd apps/mobile && npm install && cd ../..   # separate install, see §4
npm run test:all
npm start                                    # http://localhost:7420
```

`npm start` prints a QR code and a 6-digit PIN. Open the URL, type the PIN, and
you are in. On Windows, double-clicking `start.bat` does the same thing and
leaves the window open so the banner stays readable.

### This machine, as it is actually configured

`landrop.config.json` here is **not** the cautious example in the README. The
owner chose this deliberately, after being shown what it exposes; do not quietly
narrow it, and do be careful what you demo with it.

| Setting | Value | Consequence |
|---|---|---|
| roots | **all of `C:\` and `D:\`**, both writable | every paired device can read and write `.ssh`, `AppData`, saved tokens |
| `remoteDesktop.enabled` | **true** | a paired device can watch the desktop |
| `remoteDesktop.allowInput` | **true** | …and drive its pointer and keyboard |
| `remoteDesktop.audio` | **true** (the default) | …and hear whatever is playing on it |
| `maxWidth` | 2560 | the panel's *real* width — see the DPI note in §4 |

Other facts about this box that cost time to discover:

- **The display is 2560x1600 at 150% scaling.** Windows tells a DPI-unaware
  process it is 1707x1067. This is not cosmetic; see §4.
- **The LAN address is DHCP and changes.** It has already moved between
  `10.146.51.221` and `192.168.29.170`. Never hardcode it — read the `lan` line
  from the boot banner, and never tell anyone to open `localhost` on a phone.
- **Tailscale is installed but logged out**, so its adapter sits there with a
  self-assigned `169.254.x.x`. §11's remote access has still never been
  exercised.
- **Node has inbound firewall rules already**, for both Private and Public
  profiles. No rule needs adding.
- **No `ffmpeg`, no Visual Studio C++ toolchain.** Both shaped real decisions —
  see the SQLite and screen-capture notes in §4.

### The one trap that will bite you

`@landrop/shared` is TypeScript compiled to `dist/`. The **server imports it from
`dist`**, but vitest aliases it to `src`. So a stale `dist` passes every unit test
and then fails at server startup with
`does not provide an export named 'X'`.

`npm start` and `npm run test:e2e` both rebuild it first. If you run the server
any other way, run `npm run build:shared` first. This cost two debugging cycles
during the build; do not learn it a third time.

---

## 2. Current state, phase by phase

| Phase | What | State |
|---|---|---|
| 1 | `fsguard` + config loader | done |
| 2 | roots, list, stat, file+Range, thumbnails, search | done |
| 3 | job engine, `/api/ops`, trash | done |
| 4 | chunked resumable upload, zip download | done |
| 5 | web client + design system | done |
| 6 | auth, pairing, mDNS, WebSocket | done |
| 7 | Expo app | builds to a signed APK; **never run on a device** |
| 8 | clipboard, send-to-device, share links | done |
| 9 | sync engine, Tailscale docs | done |

Everything §6 asks of the web client is now built: markdown has its
rendered/source toggle, list columns resize, re-order and hide, trash has its
own view, and `Ctrl+,` opens a settings panel. §15's 50k scroll and 4 GB resume
have both been measured rather than reasoned about — see §5.

**The §10 sync engine has a front end now.** It had been complete and tested on
the server since Phase 9 with no way to reach it from the app; `Sync` in the
sidebar is that way.

**The §3.7 audit trail is readable now.** It had been written since Phase 3 and
had no reader at all — `GET /api/activity` and `Activity` in the sidebar are it.

**Screen sharing exists** (not in SPEC.md, added on request): `lib/screen.js`
plus `lib/screen/capture.ps1`, streamed as binary over the existing WebSocket.
Off by default and opt-in twice — see §4.

**It has sound now, and the input layer was rebuilt under it** (also on
request). `lib/screen/audio.ps1` is WASAPI loopback capture, a second process
beside the video one; `lib/screen/keys.js` is the key mapping, moved out of
PowerShell so it could be tested at all. On the viewer's side
`lib/remoteInput.ts` and `lib/remoteAudio.ts` are the pure halves of the same
work. All of it is in §4.

**The input layer is now verified against a live desktop**, which the previous
handoff could not say. Pointer placement lands at **0.0 px** of error, thirty
nudges of a third of a pixel move exactly ten pixels, and a text-box probe puts
**10 of 10** keyboard cases through the real path — accented characters,
shifted symbols, Ctrl shortcuts by physical key, Shift+named-key, soft-keyboard
text runs. Audio was measured too: a 440 Hz tone in, 440 Hz out at the right
level. See §4's "what could not be verified" for what is left.

**There is a command palette** on `Ctrl+K` — every panel, every operation,
every root and recent folder, found by typing. §6 asks for full keyboard
operability, and thirty operations behind shortcuts nobody remembers was not
that. Plus **batch rename**, which previews before it runs — see §4.

**There are four themes.** Light and Dark are §8's; Glass and Glass dark are an
opt-in material layer — see §4.

### Test counts

| Suite | Command | Count |
|---|---|---|
| server + shared + web logic | `npm test` | 630 pass, 6 skipped |
| mobile logic | `npm run test:mobile` | 23 pass |
| web e2e | `npm run test:e2e` | 76 pass |

Plus one long check that is **not** in `test:all`, because it takes minutes and
8 GB of disk:

```bash
npm run verify:resume                  # 4 GiB kill-and-resume, §15 item 3
npm run verify:resume -- --size 128MiB # the same run in seconds
```

The 6 skips are Windows file-symlink tests — Windows blocks unprivileged file
symlink creation. Directory escapes are still covered via NTFS junctions, so the
`PATH_ESCAPE` rule is verified either way. Turning on Developer Mode unlocks them.

---

## 3. Layout

```
landrop/
  packages/shared/          types, Zod schemas, constants, formatters
    src/{constants,schemas,types,format,index}.ts
  apps/server/              Fastify, ESM JavaScript (not TS)
    src/lib/                fsguard, config, auth, realtime, thumbs, uploads…
    src/lib/screen/         capture.ps1 (picture + input), audio.ps1 (WASAPI
                            loopback), keys.js (the mapping, in JS so it can
                            be tested — see §4)
    src/routes/             one file per endpoint group
    src/jobs/               engine + operations/
    src/sync/               plan.js (pure) + engine.js
    src/db/                 driver.js, index.js (migrations), repos.js
    test/                   19 vitest files
  apps/web/                 React 18 + Vite + TS
    src/{api,store,hooks,components,lib,styles}/
    src/lib/markdown.ts     hand-rolled renderer — see §4
    src/lib/remoteInput.ts  wheel, acceleration, gestures, and the Windows
                            shortcuts a browser cannot deliver — pure, tested
    src/lib/remoteAudio.ts  the jitter-buffered PCM player
    src/styles/glass.css    the opt-in glass material, scoped entirely to
                            [data-theme^='glass'] — delete it and §8 is intact
    src/components/Sync.tsx  the §10 engine's front end — dry-run first
    test/                   its pure logic, run by the root vitest
  apps/mobile/              Expo SDK 52 — NOT an npm workspace
    src/store/pins.ts       offline pins: download, index, reconcile
  e2e/                      Playwright: browse, pairing, sharing, trash,
                            sync, appearance, mobile, scale, and two for the
                            screen panel — screen-fit (the picture) and
                            screen-chrome (the controls around it), plus
                            download (the real UI to a real saved file)
  scripts/resume-check.mjs  the 4 GB kill-and-resume run (§15 item 3)
  landrop.config.json
  SPEC.md  README.md  HANDOFF.md
```

**The server is plain ESM JavaScript with JSDoc, not TypeScript.** That was §1's
choice. Web and mobile are TypeScript. Don't "fix" this.

---

## 4. Decisions that will look wrong without the reason

Every one of these was deliberate. Changing them is fine — knowing why they are
that way first is not optional.

### `node:sqlite` instead of `better-sqlite3` (§1 substitution — user approved)

`better-sqlite3` cannot install here: v11 has no Node 24 prebuild, v13 dropped
prebuilds entirely, and there is no Visual Studio toolchain to compile from
source. The whole substitution is confined to
[`apps/server/src/db/driver.js`](apps/server/src/db/driver.js) — swapping back is
an edit to `openDatabase` alone.

Cost: the Node floor is 22.5 (unflagged from 23.4).
Gotcha: `node:sqlite` **throws on JavaScript booleans**. The adapter normalises
them; there is a test pinning it.

### `apps/mobile` is not an npm workspace

Metro resolves from a single `node_modules` tree, and hoisting React Native's
peer graph into the root conflicts with the web client's React. It installs on
its own and consumes `@landrop/shared` via a `file:` dependency, with
`metro.config.js` pointing at the monorepo.

This means `npm install` at the root does **not** install mobile. Run
`npm --prefix apps/mobile install` separately.

### Sync pairs are local-to-local, not device-to-device (§10 deviation)

§10 describes `{ localRoot+path, remoteDeviceId+root+path }`. That cannot work in
the architecture §0 specifies: the laptop runs the server and a phone is a
*client*, so there is nothing on the phone to sync from.

Pairs link two paths the server can reach (Documents ↔ an external drive). The
`remote_device_id` column exists and is explicitly rejected as unimplemented in
`resolvePair()`, so federation needs no migration.

### Light is the default theme, OS preference deliberately ignored

§8 says "light is the default". I initially followed `prefers-color-scheme` and
reverted it to be spec-literal. Dark is reached only via the sidebar toggle and
is remembered. One line in `apps/web/index.html` to change.

### Media URLs carry `?token=`

An `<img src>` cannot set an Authorization header. `FileQuerySchema` and
`ThumbQuerySchema` explicitly allow a `token` field so `.strict()` does not
reject it. The token then appears in access logs — acceptable here because the
log is on the same machine as the files.

### Three routes opt out of compression

`config: { compress: false }` on `/api/file`, `/api/thumb`, `/api/search`.
Compressing a 206 invalidates the `Content-Length`/`Content-Range` the client
seeks with, and gzip holds NDJSON lines back until its window fills.

### Rate limits: reads get a separate budget

§3.6's 300/min listing budget would throttle ordinary use — scrubbing a video
fires a burst of Range requests and a thumbnail grid is one request per tile.
Reads get `RATE_LIMIT_READ` (2000/min). Ops stay at 60, pairing at 5.

### Thumbnail widths snap to a fixed ladder

An open `w=` lets one caller fill the 500 MB cache with a thousand
near-identical renders of the same photo.

### Backslash is a path separator on every platform

Otherwise a Windows client smuggles `..\..\etc` past a Linux server. Cost: POSIX
filenames containing a literal `\` are not addressable. See the header comment in
[`fsguard.js`](apps/server/src/lib/fsguard.js).

### Sync has no Run button until you have previewed

§10 says *always offer a dry-run and show the full plan before executing*, so in
`Sync.tsx` that is enforced by structure rather than by a warning: a pair's row
offers Preview, Pause and Remove, and the only Run button in the component lives
inside `PlanReview`. You cannot reach it without having rendered the plan.

Starting a run then waits on the job before reloading the list. `lastRunAt` is
only written when the job finishes, so reloading immediately leaves the row
insisting it has never run — which is how the e2e test caught it.

### Settings is split, and the server half is read-only

Roots and limits come from `landrop.config.json` on the machine holding the
files. A browser that could rewrite that over the network would be a browser
that could hand itself a new root, so the panel names the file to edit instead.
The browser half has no Apply button — every control writes through to the same
persisted prefs the toolbar uses.

### Glass frosts the chrome and tints the canvas

`backdrop-filter` is the whole cost of the glass theme, and it is not where you
would guess. Scrolling 4,000 rows, median frame time:

```
glass as first written .......... 33.3 ms
no backdrop-filter anywhere ..... 16.7 ms
gradient not fixed .............. 33.3 ms   (the gradient is free)
filter off .main only ........... 16.7 ms   <- the entire cost
filter off .sidebar only ........ 33.3 ms   (sidebar is free)
filter off .bay only ............ 33.3 ms   (bay is free)
```

A live blur anywhere over the scrolling region doubles frame time, **even on a
contentless pseudo-element behind it** — Chromium re-evaluates the backdrop when
anything in the stacking context scrolls. Moving the filter off the element did
not help; only removing it did. So the sidebar, bay, dialogs, menus and toasts
blur; the region holding the file list gets a translucent gradient instead.
There was nothing to blur there anyway — what is behind it is a static gradient.

`e2e/appearance.spec.ts` asserts the split and re-measures the scroll, so a
future "let us frost the whole thing" is caught rather than shipped.

### Batch rename refuses before it runs, not during

`lib/rename.ts` computes the whole plan and marks collisions *before* a single
rename is issued. This is not politeness: §5's conflict policies cannot help
here, because a rename landing on a name that another rename in the same batch
is about to vacate is not a conflict the server can see. Two rows resolving to
one name silently destroys a file, so the Rename button stays disabled until
the plan is clean. It also refuses a rule that turns `notes.txt` into `.txt` —
legal, hidden, and never what was meant.

Renames run one at a time, not in parallel: they are separate jobs against one
directory and ordering matters while names are being shuffled.

### The palette groups first, then sorts

`rank()` with an empty query sorts by group *before* hoisting runnable commands.
The first version hoisted globally, which interleaved the groups and made the
rendered list draw "Panels" and "Transfer" as headings twice. There is a test.

### Screen sharing is opt-in twice, and Windows-only

`remoteDesktop.enabled` lets a device watch; `remoteDesktop.allowInput` is a
second switch for driving the pointer and keyboard. Both default to false. It
is the only feature here that hands over more than files, so watching never
implies controlling and the viewer still has to press Take control.

Capture is PowerShell + `System.Drawing.CopyFromScreen` — no native module (no
C++ toolchain here) and no ffmpeg. Measured end to end at full resolution:
**15 fps, 146 KB a frame, 18 Mbps**, pointer landing pixel-exact.

`fps` is a ceiling, not a promise — a frame costs ~24 ms to scale and encode at
1707 wide, so one process tops out near 15. `maxWidth` is the dial that matters:
bytes fall with roughly the square of it.

**A DPI-unaware capture sees a fraction of the screen.** Windows tells a
DPI-unaware process that a 2560x1600 panel at 150% scaling is 1707x1067;
`CopyFromScreen` then copies 1707x1067 pixels from the top-left and the other
56% of the desktop is simply absent. The pointer breaks at the same moment,
because normalised coordinates map across a space that does not match the
picture — which is why "half the screen" and "the pointer is way off" were one
bug, not two. `capture.ps1` declares `PER_MONITOR_AWARE_V2` before *anything*
reads a size; that ordering is the whole fix, and there is a test comparing the
capture's own reported size against a DPI-aware measurement.

**`max-height: 100%` does nothing inside an auto-sized grid track.** The remote
screen's stage was a grid, so the percentage resolved against a height derived
from the image itself — circular, and the browser answers "no constraint". The
image kept its natural height and overflowed the clipping box by 118px on a
1440x900 laptop, which is why a 16:10 desktop lost its bottom edge. The stage is
flex now; a flex line takes the container's definite height. `e2e/screen-fit.spec.ts`
measures seven device shapes so it cannot come back.

**The viewer chooses the capture width.** It reports its own device pixels and
the capture rescales live (`screen.size` -> `Set-Size`); with several watching,
the widest wins, because scaling down on the client is free and scaling up a
stream already thrown away is not. 640 wide costs 22 KB a frame against 114 KB
at 1707.

**Pointer precision is an input-resolution problem, not an arithmetic one.**
Absolute mapping is pixel-exact and still unusable on a phone: 4.5 desktop
pixels per finger pixel. Hence `nudge`, relative movement scaled by
`desktopPerClientPixel`, which touch defaults to. Both are exact — measured at
±0 px.

**`[Console]::In.Peek()` blocks on a piped stdin.** That one cost an hour: the
capture loop polled stdin for commands, Peek blocked forever because a spawned
child's stdin is a pipe with nothing in it, and the process sat there looking
perfectly healthy while producing exactly zero frames. It uses one outstanding
`ReadAsync` now. If frames ever stop again, suspect the command reader before
the capture.

**A frame that cannot be read is skipped, not fatal.** `CopyFromScreen` throws
"The handle is invalid" whenever the process cannot reach the input desktop,
and the two ordinary causes are both temporary — the workstation is locked, and
a UAC prompt has moved the user to the secure desktop. Letting the exception
out ended the session for good: lock the laptop for ten seconds and the viewer
had to reconnect, having been told nothing.

### The desktop's audio is a second process

`lib/screen/audio.ps1`, not a branch inside `capture.ps1`, and the reason is
that the two streams fail differently. The picture stalls if a frame takes too
long to encode; audio stalls if a 10 ms poll is missed. One loop hands each of
those failures to the other. It also means Sound can be pressed and un-pressed
without restarting the capture, which is the thing a viewer actually does.

WASAPI loopback, with the COM interfaces written out by hand in the C# that
`Add-Type` compiles in memory. That is more code than a dependency would have
been, and there is no dependency that could be installed — no ffmpeg, no C++
toolchain, the same constraint that decided the video capture and the SQLite
driver. The conversion loop is in C# rather than PowerShell for a measured
reason: 48000 samples a second through a PowerShell pipeline is not a slow
implementation, it is a non-working one.

Facts worth knowing before changing any of it:

- **An idle endpoint produces no packets at all.** Not silence — nothing. So a
  shared desktop with nothing playing costs zero bytes, and the first probe of
  this looked like a broken capture until a tone was played into it.
- **Silence *inside* a stream is sent as real zeros.** The `AUDCLNT_BUFFERFLAGS_SILENT`
  packets could be dropped to save bandwidth, and are not: a gap makes the
  viewer resynchronise its clock, and a stream that resynchronises between
  every two words clicks between every two words.
- **The format is announced on stderr** — `ready rate=48000 channels=2 …` —
  and `screen.js` parses that one line. The viewer cannot decode a sample
  without it.
- **`audio` is the only switch here that defaults on.** It cannot be reached
  without `enabled`, so it decides nothing about whether the desktop is shared,
  only whether it is silent. A muted screen share is the surprising outcome.

### Downloading was broken in the app and perfect on the server

Every folder download returned **401**, and the endpoint behind it had thirteen
passing tests. `downloadZip` in `api/client.ts` bypasses `request()` — it has
to, since its response is a zip rather than an envelope — and `request()` was
the only thing that attached the token. Two hand-built `/api/file` URLs in
`lib/actions.ts` had the same hole, so single-file download and Open in new tab
saved a 401 body as a file, which looks like a download right up until you open
it.

The lesson is not "remember the token". It is that **a helper which is only
correct when routed through another function will eventually be routed around**.
`json()` attaches the token itself now, and `fileUrl()` already did — the two
callers just were not using it. `e2e/download.spec.ts` drives the real UI to a
real saved file, because nothing that tested the *server* could ever have
caught this.

While there: a POST cannot stream to disk. `fetch` must read the whole
response before anything is saved, so a folder was assembled into a Blob in the
tab's memory first — fine for the four-file fixtures, a way to run a laptop out
of RAM on a real folder. `GET /api/download/zip` exists now and the client
prefers it whenever the selection fits in a URL; the browser streams it
straight to disk with its own progress. The POST stays for selections too long
to be a URL, with its `revokeObjectURL` moved off the same tick — revoking
immediately after `click()` is a race that shows up as a download that silently
never happens, more often the larger the archive.

### The remote clipboard is behind control, not behind watching

`screen.clipboard` push/pull, gated on `allowInput` rather than on merely
watching. That is the honest line: anybody who can drive that keyboard can
already open a terminal there and read whatever they like, but somebody who can
only watch agreed to be *seen*, not read — and a clipboard is where a password
manager leaves things for thirty seconds.

The answer to a pull goes to the one session that asked, never broadcast. Text
travels base64 on the capture's stderr, because clipboard contents are
arbitrary and stderr is line-oriented — a newline in the middle would look like
four more commands to the reader at the other end.

Verified: push lands on Windows byte-exact including `✓ é 日本語` and a newline,
and pull returns exactly what was set.

### The OEM codepage has faked three failures now

Windows PowerShell writes stdout in the console codepage, so any non-ASCII
character read back through `execFileSync` or a redirected pipe becomes a
question mark. It has now produced three convincing false failures in this
project: `é` in the typing probe, and the clipboard push twice.

**Anything reading text back out of PowerShell for a test must ask for base64**
and decode it in Node. `[Console]::OutputEncoding` is not enough — it did not
fix the clipboard case. Check the instrument before believing the subject.

### The screen panel's chrome is a budget, not a list

Controls were added to `.overlay-head` one at a time until there were twelve in
one flex row, and each addition looked reasonable on its own. The result: on a
390px phone the 60-character stats string wrapped to three lines and the
buttons overflowed off the right edge — and the two that went over the edge
were **Close** and **Take control**.

Nothing caught it because the only layout test measured the *image*, and the
image was fine. It just had a third of the panel left to live in.
`e2e/screen-chrome.spec.ts` measures the chrome instead, at six shapes: one
row, nothing spilled, and **chrome ≤ 15% of the panel**. The old design fails
that at 20% on a phone and 31% in landscape, so the test has teeth.

The rule to keep: **the bar holds what you touch while watching** — control,
sound, more room — and everything else goes behind More. Adding a seventh
button to that bar is the bug coming back.

### On a phone the panel is the whole phone, and the key bar floats

The chrome budget above was measured on markup built by the test rather than
on the panel, and that is how a much worse number survived it: the *bar* was
one row and inside 15%, and the rest of the panel was not. Rendered for real
at three phone shapes, against a live capture:

```
                      picture      panel of the phone   chrome
390x844 portrait      372x233      374x776  (96%/92%)   14% + a 49px hint row
360x740 portrait      344x215      346x681              16%
844x390 landscape     936x234      full                 40%  <- controlling
```

Three things, each with its own reason:

- **A viewer is not a dialog.** `min(96vw, 1400px)` by `92vh` left a margin on
  every side and a file list showing through it. Width is the expensive half:
  the desktop is scaled to fit the panel, so one pixel of panel width is
  nearly seven pixels of a 2560px desktop.
- **`dvh`, not `vh`.** A phone's URL bar is part of the viewport until it is
  not, and `vh` freezes at the taller measurement — putting the bottom of the
  panel under the browser's own chrome.
- **The key bar floats over the picture below 560px and in short landscape**,
  exactly as it already did in full screen. Seventeen caps wrap to two rows,
  and 101px of a 390px-tall viewport is a quarter of the screen at the one
  moment the picture matters most. It costs the bottom strip of the far
  desktop, which is its taskbar.

Chrome is 7–8% in portrait and 14% in landscape now, with the key bar up in
both. `e2e/screen-chrome.spec.ts` measures the **panel** as well as the bar —
foot, key bar and all — and all three new shapes fail against the old CSS.

Two smaller things found by rendering it:

- **Control was an unlabelled icon button on a phone.** Below 560px the labels
  are `display: none`, and Control was the only control in the bar with no
  `title` to fall back on. It carries an `aria-label` now.
- **It told a phone to press Escape.** The toast on taking control said
  "Press Escape to release" on a device that has no Escape — it says
  "Tap Release to stop" on a coarse pointer.

### No frame has ever contained the mouse

A screen grab is the framebuffer; Windows composites the pointer above it. So
every frame this has ever sent has been of a desktop with no mouse in it, and
on a *still* desktop that is worse than it sounds: nothing in the picture
changes when the pointer moves, change detection correctly sends nothing, and
the viewer sits looking at a photograph while their finger drives something
invisible. On the virtual trackpad, where the finger is nowhere near the
pointer, that is unusable rather than merely awkward.

It is drawn on the client from a reported position rather than composited into
the frame, and the reason is the same measurement that decided everything else
here: a frame is 146 KB and the grab is 40–56 ms. Drawing the cursor in would
make every pointer move a changed frame — turning a 0.067 Mbps idle desktop
back into a 14 Mbps one to move an arrow — and would still only move at the
capture's 15–20 fps. Two numbers on stderr at 30 Hz cost nothing and draw a
pointer that moves at the viewer's own refresh rate.

- **`GetCursorInfo`, not `GetCursorPos`**, because `flags` is the half that
  matters. A full-screen video or a game hides the pointer, and drawing one
  anyway puts a second, fake pointer on the viewer's screen.
- **It reports through `LandropCursor`, deliberately not `LandropInput`.**
  Gating it on `-AllowInput` would have hidden the pointer from exactly the
  people who cannot move it themselves.
- **Paused stops it too.** Pause means "stop showing my screen", and a pointer
  moving over a frozen picture is still a live account of what somebody is
  doing. It is the one channel that would have kept reporting, because it does
  not go through the frame loop at all.
- **Normalised against the captured region**, the same frame of reference
  input arrives in — so a pointer that has wandered onto a display this
  capture is not showing reads as *gone* rather than as an off-picture
  coordinate.
- **On touch it gets a ring** as well as the arrow. On a virtual trackpad the
  finger is somewhere else entirely, and a 20px arrow on a phone is genuinely
  hard to find on a busy desktop.

Verified against the real desktop: four targets across the screen, pointer
placed by `SetCursorPos` and the drawn overlay measured back, **worst error
3.0 px of a 2560-wide desktop** — about half a pixel of the 539px picture
actually being drawn, and at the probe's own floor. Two things the probe got
wrong first, both of which made a correct fix look like a regression:

- **PowerShell is DPI-unaware**, so it reports the pointer in the logical
  1707x1067 space while the capture works in 2560x1600. Compare fractions, not
  pixels. §4's rule again, third time.
- **The arrow's tip is not its element's corner.** The path starts at (1,1) of
  a 12x19 viewBox drawn at 20x32, so the tip sits 1.67,1.68 inside the box and
  the element is translated back by exactly that. Measuring the *box* reports
  that deliberate offset as error — and "fixing" it doubled the real error
  before the instrument was checked.

One caveat on re-running any of this: it moves the machine's actual pointer,
so a person using the desktop at the time will fight it and the numbers will
be nonsense. One contaminated run measured 15% error for that reason alone.

### Trackpad sensitivity multiplies the curve, it does not replace it

`pointerGain` takes a sensitivity now, four steps in the menu under Pointer,
persisted in `localStorage` and applied to a mouse drag as well as a finger.

The shape of the curve is the part that is right on every device — slow finer
than 1:1, fast much coarser — and it is right for the same reason everywhere.
What differs is how far a swipe should carry, which is a preference before it
is arithmetic, and also a fact about the screen: the same finger travel is 4.5
desktop pixels per pixel on a 390px phone and 2.2 on a tablet. Scaling both
ends keeps the ratio between aiming and travelling intact, which is the whole
point of having a curve; there is a test asserting exactly that.

The row is only offered under **Trackpad**. Direct is absolute — the pointer
goes where the finger is and there is no distance to scale — so a speed
control there would be a control that does nothing.

### Zoom is a range now, not a two-position switch

Fit or actual size, and nothing between, is a fine choice on a laptop and a
useless one on a phone: 2560px shrunk to 390 is legible as shapes, and 1:1 puts
a sixth of the desktop on screen. Everything anybody wants is in between, so it
is a continuous zoom — pinch, double-tap, Ctrl+wheel, drag to pan — with the
old Fit and Actual size left in the menu as the two ends of it.

Three things make it worth having rather than merely present:

- **Zooming buys pixels, not magnification.** The capture width scales with the
  zoom, so going in sharpens the picture instead of enlarging a JPEG encoded
  for a 390px phone. Measured: 780 fitted, 1950 at 2.5x, and 2560 at the top —
  capped there because past the desktop's own width there are no more pixels
  in existence. Past that it keeps growing, which is still worth having for
  legibility, but the bytes stop.
- **It only exists while nobody is controlling.** Two fingers already mean
  scroll and a two-finger tap already means right-click, and both are measured
  against a real desktop. Released, the gestures are free — the same line the
  panel already drew for the browser's own gestures, now drawn around a zoom
  that knows what it is looking at. Verified: two fingers while controlling
  still send `wheel` and nothing else, and the transform does not move.
- **The size request is debounced.** Every request rebuilds the capture's
  bitmaps and forces a full frame, and a pinch is a continuous stream of
  intermediate zooms — three gestures produced **twenty-four** renegotiations,
  each throwing away the change detection that keeps a still desktop at
  0.067 Mbps. Settling for 200 ms first took it to eight, and the picture is
  soft for a moment while it moves, which is what every map does.

It is a CSS transform on a picture that keeps its layout size, deliberately:
everything measured off the image — capture width, pointer mapping, the fit
itself — carries on meaning the same thing, and the browser composites it
without a reflow. `touch-action: none` now covers the stage at all times,
because a browser pinch zoomed the *page* — chrome, bar and all — which is a
different and much worse thing than zooming the desktop.

The readout shows `2.5x` in place of the frame rate while zoomed. A zoom with
nothing on screen to show for it is a trap: pinch in on a phone, forget, and
the panel looks broken. It costs no room in a bar that has none, because it
replaces a number rather than joining one.

### The cursor was computed from the DOM, one commit too early

The overlay read the picture's `getBoundingClientRect()` during render — which
does account for the transform, but reads it *before* the commit that applies
the new one. So a zoom slid the desktop out from under an arrow that stayed
where it was, snapping into place only when somebody next touched the mouse.
**11% of the picture's height across one double-tap**, and invisible in any
still screenshot.

It mirrors the CSS arithmetic instead — centre the picture, then translate and
scale about its own centre — from `zoom` and `pan` in the store plus the
picture's *layout* size, which a transform deliberately does not change. Two
subscriptions and no measurement. Verified against the position the server
reports: **0.0 px fitted, 0.1 px at 2.5x**.

The general shape, again: **anything that reads layout during render is reading
the previous frame.** If it must be measured, measure it after the commit.

### The panel re-rendered at 47 Hz to move an arrow

`frameUrl` is a fresh object URL every frame and `cursor` arrives thirty times
a second, and both were selected at the top of a 1200-line component with forty
hooks. Measured with React's commit hook and a synthetic 30 Hz cursor stream:
**18 whole-panel renders a second idle, 47 with the pointer moving.**

The fast-changing slices live in leaves now — `ScreenPicture`, `ScreenCursor`,
`ScreenReadout` — each subscribing for itself, and the panel keeps only
`hasFrame`, a boolean that changes twice a session. Same measurement after:
**0.0 panel renders a second, moving or still.** The root still commits at the
frame rate, because the picture genuinely changes; what stopped is re-running
everything around it.

Worth keeping in mind before adding a `useScreen` selector to the panel: ask
what its update rate is. Anything per-frame or per-pointer-move belongs in a
leaf.

### The requested capture width was a fixed point

The worst of the three, and invisible: the panel measured the *picture* to
decide how wide a capture to ask for. That reads as the careful choice — a
letterboxed 16:10 desktop is narrower than a 2:1 stage, and paying for pixels
the scale-down throws away is waste — but the image is only ever scaled
**down** to fit. A capture that arrives narrower than the stage renders at its
natural size, so the width asked for next is the width already had. Nothing
ever grows out of that. A landscape phone sat at a 372px picture in an 844px
stage, indefinitely, with the capture free to keep whatever size it happened
to start at.

The desktop's own aspect ratio answers it without the latch — whichever edge
of the stage binds first — so the decision moved to
[`lib/remoteView.ts`](apps/web/src/lib/remoteView.ts) where it can be tested,
the same split as `keys.js` and `remoteInput.ts`. The landscape picture went
from 372x233 to 539x337, filling the stage exactly.

The general shape of this one is worth keeping: **a measurement that feeds the
thing it measures needs an outside reference**, or it converges on wherever it
started.

### `npm run dev:web` could not load at all

Two holes in the dev proxy, both of which made it look like something else:

- `'/s'` is a *prefix*, so it also matched `/src/…`. Every module request went
  to the API server, which answered with its SPA fallback, and the browser
  reported a MIME-type error for `main.tsx`. It is `'/s/'` now.
- `/ws` was never proxied. Realtime is not optional — job progress,
  `fs.changed` and every screen frame arrive over that socket — so the dev
  client connected, looked healthy, and silently never updated.

With both fixed the dev server runs the app, streams the desktop, and hot-
reloads CSS. One thing it still cannot do: **React's StrictMode double-mounts
the panel**, and the second mount's `screen.start` races the socket that is
being replaced, so Control and Sound stay disabled while frames arrive.
Confirmed to be StrictMode alone — remove it and dev behaves — and absent from
the production build, which is what the e2e suite runs against. Do screen-panel
work against `npm start`; use `dev:web` for everything else.

A related race in [`useRealtime.ts`](apps/web/src/hooks/useRealtime.ts) was
real in production too and is fixed: `onclose` tore down the sender and marked
the screen not-running without checking whether the socket closing was still
the current one, so a superseded socket could kill its own replacement.

### Some shortcuts can only ever be a button

The key bar was touch-only at first, on the reasoning that a laptop has a real
keyboard. That reasoning is wrong, and it is worth understanding why before
anyone "tidies" the bar back to touch-only:

- **The local window manager takes Win, Win+D, Win+E and Alt+Tab.** The page is
  never told they happened — there is no event to `preventDefault`. Press Win
  while controlling and your *own* Start menu opens.
- **The browser takes Ctrl+W, Ctrl+N, Alt+F4.** A page cannot cancel them.
- **Windows refuses Ctrl+Alt+Del on the far side.** It is the secure attention
  sequence; only a privileged process can raise it. Listed disabled in the
  menu, because it is the first thing anybody looks for.

So `SHORTCUTS` in `apps/web/src/lib/remoteInput.ts` is not a convenience list,
it is the set of things with no other route. It lives in the pure module rather
than the component because of one invariant worth a test: **every shortcut must
end by releasing its modifiers.** A combo that stops after its own keyup leaves
Alt or Win held on somebody else's desktop and turns their next keystroke into
an accelerator. `apps/web/test/remoteInput.test.ts` checks it against the real
`planKeyEvent` — the test crosses from web into server on purpose, because that
seam is the thing being tested.

Verified live once: the Start button opens Start on the far machine (foreground
becomes `Windows.UI.Core.CoreWindow`) and Escape closes it again.

Two things in there that are easy to get wrong:

- **Counting "did the bar wrap" by distinct button tops does not work.**
  Controls of different heights sit at different tops on the same row once they
  are vertically centred, so the first version of the test reported every
  layout as wrapped. It clusters vertical centres at half a control's height
  now.
- **`min-width: 0` on the readout is what stops the overflow.** A flex item
  defaults to `min-width: auto`, so a long string refuses to shrink and shoves
  its siblings off the end instead. That, not the button count, is why Close
  disappeared.

### The frame rate is bound by the grab, not by the encode

The most useful thing in this section, because it is the opposite of what the
settings imply. Measured at 2560x1600 on this machine:

```
grab (framebuffer readback) ... 39-56 ms   <- does not shrink with the output
encode ........................ 1.7-11 ms
```

`maxWidth` and `quality` buy **bytes, not frame rate**. Anyone chasing fps by
lowering them is turning the wrong dial, and the numbers in the README table
are there so the next person does not have to rediscover it.

Three things followed from that measurement:

- **Unchanged frames are not sent.** Hashing costs 0.5 ms; a static desktop
  skips 94% of frames and drops from ~14 Mbps to 0.067. A heartbeat frame every
  two seconds means a dropped frame cannot leave someone looking at a stale
  desktop. `LandropFrame.Reset()` forces one, and `join`, resize, quality and
  resume all call it — if you add a fourth thing that changes the picture
  without changing the *desktop*, it needs the same treatment.
- **The scale happens inside the grab.** `StretchBlt` from the screen DC rather
  than `CopyFromScreen` plus a GDI+ downscale. 54.7 → 48.1 ms at 1280 wide,
  mean absolute difference 1.4 of 255 against the old picture.
- **A still desktop is polled at 10 Hz instead of 30.** Skipping saves the
  encode but not the grab, and nothing notifies you that a screen changed.

**The frame-drop threshold was the biggest single cause of a low frame rate,
and it was not in the capture at all.** `realtime.js` skipped a frame when a
socket had more than 256 KB unsent — a flat number, written when a frame was
51 KB. At 2560 wide a frame is 334 KB, so *one* frame in flight already
exceeded it and the next was dropped unconditionally, on any link. A capture
producing 20 fps delivered under 10, and every dial the viewer had made it
worse: raising quality raised the frame size, which raised the drop rate. It is
two of the frame actually in hand now, with the old number as a floor for the
first frame. `realtime.test.js` pins it at three sizes.

The lesson generalises: **a constant derived from a measurement is only valid
while the measurement is.** There is probably another one of these somewhere.

Three traps in there, all of which cost real time:

- **`LockBits` converts the whole surface if you ask for the wrong format.**
  The hash cost 4.5 ms and got no faster when it sampled fewer pixels, because
  none of the 4.5 ms was hashing — it was `Format32bppRgb` requested from a
  `Format32bppArgb` bitmap. In its own format: 0.00014 ms. The call passes
  `bmp.PixelFormat` and must keep doing so.
- **An earlier benchmark said StretchBlt was half the speed of GDI+.** It was a
  correct measurement of the wrong thing: memory DC to memory DC, where there
  is no readback to avoid and therefore nothing to win. The same trap in a
  smaller way at 1:1, where `HALFTONE` filters a scale of one and made the
  full-desktop case slower than before — hence the plain `BitBlt` branch.
- **Timing separate processes on this machine is worthless.** The same config
  measured 4 fps and 20 fps ten minutes apart, and a comparison across six
  widths produced a ranking that was pure noise — partly other load, partly the
  probe's own previous run still shutting down, since a capture takes ~600 ms
  to notice `stop` when a frame takes 100 ms. Anything comparing two methods
  must interleave them **in one process** and report medians, which is what
  `bench-decide.ps1` did and why its answer held up.

**What would actually raise the ceiling** is the Desktop Duplication API, which
is DXGI, which is a native module, which is the C++ toolchain this machine does
not have. Same wall as the JPEG encoder and the SQLite driver. Do not spend a
day on GDI micro-optimisation expecting to find another 2x; it is not there.

**Input latency is bounded by the grab, not by the 2 ms pump.** Commands are
read before a frame and throughout the wait after it, but the grab itself is a
blocking call and nothing is processed while it runs. At a healthy 50 ms grab
that is invisible. It stops being invisible when the grab does not stay
healthy: with a second capture process running against the same framebuffer the
grab hit 248 ms, and a pointer probe that normally measures 0.0 px of error
measured 957 — the move simply had not been applied yet when the position was
read. Nothing was broken; it was contention, and it came back to 0.0 px on the
next run. Worth knowing before diagnosing a "pointer regression" that is really
two captures, a busy machine, or an unusually slow display driver. Fixing it
properly means grabbing on its own thread, which is a bigger change than it
sounds in a PowerShell host.

### Key mapping is in JavaScript, deliberately away from the injection

`lib/screen/keys.js` decides which virtual key, or whether to type a character
instead; `capture.ps1` only carries it out. That split exists so the decision
can be tested, because the injection cannot be: `SendInput` returns
`ERROR_ACCESS_DENIED` from anything without an interactive desktop, which
includes every test runner and every CI.

It earned the separation. All three of these shipped in the version that mapped
inline:

- `Shift+1` on a UK keyboard reports `key: '!'`, code point 33, which as a
  virtual key is **PageUp**. Every shifted symbol pressed some other key.
- `Ctrl+C` on Dvorak reports `key: 'j'` and copied nothing.
- `é` cannot be *pressed* on a US-layout server at all.

The fix is that a character and a key are different things. Characters go
through `KEYEVENTF_UNICODE`, which ignores the server's layout; shortcuts go by
`KeyboardEvent.code`, which is the physical key. **AltGr is not a shortcut** —
Ctrl+Alt together falls through to the character path, because across most of
Europe that is how `@` and `€` are typed.

Modifiers are **reconciled from a bitmask on every event, never replayed**. The
event most likely to be lost is a modifier's keyup — Alt+Tab moves focus out of
the page and the up for Alt goes elsewhere — and Alt held down on a desktop
nobody is watching turns every later keystroke into a menu accelerator.

### Movement stays on SetCursorPos while everything else moved to SendInput

`keybd_event` and `mouse_event` are gone: they cannot carry a scan code (which
games read), cannot set the extended-key bit (so the arrow keys were the
*numpad* arrows, doing whatever NumLock said), and cannot deliver two events
atomically.

Movement is the exception on purpose. `SendInput`'s absolute mode quantises the
desktop to 65535 steps — 12 steps per pixel on a wide virtual desktop, so a
rounding error — and the ±0 px pointer accuracy measured here is worth more
than the consistency. Buttons are injected wherever the cursor already is, so
the two mix without a seam. Do not "tidy" this into one API without re-measuring.

### Pointer latency was tied to the frame rate, and to the Windows timer

The loop read stdin once per frame, so at 15 fps a click waited up to 66 ms
behind the picture it was aimed at. Commands are pumped every 2 ms through the
wait between frames now.

That needed **`timeBeginPeriod(1)`**. `Thread.Sleep` is quantised to the system
timer, which Windows idles at 15.6 ms, so the sub-frame pump could not run more
than once a frame however short a sleep it asked for. The same quantisation had
been quietly costing frame rate all along: a 20 fps stream asking for a 50 ms
gap was getting 62 ms and running at 16. It is released in the `finally`,
because it is process-wide and costs the machine power.

### The trackpad is accelerated, and the slow end is below 1:1

`pointerGain` in `apps/web/src/lib/remoteInput.ts`: 0.45× when the finger is
almost still, 2.8× at a flick, on a squared curve. A linear delta forces one
choice between two incompatible jobs — fine enough to hit a close button means
a dozen swipes to cross the screen — and speed is what separates them, because
people move slowly when aiming and quickly when travelling.

The sub-1× half only works because **`MoveRelative` in `capture.ps1` keeps the
fractions**. A third of a pixel per event rounded on its own is nothing at all;
accumulated, it is exact placement. The two halves are one feature and removing
either breaks the other quietly — the pointer simply stops responding to
careful movement.

`MoveRelative` also resyncs from the real cursor whenever something else has
moved it, or the accumulator drifts away from a position that no longer exists.

### A phone could not type at all, and it did not look broken

A soft keyboard does not open unless something editable has focus, so `keydown`
never fired and every keystroke went nowhere — silently. There is a hidden
one-pixel `<textarea>` behind the panel now for the keyboard to open against,
and `beforeinput` is what is read from it, because Android reports nearly every
character as `key: 'Unidentified'` and predictive text replaces whole words at
once. There is no key there to map; the text is the only faithful thing.

It is `opacity: 0` and one pixel rather than `display: none` — either of those
makes it unfocusable, and an unfocusable field summons no keyboard. Its font is
16px because iOS zooms the page in on anything smaller.

The window key handler is **disabled on a coarse pointer** for the same reason:
with both listening, Android's real `Backspace` keydown *and* its
`deleteContentBackward` would each delete a character.

### Scrolling was calibrated wrong in two different ways

The line was `Math.round(-event.deltaY) * 2`. Chrome's 100-pixel notch became
200 Windows units where a notch is 120, so everything scrolled 67% too far; and
a precision touchpad reporting 7 pixels at a time had each event rounded
separately, so a slow scroll travelled measurably less far than a fast one over
the same distance. `wheelUnits` converts per `deltaMode` and carries the
remainder. Horizontal scrolling works now as well.

### What is verified, and how

The desktop was reachable for the second round of this work and was not for the
first, so almost everything is now measured rather than argued. Worth knowing
both what was checked and how, because the probes are cheap to rebuild:

| Claim | How it was checked | Result |
|---|---|---|
| Pointer lands where aimed | four normalised targets, cursor read back | **0.0 px** error |
| Sub-pixel accumulation | 30 nudges of 0.3334 px | moved exactly **10 px** |
| Modifiers reconcile | `mods=1`, then `GetAsyncKeyState` | held, then released |
| Keyboard, end to end | 10 cases typed into a focused text box | **10/10** |
| Audio capture | 440 Hz tone played, captured, analysed | 440 Hz, right level |
| Change detection | full-screen static window, 12 s | **94% skipped**, 0.067 Mbps |
| Quality control | bytes per frame at q40 vs q90 | 87 KB vs 185 KB |
| Pause | frames counted while paused | **0** |
| StretchBlt picture | pixel diff against the GDI+ result | **1.4/255** mean |

Two things about the probes that cost time and would cost it again:

- **`Control.Focused` is not "the foreground window".** A test form reported a
  focused text box and received nothing, because injected input goes to the
  *foreground* window and the form had never come forward. Every keyboard
  result was a silent zero until `SetForegroundWindow` was added — and the
  keystrokes were going to whatever was actually in front.
- **Two "failures" were the harness.** `é` came back mangled because Windows
  PowerShell writes stdout in the OEM codepage, not because the typing was
  wrong; and Ctrl+A appeared not to work because the Win32 EDIT control beneath
  every WinForms TextBox has never implemented select-all. Ctrl+Z, which it
  does implement, worked first time. Check the instrument before the subject.

**Still unverified:** the browser end of audio — scheduling, resampling,
drop-when-behind — has been reasoned about and never listened to. Press Sound
and listen; that is the whole test.

### Touch is a different interface, not a smaller one

`hooks/useTouch.ts` + the `(pointer: coarse)` block in app.css. A finger has no
hover, no right button and no modifier keys, so on a coarse pointer a tap
*opens* and the context menu is reached by long press — without it, rename,
share, delete and send-to-device are unreachable on a phone, which §6 does not
allow.

Two things that were only found by running it:

- **Selecting on mousedown breaks the tap.** The press selected the row, the
  re-render put the pane in selection mode, and the click that followed toggled
  it back off instead of opening. Press-to-select is a mouse behaviour — it
  exists so a drag can carry the row under the cursor — and is now skipped
  entirely on touch.
- **The long-press timer has to be cancelled from the window.** A scroll drags
  the finger off the row within 24px, and the element's own `pointermove` stops
  firing the moment it does, so listening there meant the menu opened in the
  middle of every scroll. The hook listens on window and treats `scroll` itself
  as a cancel.

### The markdown renderer is hand-rolled

`apps/web/src/lib/markdown.ts` is ~600 lines of CommonMark-plus-GFM rather than
`marked` + `dompurify`, and the reason is where the output goes:
`dangerouslySetInnerHTML`. Safety here is structural rather than a sanitiser
bolted on after — every run of author text is escaped before it is emitted, raw
HTML is never passed through, and every URL goes through `safeUrl`. Inline
parsing runs in three passes (extract-to-placeholder, escape, then emphasis) so
an emphasis regex can never see the inside of a code span or a URL.

Cost: no reference links, no footnotes, no HTML blocks. Swapping in a library is
fine — but then the sanitiser is not optional, and the 37 tests in
`apps/web/test/markdown.test.ts` are the contract it has to meet.

### A column keeps its flexible track until it is dragged

`name` is `minmax(160px, 1fr)` so an untouched list fills the pane; the first
drag of its grip converts it to an explicit px width like every other column.
Header and rows read the same `grid-template-columns` string, which is what
keeps them aligned mid-drag. Widths, order and choice all live in the same
persisted prefs blob.

While in there: `savePrefs` used to `JSON.stringify` the whole store, which put
the current listing into `localStorage` on every column click. It picks keys
explicitly now — a 50k-entry folder is not something to write on a sort.

### `realpathSync.native`, not `realpathSync`

Node's async `fsp.realpath` hits libuv while sync `realpathSync` is a JS
emulation, and on Windows they disagree about 8.3 short names (`RIZWAN~1`). A
mismatch breaks containment. Native also canonicalises short names, which are an
alias vector in their own right.

---

## 5. What is NOT done

Be honest about these; they are all documented in the README too.

### Never run at all

- **Desktop audio has never been *heard*.** The capture end is measured (a
  440 Hz tone in, 440 Hz out at the right level), and the browser end —
  scheduling, resampling, the drop-when-behind rule — has only been reasoned
  about. Press Sound and listen; that is the whole test.
- **Full screen's auto-hiding bar has never been seen.** The CSS and the timer
  are straightforward, but `:fullscreen` cannot be entered from a headless
  Playwright run without a real gesture, so the hide, the reveal strip and the
  floating key bar are all unexercised. Everything *around* them — one row, no
  spill, chrome under 15% — is measured at six shapes.
- **The panel has now been rendered, on three phone shapes, against a live
  capture** — which is how the layout numbers above were measured. What that
  covered: the panel opens, frames arrive, Control engages, the key bar and
  the settings sheet lay out. What it did **not** cover: the monitor picker,
  Pause, Save this frame and the quality steps have still never been clicked
  in a browser. Everything behind them is verified through `ScreenShare`
  directly — quality changes the bytes, pause stops the frames, a bogus
  display is refused — so they are covered by types and by the server-side
  tests, not by use.
- **Nothing multi-monitor has been exercised.** This machine has one display,
  so the picker has only ever been offered `all` and one entry, and the code
  that confines the pointer to a chosen display has never had a second display
  to be confined away from.
- **The Expo app has never run on a device or simulator.** It now *builds*:
  `npm --prefix apps/mobile run build:apk` produces a signed release APK, so
  Metro, Hermes, codegen and reanimated's C++ all work. But no phone has been
  attached to this machine, so nothing below the compiler has been exercised —
  no screen rendered, no pairing performed, no byte moved. It typechecks against
  real SDK 52 types, and its three consequential pure modules are unit-tested
  (QR parsing, chunk arithmetic, pin reconciliation). Everything else is
  unverified —
  including the offline-pin download path and the PDF hand-off added since the
  last handoff, both of which typecheck and neither of which has been run.
  `app.json` has a placeholder `eas.projectId` you must replace.
- **Tailscale remote access.** Documented per §11, never exercised.
- **mDNS discovery from a phone.** Advertising is confirmed *starting*; nothing
  has ever discovered it.

### Missing features

| Gap | Where |
|---|---|
| Share target is Android-only; iOS needs a native Share Extension target | mobile |
| Video thumbnails untested — no `ffmpeg` on this machine | server |

The iOS share target is the one gap left deliberately unwritten. It is not a
screen: it is a second build target, an app group to carry the payload across
process boundaries, and Swift inside that target — none of which `app.json` can
express and none of which can be checked without a Mac and a provisioning
profile. Writing it blind would produce code nobody could tell was wrong.

### §15 definition of done — where it really stands

Seven of eight demonstrated. The one that is not:

- **Phone↔laptop push with no manual IP** — the laptop half works and is
  covered; the phone half has never run, because the app has never run.

The two that were open at the last handoff are now closed with measurements,
not arguments:

- **4 GB resume** — `npm run verify:resume` runs it at 4 GiB for real: 512
  chunks, `SIGKILL` at chunk 256, restart, rejoin by `clientId`, send the 256
  the server did not have, assemble. The server's digest, a fresh hash of the
  file on disk, and one computed from the generated bytes all agree
  (`baf329dd…`). Assembly of 4 GiB takes ~29 s.
- **50k-entry scroll** — `e2e/scale.spec.ts` builds the folder and measures.
  On this machine: 301 frames, **median 16.7 ms, p95 16.8 ms**, with fewer than
  100 row nodes in the DOM throughout.

That run also found a real defect, now fixed: `complete()` in
[`uploads.js`](apps/server/src/lib/uploads.js) used to run one `pipeline(…,
{ end: false })` per chunk into a shared write stream, leaking a listener each
time round. Invisible at 16 chunks, 512 dead listeners and a Node warning at
4 GB. It is one pipeline over a generator now.

---

## 6. How to work on this

### Conventions the codebase follows

- Comments explain **why**, never what. Match that density.
- Every user-visible string follows §8: active voice, sentence case, no
  exclamation marks, no apologies. The button says **Move**, the toast says
  **Moved**.
- Every number in the UI is in the mono face with tabular figures. No exceptions.
- API responses are always `{ ok: true, data }` or `{ ok: false, error }`.
  Error codes live in `packages/shared/src/constants.ts` and map to HTTP status
  via `ERROR_STATUS`.
- Adding an endpoint: it is protected by default. The auth hook in `server.js`
  is global and only exempts `/api/pair/*`, `/healthz`, `/s/*`.
- Adding a job kind: add to `JOB_KINDS` in shared, implement in
  `jobs/operations/`, register in `jobs/operations/index.js`.
- Adding a table: append a migration to the array in `db/index.js`. They are
  forward-only, numbered, and each runs in a transaction.
- Adding a web list column: `ColumnKey` and the three maps at the top of
  `store/browse.ts`, then a branch in `Cell` in `FilePane.tsx`. Persisted prefs
  are screened on load by `sanitiseColumns`, so an unknown key from an older
  session cannot break the list.

### Test helper

`apps/server/test/helpers/server.js` builds a real server over a temp sandbox. It
pairs a device and **wraps `app.inject` to attach the token automatically**, so
existing tests did not change when auth became mandatory. Use `server.injectRaw`
when you want to test the unauthenticated path.

The sandbox tree is documented in that file's header.

### Things that have bitten before

- **Playwright tests share one server.** Each test must create its own fixtures
  and scope its selectors — two failures were cross-test contamination, not
  product bugs.
- **`archiver` sanitises `../` out of entry names**, so you cannot build a
  zip-slip test with it directly. `api.archive.test.js` patches the filename
  bytes post-hoc with a same-length placeholder.
- **`node-stream-zip` screens entry names itself** and rejects the whole archive.
  That shadows our own guard on the zip path, so `safeEntryTarget` is unit-tested
  directly — it is what tar actually relies on.
- **`frame-ancestors` is ignored in a `<meta>` CSP.** It only works as a real
  header. Bit us once on the share page.
- **Selecting a zustand *method* is not reactive.** A method's identity never
  changes, so `usePins((s) => s.isPinned)` renders a stale answer forever.
  Select the state it reads and compute in the component. Cost one wrong label
  on the mobile sheet.
- **`pipeline(…, stream, { end: false })` in a loop leaks listeners.** One per
  iteration onto the shared destination. Fine at 16 chunks, a Node warning and
  512 dead listeners at 4 GB — the shape to reach for is one pipeline over a
  generator that walks everything.
- **A logged-out Tailscale adapter poisons the pairing URL.** It stays `Up`,
  self-assigns `169.254.x.x`, and enumerates *before* Wi-Fi — so `preferredHost`
  took it and the banner printed an address no phone could route to, with the
  real LAN address sitting right there. Link-local is filtered out now
  ([`lib/addresses.js`](apps/server/src/lib/addresses.js)), and there are tests
  over the exact interface list this machine produces.
- **A root at `C:\` makes chokidar shout.** `C:\DumpStack.log`,
  `C:\System Volume Information`, `C:\Recovery` and `C:\PerfLogs` all refuse to
  be watched, once per boot, with a full stack trace each. Those refusals are
  correct and unactionable, so `attachWatcherDiagnostics` routes EPERM/EACCES/
  ENOENT/EBUSY/ENOTDIR to debug and leaves everything else at warn.
- **A theme missing from index.html's allow-list falls back in silence.** The
  boot script screens `localStorage` before first paint; `glass-dark` was absent
  from that object and reverted to light on every reload, with the *correct*
  value still in storage. Every entry in `THEMES` must appear there, and the e2e
  test now reloads on each theme rather than just the first.
- **Two copies of the same audit-path logic had drifted.** `routes/ops.js`
  logged the accepted entry and `jobs/engine.js` logged the finished one, each
  with its own flattener, so fixing one changed half the log. They share
  [`lib/refs.js`](apps/server/src/lib/refs.js) now.
- **A modifier shortcut that must work *inside* a text field has to be handled
  before the typing guard.** `useKeyboard` returns early on inputs so typing a
  filename never triggers an operation — which meant `Ctrl+K` opened the palette
  and then could never close it, because the palette's own search box is a
  typing target. The toggle is checked above that guard now.
- **A spawned child keeps a failing script alive.** `scripts/resume-check.mjs`
  once printed its error and then hung forever, because the server it started
  held the event loop open. Its catch kills the child now.

---

## 7. Useful one-liners

```bash
# Rebuild shared after touching packages/shared (do this before running the server)
npm run build:shared

# Single test file
npx vitest run apps/server/test/api.sync.test.js

# One Playwright test with full output
npx playwright test e2e/sharing.spec.ts --grep "password-gated"

# Web dev server on :7421, proxying the API to :7420
npm run dev:web

# Read the current pairing PIN from a running server's log
# (the e2e fixture does exactly this — see e2e/fixture.ts waitForPin)
```

**The kill-and-resume script** is now committed at
[`scripts/resume-check.mjs`](scripts/resume-check.mjs) rather than living in a
scratch dir where the last one was lost. `npm run verify:resume` runs it at
4 GiB; `-- --size 128MiB` is the seconds-long version; `-- --keep` leaves the
sandbox behind to look at.

---

## 8. Obvious next moves

Roughly in order of value:

0. **Press Sound and listen, then press the rest of the buttons.** The
   pointer, the keyboard, the capture and now the phone layout are all
   measured (see §4); the browser end of *audio* has still never been heard,
   and Pause, quality, the monitor picker and Save this frame have never been
   clicked. Ten minutes against `npm start` — not `dev:web`, see §4 — and it
   is the last gap in a feature that is otherwise verified end to end.
1. **Install the APK on a phone and use it.** It is by far the largest
   unverified surface, and the only thing standing between the project and §15
   being fully demonstrated. The build side is solved —
   `npm --prefix apps/mobile run build:apk` — so this is now just: copy
   `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` to a
   phone, install it, pair, and push a file. Start with discovery: mDNS via
   `react-native-zeroconf` is the one dependency whose behaviour is entirely
   runtime and has never executed. Everything else here is small next to it.
2. **The iOS share extension** — a config plugin plus a native target. Needs a
   Mac. See §5.
3. **Exercise Tailscale** — documented per §11, never actually run from mobile
   data.
4. **Video thumbnails** — the code path exists and is unexercised because this
   machine has no `ffmpeg`. Installing it and opening a folder of video is the
   whole test.
5. **Federated sync** — the `remote_device_id` slot, if device-to-device is
   actually wanted. Needs outbound pairing (the server acting as a client of
   another server).

---

## 9. Prompt to open the next session with

> Read HANDOFF.md and SPEC.md in full. The project is at
> `C:\Users\you\Documents\claude\landrop`. All nine phases of §14 are
> built and 729 tests pass. Confirm the tests still pass, then <your task>.

For a specific piece of work, add the relevant §-number from SPEC.md — the
codebase comments reference those sections throughout, so it is the fastest way
to point at intent.
