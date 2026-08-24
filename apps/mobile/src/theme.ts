/**
 * LANDROP mobile design system — "depth".
 *
 * The web client keeps §8's flat drafting look, which suits a mouse and a large
 * window. A phone is held, moved and looked at in the dark, so this one is
 * built on layered translucency instead: a coloured ground, blurred glass
 * surfaces that let it through, and a single accent gradient that carries every
 * primary action.
 *
 * Two rules survive from §8 unchanged, because they are about reading and not
 * about fashion:
 *   - every number sits in tabular figures, so digits do not dance while a
 *     transfer counts up;
 *   - the signal colour means one thing only, and that thing is trouble.
 *
 * React Native has no CSS variables, so both themes are plain objects and
 * `useTheme()` picks one from the system appearance.
 */

import { Platform, useColorScheme } from 'react-native';

export interface Theme {
  /** True when the dark palette is in play — glass tints key off this. */
  dark: boolean;

  /** The page behind everything. `groundTint` is the coloured bloom over it. */
  ground: string;
  groundTint: [string, string, string];

  /** Glass fills, lightest to heaviest. These are translucent by design. */
  glass: string;
  glassStrong: string;
  glassRaised: string;

  /** Hairlines. `edge` is the lit top edge that sells a pane as glass. */
  border: string;
  edge: string;

  ink: string;
  inkMuted: string;
  inkFaint: string;

  /** The accent gradient. Every primary action wears it. */
  accent: string;
  accentAlt: string;
  accentGradient: [string, string];
  accentWash: string;
  accentInk: string;

  /** Movement — live transfers, progress, "this is happening now". */
  flow: string;
  flowWash: string;

  /** Trouble, and nothing else. */
  signal: string;
  signalWash: string;

  scrim: string;

  /** BlurView props, so screens never hand-tune blur per theme. */
  blurTint: 'light' | 'dark';
  blurIntensity: number;
}

export const dark: Theme = {
  dark: true,

  ground: '#070A11',
  groundTint: ['#101A33', '#0A0E1A', '#070A11'],

  glass: 'rgba(255,255,255,0.055)',
  glassStrong: 'rgba(255,255,255,0.085)',
  glassRaised: 'rgba(255,255,255,0.12)',

  border: 'rgba(255,255,255,0.10)',
  edge: 'rgba(255,255,255,0.18)',

  ink: '#EEF1F8',
  inkMuted: '#98A2B8',
  inkFaint: 'rgba(238,241,248,0.34)',

  accent: '#5B7CFF',
  accentAlt: '#A855F7',
  accentGradient: ['#5B7CFF', '#A855F7'],
  accentWash: 'rgba(91,124,255,0.18)',
  accentInk: '#FFFFFF',

  flow: '#22D3EE',
  flowWash: 'rgba(34,211,238,0.16)',

  signal: '#FF7A5C',
  signalWash: 'rgba(255,122,92,0.16)',

  scrim: 'rgba(3,5,10,0.62)',

  blurTint: 'dark',
  blurIntensity: 40,
};

export const light: Theme = {
  dark: false,

  ground: '#EEF1F8',
  groundTint: ['#DCE4FA', '#EDF0F8', '#F6F7FB'],

  glass: 'rgba(255,255,255,0.62)',
  glassStrong: 'rgba(255,255,255,0.78)',
  glassRaised: 'rgba(255,255,255,0.92)',

  border: 'rgba(16,24,44,0.09)',
  edge: 'rgba(255,255,255,0.90)',

  ink: '#0F172A',
  inkMuted: '#5A6480',
  inkFaint: 'rgba(15,23,42,0.34)',

  accent: '#3B5BDB',
  accentAlt: '#8B3FD9',
  accentGradient: ['#3B5BDB', '#8B3FD9'],
  accentWash: 'rgba(59,91,219,0.12)',
  accentInk: '#FFFFFF',

  flow: '#0891B2',
  flowWash: 'rgba(8,145,178,0.12)',

  signal: '#DC5A38',
  signalWash: 'rgba(220,90,56,0.12)',

  scrim: 'rgba(15,23,42,0.34)',

  blurTint: 'light',
  blurIntensity: 60,
};

/**
 * A phone follows the system appearance — unlike the web client, where §8's
 * "light is the default" governs a window the user chose to open.
 */
export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}

/** 4pt grid. Glass needs more air than a flat surface to read as a layer. */
export const space = {
  s1: 4,
  s2: 8,
  s3: 12,
  s4: 16,
  s5: 20,
  s6: 24,
  s7: 32,
  s8: 40,
} as const;

/** Generous and consistent — the single strongest "this is current" signal. */
export const radius = {
  xs: 10,
  sm: 14,
  md: 20,
  lg: 26,
  xl: 34,
  full: 999,
} as const;

export const text = {
  micro: 11,
  caption: 12,
  label: 14,
  body: 16,
  heading: 19,
  title: 24,
  display: 32,
} as const;

/**
 * Android caps font weight rendering below 500 on some OEM builds, so the
 * scale skips the in-between values that would collapse into each other.
 */
export const weight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

/** 48 clears the 44pt minimum with room for the larger type. */
export const touch = 48;
export const rowHeight = 68;

/**
 * Depth presets. Android reads only `elevation`, iOS reads only the shadow
 * fields, so every preset carries both and each platform picks what it uses.
 */
export function elevation(level: 0 | 1 | 2 | 3, colour = '#000') {
  if (level === 0) return {};
  const config = {
    1: { radius: 12, opacity: 0.14, offset: 3, native: 3 },
    2: { radius: 24, opacity: 0.2, offset: 8, native: 8 },
    3: { radius: 40, opacity: 0.3, offset: 16, native: 16 },
  }[level];

  return Platform.select({
    android: { elevation: config.native, shadowColor: colour },
    default: {
      shadowColor: colour,
      shadowOpacity: config.opacity,
      shadowRadius: config.radius,
      shadowOffset: { width: 0, height: config.offset },
    },
  });
}

/** Every size, timestamp and byte counter uses this. */
export const monoStyle = {
  fontVariant: ['tabular-nums' as const],
  fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
};

/** Durations, in ms. Short enough to feel immediate, long enough to be seen. */
export const motion = { fast: 140, base: 220, slow: 340 } as const;
