/**
 * Remote desktop client state.
 *
 * Frames and audio both arrive as binary on the same WebSocket everything else
 * uses, so this store owns nothing but the current image, the player and the
 * control channel — the socket itself belongs to `useRealtime`, which hands
 * both streams here after telling them apart.
 *
 * The current frame is an object URL, and the previous one is revoked as soon
 * as the next arrives: at 12 fps a leak here would be 12 blobs a second, which
 * is minutes to a tab that has to be killed.
 */

import { create } from 'zustand';
import type { ScreenAudioFormat, ScreenMonitor, ScreenStats } from '@landrop/shared';
import { RemoteAudio } from '../lib/remoteAudio.ts';

export interface ScreenInput {
  do: 'move' | 'nudge' | 'down' | 'up' | 'wheel' | 'key' | 'text' | 'release';
  /** Normalised 0..1 — the client is looking at a scaled image. */
  x?: number;
  y?: number;
  button?: number;
  /** Relative movement in desktop pixels, fractional, for trackpad mode. */
  dx?: number;
  dy?: number;
  /** Wheel movement in Windows units of 120, vertical then horizontal. */
  delta?: number;
  hdelta?: number;
  key?: string;
  /** The physical key, so a shortcut does not depend on the layout. */
  code?: string;
  /** 1 shift, 2 control, 4 alt, 8 meta. */
  mods?: number;
  /** A finished run of characters from a soft keyboard or an IME. */
  text?: string;
  state?: 'down' | 'up';
}

/**
 * One player for the whole app, outside the store.
 *
 * It owns an AudioContext and a schedule, neither of which is state a
 * component should re-render on — and putting it *in* the store would mean
 * zustand comparing an object that mutates sixty times a second.
 */
const player = new RemoteAudio();

interface ScreenState {
  open: boolean;
  running: boolean;
  allowInput: boolean;
  /** True when the viewer is allowed *and* has switched control on. */
  controlling: boolean;
  reason: string | null;
  frameUrl: string | null;
  frames: number;
  fps: number;
  /** Bytes in the last frame, for the readout. */
  lastBytes: number;
  /**
   * How far in, where 1 fits the whole desktop in the panel.
   *
   * This was a two-position switch — fit, or natural pixel size — and on a
   * phone that is a choice between a 2560px desktop shrunk to shapes and the
   * same desktop at 1:1 where a sixth of it is on screen. Everything anybody
   * wants is between the two. Zooming also asks for a wider capture, so going
   * in buys detail rather than magnifying a JPEG made for a 390px screen.
   */
  zoom: number;
  /** Where the picture has been dragged to, in CSS pixels. */
  pan: { x: number; y: number };
  /**
   * Trackpad mode: a drag moves the pointer *by* a delta instead of jumping it
   * to where the finger is.
   *
   * Absolute mapping is exact but only as precise as the surface it is drawn
   * on. A 1707px desktop shown 375px wide gives 4.5 desktop pixels per finger
   * pixel, so a close button is a coin toss however good the arithmetic is.
   * Moving relatively lets a slow drag place the pointer on anything.
   */
  trackpad: boolean;
  /**
   * How hard the trackpad bites, multiplying the acceleration curve.
   *
   * A curve tuned on one phone is wrong on the next: the same finger travel
   * covers 4.5 desktop pixels per pixel on a 390px screen and 2.2 on a
   * tablet, and how far anybody wants to move per swipe is a preference
   * before it is an arithmetic problem. Persisted, because a person sets it
   * once.
   */
  sensitivity: number;
  /**
   * Where the far pointer is, normalised, or null when there is nothing to
   * draw — hidden by a full-screen video, or on a display this capture is not
   * showing. The picture never contains it: see SCREEN_CURSOR.
   */
  cursor: { x: number; y: number } | null;

  /** Whether the server will stream the desktop's sound at all. */
  audioAvailable: boolean;
  /** Whether this viewer has asked for it and is receiving it. */
  sound: boolean;
  audioFormat: ScreenAudioFormat | null;
  audioReason: string | null;

  /** Displays the server could capture. Empty until the capture has reported. */
  monitors: ScreenMonitor[];
  monitor: string;
  quality: number;
  /** Sharing is stopped at the source — for everyone, not just this viewer. */
  paused: boolean;
  /** Measured throughput, or null before the first report. */
  stats: ScreenStats | null;

  send: ((message: unknown) => void) | null;

