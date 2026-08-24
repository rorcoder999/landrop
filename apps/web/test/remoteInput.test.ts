/**
 * The arithmetic behind driving someone else's pointer.
 *
 * None of this can be judged by reading it, which is the whole reason it lives
 * in a module of its own rather than inline in the panel: the wheel conversion
 * that shipped looked perfectly reasonable and scrolled 67% too far.
 */

import { describe, expect, it } from 'vitest';
import {
  classifyGesture,
  desktopPerClientPixel,
  MOD_ALT,
  MOD_CTRL,
  MOD_META,
  MOD_SHIFT,
  modifierMask,
  pointerGain,
  SHORTCUTS,
  shortcutEvents,
  TRACKPAD_FAST_GAIN,
  TRACKPAD_FAST_SPEED,
  TRACKPAD_SLOW_GAIN,
  WHEEL_NOTCH,
  wheelPixels,
  wheelUnits,
  type WheelCarry,
} from '../src/lib/remoteInput.ts';
import { planKeyEvent } from '../../server/src/lib/screen/keys.js';

const carry = (): WheelCarry => ({ x: 0, y: 0 });

describe('wheelPixels', () => {
  it('passes pixels through', () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 100, deltaMode: 0 })).toEqual({ x: 0, y: 100 });
  });

  it('converts lines, which is what Firefox reports', () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }).y).toBe(99);
  });

  it('converts pages', () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 1, deltaMode: 2 }).y).toBe(400);
  });
});

describe('wheelUnits', () => {
  it('turns one notch into one notch', () => {
    // The bug: `Math.round(-deltaY) * 2` made Chrome's 100px notch into 200
    // Windows units where 120 is one notch, so everything scrolled 67% too far.
    const { delta } = wheelUnits({ deltaX: 0, deltaY: 100, deltaMode: 0 }, carry());
    expect(delta).toBe(-WHEEL_NOTCH);
  });

  it('scrolls up when the content scrolls down', () => {
    // Opposite conventions: a positive deltaY means the page went down, a
    // positive wheel value means the wheel rolled forward, which is up.
    expect(wheelUnits({ deltaX: 0, deltaY: -100, deltaMode: 0 }, carry()).delta).toBe(WHEEL_NOTCH);
  });

  it('agrees with the browser horizontally', () => {
    expect(wheelUnits({ deltaX: 100, deltaY: 0, deltaMode: 0 }, carry()).hdelta).toBe(WHEEL_NOTCH);
  });

  it('carries the remainder, so a slow scroll travels as far as a fast one', () => {
    // A precision touchpad reports a few pixels at a time. Rounding each event
    // on its own threw those away and a careful scroll went nowhere.
    const held = carry();
    let total = 0;
    for (let i = 0; i < 50; i += 1) {
      total += wheelUnits({ deltaX: 0, deltaY: 2, deltaMode: 0 }, held).delta;
    }
    // 100 pixels of travel is one notch, however finely it was reported.
    expect(total).toBe(-WHEEL_NOTCH);
  });

  it('does not accumulate drift across many whole notches', () => {
    const held = carry();
    let total = 0;
    for (let i = 0; i < 10; i += 1) {
      total += wheelUnits({ deltaX: 0, deltaY: 100, deltaMode: 0 }, held).delta;
    }
    expect(total).toBe(-10 * WHEEL_NOTCH);
  });
});

describe('pointerGain', () => {
  it('is finer than 1:1 when the finger is still', () => {
    // Below one on purpose. The server accumulates the fractions, so this is
    // what makes single-pixel placement possible from a phone.
    expect(pointerGain(0)).toBe(TRACKPAD_SLOW_GAIN);
    expect(pointerGain(0)).toBeLessThan(1);
  });

  it('reaches its top at a flick and goes no higher', () => {
    expect(pointerGain(TRACKPAD_FAST_SPEED)).toBeCloseTo(TRACKPAD_FAST_GAIN, 5);
    expect(pointerGain(TRACKPAD_FAST_SPEED * 10)).toBeCloseTo(TRACKPAD_FAST_GAIN, 5);
  });

  it('rises, and rises slowly at aiming speeds', () => {
    // Squared rather than linear: half speed should be nowhere near half way,
    // or ordinary aiming already carries a gain of two.
    const half = pointerGain(TRACKPAD_FAST_SPEED / 2);
    const midpoint = (TRACKPAD_SLOW_GAIN + TRACKPAD_FAST_GAIN) / 2;
    expect(half).toBeGreaterThan(TRACKPAD_SLOW_GAIN);
    expect(half).toBeLessThan(midpoint);
  });

  it('survives a garbage speed', () => {
    // Two events with the same timestamp divide by zero, and it happens.
    expect(pointerGain(Number.NaN)).toBe(TRACKPAD_SLOW_GAIN);
    expect(pointerGain(Number.POSITIVE_INFINITY)).toBe(TRACKPAD_SLOW_GAIN);
    expect(pointerGain(-5)).toBe(TRACKPAD_SLOW_GAIN);
  });
});

describe('desktopPerClientPixel', () => {
  it('is the ratio between the real desktop and the size it is drawn at', () => {
    expect(desktopPerClientPixel({ naturalWidth: 1600, drawnWidth: 400 })).toBe(4);
  });

  it('is 1 before there is a picture to measure', () => {
    expect(desktopPerClientPixel({ naturalWidth: 0, drawnWidth: 400 })).toBe(1);
    expect(desktopPerClientPixel({ naturalWidth: 1600, drawnWidth: 0 })).toBe(1);
  });
});

