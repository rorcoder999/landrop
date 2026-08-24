import { describe, expect, it } from 'vitest';
import {
  contentRange,
  etagFor,
  ifRangeMatches,
  parseRangeHeader,
  unsatisfiedRange,
} from '../src/lib/range.js';

const SIZE = 1000;

describe('parseRangeHeader', () => {
  it('reports no range when the header is absent', () => {
    expect(parseRangeHeader(undefined, SIZE).kind).toBe('none');
    expect(parseRangeHeader('', SIZE).kind).toBe('none');
  });

  it('parses a closed range', () => {
    expect(parseRangeHeader('bytes=0-499', SIZE)).toEqual({
      kind: 'range',
      start: 0,
      end: 499,
      length: 500,
    });
  });

  it('parses an open-ended range', () => {
    expect(parseRangeHeader('bytes=500-', SIZE)).toEqual({
      kind: 'range',
      start: 500,
      end: 999,
      length: 500,
    });
  });

  it('parses a suffix range', () => {
    expect(parseRangeHeader('bytes=-200', SIZE)).toEqual({
      kind: 'range',
      start: 800,
      end: 999,
      length: 200,
    });
  });

  it('clamps a suffix longer than the file to the whole file', () => {
    expect(parseRangeHeader('bytes=-5000', SIZE)).toEqual({
      kind: 'range',
      start: 0,
      end: 999,
      length: 1000,
    });
  });

  it('clamps an end past the last byte', () => {
    expect(parseRangeHeader('bytes=900-99999', SIZE)).toEqual({
      kind: 'range',
      start: 900,
      end: 999,
      length: 100,
    });
  });

  it('serves only the first of multiple ranges', () => {
    expect(parseRangeHeader('bytes=0-99,200-299', SIZE)).toMatchObject({
      kind: 'range',
      start: 0,
      end: 99,
    });
  });

  it('tolerates whitespace and casing', () => {
    expect(parseRangeHeader('  BYTES = 10-20 ', SIZE)).toMatchObject({ start: 10, end: 20 });
  });

  it('reports a start past the end as unsatisfiable', () => {
    expect(parseRangeHeader('bytes=1000-', SIZE).kind).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=5000-6000', SIZE).kind).toBe('unsatisfiable');
  });

  it('reports a zero-length suffix as unsatisfiable', () => {
    expect(parseRangeHeader('bytes=-0', SIZE).kind).toBe('unsatisfiable');
  });

  it('treats any range on an empty file as unsatisfiable', () => {
    expect(parseRangeHeader('bytes=0-', 0).kind).toBe('unsatisfiable');
    expect(parseRangeHeader('bytes=-1', 0).kind).toBe('unsatisfiable');
  });

  it('ignores a malformed or non-bytes range rather than rejecting it', () => {
    // RFC 7233: an unsatisfiable range is a 416, but an unparseable one is
    // simply not a range request at all — the server sends the whole file.
    for (const header of ['items=0-10', 'bytes=abc-def', 'bytes=', 'bytes=-', 'bytes=10-5']) {
      expect(parseRangeHeader(header, SIZE).kind, header).toBe('ignore');
    }
  });
});

describe('etag and If-Range', () => {
  it('changes when either size or mtime changes', () => {
    const base = etagFor(100, 1_700_000_000_000);
    expect(etagFor(101, 1_700_000_000_000)).not.toBe(base);
    expect(etagFor(100, 1_700_000_001_000)).not.toBe(base);
    expect(etagFor(100, 1_700_000_000_000)).toBe(base);
  });

  it('honours a matching etag and rejects a stale one', () => {
    const etag = etagFor(100, 1_700_000_000_000);
    expect(ifRangeMatches(undefined, etag, 1_700_000_000_000)).toBe(true);
    expect(ifRangeMatches(etag, etag, 1_700_000_000_000)).toBe(true);
    expect(ifRangeMatches('"deadbeef-1"', etag, 1_700_000_000_000)).toBe(false);
  });

  it('honours a date form', () => {
    const mtime = Date.parse('2026-01-01T00:00:00Z');
    expect(ifRangeMatches(new Date(mtime).toUTCString(), '"x"', mtime)).toBe(true);
    // File is newer than the client's copy: the range must be ignored.
    expect(ifRangeMatches(new Date(mtime - 60_000).toUTCString(), '"x"', mtime)).toBe(false);
    expect(ifRangeMatches('not a date', '"x"', mtime)).toBe(false);
  });
});

describe('header formatting', () => {
  it('formats Content-Range', () => {
    expect(contentRange(0, 499, 1000)).toBe('bytes 0-499/1000');
    expect(unsatisfiedRange(1000)).toBe('bytes */1000');
  });
});
