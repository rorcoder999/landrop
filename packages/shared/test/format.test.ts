import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDuration,
  formatKind,
  formatRate,
  formatSelection,
  formatWhen,
  truncateMiddle,
} from '../src/format.js';

describe('formatBytes', () => {
  it('uses decimal units, as disks and file managers do', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1000)).toBe('1.0 KB');
    expect(formatBytes(1_500_000)).toBe('1.5 MB');
    expect(formatBytes(2_048_000_000)).toBe('2.0 GB');
  });

  it('keeps the width steady as a counter climbs', () => {
    // A transfer counter that reflows its row on every tick is unreadable.
    expect(formatBytes(9_900_000)).toBe('9.9 MB');
    expect(formatBytes(10_000_000)).toBe('10.0 MB');
    expect(formatBytes(100_000_000)).toBe('100 MB');
  });

  it('refuses to invent a number it does not have', () => {
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });
});

describe('formatRate', () => {
  it('reads as a rate, and says nothing when there is none', () => {
    expect(formatRate(1_500_000)).toBe('1.5 MB/s');
    expect(formatRate(0)).toBe('—');
    expect(formatRate(Number.NaN)).toBe('—');
  });
});

describe('formatDuration', () => {
  it('is mm:ss until it needs an hour', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(9)).toBe('00:09');
    expect(formatDuration(251)).toBe('04:11'); // §7's own example
    expect(formatDuration(3753)).toBe('1:02:33');
  });

  it('shows placeholders rather than a wrong estimate', () => {
    expect(formatDuration(null)).toBe('--:--');
    expect(formatDuration(undefined)).toBe('--:--');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('--:--');
  });
});

describe('formatWhen', () => {
  it('shows a clock for today and a date for older entries', () => {
    const now = new Date();
    expect(formatWhen(now.getTime())).toMatch(/\d/);

    const lastYear = new Date(now.getFullYear() - 1, 5, 12).getTime();
    expect(formatWhen(lastYear)).toContain(String(now.getFullYear() - 1));
  });

  it('does not pretend an absent timestamp is the epoch', () => {
    expect(formatWhen(0)).toBe('—');
  });
});

describe('formatKind', () => {
  it('names folders and uppercases extensions', () => {
    expect(formatKind({ isDir: true, ext: '', kind: 'dir' })).toBe('Folder');
    expect(formatKind({ isDir: false, ext: 'txt', kind: 'text' })).toBe('TXT');
    expect(formatKind({ isDir: false, ext: '', kind: 'other' })).toBe('File');
  });
});

describe('truncateMiddle', () => {
  it('keeps both ends of a path readable', () => {
    // A strip shows source -> destination; losing the filename defeats it.
    const long = 'Documents/Projects/2026/quarterly/report-final-v3.txt';
    const short = truncateMiddle(long, 30);
    expect(short.length).toBeLessThanOrEqual(30);
    expect(short.startsWith('Documents')).toBe(true);
    expect(short.endsWith('.txt')).toBe(true);
  });

  it('leaves short text alone', () => {
    expect(truncateMiddle('notes.txt', 40)).toBe('notes.txt');
  });
});

describe('formatSelection', () => {
  it('pluralises and only mentions bytes when there are some', () => {
    expect(formatSelection(1, 0)).toBe('1 item');
    expect(formatSelection(3, 0)).toBe('3 items');
    expect(formatSelection(3, 1_200_000_000)).toBe('3 items · 1.2 GB');
  });
});
