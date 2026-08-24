/**
 * Screen sharing, desktop audio and remote input.
 *
 * A capture process is started on demand, shared by every viewer, and stopped
 * the moment the last one leaves — so a server nobody is watching pays nothing
 * and, more to the point, nobody's screen is being read. Audio is a second
 * process on the same terms, started only when somebody presses Sound.
 *
 * Windows only. The picture is `System.Drawing.Graphics.CopyFromScreen` and the
 * sound is WASAPI loopback, both driven from long-lived PowerShell processes,
 * chosen because they need no native npm module (this machine has no C++
 * toolchain — see the SQLite note in the README) and no ffmpeg. macOS and Linux
 * report unsupported rather than pretending.
 *
 * ── Why this is off by default ─────────────────────────────────────
 *
 * Every other feature here reads and writes files inside configured roots.
 * This one hands over the desktop, and with `allowInput` the keyboard and
 * mouse too — which includes any application already signed in on it. So it is
 * opt-in twice in landrop.config.json, viewing and control are separate
 * switches, and every session start and stop is written to the audit log.
 *
 * Audio is the exception that proves the shape: it defaults *on*, because it
 * cannot be reached without `enabled` and a screen share that is silently
 * silent is the surprising outcome rather than the careful one.
 */

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planKeyEvent } from './screen/keys.js';

const SCRIPT = fileURLToPath(new URL('./screen/capture.ps1', import.meta.url));
const AUDIO_SCRIPT = fileURLToPath(new URL('./screen/audio.ps1', import.meta.url));

/** "LNDF" — the frame marker written by capture.ps1. */
export const FRAME_MAGIC = Buffer.from([0x4c, 0x4e, 0x44, 0x46]);
/** "LNDA" — the packet marker written by audio.ps1. */
export const AUDIO_MAGIC = Buffer.from([0x4c, 0x4e, 0x44, 0x41]);

/** A frame larger than this means the stream desynced, not a huge screenshot. */
const MAX_FRAME_BYTES = 32 * 1024 * 1024;

/**
 * Pulls `LNDF`-framed JPEGs — or `LNDA`-framed PCM — out of a byte stream.
 *
 * Separate from the process so it can be tested without spawning anything, and
 * resynchronising: if a stray byte ever reaches stdout the parser scans forward
 * for the next magic rather than treating the rest of the session as one
 * enormous corrupt frame.
 */
export class FrameParser {
  #buffer = Buffer.alloc(0);
  #magic;

  /** @param {Buffer} magic which stream this is reading. Video by default. */
  constructor(magic = FRAME_MAGIC) {
    this.#magic = magic;
  }

