/**
 * The remote desktop viewer.
 *
 * Watching is one switch and controlling is another, on both sides: the server
 * refuses input unless `remoteDesktop.allowInput` is on, and even then this
 * panel starts in view-only and the viewer has to turn control on deliberately.
 * Handing someone a live pointer on your desktop by accident is not a mistake
 * worth making easy.
 *
 * Coordinates leave here normalised 0..1. The image is a scaled JPEG and the
 * client never learns the real desktop resolution, so pixels would land in the
 * wrong place the moment either side resized.
 *
 * ── Three interfaces, not one ─────────────────────────────────────────
 *
 * A mouse, a trackpad and a finger want different things from this panel and
 * the differences are not cosmetic. A mouse is already absolute and precise,
 * so it points. A finger is neither — one finger pixel is four desktop pixels
 * on a phone — so it drives a virtual trackpad instead, with acceleration, and
 * reaches the context menu through a two-finger tap because it has no second
 * button. And a phone has no Escape, Tab or Ctrl at all, which is what the key
 * bar and the hidden field below exist for.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useScreen } from '../store/screen.ts';
import { useCoarsePointer } from '../hooks/useTouch.ts';
import { useUi } from '../store/ui.ts';
import { formatBytes } from '@landrop/shared';
import {
  IconAudio,
  IconClose,
  IconDevice,
  IconScreen,
  IconSettings,
} from '../lib/icons.tsx';
import {
  captureWidth,
  clampView,
  cursorOffset,
  MAX_ZOOM,
  TAP_ZOOM,
  zoomAbout,
  type View,
} from '../lib/remoteView.ts';
import {
  classifyGesture,
  desktopPerClientPixel,
  HOLD_MS,
  MOD_ALT,
  MOD_CTRL,
  MOD_META,
  MOD_SHIFT,
  modifierMask,
  pointerGain,
  SHORTCUTS,
  shortcutEvents,
  TAP_DRAG_MS,
  TAP_SLOP_PX,
  wheelUnits,
  type Gesture,
  type Shortcut,
  type WheelCarry,
} from '../lib/remoteInput.ts';

/** The keys a phone cannot produce, in the order a hand reaches for them. */
const KEY_BAR: Array<{ label: string; key: string; code: string; title?: string }> = [
  { label: 'Esc', key: 'Escape', code: 'Escape' },
  { label: 'Tab', key: 'Tab', code: 'Tab' },
  { label: '↑', key: 'ArrowUp', code: 'ArrowUp' },
  { label: '↓', key: 'ArrowDown', code: 'ArrowDown' },
  { label: '←', key: 'ArrowLeft', code: 'ArrowLeft' },
  { label: '→', key: 'ArrowRight', code: 'ArrowRight' },
  { label: 'Del', key: 'Delete', code: 'Delete' },
  { label: 'Home', key: 'Home', code: 'Home' },
  { label: 'End', key: 'End', code: 'End' },
];

/** Modifiers latch rather than being held, the way an on-screen keyboard does. */
const MOD_BAR: Array<{ label: string; bit: number }> = [
  { label: 'Ctrl', bit: MOD_CTRL },
  { label: 'Alt', bit: MOD_ALT },
  { label: 'Shift', bit: MOD_SHIFT },
  { label: 'Win', bit: MOD_META },
];

/* SHORTCUTS lives in lib/remoteInput.ts, with the reasons — it is data, and
   the "nothing is left held" rule it has to obey is worth a unit test. */

/*
 * Four steps rather than a slider.
 *
 * A slider needs a drag to set and a number to read, and this is set once and
 * then never touched again. Multipliers rather than adjectives because they
 * say what they do: at 2x a swipe carries twice as far, which "Fast" does not.
 */
/** Long enough for a deliberate second tap, short enough not to catch two aims. */
const DOUBLE_TAP_MS = 300;

/** How long a gesture must be still before the capture is asked to resize. */
const SIZE_SETTLE_MS = 200;

const SPEED_STEPS: Array<{ label: string; value: number; hint: string }> = [
  { label: '0.5x', value: 0.5, hint: 'Fine — for placing the pointer exactly' },
  { label: '1x', value: 1, hint: 'The default' },
  { label: '2x', value: 2, hint: 'Twice the travel per swipe' },
  { label: '3x', value: 3, hint: 'Crosses a large desktop in one gesture' },
];

/**
 * The far machine's pointer, drawn over the picture because it is not in it.
 *
 * An arrow with a hard white outline, so it reads on a black terminal and on
 * a white document without knowing which is underneath. On touch it also gets
 * a ring: the finger is somewhere else entirely on a virtual trackpad, and a
 * 20px arrow on a phone is genuinely hard to find on a busy desktop — which
 * is the complaint that started this.
 *
 * `pointer-events: none` throughout. It is drawn on top of the surface that
 * receives every gesture, and swallowing one would be a pointer that stops
 * responding wherever it happens to be.
 */
