/**
 * The arithmetic behind driving someone else's pointer.
 *
 * Pure, and separate from the panel, because none of it can be judged by
 * looking at it — every function here replaced something that was plausible
 * and wrong, and the only way to know is to check the numbers.
 */

/** Windows counts one notch of a wheel as 120. */
export const WHEEL_NOTCH = 120;

/**
 * How many CSS pixels a browser means by one notch.
 *
 * `deltaY` is not a distance anybody agreed on. Chrome on Windows reports 100
 * per notch, Firefox reports 3 *lines*, and a precision touchpad reports the
 * actual finger movement a few pixels at a time. These are the conversions
 * back to a common unit; the pixel figure is Chrome's, which is the one a
 * wheel is calibrated against.
 */
const PIXELS_PER_NOTCH = 100;
const PIXELS_PER_LINE = 33;
const PIXELS_PER_PAGE = 400;

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode: number;
}

/** A wheel event as CSS pixels, whatever unit it chose to arrive in. */
export function wheelPixels(event: WheelLike): { x: number; y: number } {
  const factor =
    event.deltaMode === 1 ? PIXELS_PER_LINE : event.deltaMode === 2 ? PIXELS_PER_PAGE : 1;
  return { x: event.deltaX * factor, y: event.deltaY * factor };
}

/** Fractions of a wheel unit left over from the last event, kept, not dropped. */
export interface WheelCarry {
  x: number;
  y: number;
}

/**
 * Wheel movement as Windows wheel units, with the rounding error carried.
 *
 * Two bugs in one function. The old line was `Math.round(-event.deltaY) * 2`,
 * which is wrong twice over: 100 pixels of notch became 200 units where
 * Windows wanted 120, so every scroll overshot by two thirds; and a precision
 * touchpad reporting 7 pixels at a time had each event rounded on its own, so
 * a slow scroll travelled measurably less far than a fast one over the same
 * distance. Carrying the remainder fixes the second, and it is the reason this
 * takes a mutable carry rather than being a plain conversion.
 *
 * Sign conventions differ per axis and both are deliberate: a browser's
 * positive `deltaY` means the content scrolled *down*, where a positive wheel
 * value means the wheel rolled *forward*, which is up. Horizontally they agree.
 */
export function wheelUnits(event: WheelLike, carry: WheelCarry): {
  delta: number;
  hdelta: number;
} {
  const pixels = wheelPixels(event);
  const wantedY = carry.y + (-pixels.y * WHEEL_NOTCH) / PIXELS_PER_NOTCH;
  const wantedX = carry.x + (pixels.x * WHEEL_NOTCH) / PIXELS_PER_NOTCH;
  const delta = Math.round(wantedY);
  const hdelta = Math.round(wantedX);
  carry.y = wantedY - delta;
  carry.x = wantedX - hdelta;
  return { delta, hdelta };
}

/* ------------------------------------------------------------------ *
 * Pointer acceleration
 * ------------------------------------------------------------------ */

/**
 * Below 1:1, so a careful drag can place the pointer on a single pixel.
 *
 * The server accumulates the fractions this produces — see MoveRelative in
 * capture.ps1 — which is what makes a gain under one mean "finer" rather than
 * "nothing happens".
 */
export const TRACKPAD_SLOW_GAIN = 0.45;
/** Enough that one flick crosses a 2560px desktop from a 390px phone. */
export const TRACKPAD_FAST_GAIN = 2.8;
/** Client pixels per millisecond at which the gain is at its top. */
export const TRACKPAD_FAST_SPEED = 2;

/**
 * How much to multiply a finger's movement by, given how fast it is going.
 *
 * Every trackpad ever made does this and it is not a nicety. Linear mapping
 * forces one choice for two incompatible jobs: fine enough to hit a close
 * button means a dozen swipes to cross the screen, and coarse enough to cross
 * the screen means the close button is unhittable. Speed is the thing that
 * separates them, because a person moves slowly when aiming and quickly when
 * travelling — so slow movement is made finer than 1:1 and fast movement much
 * coarser, and both jobs get what they need from the same gesture.
 *
 * Squared rather than linear so the quiet end of the range stays quiet: with a
 * straight line, ordinary aiming speeds already carry a gain of two.
 */
