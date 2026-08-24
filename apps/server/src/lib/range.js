/**
 * HTTP Range parsing (RFC 7233 §3.1). Video and audio seeking depends entirely
 * on this being right, so it follows the RFC's distinctions precisely:
 *
 *   - a syntactically invalid or non-`bytes` header is *ignored* (serve 200),
 *   - a syntactically valid but out-of-bounds range is *unsatisfiable* (416),
 *
 * which are different outcomes and are frequently conflated.
 */

/**
 * @typedef {{ kind: 'none' }
 *         | { kind: 'ignore' }
 *         | { kind: 'unsatisfiable' }
 *         | { kind: 'range', start: number, end: number, length: number }} RangeResult
 */

/**
 * @param {string | undefined | null} header
 * @param {number} size total size of the representation, in bytes
 * @returns {RangeResult}
 */
export function parseRangeHeader(header, size) {
  if (header === undefined || header === null || header === '') return { kind: 'none' };
  if (typeof header !== 'string') return { kind: 'ignore' };

  const match = /^\s*bytes\s*=\s*(.+)$/i.exec(header);
  if (!match) return { kind: 'ignore' }; // unknown unit — RFC says ignore

  // Multiple ranges are legal, but a multipart/byteranges response buys nothing
  // for media playback, which is the reason this endpoint supports Range at
  // all. Serve the first range; that is what browsers and players expect.
  const first = match[1].split(',')[0].trim();

  const spec = /^(\d*)-(\d*)$/.exec(first);
  if (!spec) return { kind: 'ignore' };

  const [, rawStart, rawEnd] = spec;
  if (rawStart === '' && rawEnd === '') return { kind: 'ignore' };

  let start;
  let end;

  if (rawStart === '') {
    // Suffix form: `bytes=-500` means the final 500 bytes.
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix)) return { kind: 'ignore' };
    if (suffix === 0) return { kind: 'unsatisfiable' };
    if (size === 0) return { kind: 'unsatisfiable' };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    if (!Number.isSafeInteger(start)) return { kind: 'ignore' };
    if (rawEnd === '') {
      end = size - 1;
    } else {
      end = Number(rawEnd);
      if (!Number.isSafeInteger(end)) return { kind: 'ignore' };
      if (end < start) return { kind: 'ignore' }; // invalid spec, not out of range
      end = Math.min(end, size - 1); // clamping an over-long end is required
    }
    if (size === 0 || start > size - 1) return { kind: 'unsatisfiable' };
  }

  return { kind: 'range', start, end, length: end - start + 1 };
}

/** The `Content-Range` value for a 206. */
export const contentRange = (start, end, size) => `bytes ${start}-${end}/${size}`;

/** The `Content-Range` value for a 416, which must state the real length. */
export const unsatisfiedRange = (size) => `bytes */${size}`;

/**
 * A weak-ish validator derived from size and mtime. Strong enough for
 * If-Range and If-None-Match against a local filesystem, and cheap: no hashing.
 */
export const etagFor = (size, mtimeMs) =>
  `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;

/**
 * RFC 7233 §3.2: if the representation changed since the client last saw it,
 * the Range must be ignored and the whole file sent instead — otherwise the
 * client silently stitches together bytes from two different versions.
 *
 * @param {string | undefined} ifRange value of the If-Range header
 * @param {string} etag current entity tag
 * @param {number} mtimeMs
 */
export function ifRangeMatches(ifRange, etag, mtimeMs) {
  if (!ifRange) return true;
  if (ifRange.startsWith('"') || ifRange.startsWith('W/')) return ifRange === etag;
  const asDate = Date.parse(ifRange);
  if (Number.isNaN(asDate)) return false;
  // HTTP dates have one-second resolution, so compare at that granularity.
  return Math.floor(mtimeMs / 1000) * 1000 <= asDate;
}