  setSender(send: ((message: unknown) => void) | null): void;
  setOpen(open: boolean): void;
  setControlling(controlling: boolean): void;
  /** Both at once: they are one gesture and clamping needs to see the pair. */
  setView(view: { zoom: number; pan: { x: number; y: number } }): void;
  setTrackpad(trackpad: boolean): void;
  setSensitivity(sensitivity: number): void;
  onCursor(cursor: { x: number; y: number; visible: boolean }): void;
  /** Must be called from a click — see RemoteAudio.start. */
  toggleSound(): Promise<void>;
  /** Change something that belongs to the capture, and so to everyone watching. */
  setSettings(settings: { quality?: number; monitor?: string; paused?: boolean }): void;
  /** Put this viewer's clipboard on the far machine. */
  pushClipboard(): Promise<void>;
  /** Ask for the far machine's clipboard, into this one's. */
  pullClipboard(): void;
  onClipboard(text: string): void;
  onStats(stats: ScreenStats): void;
  /** Let go of every key and button held on the far desktop. */
  releaseKeys(): void;
  /** Tell the server how many pixels of width this viewer can show. */
  requestWidth(width: number): void;
  onState(state: {
    running: boolean;
    allowInput?: boolean;
    audio?: boolean;
    monitors?: ScreenMonitor[];
    monitor?: string;
    quality?: number;
    paused?: boolean;
    reason?: string | null;
  }): void;
  onAudioState(state: {
    streaming: boolean;
    format?: ScreenAudioFormat | null;
    reason?: string | null;
  }): void;
  onFrame(blob: Blob): void;
  onAudio(pcm: ArrayBuffer): void;
  input(event: ScreenInput): void;
  start(): void;
  stop(): void;
}

const SENSITIVITY_KEY = 'landrop.screen.sensitivity';
/** Below this a swipe barely moves; above it the pointer is unaimable. */
export const SENSITIVITY_MIN = 0.4;
export const SENSITIVITY_MAX = 3;

function readSensitivity(): number {
  try {
    const stored = Number(localStorage.getItem(SENSITIVITY_KEY));
    if (Number.isFinite(stored) && stored >= SENSITIVITY_MIN && stored <= SENSITIVITY_MAX) {
      return stored;
    }
  } catch {
    /* storage refused; the default is fine */
  }
  return 1;
}

/** fps is averaged over a second so the number is readable rather than jittery. */
let windowStart = 0;
let windowFrames = 0;

