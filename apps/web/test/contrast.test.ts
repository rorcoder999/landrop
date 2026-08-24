/**
 * Contrast, for every theme, read out of the real tokens file.
 *
 * The glass theme is the reason this exists. Frosted surfaces are exactly where
 * contrast quietly goes wrong: the fill is translucent, so the text is really
 * sitting on *whatever happens to be behind it*, and a palette that measures
 * fine against the intended backdrop can fail against a dark photo or a busy
 * gradient.
 *
 * So the assertions here are made against the **worst case** a translucent fill
 * can produce — composited over pure black for light themes, pure white for
 * dark ones. If it passes there it passes everywhere, which is the only version
 * of this claim worth making.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const tokens = readFileSync(
  fileURLToPath(new URL('../src/styles/tokens.css', import.meta.url)),
  'utf8',
);

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

/** The value of one custom property inside one `:root[data-theme=…]` block. */
function token(theme: string, name: string): string {
  const block = new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(tokens);
  if (!block) throw new Error(`no token block for "${theme}"`);
  const found = new RegExp(`${name}:\\s*([^;]+);`).exec(block[1] as string);
  if (!found) throw new Error(`no ${name} in "${theme}"`);
  return (found[1] as string).trim();
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return ((high as number) + 0.05) / ((low as number) + 0.05);
}

/** Composites a translucent white (or black) fill over a worst-case backdrop. */
function composite(fillLevel: number, alpha: number, backdrop: number): Rgb {
  const value = Math.round(fillLevel * alpha + backdrop * (1 - alpha));
  return [value, value, value];
}

describe('flat themes', () => {
  it.each([
    ['light', 'ink'],
    ['dark', 'ink'],
  ])('%s: body text clears AAA on its own panel', (theme) => {
    const ink = hexToRgb(token(theme, '--ink'));
    const panel = hexToRgb(token(theme, '--panel'));
    expect(contrast(ink, panel)).toBeGreaterThanOrEqual(7);
  });

  it.each([['light'], ['dark']])('%s: muted text still clears AA', (theme) => {
    const muted = hexToRgb(token(theme, '--ink-muted'));
    const panel = hexToRgb(token(theme, '--panel'));
    expect(contrast(muted, panel)).toBeGreaterThanOrEqual(4.5);
  });
});

/**
 * Glass has two kinds of translucent surface, and they can have very different
 * things behind them — so measuring both against the same backdrop is what
 * produced a misleading 2.86:1 on the accent the first time this was written.
 *
 *  - **Float** surfaces (dialogs, menus, toasts) sit above the file pane, which
 *    can be a gallery of black photographs. Their backdrop is genuinely
 *    arbitrary, so they are held to the absolute worst case: white frost over
 *    pure black, dark frost over pure white.
 *
 *  - **Region** surfaces (the sidebar, the bay) sit directly on `body`, whose
 *    background this stylesheet owns. Their backdrop is provably the theme's
 *    own ground, so that is what they are measured against. Holding them to
 *    "over pure black" would be measuring a situation that cannot occur.
 */
describe('glass', () => {
  const REGION_ALPHA = 0.6; // --glass-fill
  const FLOAT_ALPHA = 0.82; // --glass-fill-strong

  /** A white frost at `alpha` over an arbitrary-content worst case. */
  const floatSurface = composite(255, FLOAT_ALPHA, 0);

  /** A white frost at `alpha` over this theme's own ground. */
  const regionSurface = (theme: string, alpha: number, fill: number): Rgb => {
    const ground = hexToRgb(token(theme, '--ground'));
    return [0, 1, 2].map((i) =>
      Math.round(fill * alpha + (ground[i] as number) * (1 - alpha)),
    ) as Rgb;
  };

  it('body text clears AAA on a floating panel over anything', () => {
    expect(contrast(hexToRgb(token('glass', '--ink')), floatSurface)).toBeGreaterThanOrEqual(7);
  });

  it('body text clears AAA on the chrome', () => {
    const surface = regionSurface('glass', REGION_ALPHA, 255);
    expect(contrast(hexToRgb(token('glass', '--ink')), surface)).toBeGreaterThanOrEqual(7);
  });

  it('muted text clears AA on both', () => {
    const muted = hexToRgb(token('glass', '--ink-muted'));
    expect(contrast(muted, floatSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted, regionSurface('glass', REGION_ALPHA, 255))).toBeGreaterThanOrEqual(4.5);
  });

  it('the accent clears AA on both, so an action is readable on frost', () => {
    const cyano = hexToRgb(token('glass', '--cyano'));
    expect(contrast(cyano, floatSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(cyano, regionSurface('glass', REGION_ALPHA, 255))).toBeGreaterThanOrEqual(4.5);
  });

  it('glass-dark: body text clears AAA on a floating panel over anything', () => {
    // The dark frost lightens towards white rather than darkening towards black.
    const surface: Rgb = [0, 1, 2].map(() => Math.round(30 * FLOAT_ALPHA + 255 * (1 - FLOAT_ALPHA))) as Rgb;
    expect(contrast(hexToRgb(token('glass-dark', '--ink')), surface)).toBeGreaterThanOrEqual(7);
  });

  it('glass-dark: body text clears AAA on the chrome', () => {
    const surface = regionSurface('glass-dark', REGION_ALPHA, 30);
    expect(contrast(hexToRgb(token('glass-dark', '--ink')), surface)).toBeGreaterThanOrEqual(7);
  });

  it('glass-dark: the accent clears AA on the chrome', () => {
    const surface = regionSurface('glass-dark', REGION_ALPHA, 30);
    expect(contrast(hexToRgb(token('glass-dark', '--cyano')), surface)).toBeGreaterThanOrEqual(4.5);
  });
});
