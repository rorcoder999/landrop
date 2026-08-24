/**
 * Formatting for the data face.
 *
 * §8 puts every size, timestamp, checksum and byte counter in IBM Plex Mono
 * with tabular figures. These helpers keep the *widths* stable too — a counter
 * that jumps between "9.9 MB" and "10.0 MB" should not reflow the row.
 *
 * Lives in `shared` because the web client, the Expo app and the public share
 * page must all render a size the same way. Deliberately free of any DOM or
 * React Native import so it runs anywhere, including under vitest.
 */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** 1.2 GB. Decimal units, because that is what file managers and disks say. */
export function formatBytes(bytes: number, precision?: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';

  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = precision ?? (unit === 0 ? 0 : value < 10 ? 1 : value < 100 ? 1 : 0);
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

/** 12.4 MB/s */
export function formatRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  return `${formatBytes(bytesPerSec)}/s`;
}

/** 04:11, or 1:02:33 when it runs long. Fixed width within each shape. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: 'short' });
const fullFormat = new Intl.DateTimeFormat(undefined, {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

/** Today shows a clock; this year shows a date; older shows the year too. */
export function formatWhen(epochMs: number): string {
  if (!epochMs) return '—';
  const date = new Date(epochMs);
  const now = new Date();
  const sameDay =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();
  if (sameDay) return timeFormat.format(date);
  if (date.getFullYear() === now.getFullYear()) return dayFormat.format(date);
  return fullFormat.format(date);
}

export function formatFullWhen(epochMs: number): string {
  if (!epochMs) return '—';
  return new Date(epochMs).toLocaleString();
}

/** Type column: the extension, uppercased, or "Folder". */
export function formatKind(entry: { isDir: boolean; ext: string; kind: string }): string {
  if (entry.isDir) return 'Folder';
  if (entry.ext) return entry.ext.toUpperCase();
  return entry.kind === 'other' ? 'File' : entry.kind;
}

/** Middle-truncate a long path so both ends stay readable in a strip. */
export function truncateMiddle(text: string, max = 48): string {
  if (text.length <= max) return text;
  const keep = Math.floor((max - 1) / 2);
  return `${text.slice(0, keep)}…${text.slice(-keep)}`;
}

/** "3 items · 1.2 GB" */
export function formatSelection(count: number, bytes: number): string {
  const items = `${count} item${count === 1 ? '' : 's'}`;
  return bytes > 0 ? `${items} · ${formatBytes(bytes)}` : items;
}