export function pointerGain(speed: number, sensitivity = 1): number {
  /*
   * Sensitivity multiplies the curve rather than replacing it.
   *
   * The shape is the part that is right — slow is finer than 1:1, fast is
   * much coarser — and it is right for the same reason on every device. What
   * differs is how far a swipe should carry, which is a preference and also a
   * fact about the screen: the same finger travel is 4.5 desktop pixels per
   * pixel on a 390px phone and 2.2 on a tablet. Scaling both ends keeps the
   * ratio between aiming and travelling intact.
   */
  const scale = Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : 1;
  if (!Number.isFinite(speed) || speed <= 0) return TRACKPAD_SLOW_GAIN * scale;
  const t = Math.min(1, speed / TRACKPAD_FAST_SPEED);
  return (TRACKPAD_SLOW_GAIN + (TRACKPAD_FAST_GAIN - TRACKPAD_SLOW_GAIN) * t * t) * scale;
}

/**
 * How many desktop pixels one client pixel covers right now.
 *
 * The image is a scaled JPEG of the whole desktop, so this is the ratio
 * between its natural width and the width it is drawn at. Deltas are
 * multiplied by it, which keeps a drag feeling the same at Fit and at 1:1.
 */
export function desktopPerClientPixel(image: {
  naturalWidth: number;
  drawnWidth: number;
}): number {
  if (!image.drawnWidth || !image.naturalWidth) return 1;
  return image.naturalWidth / image.drawnWidth;
}

/* ------------------------------------------------------------------ *
 * Modifiers
 * ------------------------------------------------------------------ */

export const MOD_SHIFT = 1;
export const MOD_CTRL = 2;
export const MOD_ALT = 4;
export const MOD_META = 8;