describe('modifierMask', () => {
  it('packs the four modifiers', () => {
    expect(modifierMask({ shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })).toBe(0);
    expect(modifierMask({ shiftKey: true, ctrlKey: false, altKey: false, metaKey: false })).toBe(
      MOD_SHIFT,
    );
    expect(modifierMask({ shiftKey: true, ctrlKey: true, altKey: true, metaKey: true })).toBe(
      MOD_SHIFT | MOD_CTRL | MOD_ALT | MOD_META,
    );
  });
});

/**
 * The shortcut buttons, checked against the thing that will actually carry
 * them out.
 *
 * This test crosses from the web client into the server's key planner on
 * purpose. The seam between them is exactly what is being tested: the panel
 * emits browser-shaped key events and `planKeyEvent` decides what Windows is
 * told, and a shortcut that plans wrong is a shortcut that types "d" into
 * whatever had focus instead of showing the desktop.
 *
 * Verified once against a live desktop beyond this: the Start button really
 * does open Start (the foreground window becomes `Windows.UI.Core.CoreWindow`)
 * and Escape really does close it again.
 */
describe('SHORTCUTS', () => {
  const planned = (shortcut: (typeof SHORTCUTS)[number]) =>
    shortcutEvents(shortcut).flatMap((event) => planKeyEvent(event));

  it('never leaves a modifier held on the far desktop', () => {
    // The failure this prevents is not subtle and not local: Win left down on
    // someone else's machine turns their next keystroke into a shortcut.
    for (const shortcut of SHORTCUTS) {
      const commands = planned(shortcut);
      expect(commands.at(-1)?.mods, `${shortcut.combo} leaves modifiers held`).toBe(0);
    }
  });

  it('presses keys rather than typing characters', () => {
    // Win+D must press D with Win held. Typed as a character it inserts "d".
    for (const shortcut of SHORTCUTS) {
      const commands = planned(shortcut);
      expect(
        commands.some((command) => command.do === 'text'),
        `${shortcut.combo} would be typed as text`,
      ).toBe(false);
    }
  });

  it('sends Start as a tap of the Windows key and nothing else', () => {
    // A modifier's name plans to a modifier *state*, so Win-held then
    // nothing-held is a press and a release — which is what opens Start.
    const start = SHORTCUTS.find((s) => s.combo === 'Win')!;
    expect(planned(start).map((c) => [c.do, c.mods])).toEqual([
      ['mods', MOD_META],
      ['mods', MOD_META],
      ['mods', 0],
    ]);
  });

  it('binds every other shortcut to a real virtual key', () => {
    for (const shortcut of SHORTCUTS.filter((s) => s.combo !== 'Win')) {
      const pressed = planned(shortcut).filter((command) => command.do === 'vk');
      expect(pressed.length, `${shortcut.combo} presses no key`).toBe(2);
      expect(pressed[0]!.mods, `${shortcut.combo} lost its modifiers`).toBe(shortcut.mods);
    }
  });

  it('carries Alt+Tab and Ctrl+Shift+Esc with the right modifiers', () => {
    const altTab = planned(SHORTCUTS.find((s) => s.combo === 'Alt + Tab')!);
    expect(altTab[0]).toEqual({ do: 'vk', vk: 0x09, state: 'down', mods: MOD_ALT });

    const taskManager = planned(SHORTCUTS.find((s) => s.combo === 'Ctrl + Shift + Esc')!);
    expect(taskManager[0]).toEqual({
      do: 'vk',
      vk: 0x1b,
      state: 'down',
      mods: MOD_CTRL | MOD_SHIFT,
    });
  });
});

describe('classifyGesture', () => {
  const gesture = (over: Partial<Parameters<typeof classifyGesture>[0]> = {}) => ({
    startedAt: 1000,
    x: 100,
    y: 100,
    travel: 0,
    fingers: 1,
    ...over,
  });

  it('calls a brief, still press a click', () => {
    expect(classifyGesture(gesture(), 1100)).toBe('click');
  });

  it('calls two fingers doing the same thing a right-click', () => {
    // The only route to a context menu from a phone: a finger has no second
    // button and the long press is already spoken for by dragging.
    expect(classifyGesture(gesture({ fingers: 2 }), 1100)).toBe('right-click');
  });

  it('is neither once the finger has travelled', () => {
    expect(classifyGesture(gesture({ travel: 40 }), 1100)).toBe('none');
  });

  it('is neither once the finger has lingered', () => {
    // A long press is a drag, and its button went down when the hold began.
    expect(classifyGesture(gesture(), 1800)).toBe('none');
  });
});

describe('pointerGain sensitivity', () => {
  it('leaves the curve alone at 1x', () => {
    expect(pointerGain(0, 1)).toBe(pointerGain(0));
    expect(pointerGain(2, 1)).toBe(pointerGain(2));
  });

  it('scales both ends, so aiming stays finer than travelling', () => {
    /*
     * The shape is the part that is right on every device — slow finer than
     * 1:1, fast much coarser — so sensitivity multiplies rather than replaces.
     * At 2x the ratio between the two ends is unchanged.
     */
    const ratio = pointerGain(2) / pointerGain(0);
    expect(pointerGain(2, 2) / pointerGain(0, 2)).toBeCloseTo(ratio, 10);
    expect(pointerGain(0, 2)).toBeCloseTo(pointerGain(0) * 2, 10);
  });

  it('keeps the slow end below 1:1 at the finest step', () => {
    // 0.5x of a 0.45 slow gain is 0.225 — meaningless without the server
    // accumulating fractions, which is why MoveRelative keeps them.
    expect(pointerGain(0, 0.5)).toBeLessThan(1);
  });

  it('ignores a sensitivity that is not a usable number', () => {
    expect(pointerGain(1, 0)).toBe(pointerGain(1));
    expect(pointerGain(1, Number.NaN)).toBe(pointerGain(1));
    expect(pointerGain(1, -3)).toBe(pointerGain(1));
  });
});
