/**
 * The WebSocket hub (§4).
 *
 * Two responsibilities:
 *
 *  - fan job progress and device events out to every connected client, which is
 *    what lets the transfer bay stop polling;
 *  - watch the filesystem, but only the directories clients are *actually
 *    looking at*. Watching whole roots recursively would mean an inotify handle
 *    per file on a 50k-entry tree, so watchers are reference-counted per
 *    subscribed directory and torn down when the last viewer leaves.
 *
 * Filesystem events are debounced 250 ms per directory, per §4 — a save from an
 * editor can produce a dozen events for one logical change.
 */

import path from 'node:path';
import chokidar from 'chokidar';

/**
 * Errors from the watcher that mean "the OS will not let you look at this",
 * which is an answer rather than a fault. Expected on any root wide enough to
 * include system files, and silent by design — see the handler below.
 */
const UNWATCHABLE = new Set(['EPERM', 'EACCES', 'ENOENT', 'EBUSY', 'ENOTDIR']);
import { FS_WATCH_DEBOUNCE_MS, ServerEvent } from '@landrop/shared';
import { AUDIO_MAGIC } from './screen.js';

/**
 * Skip a frame once a socket has more than two frames' worth unsent: enough to
 * ride out a hiccup, little enough that latency cannot creep.
 *
 * "Two frames' worth" has to be measured, not assumed, and this is the bug
 * that taught it. The limit was a flat 256 KB, written when a frame was 51 KB
 * and four frames really did fit inside it. At 2560 wide and quality 75 a
 * frame is **334 KB** — so a single frame in flight already exceeded the
 * limit, and the next one was dropped every time, whatever the link was doing.
 * A capture producing 20 fps delivered under 10, and every dial the viewer had
 * made it worse: raising quality raised the frame size, which raised the drop
 * rate.
 *
 * The floor stays for the first frame, before any size is known.
 */
const SCREEN_BACKLOG_FLOOR = 256 * 1024;
const SCREEN_BACKLOG_FRAMES = 2;

/**
 * The same idea for audio, at a tenth of the size.
 *
 * A dropped video frame costs one sixtieth of a second of staleness and is
 * invisible; a dropped audio packet is a click. So the limit is tight enough
 * that the stream is cut before it can drift seconds behind the picture, which
 * is the failure worth avoiding — 32 KB is about 170 ms of 48 kHz stereo.
 */
const AUDIO_BACKLOG_BYTES = 32 * 1024;

/** One connected client. */
class Session {
  constructor(socket, device) {
    this.socket = socket;
    this.device = device;
    /** Set of `root:path` keys this client is watching. */
    this.watching = new Set();
    /** True while this client is receiving screen frames. */
    this.screen = false;
    /** True while it is also receiving the desktop's audio. */
    this.audio = false;
    this.alive = true;
  }

  /**
   * Frames go out as raw binary rather than base64 JSON: a 51 KB JPEG becomes
   * 68 KB once base64'd, and at 12 fps that is half a megabit of pure overhead.
   *
   * Dropped rather than queued when the socket is already behind. A viewer on
   * a slow link wants the *current* screen, and queueing frames it cannot keep
   * up with turns a live view into an ever-growing replay.
   */
  sendFrame(frame, backlogLimit) {
    if (this.socket.readyState !== 1) return false;
    if ((this.socket.bufferedAmount ?? 0) > backlogLimit) return false;
    try {
      this.socket.send(frame, { binary: true });
      return true;
    } catch {
      return false;
    }
  }

  send(message) {
    if (this.socket.readyState !== 1) return;
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      // A socket that died between the check and the write is not an error
      // worth failing a broadcast over.
    }
  }
}

export class RealtimeHub {
  #sessions = new Set();
  #configStore;
  #logger;

  /** watchKey -> { watcher, refs, timer } */
  #watchers = new Map();

  #screen = null;
  /** Who asked for the far clipboard, so the answer goes to them alone. */
  #clipboardWaiter = null;