export interface ModifierLike {
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/**
 * The four modifiers as a bitmask, sent with every key.
 *
 * Sent every time rather than tracked as presses, because the press that goes
 * missing is almost always a modifier's release: Alt+Tab moves focus out of
 * the page and the keyup for Alt is delivered somewhere else entirely. The
 * server compares against this instead of replaying, so a lost release costs
 * one keystroke rather than leaving Alt held down on a desktop nobody is
 * looking at.
 */
export function modifierMask(event: ModifierLike): number {
  return (
    (event.shiftKey ? MOD_SHIFT : 0) |
    (event.ctrlKey ? MOD_CTRL : 0) |
    (event.altKey ? MOD_ALT : 0) |
    (event.metaKey ? MOD_META : 0)
  );
}

/* ------------------------------------------------------------------ *
 * Shortcuts the browser will never deliver
 * ------------------------------------------------------------------ */

export interface Shortcut {
  label: string;
  combo: string;
  mods: number;
  key: string;
  code: string;
  note?: string;
}

/**
 * Windows shortcuts that can only be sent by pressing a button.
 *
 * Not a convenience list — three different things swallow a shortcut before it
 * can be forwarded, and between them they take most of the ones that matter:
 *
 *  - **The OS takes some first.** Win, Win+D, Win+E and Alt+Tab are handled by
 *    the *local* window manager. The page is never told they happened, so
 *    `preventDefault` has nothing to prevent — press Win on a laptop and your
 *    own Start menu opens, not the one you are looking at.
 *  - **The browser takes others.** Ctrl+W closes the tab, Ctrl+N opens a
 *    window, Alt+F4 closes the browser. A page cannot cancel any of them.
 *  - **Windows refuses one on the far side.** Ctrl+Alt+Del is the secure
 *    attention sequence: only a privileged process can raise it, and no amount
 *    of SendInput will. The panel lists it disabled, because "it is missing"
 *    is a worse answer than "nothing can send this".
 *
 * `Meta` as the key is deliberate for Start: a modifier's name plans to a
 * modifier *state* and nothing else, so asking for Win-held and then for
 * nothing held is a press and a release of the Windows key, which is what
 * opens Start.
 */
export const SHORTCUTS: readonly Shortcut[] = Object.freeze([
  { label: 'Start menu', combo: 'Win', mods: MOD_META, key: 'Meta', code: 'MetaLeft' },
  { label: 'Switch window', combo: 'Alt + Tab', mods: MOD_ALT, key: 'Tab', code: 'Tab' },
  { label: 'Show desktop', combo: 'Win + D', mods: MOD_META, key: 'd', code: 'KeyD' },
  { label: 'File Explorer', combo: 'Win + E', mods: MOD_META, key: 'e', code: 'KeyE' },
  {
    label: 'Task Manager',
    combo: 'Ctrl + Shift + Esc',
    mods: MOD_CTRL | MOD_SHIFT,
    key: 'Escape',
    code: 'Escape',
  },
  { label: 'Snip', combo: 'Win + Shift + S', mods: MOD_META | MOD_SHIFT, key: 's', code: 'KeyS' },
  { label: 'Close window', combo: 'Alt + F4', mods: MOD_ALT, key: 'F4', code: 'F4' },
  { label: 'Screenshot', combo: 'PrtSc', mods: 0, key: 'PrintScreen', code: 'PrintScreen' },
  {
    label: 'Lock that machine',
    combo: 'Win + L',
    mods: MOD_META,
    key: 'l',
    code: 'KeyL',
    note: 'The picture freezes until somebody signs in there — injected input cannot reach the sign-in screen.',
  },
]);

/**
 * The events one shortcut sends, in order.
 *
 * The third event is the one that matters and the one easy to forget: modifier
 * state rides on every key event, so a shortcut that stops after its own keyup
 * leaves Alt or Win held on somebody else's desktop, and everything typed
 * afterwards becomes a menu accelerator.
 */
export function shortcutEvents(shortcut: Shortcut): Array<{
  do: 'key';
  key: string;
  code: string;
  mods: number;
  state: 'down' | 'up';
}> {
  return [
    { do: 'key', key: shortcut.key, code: shortcut.code, mods: shortcut.mods, state: 'down' },
    { do: 'key', key: shortcut.key, code: shortcut.code, mods: shortcut.mods, state: 'up' },
    { do: 'key', key: 'Control', code: 'ControlLeft', mods: 0, state: 'up' },
  ];
}

/* ------------------------------------------------------------------ *
 * Touch gestures
 * ------------------------------------------------------------------ */

/** Past this much travel a press is a drag, not a tap. */
export const TAP_SLOP_PX = 10;
/** Longer than this and it is a press-and-hold, not a tap. */
export const TAP_MS = 300;
/** How long after a tap a second press still counts as tap-and-drag. */
export const TAP_DRAG_MS = 300;
/** Held this long without moving, a finger becomes a held mouse button. */
export const HOLD_MS = 500;

export interface Gesture {
  /** When the first finger went down. */
  startedAt: number;
  /** Where it went down. */
  x: number;
  y: number;
  /** Furthest any finger has travelled from there. */
  travel: number;
  /** Most fingers down at once during this gesture. */
  fingers: number;
}

/**
 * What a finished gesture meant.
 *
 * `none` covers the two cases with nothing left to do: a drag, whose movement
 * was already sent as it happened, and a hold, whose button was pressed when
 * the hold began and is released by the caller.
 */
export type GestureResult = 'click' | 'right-click' | 'none';

export function classifyGesture(gesture: Gesture, endedAt: number): GestureResult {
  const held = endedAt - gesture.startedAt;
  if (gesture.travel > TAP_SLOP_PX || held > TAP_MS) return 'none';
  // Two fingers down and straight back up is how a trackpad has always meant
  // right-click, and on a phone there is no other way to reach a context menu.
  return gesture.fingers >= 2 ? 'right-click' : 'click';
}
