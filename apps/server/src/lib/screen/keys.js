/**
 * Turning a browser key event into something Windows can be told.
 *
 * This is here, in JavaScript, rather than in capture.ps1 with the injection
 * it feeds, and the reason is that it cannot be tested next to the injection.
 * Injecting input needs an interactive desktop; a test runner does not have
 * one, and neither does any CI. So the part that is *arithmetic* — which key,
 * typed or pressed, with what held — is separated from the part that is a
 * syscall, and only the syscall goes unexercised.
 *
 * It earned that separation. Every one of these was a real defect in the
 * version that did the mapping inline in PowerShell:
 *
 *  - `Shift+1` on a UK keyboard reports `key: '!'`, whose code point is 33,
 *    which as a virtual key is PageUp. Every shifted symbol was some other
 *    key entirely.
 *  - `Ctrl+C` on a Dvorak layout reports `key: 'j'`. Bound by character, it
 *    copied nothing.
 *  - `é` cannot be pressed at all on a US-layout server, so a French viewer
 *    could not type their own name.
 *
 * The fix is to stop treating characters and keys as the same thing. A
 * character is typed — delivered to Windows as a character, layout ignored. A
 * key is pressed — by position, so a shortcut means what it looks like.
 */

/** 1 shift, 2 control, 4 alt, 8 meta. Matches the browser's own modifier set. */
export const MOD_SHIFT = 1;
export const MOD_CTRL = 2;
export const MOD_ALT = 4;
export const MOD_META = 8;

/**
 * Keys a browser names rather than spells.
 *
 * Anything absent is a character and is typed. The modifiers are deliberately
 * absent too: they are driven from the `mods` bitmask that rides on every
 * event, so there is one account of what is held rather than two that drift.
 */
export const NAMED_KEYS = Object.freeze({
  Enter: 0x0d,
  Tab: 0x09,
  Backspace: 0x08,
  Escape: 0x1b,
  Delete: 0x2e,
  Insert: 0x2d,
  ArrowUp: 0x26,
  ArrowDown: 0x28,
  ArrowLeft: 0x25,
  ArrowRight: 0x27,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  CapsLock: 0x14,
  NumLock: 0x90,
  ScrollLock: 0x91,
  PrintScreen: 0x2c,
  Pause: 0x13,
  ContextMenu: 0x5d,
  ' ': 0x20,
  F1: 0x70,
  F2: 0x71,
  F3: 0x72,
  F4: 0x73,
  F5: 0x74,
  F6: 0x75,
  F7: 0x76,
  F8: 0x77,
  F9: 0x78,
  F10: 0x79,
  F11: 0x7a,
  F12: 0x7b,
});

/** Names that only ever mean "a modifier is held", which `mods` already says. */
const MODIFIER_NAMES = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'OS']);

/** Punctuation by physical position, for shortcuts that must ignore layout. */
const CODE_VK = Object.freeze({
  Minus: 0xbd,
  Equal: 0xbb,
  BracketLeft: 0xdb,
  BracketRight: 0xdd,
  Backslash: 0xdc,
  Semicolon: 0xba,
  Quote: 0xde,
  Backquote: 0xc0,
  Comma: 0xbc,
  Period: 0xbe,
  Slash: 0xbf,
  Space: 0x20,
  Enter: 0x0d,
  NumpadEnter: 0x0d,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadMultiply: 0x6a,
  NumpadDivide: 0x6f,
  NumpadDecimal: 0x6e,
});

/**
 * The virtual key behind a physical key.
 *
 * @param {string|undefined} code `KeyboardEvent.code`
 * @returns {number|null}
 */
export function codeToVk(code) {
  if (typeof code !== 'string' || code === '') return null;
  if (Object.hasOwn(CODE_VK, code)) return CODE_VK[code];
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return 0x30 + Number(code[5]);
  if (/^Numpad[0-9]$/.test(code)) return 0x60 + Number(code[6]);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return 0x70 + Number(code.slice(1)) - 1;
  return null;
}

/**
 * Whether this combination is a shortcut — bound to a key — or ordinary typing.
 *
 * Ctrl and Alt *together* is AltGr across most of Europe, and AltGr is not a
 * shortcut at all: it is the ordinary way to type `@`, `€` or `#`. Treating it
 * as one meant a Polish or German viewer could not type half their own
 * punctuation, so it falls through to the character path where it belongs.
 */
export function isShortcut(mods) {
  const ctrl = (mods & MOD_CTRL) !== 0;
  const alt = (mods & MOD_ALT) !== 0;
  const meta = (mods & MOD_META) !== 0;
  if (ctrl && alt) return false;
  return ctrl || alt || meta;
}

/**
 * One browser key event, as commands capture.ps1 can carry out.
 *
 * @param {{ key?: string, code?: string, mods?: number, state?: 'down'|'up' }} event
 * @returns {Array<object>} zero or more `screen.input` commands, in order
 */
export function planKeyEvent({ key = '', code = '', mods = 0, state = 'down' } = {}) {
  const held = Number.isInteger(mods) ? mods & 0b1111 : 0;
  const down = state !== 'up';

  // A modifier's own press is already described by the bitmask. Sending the
  // key as well would be the same fact twice, and the two can disagree.
  if (MODIFIER_NAMES.has(key)) return [{ do: 'mods', mods: held }];

  if (Object.hasOwn(NAMED_KEYS, key)) {
    return [{ do: 'vk', vk: NAMED_KEYS[key], state: down ? 'down' : 'up', mods: held }];
  }

  if (isShortcut(held)) {
    const vk = codeToVk(code);
    // No position to bind to — a shortcut on a key this does not know is
    // better dropped than typed, since typing it would insert a character the
    // viewer plainly did not mean.
    if (vk === null) return [{ do: 'mods', mods: held }];
    return [{ do: 'vk', vk, state: down ? 'down' : 'up', mods: held }];
  }

  /*
   * An ordinary character, typed once on the way down.
   *
   * Only on the way down because a unicode injection is a whole character
   * rather than a key: it carries its own press and release, so pairing it
   * with the browser's keyup would type everything twice.
   *
   * `Unidentified` and `Process` are what a soft keyboard and an IME report
   * while composing. There is no character there yet — the finished text
   * arrives separately as a `text` command.
   */
  if (!down) return [];
  if (key.length === 0 || key === 'Unidentified' || key === 'Process') return [];
  // Length is in UTF-16 units, so an emoji is 2 and still one character. Any
  // longer than that and it is a name this does not know, not something typed.
  if (key.length > 2) return [{ do: 'mods', mods: held }];

  /*
   * Shift may stay held; Ctrl, Alt and Meta may not.
   *
   * The character already carries whatever Shift did to it, and letting it
   * stay down avoids flapping the key between every two letters of a
   * capitalised word. The others reach here only as AltGr — Ctrl and Alt
   * together — and injecting a character while Ctrl is held is how an
   * application decides it was sent a control code instead.
   */
  return [{ do: 'text', text: key, mods: held & MOD_SHIFT }];
}