export const useScreen = create<ScreenState>((set, get) => ({
  open: false,
  running: false,
  allowInput: false,
  controlling: false,
  reason: null,
  frameUrl: null,
  frames: 0,
  fps: 0,
  lastBytes: 0,
  zoom: 1,
  pan: { x: 0, y: 0 },
  trackpad: false,
  sensitivity: readSensitivity(),
  cursor: null,
  audioAvailable: false,
  sound: false,
  audioFormat: null,
  audioReason: null,
  monitors: [],
  monitor: 'all',
  quality: 70,
  paused: false,
  stats: null,
  send: null,

  setSender(send) {
    set({ send });
  },

  setOpen(open) {
    if (open === get().open) return;
    set({ open });
    if (open) get().start();
    else get().stop();
  },

  setControlling(controlling) {
    const next = controlling && get().allowInput;
    if (!next && get().controlling) get().releaseKeys();
    set({ controlling: next });
  },

  /*
   * Deliberately past `input()`, which would refuse this.
   *
   * `input` drops everything unless control is on, which is right for every
   * other message and exactly wrong for this one: the moment control goes off
   * is the moment something might still be held. Guarding it would mean the
   * one message whose job is to clean up is the one that never gets sent.
   */
  releaseKeys() {
    get().send?.({ type: 'screen.input', do: 'release' });
  },

  setView({ zoom, pan }) {
    set({ zoom, pan });
  },

  setTrackpad(trackpad) {
    set({ trackpad });
  },

  setSensitivity(sensitivity) {
    const clamped = Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, sensitivity));
    set({ sensitivity: clamped });
    try {
      localStorage.setItem(SENSITIVITY_KEY, String(clamped));
    } catch {
      /* private mode, or a browser that refuses storage. It still applies. */
    }
  },

  onCursor({ x, y, visible }) {
    // Null rather than a stale position: a pointer left drawn where it was
    // last seen is worse than no pointer, because it is confidently wrong.
    set({ cursor: visible ? { x, y } : null });
  },

  async toggleSound() {
    const { sound, send } = get();
    if (sound) {
      player.stop();
      set({ sound: false, audioFormat: null });
      send?.({ type: 'screen.audio', on: false });
      return;
    }
    /*
     * The context is opened here, inside the click that asked for sound,
     * rather than when the packets start arriving. A browser will only let it
     * start from a gesture, and it refuses without saying so — the context is
     * created suspended and every packet is scheduled into silence.
     */
    try {
      await player.start();
    } catch (error) {
      set({ audioReason: error instanceof Error ? error.message : 'Audio is unavailable.' });
      return;
    }
    set({ sound: true, audioReason: null });
    send?.({ type: 'screen.audio', on: true });
  },

  requestWidth(width) {
    if (!Number.isFinite(width) || width <= 0) return;
    get().send?.({ type: 'screen.size', width: Math.round(width) });
  },

  onState({ running, allowInput, audio, monitors, monitor, quality, paused, reason }) {
    if (!running && get().sound) player.stop();
    set({
      running,
      reason: reason ?? null,
      ...(allowInput === undefined ? {} : { allowInput }),
      ...(audio === undefined ? {} : { audioAvailable: audio }),
      ...(monitors === undefined ? {} : { monitors }),
      ...(monitor === undefined ? {} : { monitor }),
      ...(quality === undefined ? {} : { quality }),
      ...(paused === undefined ? {} : { paused }),
      // Neither control nor sound is left on across a restart of the stream.
      ...(running
        ? {}
        : {
            controlling: false,
            fps: 0,
            sound: false,
            audioFormat: null,
            stats: null,
            cursor: null,
            // A new stream may be a different display and certainly a
            // different picture; a pan into the corner of the old one is
            // meaningless against it.
            zoom: 1,
            pan: { x: 0, y: 0 },
          }),
    });
  },

  setSettings(settings) {
    // Sent, not set. The server owns these — one capture serves everybody —
    // and it answers with a `screen.state` that moves the controls for every
    // viewer at once. Setting them here first would make this panel disagree
    // with the others for as long as the round trip takes.
    get().send?.({ type: 'screen.settings', ...settings });
  },

  onStats(stats) {
    set({ stats });
  },

  /*
   * Reading the local clipboard needs a user gesture and a permission, and
   * both are satisfied by the menu click that calls this. It is read here
   * rather than on the far side because only this page can read it.
   */
  async pushClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      get().send?.({ type: 'screen.clipboard', action: 'push', text: text.slice(0, 65_536) });
    } catch {
      // Firefox has no readText outside an extension, and Chrome refuses when
      // the page is not focused. Neither is worth a thrown error in a menu.
      throw new Error('This browser would not let the page read your clipboard.');
    }
  },

  pullClipboard() {
    get().send?.({ type: 'screen.clipboard', action: 'pull' });
  },

  onClipboard(text) {
    void navigator.clipboard?.writeText?.(text).catch(() => {});
  },

  onAudioState({ streaming, format, reason }) {
    if (!streaming) {
      player.stop();
      set({ sound: false, audioFormat: null, audioReason: reason ?? null });
      return;
    }
    player.setFormat(format ?? null);
    set({ sound: true, audioFormat: format ?? null, audioReason: null });
  },

  onAudio(pcm) {
    player.push(pcm);
  },

  onFrame(blob) {
    const previous = get().frameUrl;
    const url = URL.createObjectURL(blob);
    // Revoke *after* handing over the new one, so the <img> never points at a
    // URL that has already been released.
    if (previous) URL.revokeObjectURL(previous);

    const now = performance.now();
    if (now - windowStart >= 1000) {
      set({ fps: windowFrames });
      windowStart = now;
      windowFrames = 0;
    }
    windowFrames += 1;

    set((state) => ({ frameUrl: url, frames: state.frames + 1, lastBytes: blob.size }));
  },

  input(event) {
    if (!get().controlling) return;
    get().send?.({ type: 'screen.input', ...event });
  },

  start() {
    windowStart = performance.now();
    windowFrames = 0;
    set({ frames: 0, fps: 0 });
    get().send?.({ type: 'screen.start' });
  },

  stop() {
    // Anything held on the far desktop is let go of before the socket is: a
    // panel closed with Ctrl down would otherwise leave it down.
    if (get().controlling) get().releaseKeys();
    get().send?.({ type: 'screen.stop' });
    player.stop();
    const url = get().frameUrl;
    if (url) URL.revokeObjectURL(url);
    set({
      running: false,
      controlling: false,
      frameUrl: null,
      fps: 0,
      sound: false,
      audioFormat: null,
      cursor: null,
    });
  },
}));
