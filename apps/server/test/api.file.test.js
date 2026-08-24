import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { BIG_BIN_SIZE, body, patternBytes, startTestServer } from './helpers/server.js';

let server;
const EXPECTED = patternBytes(BIG_BIN_SIZE);

const fetchFile = (url, headers = {}, method = 'GET') =>
  server.app.inject({ method, url, headers });

beforeAll(async () => {
  server = await startTestServer();
  await fsp.writeFile(path.join(server.docs, 'empty.txt'), '');
  await fsp.writeFile(path.join(server.docs, 'résumé 文件.txt'), 'unicode');
});
afterAll(() => server.close());

describe('GET /api/file — whole file', () => {
  it('streams the file with the right headers', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(BIG_BIN_SIZE));
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers.etag).toBeTruthy();
    expect(res.rawPayload.equals(EXPECTED)).toBe(true);
  });

  it('serves a known text type inline by default', async () => {
    const res = await fetchFile('/api/file?root=docs&path=notes.txt');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/plain');
    expect(res.headers['content-disposition']).toMatch(/^inline;/);
    expect(res.body).toBe('hello landrop');
  });

  it('offers a download when asked', async () => {
    const res = await fetchFile('/api/file?root=docs&path=notes.txt&download=1');
    expect(res.headers['content-disposition']).toMatch(/^attachment;/);
  });

  it('encodes a unicode filename in Content-Disposition', async () => {
    const res = await fetchFile(
      `/api/file?root=docs&path=${encodeURIComponent('résumé 文件.txt')}`,
    );
    expect(res.statusCode).toBe(200);
    const disposition = res.headers['content-disposition'];
    // RFC 6266: an ASCII fallback plus the real name in filename*.
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).toContain(encodeURIComponent('résumé 文件.txt'));
  });

  it('serves an empty file as a zero-length 200', async () => {
    const res = await fetchFile('/api/file?root=docs&path=empty.txt');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe('0');
    expect(res.rawPayload.length).toBe(0);
  });

  it('reads from a read-only root', async () => {
    // Read-only governs writes, not reads.
    const res = await fetchFile('/api/file?root=media&path=clip.mp4');
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /api/file — Range', () => {
  it('serves a closed range as 206', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', { range: 'bytes=0-99' });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 0-99/${BIG_BIN_SIZE}`);
    expect(res.headers['content-length']).toBe('100');
    expect(res.rawPayload.equals(EXPECTED.subarray(0, 100))).toBe(true);
  });

  it('serves an open-ended range', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', { range: 'bytes=2000-' });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 2000-2047/${BIG_BIN_SIZE}`);
    expect(res.rawPayload.equals(EXPECTED.subarray(2000))).toBe(true);
  });

  it('serves a suffix range', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', { range: 'bytes=-100' });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 1948-2047/${BIG_BIN_SIZE}`);
    expect(res.rawPayload.equals(EXPECTED.subarray(1948))).toBe(true);
  });

  it('answers an unsatisfiable range with 416 and the real length', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', { range: 'bytes=99999-' });
    expect(res.statusCode).toBe(416);
    expect(res.headers['content-range']).toBe(`bytes */${BIG_BIN_SIZE}`);
    expect(body(res).error.code).toBe(ErrorCode.RANGE_NOT_SATISFIABLE);
  });

  it('ignores a malformed range and sends the whole file', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', { range: 'bytes=abc' });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.length).toBe(BIG_BIN_SIZE);
  });

  it('never compresses a partial response', async () => {
    const res = await fetchFile('/api/file?root=docs&path=notes.txt', {
      range: 'bytes=0-4',
      'accept-encoding': 'gzip',
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body).toBe('hello');
  });
});

describe('GET /api/file — conditional requests', () => {
  it('answers 304 for a matching If-None-Match', async () => {
    const first = await fetchFile('/api/file?root=docs&path=notes.txt');
    const res = await fetchFile('/api/file?root=docs&path=notes.txt', {
      'if-none-match': first.headers.etag,
    });
    expect(res.statusCode).toBe(304);
    expect(res.rawPayload.length).toBe(0);
  });

  it('ignores a Range when If-Range no longer matches', async () => {
    // The client is holding a stale copy; stitching new bytes into it would
    // silently produce a corrupt file, so the whole thing must be re-sent.
    const res = await fetchFile('/api/file?root=docs&path=big.bin', {
      range: 'bytes=0-99',
      'if-range': '"stale-etag"',
    });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.length).toBe(BIG_BIN_SIZE);
  });

  it('honours a Range when If-Range still matches', async () => {
    const first = await fetchFile('/api/file?root=docs&path=big.bin');
    const res = await fetchFile('/api/file?root=docs&path=big.bin', {
      range: 'bytes=0-99',
      'if-range': first.headers.etag,
    });
    expect(res.statusCode).toBe(206);
  });
});

describe('HEAD /api/file', () => {
  it('reports the length a GET would send, with no body', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', {}, 'HEAD');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(BIG_BIN_SIZE));
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.rawPayload.length).toBe(0);
  });

  it('reports a partial length for a Range', async () => {
    const res = await fetchFile('/api/file?root=docs&path=big.bin', { range: 'bytes=0-9' }, 'HEAD');
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-length']).toBe('10');
    expect(res.rawPayload.length).toBe(0);
  });
});

describe('GET /api/file — refusals', () => {
  it('refuses a directory', async () => {
    const res = await fetchFile('/api/file?root=docs&path=Sub');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.IS_DIRECTORY);
  });

  it('reports a missing file', async () => {
    const res = await fetchFile('/api/file?root=docs&path=nope.bin');
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('blocks traversal', async () => {
    const res = await fetchFile('/api/file?root=docs&path=../../etc/passwd');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });
});