  constructor({ configStore, logger = null, screen = null } = {}) {
    this.#configStore = configStore;
    this.#logger = logger;
    this.#screen = screen;

    // One capture, fanned out to whoever is watching.
    screen?.on('frame', (frame) => {
      // Sized from the frame in hand, so the rule means the same thing at
      // 51 KB and at 334 KB. See the note on SCREEN_BACKLOG_FLOOR.
      const limit = Math.max(SCREEN_BACKLOG_FLOOR, frame.length * SCREEN_BACKLOG_FRAMES);
      for (const session of this.#sessions) {
        if (session.screen) session.sendFrame(frame, limit);
      }
    });

    screen?.on('stopped', () => {
      for (const session of this.#sessions) {
        if (!session.screen) continue;
        session.screen = false;
        session.audio = false;
        session.send({ type: ServerEvent.SCREEN_STATE, running: false });
      }
    });

    /*
     * Audio packets, tagged so the client can tell them from a JPEG.
     *
     * Tagged once here rather than once per listener: the concat is the only
     * copy in the path, and doing it inside the loop would repeat it for every
     * phone in the house.
     */
    screen?.on('audio', (packet) => {
      const tagged = Buffer.concat([AUDIO_MAGIC, packet]);
      for (const session of this.#sessions) {
        if (session.audio) session.sendFrame(tagged, AUDIO_BACKLOG_BYTES);
      }
    });

    screen?.on('audio-format', (format) => {
      for (const session of this.#sessions) {
        if (session.audio) session.send({ type: ServerEvent.SCREEN_AUDIO, streaming: true, format });
      }
    });

    /*
     * Measured throughput, to whoever is watching. Only to them: it is a
     * detail of a stream nobody else is receiving, and it arrives every two
     * seconds, which is often enough to be worth not broadcasting.
     */
    screen?.on('stats', (stats) => {
      for (const session of this.#sessions) {
        if (session.screen) session.send({ type: ServerEvent.SCREEN_STATS, stats });
      }
    });

    /*
     * Where the pointer is, to whoever is watching.
     *
     * Only to them, like the stats — but unlike the stats this arrives up to
     * thirty times a second, so the `session.screen` test is doing real work:
     * a house full of paired phones that are not watching would otherwise
     * each be woken thirty times a second to be told about a mouse.
     */
    screen?.on('cursor', (cursor) => {
      for (const session of this.#sessions) {
        if (session.screen) session.send({ type: ServerEvent.SCREEN_CURSOR, ...cursor });
      }
    });

    // The capture only learns what displays exist once it has started, so the
    // picker cannot be filled in at join time.
    screen?.on('monitors', () => {
      for (const session of this.#sessions) {
        if (session.screen) session.send(this.#screenState(true));
      }
    });

    /*
     * The far machine's clipboard, back to whoever asked for it.
     *
     * Only to them. It is an answer to one question, and a clipboard can hold
     * whatever a password manager put there thirty seconds ago — broadcasting
     * it to every paired device would be a different feature entirely.
     */
    screen?.on('clipboard', (text) => {
      const waiter = this.#clipboardWaiter;
      this.#clipboardWaiter = null;
      if (waiter && this.#sessions.has(waiter) && waiter.screen) {
        waiter.send({ type: ServerEvent.SCREEN_CLIPBOARD, text });
      }
    });

    screen?.on('audio-stopped', ({ reason = null } = {}) => {
      for (const session of this.#sessions) {
        if (!session.audio) continue;
        session.audio = false;
        session.send({ type: ServerEvent.SCREEN_AUDIO, streaming: false, reason });
      }
    });
  }

  get connectionCount() {
    return this.#sessions.size;
  }

  /* ---------------------------------------------------------------- *
   * Connections
   * ---------------------------------------------------------------- */

  add(socket, device) {
    const session = new Session(socket, device);
    this.#sessions.add(session);
    session.send({ type: ServerEvent.READY, deviceId: device.deviceId });
    return session;
  }

  remove(session) {
    if (this.#clipboardWaiter === session) this.#clipboardWaiter = null;
    if (session.screen) {
      session.screen = false;
      session.audio = false;
      this.#screen?.leave(session);
    }
    for (const key of session.watching) this.#releaseWatch(key);
    session.watching.clear();
    this.#sessions.delete(session);
  }

  /** Drop every socket held by a device — used when it is revoked. */
  disconnectDevice(deviceId) {
    for (const session of [...this.#sessions]) {
      if (session.device.deviceId !== deviceId) continue;
      try {
        session.socket.close(4003, 'device revoked');
      } catch {
        /* already gone */
      }
      this.remove(session);
    }
  }

  /* ---------------------------------------------------------------- *
   * Client messages
   * ---------------------------------------------------------------- */

  handle(session, message) {
    switch (message.type) {
      case 'ping':
        session.send({ type: ServerEvent.PONG });
        return;

      case 'watch.subscribe': {
        const key = `${message.root}:${message.path}`;
        if (session.watching.has(key)) return;
        session.watching.add(key);
        this.#acquireWatch(key, message.root, message.path);
        return;
      }

      case 'watch.unsubscribe': {
        if (message.root === undefined) {
          // No target means "stop watching everything", which is what a client
          // navigating away or backgrounding should send.
          for (const key of session.watching) this.#releaseWatch(key);
          session.watching.clear();
          return;
        }
        const key = `${message.root}:${message.path ?? ''}`;
        if (!session.watching.delete(key)) return;
        this.#releaseWatch(key);
        return;
      }

      case 'screen.start': {
        if (session.screen) return;
        const result = this.#screen?.join(session, {
          deviceId: session.device?.deviceId ?? null,
          deviceName: session.device?.name ?? 'a device',
        }) ?? { ok: false, reason: 'Screen sharing is not available.' };

        if (!result.ok) {
          session.send({
            type: ServerEvent.SCREEN_STATE,
            running: false,
            reason: result.reason,
          });
          return;
        }
        session.screen = true;
        session.send(this.#screenState(true));
        return;
      }

      case 'screen.clipboard': {
        if (!session.screen) return;
        // Refused rather than ignored: a viewer who cannot control cannot read
        // the clipboard either, and silence would look like an empty one.
        if (!this.#screen?.inputAllowed) {
          session.send({
            type: ServerEvent.SCREEN_STATE,
            running: true,
            reason: 'Take control first — the clipboard follows the keyboard.',
            ...this.#screenState(true),
          });
          return;
        }
        // The answer to a pull comes back on the `clipboard` event below; only
        // the asker is waiting for it, so only the asker is told.
        if (message.action === 'pull') this.#clipboardWaiter = session;
        this.#screen.clipboard(message.action === 'push' ? 'set' : 'get', message.text ?? '');
        return;
      }

      case 'screen.settings': {
        if (!session.screen) return;
        const changed = this.#screen?.applySettings(message);
        if (!changed) return;
        // To everyone watching, not just whoever asked: there is one capture,
        // so a control that moved for one viewer moved for all of them, and a
        // panel showing otherwise would be lying.
        for (const other of this.#sessions) {
          if (other.screen) other.send(this.#screenState(true));
        }
        return;
      }

      case 'screen.audio': {
        if (!message.on) {
          if (!session.audio) return;
          session.audio = false;
          this.#screen?.leaveAudio(session);
          session.send({ type: ServerEvent.SCREEN_AUDIO, streaming: false });
          return;
        }
        if (session.audio) return;
        const result = this.#screen?.joinAudio(session) ?? {
          ok: false,
          reason: 'Screen sharing is not available.',
        };
        if (!result.ok) {
          session.send({ type: ServerEvent.SCREEN_AUDIO, streaming: false, reason: result.reason });
          return;
        }
        session.audio = true;
        // The format may be null for a moment: the capture has not announced
        // itself yet, and `audio-format` follows when it does.
        session.send({
          type: ServerEvent.SCREEN_AUDIO,
          streaming: true,
          format: result.format ?? null,
        });
        return;
      }

      case 'screen.size': {
        if (!session.screen) return;
        this.#screen?.requestWidth(session, message.width);
        return;
      }

      case 'screen.stop': {
        if (!session.screen) return;
        session.screen = false;
        session.audio = false;
        // `leave` drops the audio too — sound with the panel closed is not a
        // state this offers.
        this.#screen?.leave(session);
        session.send({ type: ServerEvent.SCREEN_STATE, running: false });
        return;
      }

      case 'screen.input': {
        // Silently ignored when control is off: the client is told once, when
        // it starts, and does not need a refusal per mouse move.
        if (!session.screen) return;
        const { type, ...event } = message;
        this.#screen?.input(event);
        return;
      }

      default:
    }
  }

  /** One description of the capture, so every sender of it agrees. */
  #screenState(running) {
    return {
      type: ServerEvent.SCREEN_STATE,
      running,
      allowInput: this.#screen?.inputAllowed ?? false,
      audio: this.#screen?.audioAvailable ?? false,
      ...(this.#screen?.settings() ?? {}),
    };
  }

  /* ---------------------------------------------------------------- *
   * Filesystem watching, reference-counted per directory
   * ---------------------------------------------------------------- */

  #acquireWatch(key, rootId, relPath) {
    const existing = this.#watchers.get(key);
    if (existing) {
      existing.refs += 1;
      return;
    }

    const root = this.#configStore.current.roots.find((candidate) => candidate.id === rootId);
    if (!root) return;

    // The path came from a client, so it is resolved the same way every other
    // client path is. A subscription must not become a way to watch /etc.
    const target = relPath ? path.join(root.realPath, ...relPath.split('/')) : root.realPath;
    const insensitive = process.platform === 'win32' || process.platform === 'darwin';
    const within = insensitive
      ? target.toLowerCase().startsWith(root.realPath.toLowerCase())
      : target.startsWith(root.realPath);
    if (!within) return;

    let watcher;
    try {
      watcher = chokidar.watch(target, {
        // Only this directory. Recursion is what makes watchers expensive, and
        // a client only ever looks at one folder at a time.
        depth: 0,
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
      });
    } catch (err) {
      this.#logger?.warn?.({ err, key }, 'could not watch directory');
      return;
    }

    const entry = { watcher, refs: 1, timer: null };
    const fire = () => {
      entry.timer = null;
      this.broadcast({ type: ServerEvent.FS_CHANGED, root: rootId, path: relPath });
    };
    const onChange = () => {
      // §4: debounced 250 ms. One save can emit add + change + unlink.
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(fire, FS_WATCH_DEBOUNCE_MS);
      entry.timer.unref?.();
    };

    watcher.on('add', onChange);
    watcher.on('addDir', onChange);
    watcher.on('unlink', onChange);
    watcher.on('unlinkDir', onChange);
    watcher.on('change', onChange);
    this.attachWatcherDiagnostics(watcher, key);

    this.#watchers.set(key, entry);
  }

  /**
   * Routes watcher errors by whether anything can be done about them.
   *
   * Watching a wide root puts the OS's own files in scope, and it refuses to
   * let anyone watch them — `C:\DumpStack.log`, `C:\System Volume Information`,
   * `C:\Recovery`, `C:\PerfLogs`. Those refusals are correct and unactionable,
   * so they stay at debug: a root at `C:\` would otherwise bury the boot banner
   * under a stack trace per system file. Anything else still warns.
   *
   * Separate from `#acquireWatch` so the routing is testable without a real
   * directory to watch.
   */
  attachWatcherDiagnostics(watcher, key) {
    watcher.on('error', (err) => {
      if (UNWATCHABLE.has(err?.code)) {
        this.#logger?.debug?.({ err, key }, 'skipped an unwatchable path');
        return;
      }
      this.#logger?.warn?.({ err, key }, 'watcher error');
    });
  }

  #releaseWatch(key) {
    const entry = this.#watchers.get(key);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;

    if (entry.timer) clearTimeout(entry.timer);
    void entry.watcher.close().catch(() => {});
    this.#watchers.delete(key);
  }