function ScreenCursor({
  stage,
  coarse,
}: {
  stage: React.RefObject<HTMLDivElement>;
  coarse: boolean;
}) {
  // Subscribed here rather than passed in: the position changes thirty times a
  // second and nothing above this element needs to know about it.
  const cursor = useScreen((state) => state.cursor);
  /*
   * The view, because the picture moves without the pointer moving.
   *
   * This used to re-render only when a cursor message arrived, so a zoom slid
   * the desktop out from under an arrow that stayed put until somebody touched
   * the mouse. Subscribing is half the fix; the other half is that the
   * position is computed from these numbers rather than measured off the DOM,
   * which during render still holds the transform from before this commit.
   */
  const zoom = useScreen((state) => state.zoom);
  const pan = useScreen((state) => state.pan);
  const image = stage.current?.querySelector('img') ?? null;
  const at = cursorOffset(
    cursor,
    // Layout size: what the picture occupies at zoom 1, which a transform
    // deliberately does not change.
    image && { width: image.clientWidth, height: image.clientHeight },
    stage.current && { width: stage.current.clientWidth, height: stage.current.clientHeight },
    { zoom, pan },
  );
  if (!at) return null;

  return (
    <div
      className="screen-cursor"
      data-ring={coarse}
      style={{ left: `${at.left}px`, top: `${at.top}px` }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 12 19" width="20" height="32">
        <path
          d="M1 1 L1 15.5 L4.6 12.2 L7 17.8 L9.4 16.7 L7.1 11.4 L11.5 11.2 Z"
          fill="#fff"
          stroke="#14181B"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

/**
 * The picture, and the sentence that stands in for it before there is one.
 *
 * Its own component for one reason: `frameUrl` is a fresh object URL every
 * frame, so anything that selects it re-renders at the frame rate. Here that
 * is an <img> and nothing else.
 */
function ScreenPicture() {
  const frameUrl = useScreen((state) => state.frameUrl);
  const running = useScreen((state) => state.running);
  const reason = useScreen((state) => state.reason);
  const zoom = useScreen((state) => state.zoom);
  const pan = useScreen((state) => state.pan);

  if (frameUrl) {
    return (
      <img
        src={frameUrl}
        alt="The server's screen"
        draggable={false}
        /*
         * A transform rather than a width and a scroll container. The picture
         * keeps its layout size, so everything measured off it — the capture
         * width, the pointer mapping, the fit — carries on meaning the same
         * thing, and the browser composites the zoom without a reflow.
         */
        style={
          zoom === 1 && pan.x === 0 && pan.y === 0
            ? undefined
            : { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }
        }
      />
    );
  }
  return (
    <div className="empty">
      <p>{running ? 'Waiting for the first frame…' : (reason ?? 'Connecting…')}</p>
    </div>
  );
}

/**
 * The readout, from measurements rather than settings.
 *
 * `fps` here is the client's own count of frames that arrived, which is the
 * honest number: it already accounts for frames the server skipped because
 * nothing changed and frames it dropped because this socket was behind. The
 * server's stats add what only it can see — how long a grab takes, and how
 * many frames it decided not to send.
 *
 * Two forms, one component. The bar has room for the one number that says the
 * stream is alive; the menu has room for all of them, and repeats it in full
 * for anyone who wants the detail. Both are here because `lastBytes` changes
 * every frame, and that is not a reason to re-render a panel.
 */
function ScreenReadout({ full = false }: { full?: boolean }) {
  const running = useScreen((state) => state.running);
  const paused = useScreen((state) => state.paused);
  const fps = useScreen((state) => state.fps);
  const lastBytes = useScreen((state) => state.lastBytes);
  const stats = useScreen((state) => state.stats);
  const zoom = useScreen((state) => state.zoom);

  const long = useMemo(() => {
    if (!running) return 'Not running';
    if (paused) return 'Paused';
    const parts = [`${fps} fps`, `${formatBytes(lastBytes)}/frame`];
    if (zoom > 1) parts.unshift(`${zoom.toFixed(1)}x`);
    if (stats) {
      parts.push(`${stats.mbps.toFixed(1)} Mbps`);
      if (stats.skipped > 0) parts.push(`${stats.skipped} unchanged`);
      parts.push(`grab ${stats.captureMs}ms`);
    }
    return parts.join(' · ');
  }, [running, paused, fps, lastBytes, stats, zoom]);

  if (full) return <p className="menu-label screen-menu-stats mono">{long}</p>;

  /*
   * What survives in a 390px bar: the one number that says it is alive — and,
   * while zoomed, the one that says why the desktop looks wrong.
   *
   * A zoom with nothing on screen to show for it is a trap: pinch in on a
   * phone, forget you did, and the panel looks broken. This costs no room in
   * a bar that has none, because it replaces a number rather than joining it.
   */
  const short = !running
    ? 'off'
    : paused
      ? 'paused'
      : zoom > 1
        ? `${zoom.toFixed(1)}x`
        : `${fps} fps`;
  return (
    <span className="screen-readout mono" title={long}>
      {short}
    </span>
  );
}

export function RemoteScreen({ onClose }: { onClose(): void }) {
  const running = useScreen((state) => state.running);
  const allowInput = useScreen((state) => state.allowInput);
  const controlling = useScreen((state) => state.controlling);
  const setControlling = useScreen((state) => state.setControlling);
  const zoom = useScreen((state) => state.zoom);
  const setView = useScreen((state) => state.setView);
  /** Fitted is the zoom being exactly 1, which is what the CSS and the menu mean by it. */
  const fit = zoom === 1;
  const trackpad = useScreen((state) => state.trackpad);
  const setTrackpad = useScreen((state) => state.setTrackpad);
  const sensitivity = useScreen((state) => state.sensitivity);
  const setSensitivity = useScreen((state) => state.setSensitivity);
  const requestWidth = useScreen((state) => state.requestWidth);
  /*
   * Deliberately a boolean rather than the URL.
   *
   * `frameUrl` is a new object-URL every frame and `cursor` arrives thirty
   * times a second, so selecting either here re-rendered this whole component
   * — 1200 lines and forty hooks — at 47 renders a second, measured, to move
   * an arrow and swap an <img src>. Both live in leaves below that subscribe
   * for themselves; this only needs to know whether a picture exists at all,
   * which changes twice a session.
   */
  const hasFrame = useScreen((state) => state.frameUrl !== null);
  const setOpen = useScreen((state) => state.setOpen);
  const input = useScreen((state) => state.input);
  const releaseKeys = useScreen((state) => state.releaseKeys);
  const audioAvailable = useScreen((state) => state.audioAvailable);
  const sound = useScreen((state) => state.sound);
  const audioFormat = useScreen((state) => state.audioFormat);
  const toggleSound = useScreen((state) => state.toggleSound);
  const monitors = useScreen((state) => state.monitors);
  const monitor = useScreen((state) => state.monitor);
  const quality = useScreen((state) => state.quality);
  const paused = useScreen((state) => state.paused);
  const setSettings = useScreen((state) => state.setSettings);
  const pushClipboard = useScreen((state) => state.pushClipboard);
  const pullClipboard = useScreen((state) => state.pullClipboard);
  const toast = useUi((state) => state.toast);

  const surface = useRef<HTMLDivElement>(null);
  const coarse = useCoarsePointer();
  const [fullscreen, setFullscreen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** Whether the bar is on screen. Only ever false in full screen. */
  const [chromeShown, setChromeShown] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Modifiers latched from the key bar, OR'd into everything sent. */
  const [sticky, setSticky] = useState(0);
  const stickyRef = useRef(0);
  stickyRef.current = sticky;

  /**
   * Every finger currently down, so two of them can mean something else.
   *
   * Each keeps its own last position and timestamp. One shared "last point"
   * across all of them looks like it would do — until a second finger lands,
   * and then the two sets of events interleave and every delta is measured
   * from wherever the *other* finger happened to be.
   */
  const pointers = useRef(new Map<number, { x: number; y: number; at: number }>());
  /** The first finger down. Only it drives a two-finger scroll — see below. */
  const primary = useRef<number | null>(null);
  const gesture = useRef<Gesture | null>(null);
  /** A press that is holding the left button down: a drag, not a tap. */
  const dragging = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When the last tap ended, for tap-and-drag. */
  const lastTapAt = useRef(0);
  const wheelCarry = useRef<WheelCarry>({ x: 0, y: 0 });
  const softKeyboard = useRef<HTMLTextAreaElement>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  /*
   * Movement is batched to one message per animation frame.
   *
   * A finger on a 120 Hz screen produces a `pointermove` every 8 ms and a
   * precision mouse produces more, each of which was a WebSocket message and a
   * line of JSON for the capture to parse. Nothing downstream can use them at
   * that rate — the desktop is being drawn at 15 to 20 fps — so they are summed
   * here and sent once a frame. Summing rather than sampling is the point:
   * dropping the intermediate events would lose the distance travelled in
   * them, and the pointer would fall behind the finger over a long drag.
   */
  const motion = useRef({ dx: 0, dy: 0, hasNudge: false, x: 0, y: 0, hasMove: false });
  const flushHandle = useRef<number | null>(null);

  const flushMotion = useCallback(() => {
    flushHandle.current = null;
    const pending = motion.current;
    if (pending.hasNudge) {
      input({ do: 'nudge', dx: pending.dx, dy: pending.dy });
      pending.dx = 0;
      pending.dy = 0;
      pending.hasNudge = false;
    }
    if (pending.hasMove) {
      input({ do: 'move', x: pending.x, y: pending.y });
      pending.hasMove = false;
    }
  }, [input]);

  const scheduleFlush = useCallback(() => {
    if (flushHandle.current !== null) return;
    flushHandle.current = requestAnimationFrame(flushMotion);
  }, [flushMotion]);

  /** Anything queued has to land before a click does, or it lands in the wrong place. */
  const flushNow = useCallback(() => {
    if (flushHandle.current !== null) {
      cancelAnimationFrame(flushHandle.current);
      flushHandle.current = null;
    }
    flushMotion();
  }, [flushMotion]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const element = document.querySelector('.screen-panel') as HTMLElement | null;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void element.requestFullscreen?.().catch(() => {});
  }, []);

  /*
   * In full screen the bar gets out of the way, the way a video player's does.
   *
   * Full screen exists because a phone in landscape has ~390px of height and a
   * desktop is a wide rectangle — and the panel was spending a third of that
   * on chrome that is not needed while watching. Hiding it is most of what
   * "full screen" was supposed to mean.
   *
   * It comes back on any movement near the top, not on any movement at all:
   * while controlling, every pointer event is aimed at the far desktop, and a
   * bar that reappeared under the pointer on each one would be worse than no
   * bar. The top strip is somewhere you have no reason to go by accident.
   */
  const wakeChrome = useCallback(() => {
    setChromeShown(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setChromeShown(false), 2600);
  }, []);

  useEffect(() => {
    if (!fullscreen || menuOpen) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setChromeShown(true);
      return;
    }
    wakeChrome();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [fullscreen, menuOpen, wakeChrome]);

  useEffect(() => {
    setOpen(true);
    return () => setOpen(false);
  }, [setOpen]);

  /*
   * A phone showing 400 device pixels of width gains nothing from a 1707px
   * JPEG except the bytes; a laptop wants all of them. Ask for what this
   * viewport can actually resolve, and ask again when it changes — a phone
   * turned to landscape roughly doubles its usable width.
   */
  const askForWidth = useCallback(() => {
    const stage = surface.current?.getBoundingClientRect();
    if (!stage || stage.width === 0) return;
    const { monitors: displays, monitor: chosen, zoom: at } = useScreen.getState();
    // The decision, and the reason it is not measured off the picture, are in
    // lib/remoteView.ts — it is arithmetic, so it is worth a test.
    requestWidth(
      captureWidth(stage, displays.find((entry) => entry.id === chosen), {
        zoom: at,
        dpr: window.devicePixelRatio || 1,
      }),
    );
  }, [requestWidth]);

  useEffect(() => {
    if (!running) return;
    askForWidth();
    window.addEventListener('resize', askForWidth);
    window.addEventListener('orientationchange', askForWidth);
    // The stage is what is measured, so the stage is what is watched — it
    // changes shape whenever the key bar appears or full screen is entered.
    const observer = new ResizeObserver(askForWidth);
    if (surface.current) observer.observe(surface.current);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', askForWidth);
      window.removeEventListener('orientationchange', askForWidth);
    };
  }, [running, askForWidth, monitors, monitor]);

  /*
   * Zoom asks for a new size, but only once the gesture has stopped.
   *
   * Every request rebuilds the capture's bitmaps and forces a full frame, and
   * a pinch is a continuous stream of intermediate zooms — three gestures
   * produced twenty-four renegotiations, measured, each one throwing away the
   * change detection that keeps a still desktop at 0.067 Mbps. Waiting costs a
   * moment of soft picture while it moves, which is what every map does and
   * nobody notices. Not waiting costs the frame rate during the one gesture
   * you are looking closely through.
   *
   * Its own effect because the one above must stay immediate: a rotated phone
   * or a key bar appearing is not a gesture, and there is nothing to settle.
   */
  useEffect(() => {
    if (!running) return;
    const settle = setTimeout(askForWidth, SIZE_SETTLE_MS);
    return () => clearTimeout(settle);
  }, [zoom, running, askForWidth]);

  // Touch has no hover to place the pointer with, so it starts in trackpad
  // mode; a mouse is already absolute and precise.
  useEffect(() => {
    setTrackpad(coarse);
  }, [coarse, setTrackpad]);

  /** Where in the image this event landed, 0..1 on each axis. */
  const normalise = useCallback((event: { clientX: number; clientY: number }) => {
    const image = surface.current?.querySelector('img');
    if (!image) return null;
    const rect = image.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }, []);

  /** Desktop pixels per client pixel, for scaling a trackpad drag. */
  const scale = useCallback(() => {
    const image = surface.current?.querySelector('img');
    if (!image) return 1;
    return desktopPerClientPixel({
      naturalWidth: image.naturalWidth,
      drawnWidth: image.getBoundingClientRect().width,
    });
  }, []);

  /* ---------------------------------------------------------------- *
   * Zoom and pan, which only exist while nobody is controlling.
   *
   * Two fingers already mean scroll while controlling, and two-finger tap
   * already means right-click; overloading either would break input that has
   * been measured against a real desktop. Released, the gestures are free —
   * which is the same line the panel already drew for the browser's own
   * gestures, now drawn around a zoom that knows what it is looking at.
   * ---------------------------------------------------------------- */

  /** The stage, and the picture's size at zoom 1. Layout sizes: a transform does not move them. */
  const viewBoxes = useCallback(() => {
    const stageEl = surface.current;
    const image = stageEl?.querySelector('img');
    if (!stageEl || !image) return null;
    const box = stageEl.getBoundingClientRect();
    return {
      stage: { width: box.width, height: box.height },
      fit: { width: image.clientWidth, height: image.clientHeight },
      box,
    };
  }, []);

  /** One desktop pixel per CSS pixel — as far in as there is anything to see. */
  const actualSizeZoom = useCallback(() => {
    const boxes = viewBoxes();
    const display = useScreen.getState().monitors.find((m) => m.id === useScreen.getState().monitor);
    if (!boxes || !display || !(boxes.fit.width > 0)) return TAP_ZOOM;
    return Math.min(MAX_ZOOM, Math.max(1, display.width / boxes.fit.width));
  }, [viewBoxes]);

  const zoomTo = useCallback(
    (next: number, focal: { x: number; y: number } = { x: 0, y: 0 }) => {
      const boxes = viewBoxes();
      if (!boxes) return;
      const { zoom: current, pan } = useScreen.getState();
      setView(zoomAbout({ zoom: current, pan }, next, focal, boxes.fit, boxes.stage));
    },
    [setView, viewBoxes],
  );

  /** A client point as the transform sees it: offset from the stage's centre. */
  const focalOf = useCallback(
    (x: number, y: number) => {
      const boxes = viewBoxes();
      if (!boxes) return { x: 0, y: 0 };
      return {
        x: x - (boxes.box.left + boxes.box.width / 2),
        y: y - (boxes.box.top + boxes.box.height / 2),
      };
    },
    [viewBoxes],
  );

  /** Every finger on the picture while it is being read rather than driven. */
  const viewPointers = useRef(new Map<number, { x: number; y: number; at: number; ox: number; oy: number }>());
  const pinch = useRef<{ distance: number; view: View; focal: { x: number; y: number }; mid: { x: number; y: number } } | null>(null);
  const lastViewTap = useRef({ at: 0, x: 0, y: 0 });

  const onViewPointerDown = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    viewPointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
      ox: event.clientX,
      oy: event.clientY,
    });
    const points = [...viewPointers.current.values()];
    if (points.length === 2) {
      const [a, b] = points as [typeof points[0], typeof points[0]];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const { zoom: z, pan } = useScreen.getState();
      pinch.current = {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        view: { zoom: z, pan },
        focal: focalOf(mid.x, mid.y),
        mid,
      };
    }
  };

  const onViewPointerMove = (event: React.PointerEvent) => {
    const held = viewPointers.current.get(event.pointerId);
    if (!held) return;
    const previous = { x: held.x, y: held.y };
    held.x = event.clientX;
    held.y = event.clientY;

    const boxes = viewBoxes();
    if (!boxes) return;
    const points = [...viewPointers.current.values()];

    if (points.length >= 2 && pinch.current) {
      /*
       * Recomputed from where the pinch started rather than accumulated.
       *
       * Accumulating a ratio per event drifts: every rounding error stays in
       * the zoom for the rest of the gesture, and a pinch that comes back to
       * where it began does not come back to the zoom it began at.
       */
      const [a, b] = points as [typeof points[0], typeof points[0]];
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAbout(
        pinch.current.view,
        pinch.current.view.zoom * (distance / pinch.current.distance),
        pinch.current.focal,
        boxes.fit,
        boxes.stage,
      );
      // Two fingers moving together drag as well as pinch, which is what a
      // hand actually does — pinching without also sliding is a lab gesture.
      setView(
        clampView(
          {
            zoom: zoomed.zoom,
            pan: {
              x: zoomed.pan.x + (mid.x - pinch.current.mid.x),
              y: zoomed.pan.y + (mid.y - pinch.current.mid.y),
            },
          },
          boxes.fit,
          boxes.stage,
        ),
      );
      return;
    }

    // One finger drags the picture, but only when there is somewhere to drag
    // it: at fit there is no overhang and a drag would just wobble.
    const { zoom: z, pan } = useScreen.getState();
    if (z <= 1) return;
    setView(
      clampView(
        { zoom: z, pan: { x: pan.x + (event.clientX - previous.x), y: pan.y + (event.clientY - previous.y) } },
        boxes.fit,
        boxes.stage,
      ),
    );
  };

  const onViewPointerUp = (event: React.PointerEvent) => {
    const held = viewPointers.current.get(event.pointerId);
    viewPointers.current.delete(event.pointerId);
    if (viewPointers.current.size < 2) pinch.current = null;
    if (!held) return;

    // A tap, not a drag: short, and it stayed where it was put.
    const moved = Math.hypot(event.clientX - held.ox, event.clientY - held.oy);
    if (event.timeStamp - held.at > TAP_DRAG_MS || moved > TAP_SLOP_PX) return;

    const previous = lastViewTap.current;
    const near = Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 40;
    if (event.timeStamp - previous.at < DOUBLE_TAP_MS && near) {
      lastViewTap.current = { at: 0, x: 0, y: 0 };
      const focal = focalOf(event.clientX, event.clientY);
      // Out from anywhere, in to where you tapped.
      zoomTo(useScreen.getState().zoom > 1 ? 1 : TAP_ZOOM, focal);
      return;
    }
    lastViewTap.current = { at: event.timeStamp, x: event.clientX, y: event.clientY };
  };

  const clearHold = useCallback(() => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }, []);

  /** One key, pressed and released, carrying whatever the bar has latched. */
  const tapKey = useCallback(
    (key: string, code: string, extra = 0) => {
      const mods = stickyRef.current | extra;
      input({ do: 'key', key, code, mods, state: 'down' });
      input({ do: 'key', key, code, mods, state: 'up' });
      // A latched modifier applies to one key and then lets go, which is what
      // every on-screen keyboard does and what makes Ctrl+C two taps.
      if (stickyRef.current !== 0) setSticky(0);
      // Nothing stays held after a tap. The modifier state rides on each event,
      // so the release is an event that names no modifiers at all.
      input({ do: 'key', key: 'Control', code: 'ControlLeft', mods: 0, state: 'up' });
    },
    [input],
  );

  /**
   * A whole shortcut, modifiers and all.
   *
   * `Meta` as the key is the Start menu on its own: a modifier's name plans to
   * nothing but a modifier state, so asking for Win-held and then for nothing
   * held is a press and a release of the Windows key — which is exactly what
   * opens Start. Every other entry names a real key and the modifiers ride
   * along with it.
   */
  const sendShortcut = useCallback(
    (shortcut: Shortcut) => {
      setSticky(0);
      for (const event of shortcutEvents(shortcut)) input(event);
      toast(`Sent ${shortcut.combo}.`);
    },
    [input, toast],
  );

  /*
   * Keys are captured on window rather than on the surface: a modifier held
   * down has no element under it, and Tab would otherwise move focus out of
   * the viewer instead of reaching the desktop.
   *
   * Not on a coarse pointer, though. There the hidden field below owns text,
   * because a soft keyboard does not report keys — and both listening at once
   * would delete twice for every backspace.
   */
  useEffect(() => {
    if (!controlling || coarse) return;

    const onKey = (event: KeyboardEvent) => {
      // Escape is the way out of control, so it never reaches the desktop.
      // It closes the menu first, though — otherwise the only way out of an
      // open menu while controlling is to give up control as well.
      if (event.key === 'Escape') {
        if (menuOpen) {
          if (event.type === 'keydown') setMenuOpen(false);
          return;
        }
        setControlling(false);
        toast('Control released.');
        return;
      }
      event.preventDefault();
      input({
        do: 'key',
        key: event.key,
        code: event.code,
        mods: modifierMask(event) | stickyRef.current,
        state: event.type === 'keydown' ? 'down' : 'up',
      });
    };

    window.addEventListener('keydown', onKey, { capture: true });
    window.addEventListener('keyup', onKey, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true });
      window.removeEventListener('keyup', onKey, { capture: true });
    };
  }, [controlling, coarse, input, setControlling, toast, menuOpen]);

  /*
   * Let go of everything when the page stops being the thing in front.
   *
   * The classic remote-desktop bug: Alt+Tab away and the browser never
   * delivers the keyup for Alt, so Alt stays held on a desktop nobody is
   * watching and every keystroke after it becomes a menu accelerator. There is
   * no event for "the key you are holding was released elsewhere", so the
   * answer is to release everything the moment focus leaves.
   */
  useEffect(() => {
    if (!controlling) return;
    const release = () => {
      // `releaseKeys`, not `input`, and the difference matters on the way out:
      // by the time this effect is cleaned up control is already off, and
      // `input` refuses everything then — including the one message whose
      // whole job is to clean up after it.
      releaseKeys();
      setSticky(0);
    };
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    return () => {
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
      release();
    };
  }, [controlling, releaseKeys]);

  /*
   * The hidden field is the only way a phone can type at all.
   *
   * A soft keyboard does not open unless something editable has focus, and
   * even with one open Android reports almost every character as
   * `key: 'Unidentified'` — there is no key to map. What it does report
   * faithfully is `beforeinput`, including whole words replaced at once by
   * predictive text, so that is what is listened to and the text itself is
   * what is sent.
   */
  useEffect(() => {
    const field = softKeyboard.current;
    if (!field || !controlling || !coarse) return;

    const onBeforeInput = (event: InputEvent) => {
      event.preventDefault();
      switch (event.inputType) {
        case 'insertText':
        case 'insertCompositionText':
        case 'insertFromPaste':
          if (event.data) input({ do: 'text', text: event.data, mods: 0 });
          return;
        case 'deleteContentBackward':
          tapKey('Backspace', 'Backspace');
          return;
        case 'deleteContentForward':
          tapKey('Delete', 'Delete');
          return;
        case 'insertLineBreak':
        case 'insertParagraph':
          tapKey('Enter', 'Enter');
          return;
        default:
      }
    };
    // Native, not React's synthetic `onBeforeInput`, which is a different
    // event with a different shape and does not carry `inputType`.
    field.addEventListener('beforeinput', onBeforeInput as EventListener);
    return () => field.removeEventListener('beforeinput', onBeforeInput as EventListener);
  }, [controlling, coarse, input, tapKey]);

  useEffect(() => {
    if (!keyboardOpen || !controlling) return;
    softKeyboard.current?.focus();
  }, [keyboardOpen, controlling]);

  useEffect(() => clearHold, [clearHold]);

  const listeningFormat = useMemo(
    () => (audioFormat ? `${Math.round(audioFormat.rate / 1000)} kHz` : 'starting…'),
    [audioFormat],
  );

  /** One line of "what does this pointer do", shown where there is room. */
  const hint = useMemo(() => {
    if (!controlling) {
      return allowInput
        ? 'View only. Take control to use the pointer and keyboard.'
        : 'View only — remoteDesktop.allowInput is off on the server.';
    }
    return trackpad
      ? 'Drag to move, tap to click, two fingers to scroll, two-finger tap for the menu.'
      : 'Your pointer and keyboard are driving that desktop. Escape releases.';
  }, [controlling, allowInput, trackpad]);

  /** Save what is on screen right now. The frame is already a JPEG. */
  const saveFrame = useCallback(() => {
    // Read at click time rather than subscribed: this component must not
    // re-render every frame just to keep a download handler current.
    const frameUrl = useScreen.getState().frameUrl;
    if (!frameUrl) return;
    const link = document.createElement('a');
    link.href = frameUrl;
    const when = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    link.download = `screen-${when}.jpg`;
    link.click();
    toast('Frame saved.');
  }, [toast]);

  /* ---------------------------------------------------------------- *
   * Pointer
   * ---------------------------------------------------------------- */

  const onPointerDown = (event: React.PointerEvent) => {
    if (!controlling) return onViewPointerDown(event);
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    });

    if (!trackpad) {
      const point = normalise(event);
      if (!point) return;
      // Move first: a tap has no prior hover to position the pointer, so the
      // click would otherwise land wherever it was left.
      input({ do: 'move', ...point });
      input({ do: 'down', button: event.button });
      return;
    }

    if (pointers.current.size === 1) {
      primary.current = event.pointerId;
      gesture.current = {
        startedAt: event.timeStamp,
        x: event.clientX,
        y: event.clientY,
        travel: 0,
        fingers: 1,
      };

      /*
       * Tap-and-drag: a tap, then a press straight after it, holds the button
       * down for as long as the second press lasts. It is how every laptop
       * trackpad has moved a window for twenty years, and without it a phone
       * cannot drag anything at all — there is no button to hold.
       */
      if (event.timeStamp - lastTapAt.current < TAP_DRAG_MS) {
        dragging.current = true;
        input({ do: 'down', button: 0 });
        return;
      }

      // Held still for half a second is the other way to start a drag, for
      // when the tap-and-drag rhythm is missed.
      clearHold();
      holdTimer.current = setTimeout(() => {
        holdTimer.current = null;
        if (pointers.current.size !== 1 || dragging.current) return;
        dragging.current = true;
        navigator.vibrate?.(10);
        input({ do: 'down', button: 0 });
      }, HOLD_MS);
      return;
    }

    // A second finger is never a click. Whatever the first one was starting,
    // this is a scroll or a right-click now.
    clearHold();
    if (gesture.current) gesture.current.fingers = Math.max(gesture.current.fingers, pointers.current.size);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    if (!controlling) return onViewPointerMove(event);

    if (!trackpad) {
      const point = normalise(event);
      if (!point) return;
      motion.current.x = point.x;
      motion.current.y = point.y;
      motion.current.hasMove = true;
      scheduleFlush();
      return;
    }

    // This finger's own last position, read before it is overwritten.
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    });

    let dx = event.clientX - previous.x;
    let dy = event.clientY - previous.y;
    const elapsed = Math.max(1, event.timeStamp - previous.at);

    if (gesture.current) {
      gesture.current.travel = Math.max(
        gesture.current.travel,
        Math.hypot(event.clientX - gesture.current.x, event.clientY - gesture.current.y),
      );
      if (gesture.current.travel > TAP_SLOP_PX) clearHold();
    }

    /*
     * Two fingers scroll, exactly as they do on a laptop.
     *
     * Without this a phone cannot scroll a remote window at all: there is no
     * wheel, and `touch-action: none` is on the stage precisely so that a drag
     * drives the far pointer instead of scrolling this page.
     *
     * Only the first finger is listened to. Both of them report the same
     * movement, so counting both scrolls twice as far as the hand travelled —
     * and a hand does not hold two fingers rigid, so it would not even be
     * twice consistently.
     */
    if (pointers.current.size >= 2) {
      if (event.pointerId !== primary.current) return;
      const { delta, hdelta } = wheelUnits(
        { deltaX: -dx, deltaY: -dy, deltaMode: 0 },
        wheelCarry.current,
      );
      if (delta !== 0 || hdelta !== 0) input({ do: 'wheel', delta, hdelta });
      return;
    }

    /*
     * A finger produces events faster than the screen refreshes, and the
     * browser hands over the ones it skipped. Summing them keeps the distance
     * exact — sampling only the latest would quietly lose travel on a fast
     * flick, which is when accuracy is hardest to notice going missing.
     */
    const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? [];
    if (coalesced.length > 1) {
      dx = 0;
      dy = 0;
      let from = previous;
      for (const step of coalesced) {
        dx += step.clientX - from.x;
        dy += step.clientY - from.y;
        from = { x: step.clientX, y: step.clientY, at: step.timeStamp };
      }
    }

    // A mouse is already accelerated by whoever is holding it; doing it twice
    // makes it uncontrollable. Only a finger gets the curve — but both get the
    // sensitivity, which is about how far a gesture should carry rather than
    // about how it should be shaped.
    const gain =
      event.pointerType === 'mouse'
        ? sensitivity
        : pointerGain(Math.hypot(dx, dy) / elapsed, sensitivity);
    const factor = scale() * gain;
    motion.current.dx += dx * factor;
    motion.current.dy += dy * factor;
    motion.current.hasNudge = true;
    scheduleFlush();
  };

  const endPointer = (event: React.PointerEvent) => {
    if (!controlling) return onViewPointerUp(event);
    const wasTracked = pointers.current.delete(event.pointerId);
    if (!wasTracked) return;

    if (!trackpad) {
      flushNow();
      input({ do: 'up', button: event.button });
      return;
    }

    if (pointers.current.size > 0) return; // still mid-gesture

    clearHold();
    primary.current = null;
    flushNow();

    if (dragging.current) {
      dragging.current = false;
      input({ do: 'up', button: 0 });
      gesture.current = null;
      return;
    }

    const finished = gesture.current;
    gesture.current = null;
    if (!finished) return;

    switch (classifyGesture(finished, event.timeStamp)) {
      case 'click':
        lastTapAt.current = event.timeStamp;
        input({ do: 'down', button: 0 });
        input({ do: 'up', button: 0 });
        return;
      case 'right-click':
        navigator.vibrate?.(10);
        input({ do: 'down', button: 2 });
        input({ do: 'up', button: 2 });
        return;
      default:
    }
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel screen-panel"
        data-chrome={chromeShown}
        data-controlling={controlling}
        role="dialog"
        aria-modal="true"
        aria-label="Remote screen"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/*
          * Five controls, not twelve.
          *
          * This bar had every control the panel owns in one flex row, which
          * wrapped to three lines on a laptop and was unusable on a phone —
          * and the things it pushed off the edge were Close and Take control,
          * which are the two nobody can do without. What stays here is what
          * you reach for *while watching*: control, sound, more room. The rest
          * is settings, and settings belong behind a menu.
          */}
        <div className="screen-bar">
          {/*
            * Control is named in an attribute as well as in its label: below
            * 560px the label is `display: none`, and this was the one control
            * in the bar with no `title` to fall back on — an unlabelled icon
            * button, on a phone, for the most consequential thing the panel
            * does.
            */}
          {allowInput && (
            <button
              type="button"
              className="btn screen-act"
              aria-pressed={controlling}
              disabled={!running}
              aria-label={controlling ? 'Release control' : 'Take control'}
              title={controlling ? 'Release control' : 'Take control of that desktop'}
              onClick={() => {
                const next = !controlling;
                setControlling(next);
                // A phone has no Escape, so it cannot be told to press one.
                if (!next) toast('Control released.');
                else toast(coarse ? 'Control on. Tap Release to stop.' : 'Control on. Press Escape to release.');
              }}
            >
              <IconDevice />
              <span className="screen-act-label">{controlling ? 'Release' : 'Control'}</span>
            </button>
          )}

          {/*
            * Sound is the viewer's switch, not the server's, and it has to be
            * a click: every browser refuses to open an audio context outside
            * a gesture, and refuses without saying anything.
            */}
          {audioAvailable && (
            <button
              type="button"
              className="btn screen-act"
              aria-pressed={sound}
              disabled={!running}
              onClick={() => void toggleSound()}
              title={sound ? `Playing at ${listeningFormat}` : 'Hear the desktop'}
            >
              <IconAudio />
              <span className="screen-act-label">Sound</span>
            </button>
          )}

          <button
            type="button"
            className="btn screen-act"
            aria-pressed={fullscreen}
            onClick={toggleFullscreen}
            title={fullscreen ? 'Leave full screen' : 'Fill the screen'}
          >
            <IconScreen />
            <span className="screen-act-label">{fullscreen ? 'Exit' : 'Full'}</span>
          </button>

          {/*
            * The readout is the first thing to go when there is no room, and
            * the last thing anybody needs mid-gesture. It is repeated in full
            * inside the menu.
            */}
          <ScreenReadout />

          <button
            type="button"
            className="btn screen-act"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((open) => !open)}
            title="Settings"
          >
            <IconSettings />
            <span className="screen-act-label">More</span>
          </button>

          <button type="button" className="btn btn--icon" onClick={onClose} title="Close">
            <IconClose />
          </button>
        </div>

        {/*
          * Everything you set once and stop thinking about. A sheet on a phone
          * and a popover on a laptop — same markup, and the difference is one
          * media query, because the contents are a list either way.
          */}
        {menuOpen && (
          <>
            <div className="screen-menu-scrim" onPointerDown={() => setMenuOpen(false)} />
            <div className="screen-menu menu" role="menu" aria-label="Screen settings">
              <p className="menu-label">Size</p>
              <div className="screen-menu-row">
                <button
                  type="button"
                  className="btn"
                  aria-pressed={fit}
                  onClick={() => setView({ zoom: 1, pan: { x: 0, y: 0 } })}
                >
                  Fit
                </button>
                <button
                  type="button"
                  className="btn"
                  aria-pressed={!fit}
                  onClick={() => zoomTo(actualSizeZoom())}
                >
                  Actual size
                </button>
              </div>

              {allowInput && controlling && (
                <>
                  <p className="menu-label">Pointer</p>
                  <div className="screen-menu-row">
                    <button
                      type="button"
                      className="btn"
                      aria-pressed={trackpad}
                      onClick={() => setTrackpad(true)}
                      title="Drag to move the pointer, tap to click"
                    >
                      Trackpad
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-pressed={!trackpad}
                      onClick={() => setTrackpad(false)}
                      title="Touch the screen where you want the pointer"
                    >
                      Direct
                    </button>
                  </div>

                  {/*
                    * Only under Trackpad, because Direct is absolute: the
                    * pointer goes where the finger is, and there is no
                    * distance to scale. A control that did nothing there
                    * would be worse than no control.
                    */}
                  {trackpad && (
                    <>
                      <p className="menu-label">Pointer speed</p>
                      <div className="screen-menu-row">
                        {SPEED_STEPS.map((step) => (
                          <button
                            key={step.value}
                            type="button"
                            className="btn mono"
                            aria-pressed={sensitivity === step.value}
                            aria-label={`Pointer speed ${step.label}`}
                            onClick={() => setSensitivity(step.value)}
                            title={step.hint}
                          >
                            {step.label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}

              {/*
                * Detail against frames. Low takes the fast scaler as well as a
                * lower JPEG quality, which is where the frames actually come
                * from — see the note on Set-Quality in capture.ps1.
                */}
              <p className="menu-label">Quality</p>
              <div className="screen-menu-row">
                {[
                  { label: 'Low', value: 40, hint: 'Fastest — rougher text' },
                  { label: 'Medium', value: 70, hint: 'Balanced' },
                  { label: 'High', value: 90, hint: 'Sharpest — most bytes' },
                ].map((step) => (
                  <button
                    key={step.value}
                    type="button"
                    className="btn"
                    aria-pressed={quality === step.value}
                    disabled={!running}
                    onClick={() => setSettings({ quality: step.value })}
                    title={step.hint}
                  >
                    {step.label}
                  </button>
                ))}
              </div>

              {/*
                * Only worth showing when there is a choice. On a single-display
                * machine `all` *is* that display, and a picker with one entry
                * is a control that does nothing.
                */}
              {monitors.length > 2 && (
                <>
                  <p className="menu-label">Display</p>
                  <select
                    className="btn screen-menu-select"
                    value={monitor}
                    disabled={!running}
                    onChange={(event) => setSettings({ monitor: event.target.value })}
                  >
                    {monitors.map((display) => (
                      <option key={display.id} value={display.id}>
                        {display.label} · {display.width}x{display.height}
                      </option>
                    ))}
                  </select>
                </>
              )}

              {/*
                * The clipboard, which is the thing you want about a minute
                * after taking control and cannot otherwise have: a browser
                * cannot reach the far machine's clipboard, and Ctrl+V on this
                * one pastes into this one.
                *
                * Behind control rather than behind watching. Whoever can drive
                * that keyboard can already read anything on the machine;
                * whoever can only watch agreed to be seen, not read, and a
                * clipboard is where a password manager leaves things.
                */}
              {allowInput && controlling && (
                <>
                  <div className="menu-sep" />
                  <p className="menu-label">Clipboard</p>
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      void pushClipboard()
                        .then(() => toast('Clipboard sent. Paste it over there.'))
                        .catch((error: Error) => toast(error.message, { tone: 'error' }));
                      setMenuOpen(false);
                    }}
                  >
                    Send mine to it
                    <span className="shortcut">then Ctrl+V</span>
                  </button>
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      pullClipboard();
                      setMenuOpen(false);
                    }}
                  >
                    Copy its clipboard here
                  </button>
                </>
              )}

              <div className="menu-sep" />

              {/*
                * Pause stops the capture at the source, for everyone watching.
                * Deliberately not a client-side "stop drawing": the point of it
                * is "do not show my screen for a minute", which is worth very
                * little if it only stops showing it to one of three people.
                */}
              <button
                type="button"
                className="menu-item"
                disabled={!running}
                onClick={() => setSettings({ paused: !paused })}
              >
                {paused ? 'Resume sharing' : 'Pause sharing'}
                <span className="shortcut">everyone</span>
              </button>
              <button
                type="button"
                className="menu-item"
                disabled={!hasFrame}
                onClick={() => {
                  saveFrame();
                  setMenuOpen(false);
                }}
              >
                Save this frame
              </button>

              <div className="menu-sep" />
              <ScreenReadout full />
              <p className="menu-label screen-menu-hint">{hint}</p>
            </div>
          </>
        )}

        <div
          ref={surface}
          className="screen-stage"
          data-controlling={controlling}
          data-fit={fit}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onWheel={(event) => {
            if (!controlling) {
              const boxes = viewBoxes();
              if (!boxes) return;
              const { zoom: z, pan } = useScreen.getState();
              // Ctrl+wheel is what every map and every image viewer already
              // uses, and a trackpad pinch arrives as exactly that.
              if (event.ctrlKey || event.metaKey) {
                zoomTo(z * (event.deltaY < 0 ? 1.15 : 1 / 1.15), focalOf(event.clientX, event.clientY));
                return;
              }
              if (z <= 1) return;
              setView(
                clampView(
                  { zoom: z, pan: { x: pan.x - event.deltaX, y: pan.y - event.deltaY } },
                  boxes.fit,
                  boxes.stage,
                ),
              );
              return;
            }
            const { delta, hdelta } = wheelUnits(event.nativeEvent, wheelCarry.current);
            if (delta !== 0 || hdelta !== 0) input({ do: 'wheel', delta, hdelta });
          }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <ScreenPicture />
          {/*
            * The far pointer, drawn here because it is in no frame.
            *
            * A screen grab is the framebuffer and Windows composites the
            * pointer above it, so every frame ever sent has been of a desktop
            * with no mouse in it. On a still desktop that is worse than it
            * sounds: nothing in the picture changes when the pointer moves,
            * change detection correctly sends nothing, and the viewer is
            * looking at a photograph while their finger drives something they
            * cannot see.
            *
            * Positioned against the *image* rather than the stage — see
            * cursorOffset — and never given a transition: it already arrives
            * at 30 Hz, and smoothing it would put the drawn pointer behind
            * the real one by exactly the length of the smoothing.
            */}
          <ScreenCursor stage={surface} coarse={coarse} />

          {paused && (
            <div className="screen-paused" role="status">
              <p>Sharing is paused.</p>
            </div>
          )}

          {/*
            * The strip that brings the bar back in full screen. Never wider
            * than the top 56px, and it only listens — pointer events pass
            * through to the stage underneath, so waking the chrome does not
            * cost you the click you were making.
            */}
          {fullscreen && (
            <div
              className="screen-wake"
              onPointerMove={wakeChrome}
              onPointerDown={wakeChrome}
              aria-hidden="true"
            />
          )}
        </div>

        {/*
          * The key bar, whenever anybody is controlling — not on touch only,
          * which is how it started and was wrong on both ends.
          *
          * A phone needs the left half: its keyboard has no Escape, no Tab, no
          * arrows and no Ctrl, so rename, copy and "get out of this dialog"
          * were unreachable. A laptop has all of those on its actual keyboard
          * and still needs the right half, because the shortcuts that matter
          * most on Windows never reach the page at all — see SHORTCUTS.
          */}
        {controlling && (
          <div className="screen-keys" role="group" aria-label="Keys">
            {/* A real keyboard already has these; a finger has none of them. */}
            {coarse && (
              <>
                <div className="key-group">
                  {MOD_BAR.map(({ label, bit }) => (
                    <button
                      key={label}
                      type="button"
                      className="btn key-cap"
                      aria-pressed={(sticky & bit) !== 0}
                      onClick={() => setSticky((held) => held ^ bit)}
                      title={`${label} applies to the next key`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="key-group">
                  {KEY_BAR.map(({ label, key, code }) => (
                    <button
                      key={key}
                      type="button"
                      className="btn key-cap"
                      onClick={() => tapKey(key, code)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="key-group key-group--end">
              {/* The two nobody can send from a keyboard, one tap away. */}
              <button
                type="button"
                className="btn key-cap"
                onClick={() => sendShortcut(SHORTCUTS[0]!)}
                title="Open Start on that machine — the Windows key never reaches this page"
              >
                ⊞ Start
              </button>
              <button
                type="button"
                className="btn key-cap"
                onClick={() => sendShortcut(SHORTCUTS[1]!)}
                title="Alt+Tab on that machine — your own window manager takes the real one"
              >
                Alt+Tab
              </button>
              <button
                type="button"
                className="btn key-cap"
                aria-expanded={shortcutsOpen}
                aria-haspopup="menu"
                onClick={() => setShortcutsOpen((open) => !open)}
              >
                Shortcuts
              </button>
              {coarse && (
                <button
                  type="button"
                  className="btn key-cap"
                  aria-pressed={keyboardOpen}
                  onClick={() => {
                    const next = !keyboardOpen;
                    setKeyboardOpen(next);
                    if (next) softKeyboard.current?.focus();
                    else softKeyboard.current?.blur();
                  }}
                >
                  Keyboard
                </button>
              )}
            </div>

            {shortcutsOpen && (
              <>
                <div className="screen-menu-scrim" onPointerDown={() => setShortcutsOpen(false)} />
                <div className="screen-shortcuts menu" role="menu" aria-label="Windows shortcuts">
                  <p className="menu-label">Send to that machine</p>
                  {SHORTCUTS.map((shortcut) => (
                    <button
                      key={shortcut.combo}
                      type="button"
                      className="menu-item"
                      title={shortcut.note}
                      onClick={() => {
                        sendShortcut(shortcut);
                        setShortcutsOpen(false);
                      }}
                    >
                      {shortcut.label}
                      <span className="shortcut">{shortcut.combo}</span>
                    </button>
                  ))}
                  <div className="menu-sep" />
                  {/*
                    * Listed and disabled rather than left out. It is the first
                    * thing anybody looks for, and "it is missing" is a worse
                    * answer than "Windows will not let anything send it".
                    */}
                  <button
                    type="button"
                    className="menu-item"
                    disabled
                    title="The secure attention sequence. Only a privileged process can raise it, so no remote tool can send it — press it on the machine itself."
                  >
                    Ctrl + Alt + Del
                    <span className="shortcut">not possible</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/*
          * Never rendered visible and never allowed to hold text. Its only job
          * is to be the editable thing a soft keyboard needs in order to open
          * — everything typed into it is forwarded and dropped.
          */}
        <textarea
          ref={softKeyboard}
          className="screen-typing"
          aria-hidden="true"
          tabIndex={-1}
          value=""
          onChange={() => {}}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
        />

        {/*
          * The hint had a permanent row of its own, which is a sentence of
          * prose costing 40px of picture forever. It says something useful
          * exactly once — when you have just taken control and are wondering
          * what a tap does — so it appears then and goes away, and lives in
          * the menu for anyone who wants it back.
          */}
        {!fullscreen && !controlling && (
          <div className="overlay-foot screen-foot">
            <span className="mono device-meta">{hint}</span>
          </div>
        )}
      </div>
    </div>
  );
}
