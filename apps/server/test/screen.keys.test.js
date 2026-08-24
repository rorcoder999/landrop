/**
 * Key mapping: the part of remote input that can be tested at all.
 *
 * Injection needs an interactive desktop, which no test runner has — the
 * SendInput calls in capture.ps1 return ERROR_ACCESS_DENIED from anything
 * headless. So the mapping was moved out of PowerShell and into keys.js
 * precisely so that this file could exist; see the header there.
 *
 * Every case below is a bug that shipped in the version that mapped characters
 * to virtual keys by code point.
 */

import { describe, expect, it } from 'vitest';
import {
  codeToVk,
  isShortcut,
  MOD_ALT,
  MOD_CTRL,
  MOD_META,
  MOD_SHIFT,
  NAMED_KEYS,
  planKeyEvent,
} from '../src/lib/screen/keys.js';

describe('codeToVk', () => {
  it('maps letters by position, not by the character produced', () => {
    expect(codeToVk('KeyA')).toBe(0x41);
    expect(codeToVk('KeyZ')).toBe(0x5a);
  });

  it('maps digits, numpad and function keys', () => {
    expect(codeToVk('Digit0')).toBe(0x30);
    expect(codeToVk('Digit9')).toBe(0x39);
    expect(codeToVk('Numpad0')).toBe(0x60);
    expect(codeToVk('F1')).toBe(0x70);
    expect(codeToVk('F12')).toBe(0x7b);
    expect(codeToVk('F24')).toBe(0x87);
  });

  it('maps punctuation by physical key', () => {
    expect(codeToVk('Slash')).toBe(0xbf);
    expect(codeToVk('BracketLeft')).toBe(0xdb);
  });

  it('has no answer for a key it does not know', () => {
    expect(codeToVk('Lang1')).toBeNull();
    expect(codeToVk('')).toBeNull();
    expect(codeToVk(undefined)).toBeNull();
  });
});

describe('isShortcut', () => {
  it('is true for the modifiers a shortcut is built from', () => {
    expect(isShortcut(MOD_CTRL)).toBe(true);
    expect(isShortcut(MOD_ALT)).toBe(true);
    expect(isShortcut(MOD_META)).toBe(true);
  });

  it('is false for shift alone, which is just an uppercase letter', () => {
    expect(isShortcut(0)).toBe(false);
    expect(isShortcut(MOD_SHIFT)).toBe(false);
  });

  it('is false for ctrl and alt together, which is AltGr', () => {
    // Not a shortcut on any European layout: it is how `@`, `€` and `#` are
    // typed. Treating it as one made half the punctuation unreachable.
    expect(isShortcut(MOD_CTRL | MOD_ALT)).toBe(false);
    expect(isShortcut(MOD_CTRL | MOD_ALT | MOD_SHIFT)).toBe(false);
  });
});