  /** Directories currently watched, for diagnostics and tests. */
  get watchedKeys() {
    return [...this.#watchers.keys()];
  }

  /* ---------------------------------------------------------------- *
   * Outbound
   * ---------------------------------------------------------------- */

  broadcast(message) {
    for (const session of this.#sessions) session.send(message);
  }

  /** Only to clients watching the directory a change happened in. */
  broadcastToWatchers(rootId, relPath, message) {
    const key = `${rootId}:${relPath}`;
    for (const session of this.#sessions) {
      if (session.watching.has(key)) session.send(message);
    }
  }

  broadcastJob(job) {
    const type =
      job.state === 'done' || job.state === 'partial'
        ? ServerEvent.JOB_DONE
        : job.state === 'failed' || job.state === 'cancelled'
          ? ServerEvent.JOB_FAILED
          : ServerEvent.JOB_PROGRESS;
    this.broadcast({ type, job });
  }

  broadcastDeviceJoined(device) {
    this.broadcast({ type: ServerEvent.DEVICE_JOINED, device });
  }

  broadcastDeviceLeft(deviceId) {
    this.broadcast({ type: ServerEvent.DEVICE_LEFT, deviceId });
  }

  broadcastClipboardUpdated(clipboard) {
    this.broadcast({ type: ServerEvent.CLIPBOARD_UPDATED, clipboard: clipboard ?? null });
  }

  /** Someone opened a public link. Everyone paired gets to know. */
  broadcastShareHit(token, path) {
    this.broadcast({ type: ServerEvent.SHARE_HIT, token, path });
  }

  /**
   * Deliver a push to one device's live sockets.
   * @returns {number} how many connections it reached — zero means it waits.
   */
  sendToDevice(deviceId, send) {
    let reached = 0;
    for (const session of this.#sessions) {
      if (session.device.deviceId !== deviceId) continue;
      session.send({ type: ServerEvent.SEND_RECEIVED, send });
      reached += 1;
    }
    return reached;
  }

  async close() {
    for (const session of [...this.#sessions]) {
      try {
        session.socket.close(1001, 'server shutting down');
      } catch {
        /* already gone */
      }
    }
    this.#sessions.clear();
    for (const [, entry] of this.#watchers) {
      if (entry.timer) clearTimeout(entry.timer);
      await entry.watcher.close().catch(() => {});
    }
    this.#watchers.clear();
  }
}