  /**
   * @param {Buffer} chunk
   * @returns {Buffer[]} complete JPEG frames, in order
   */
  push(chunk) {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    const frames = [];

    for (;;) {
      const start = this.#buffer.indexOf(this.#magic);
      if (start === -1) {
        // Keep the last three bytes: the magic may straddle two chunks.
        if (this.#buffer.length > 3) this.#buffer = this.#buffer.subarray(this.#buffer.length - 3);
        break;
      }
      if (start > 0) this.#buffer = this.#buffer.subarray(start);
      if (this.#buffer.length < 8) break;

      const length = this.#buffer.readUInt32BE(4);
      if (length === 0 || length > MAX_FRAME_BYTES) {
        // Not a real header. Step past this magic and look for the next.
        this.#buffer = this.#buffer.subarray(4);
        continue;
      }
      if (this.#buffer.length < 8 + length) break;

      frames.push(this.#buffer.subarray(8, 8 + length));
      this.#buffer = this.#buffer.subarray(8 + length);
    }

    return frames;
  }
}

export class ScreenShare extends EventEmitter {
  #configStore;
  #logger;
  #audit;
  #child = null;
  #parser = new FrameParser();
  /** viewer id -> the width that viewer can actually display. */
  #viewers = new Map();
  #frames = 0;
  #startedAt = 0;
  /** Width the capture is currently producing, so a resize is not re-sent. */
  #width = 0;
  /** Displays the capture reported it could see, once it has said. */
  #monitors = [];
  /** Settings that belong to the capture, not to a viewer — see #applySettings. */
  #monitor = 'all';
  #quality = 0;
  #paused = false;

  /* Audio is a second process. See the header comment in screen/audio.ps1. */
  #audioChild = null;
  #audioParser = new FrameParser(AUDIO_MAGIC);
  /** Viewer ids that have asked to hear the desktop, not just watch it. */
  #listeners = new Set();
  /** `{ rate, channels }` once the capture has announced itself. */
  #audioFormat = null;
  #audioBytes = 0;
  /**
   * The endpoint can change under a running capture — headphones in, a monitor
   * with speakers going to sleep — and the script exits when it does. One
   * restart is right and a loop of them is not, so a restart that dies before
   * producing a single packet is not tried again.
   */
  #audioRestarted = false;

  constructor({ configStore, logger = null, auditRepo = null }) {
    super();
    this.#configStore = configStore;
    this.#logger = logger;
    this.#audit = auditRepo;
  }

  get #config() {
    return this.#configStore.current.remoteDesktop ?? { enabled: false, allowInput: false };
  }

  get available() {
    return process.platform === 'win32' && this.#config.enabled === true;
  }

  get inputAllowed() {
    return this.available && this.#config.allowInput === true;
  }

  /**
   * Sound follows the picture: this cannot turn anything on by itself, it only
   * says whether an already-shared desktop is silent. Default is on — see the
   * note on the config schema for why that is the safe way round.
   */
  get audioAvailable() {
    return this.available && this.#config.audio !== false;
  }

  /** What the client needs to decide whether to offer the panel at all. */
  capabilities() {
    return {
      available: this.available,
      allowInput: this.inputAllowed,
      audio: this.audioAvailable,
      running: this.#child !== null,
      viewers: this.#viewers.size,
      listeners: this.#listeners.size,
      platform: process.platform,
      reason: this.available
        ? null
        : process.platform !== 'win32'
          ? 'Screen sharing needs Windows on the server.'
          : 'Screen sharing is off. Enable remoteDesktop in landrop.config.json.',
    };
  }

  /**
   * Add a viewer, starting the capture if it is the first.
   *
   * @param {string} id anything unique per socket
   * @returns {{ ok: boolean, reason?: string }}
   */
  join(id, { deviceId = null, deviceName = 'a device' } = {}) {
    if (!this.available) return { ok: false, reason: this.capabilities().reason };

    const first = this.#viewers.size === 0;
    this.#viewers.set(id, 0);
    if (first) this.#start(deviceName);
    // Somebody who joins a still desktop is looking at nothing, and frames are
    // only sent when the picture changes now — so ask for one.
    else this.refresh();

    this.#audit?.append({
      action: 'screen.join',
      paths: [],
      result: 'accepted',
      deviceId,
      detail: { viewers: this.#viewers.size },
    });
    return { ok: true };
  }

  leave(id) {
    // Sound without a picture is not a state this offers, so leaving takes
    // both — otherwise a closed panel keeps a capture alive by listening.
    this.leaveAudio(id);
    if (!this.#viewers.delete(id)) return;
    if (this.#viewers.size === 0) this.#stop();
    else this.#applySize();
  }

  /* ---------------------------------------------------------------- *
   * Audio
   * ---------------------------------------------------------------- */

  /**
   * A viewer asks to hear the desktop, starting the capture if it is the first.
   *
   * @returns {{ ok: boolean, reason?: string, format?: object|null }}
   */
  joinAudio(id) {
    if (!this.#viewers.has(id)) return { ok: false, reason: 'Not watching that screen.' };
    if (!this.audioAvailable) {
      return {
        ok: false,
        reason: this.available
          ? 'Desktop audio is off. Enable remoteDesktop.audio in landrop.config.json.'
          : this.capabilities().reason,
      };
    }

    const first = this.#listeners.size === 0;
    this.#listeners.add(id);
    if (first) this.#startAudio();
    // Late joiners need the format too; it is already known by then.
    return { ok: true, format: this.#audioFormat };
  }

  leaveAudio(id) {
    if (!this.#listeners.delete(id)) return;
    if (this.#listeners.size === 0) this.#stopAudio();
  }

  #startAudio() {
    // Same reason the video capture says so: whoever is sitting here should be
    // able to read in the terminal that the machine's sound is leaving it.
    console.log('\n  desktop audio is being shared\n');
    this.#audioParser = new FrameParser(AUDIO_MAGIC);
    this.#audioFormat = null;
    this.#audioBytes = 0;

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', AUDIO_SCRIPT],
      { windowsHide: true },
    );
    this.#audioChild = child;

    child.stdout.on('data', (chunk) => {
      for (const packet of this.#audioParser.push(chunk)) {
        this.#audioBytes += packet.length;
        this.emit('audio', packet);
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (!text) return;
      // The one structured line: `ready rate=48000 channels=2 source=…`. The
      // viewer cannot decode a single sample without it, so it is parsed here
      // rather than logged and forgotten.
      const match = /rate=(\d+) channels=(\d+)/.exec(text);
      if (match) {
        this.#audioFormat = { rate: Number(match[1]), channels: Number(match[2]) };
        this.emit('audio-format', this.#audioFormat);
      }
      this.#logger?.info?.({ text }, 'audio capture');
    });

    child.on('exit', (code) => {
      if (this.#audioChild !== child) return; // superseded; nothing to say
      this.#audioChild = null;
      const producedNothing = this.#audioBytes === 0;
      const wanted = this.#listeners.size > 0;

      // A default endpoint that changed mid-stream is the expected reason to
      // land here with listeners still attached, and restarting picks up the
      // device the sound is now actually coming out of.
      if (wanted && !this.#audioRestarted && !producedNothing) {
        this.#audioRestarted = true;
        this.#logger?.info?.({ code }, 'audio capture exited; restarting once');
        this.#startAudio();
        return;
      }
      if (wanted) {
        this.#listeners.clear();
        this.emit('audio-stopped', {
          code,
          reason: producedNothing ? 'The desktop has no audio to share.' : null,
        });
      }
    });

    child.on('error', (error) => {
      this.#logger?.error?.({ error }, 'audio capture could not start');
      this.#audioChild = null;
      this.#listeners.clear();
      this.emit('audio-stopped', { code: -1, reason: 'Audio capture could not start.' });
    });
  }

  #stopAudio() {
    const child = this.#audioChild;
    if (!child) return;
    this.#audioChild = null;
    this.#audioFormat = null;
    this.#audioRestarted = false;
    try {
      child.stdin.write('{"type":"stop"}\n');
    } catch {
      /* already gone */
    }
    setTimeout(() => child.kill(), 500).unref?.();
  }

  /**
   * A viewer says how many pixels of width it can actually show.
   *
   * There is one capture for everyone, so it runs at the largest width anyone
   * asked for: scaling down for a phone is free on the client, and scaling *up*
   * a stream that was already thrown away is not.
   */
  requestWidth(id, width) {
    if (!this.#viewers.has(id)) return;
    const wanted = Number.isFinite(width) ? Math.round(width) : 0;
    if (this.#viewers.get(id) === wanted) return;
    this.#viewers.set(id, wanted);
    this.#applySize();
  }

  #applySize() {
    if (!this.#child) return;
    const widest = Math.max(0, ...this.#viewers.values());
    if (widest <= 0 || widest === this.#width) return;
    this.#width = widest;
    try {
      this.#child.stdin.write(`${JSON.stringify({ type: 'size', width: widest })}\n`);
    } catch {
      /* the capture is going away anyway */
    }
  }

  #start(deviceName) {
    const config = this.#config;
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      SCRIPT,
      '-MaxWidth',
      String(config.maxWidth ?? 1280),
      '-Quality',
      String(config.quality ?? 60),
      '-Fps',
      String(config.fps ?? 12),
      '-Monitor',
      this.#monitor,
    ];
    if (config.allowInput) args.push('-AllowInput');

    this.#child = spawn('powershell.exe', args, { windowsHide: true });
    this.#parser = new FrameParser();
    this.#frames = 0;
    this.#startedAt = Date.now();
    this.#width = config.maxWidth ?? 1600;
    this.#quality = config.quality ?? 70;
    this.#paused = false;

    // Loud on purpose: whoever is sitting at this machine should be able to see
    // in the terminal that their screen is being watched, and by whom.
    console.log(`\n  screen sharing started - ${deviceName} is watching this desktop\n`);

    this.#child.stdout.on('data', (chunk) => {
      for (const frame of this.#parser.push(chunk)) {
        this.#frames += 1;
        this.emit('frame', frame);
      }
    });

    this.#child.stderr.on('data', (chunk) => {
      for (const line of chunk.toString().split('\n')) {
        const text = line.trim();
        if (text) this.#readCaptureLine(text);
      }
    });

    this.#child.on('exit', (code) => {
      this.#child = null;
      this.emit('stopped', { code });
      if (this.#viewers.size > 0) {
        this.#logger?.warn?.({ code }, 'screen capture exited while viewers remained');
        this.#viewers.clear();
      }
    });

    this.#child.on('error', (error) => {
      this.#logger?.error?.({ error }, 'screen capture could not start');
      this.#child = null;
      this.#viewers.clear();
      this.emit('stopped', { code: -1 });
    });
  }

  /**
   * One line of the capture's diagnostics.
   *
   * Two of them are structured and the rest are prose. `monitors` is JSON the
   * client needs before it can offer a picker, and `stats` is measured
   * throughput — parsed here rather than logged and forgotten, because a
   * number nobody can see is a number nobody fixes.
   */
  #readCaptureLine(text) {
    if (text.startsWith('monitors ')) {
      try {
        const parsed = JSON.parse(text.slice('monitors '.length));
        this.#monitors = Array.isArray(parsed) ? parsed : [parsed];
        this.emit('monitors', this.#monitors);
      } catch {
        this.#logger?.warn?.({ text }, 'could not read the monitor list');
      }
      return;
    }

    if (text.startsWith('clipboard ')) {
      // Base64 because clipboard text is arbitrary and stderr is lines.
      try {
        this.emit('clipboard', Buffer.from(text.slice('clipboard '.length), 'base64').toString('utf8'));
      } catch {
        this.#logger?.warn?.('could not read the remote clipboard');
      }
      return;
    }

    /*
     * The pointer, which is the one line that arrives faster than the frames.
     *
     * Parsed before `stats` because it is by far the most frequent, and kept
     * to three fields for the same reason. `- - 0` means the pointer is
     * hidden or has wandered onto a display this capture is not showing;
     * there is no position to give and the viewer should stop drawing one.
     */
    if (text.startsWith('cursor ')) {
      const [x, y, visible] = text.slice('cursor '.length).split(' ');
      this.emit('cursor', {
        x: Number(x) || 0,
        y: Number(y) || 0,
        visible: visible === '1',
      });
      return;
    }

    if (text.startsWith('stats ')) {
      const read = (name) => Number(new RegExp(`${name}=([\\d.]+)`).exec(text)?.[1] ?? 0);
      const seconds = 2; // the capture reports on this cadence
      this.emit('stats', {
        fps: read('fps'),
        skipped: read('skipped'),
        mbps: Number(((read('bytes') * 8) / seconds / 1e6).toFixed(2)),
        captureMs: read('capture'),
        encodeMs: read('encode'),
      });
      return;
    }

    this.#logger?.info?.({ text }, 'screen capture');
  }

  /**
   * Settings that belong to the capture rather than to a viewer.
   *
   * One capture serves everybody, so these are shared the way the picture is:
   * the last person to change one changes it for everyone. That is the point
   * for `paused` — "stop showing my screen" would be worth very little if it
   * only stopped showing it to one of three people — and it is merely honest
   * for the other two, since there is no second stream to give anybody.
   *
   * @returns {object|null} what actually changed, for broadcasting back
   */
  applySettings({ quality, monitor, paused } = {}) {
    if (!this.#child) return null;
    const changed = {};

    if (Number.isInteger(quality) && quality !== this.#quality) {
      this.#quality = quality;
      this.#send({ type: 'quality', value: quality });
      changed.quality = quality;
    }

    if (typeof monitor === 'string' && monitor !== this.#monitor) {
      // Unknown ids are refused here rather than in the capture, which would
      // silently fall back to the whole desktop and leave the panel showing a
      // display that is not the one on screen.
      if (this.#monitors.length === 0 || this.#monitors.some((m) => m.id === monitor)) {
        this.#monitor = monitor;
        this.#send({ type: 'monitor', id: monitor });
        changed.monitor = monitor;
      }
    }

    if (typeof paused === 'boolean' && paused !== this.#paused) {
      this.#paused = paused;
      this.#send({ type: paused ? 'pause' : 'resume' });
      changed.paused = paused;
      if (paused) {
        console.log('\n  screen sharing paused\n');
      }
    }

    return Object.keys(changed).length > 0 ? changed : null;
  }

  /** Send the next frame whatever it looks like — for a viewer who just joined. */
  refresh() {
    this.#send({ type: 'refresh' });
  }

  /**
   * The far machine's clipboard, in either direction.
   *
   * Behind `allowInput` rather than behind merely watching, and that is the
   * honest line: somebody who can drive the keyboard can already open a
   * terminal there and read whatever they like. Somebody who can only watch
   * agreed to be seen, not read.
   *
   * @returns {boolean} false when control is not allowed, so the caller can say so
   */
  clipboard(action, text = '') {
    if (!this.inputAllowed || !this.#child) return false;
    this.#send({ type: 'clipboard', action, text });
    return true;
  }

  /** What a client needs to render the panel's controls. */
  settings() {
    return {
      monitors: this.#monitors,
      monitor: this.#monitor,
      quality: this.#quality || (this.#config.quality ?? 70),
      paused: this.#paused,
    };
  }

  #send(command) {
    try {
      this.#child?.stdin.write(`${JSON.stringify(command)}\n`);
    } catch {
      /* the capture is going away anyway */
    }
  }

  #stop() {
    const child = this.#child;
    if (!child) return;
    this.#child = null;

    this.#paused = false;
    // The monitor choice survives a stop on purpose: someone who picked their
    // second display last time meant it, and re-picking it every session is
    // the sort of thing that makes a feature not worth using.
    const seconds = Math.round((Date.now() - this.#startedAt) / 1000);
    console.log(`\n  screen sharing stopped - ${this.#frames} frames over ${seconds}s\n`);
    this.#audit?.append({
      action: 'screen.stop',
      paths: [],
      result: 'done',
      detail: { frames: this.#frames, seconds },
    });

    try {
      child.stdin.write('{"type":"stop"}\n');
    } catch {
      /* already gone */
    }
    // It exits on its own from the stop command; this is the backstop.
    setTimeout(() => child.kill(), 500).unref?.();
  }

  /**
   * Forward one input event to the desktop.
   *
   * A key event is translated here rather than in the capture script — see the
   * header of screen/keys.js for why that separation exists — and can become
   * more than one command, or none at all.
   *
   * @returns {boolean} false when input is not allowed, so the caller can say so
   */
  input(event) {
    if (!this.inputAllowed || !this.#child) return false;
    const commands = event?.do === 'key' ? planKeyEvent(event) : [event];
    try {
      for (const command of commands) {
        this.#child.stdin.write(`${JSON.stringify({ type: 'input', ...command })}\n`);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Everything down, for shutdown. */
  close() {
    this.#viewers.clear();
    this.#listeners.clear();
    this.#width = 0;
    this.#stopAudio();
    this.#stop();
  }
}