describe('planKeyEvent', () => {
  it('types a plain character rather than pressing a key', () => {
    expect(planKeyEvent({ key: 'a', code: 'KeyA', state: 'down' })).toEqual([
      { do: 'text', text: 'a', mods: 0 },
    ]);
  });

  it('types a shifted symbol as the symbol', () => {
    // The bug this replaced: `!` is code point 33, and virtual key 33 is
    // PageUp. Shift+1 scrolled the far end up a page.
    expect(planKeyEvent({ key: '!', code: 'Digit1', mods: MOD_SHIFT, state: 'down' })).toEqual([
      { do: 'text', text: '!', mods: MOD_SHIFT },
    ]);
  });

  it('types an accented character no US keyboard can press', () => {
    expect(planKeyEvent({ key: 'é', code: 'KeyE', state: 'down' })).toEqual([
      { do: 'text', text: 'é', mods: 0 },
    ]);
  });

  it('types an emoji, which is two UTF-16 units and one character', () => {
    expect(planKeyEvent({ key: '😀', code: '', state: 'down' })).toEqual([
      { do: 'text', text: '😀', mods: 0 },
    ]);
  });

  it('types only on the way down', () => {
    // A unicode injection carries its own press and release, so pairing it
    // with the browser's keyup would type every character twice.
    expect(planKeyEvent({ key: 'a', code: 'KeyA', state: 'up' })).toEqual([]);
  });

  it('presses the physical key for a shortcut, whatever the layout calls it', () => {
    // Ctrl+C on Dvorak reports `key: 'j'`. Bound by character it copies
    // nothing; bound by position it copies.
    expect(planKeyEvent({ key: 'j', code: 'KeyC', mods: MOD_CTRL, state: 'down' })).toEqual([
      { do: 'vk', vk: 0x43, state: 'down', mods: MOD_CTRL },
    ]);
  });

  it('sends both halves of a shortcut', () => {
    expect(planKeyEvent({ key: 'c', code: 'KeyC', mods: MOD_CTRL, state: 'up' })).toEqual([
      { do: 'vk', vk: 0x43, state: 'up', mods: MOD_CTRL },
    ]);
  });

  it('types through AltGr instead of treating it as a shortcut', () => {
    // A Polish keyboard's `€` is AltGr+E, which arrives as ctrl+alt.
    expect(
      planKeyEvent({ key: '€', code: 'KeyE', mods: MOD_CTRL | MOD_ALT, state: 'down' }),
    ).toEqual([{ do: 'text', text: '€', mods: 0 }]);
  });

  it('drops ctrl and meta before typing, and keeps shift', () => {
    // Shift may stay: the character already carries what it did, and holding
    // it avoids flapping the key between the letters of a capitalised word.
    expect(planKeyEvent({ key: 'A', code: 'KeyA', mods: MOD_SHIFT, state: 'down' })).toEqual([
      { do: 'text', text: 'A', mods: MOD_SHIFT },
    ]);
  });

  it('presses named keys by virtual key', () => {
    expect(planKeyEvent({ key: 'Enter', code: 'Enter', state: 'down' })).toEqual([
      { do: 'vk', vk: NAMED_KEYS.Enter, state: 'down', mods: 0 },
    ]);
    expect(planKeyEvent({ key: 'ArrowLeft', code: 'ArrowLeft', state: 'up' })).toEqual([
      { do: 'vk', vk: 0x25, state: 'up', mods: 0 },
    ]);
  });

  it('leaves a modifier to the bitmask rather than sending it twice', () => {
    expect(planKeyEvent({ key: 'Shift', code: 'ShiftLeft', mods: MOD_SHIFT, state: 'down' })).toEqual(
      [{ do: 'mods', mods: MOD_SHIFT }],
    );
    expect(planKeyEvent({ key: 'Control', code: 'ControlLeft', mods: 0, state: 'up' })).toEqual([
      { do: 'mods', mods: 0 },
    ]);
  });

  it('carries the modifier state even when the key itself is unmappable', () => {
    // The state has to stay right or the *next* key inherits a wrong one.
    expect(planKeyEvent({ key: 'Unidentified', code: 'Lang1', mods: MOD_CTRL, state: 'down' })).toEqual(
      [{ do: 'mods', mods: MOD_CTRL }],
    );
  });

  it('says nothing while a soft keyboard or IME is still composing', () => {
    expect(planKeyEvent({ key: 'Unidentified', code: '', state: 'down' })).toEqual([]);
    expect(planKeyEvent({ key: 'Process', code: '', state: 'down' })).toEqual([]);
  });

  it('never types a key name by accident', () => {
    // `F13` is not in the named map. Typing "F13" into whatever has focus
    // would be considerably worse than doing nothing.
    expect(planKeyEvent({ key: 'F13', code: 'F13', state: 'down' })).toEqual([
      { do: 'mods', mods: 0 },
    ]);
  });

  it('ignores a mods value outside the four bits it defines', () => {
    const [command] = planKeyEvent({ key: 'Enter', code: 'Enter', mods: 0xff, state: 'down' });
    expect(command.mods).toBe(0b1111);
  });
});
