import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import { body, ndjson, startTestServer } from './helpers/server.js';

let server;
const search = (query) => server.app.inject({ method: 'GET', url: `/api/search?${query}` });

const resultsOf = (res) => ndjson(res).filter((e) => e.type === 'result');
const doneOf = (res) => ndjson(res).find((e) => e.type === 'done');

beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

describe('GET /api/search', () => {
  it('streams NDJSON and finishes with a summary', async () => {
    const res = await search('root=docs&q=leaf');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch('application/x-ndjson');
    expect(res.headers['content-encoding']).toBeUndefined();

    const results = resultsOf(res);
    expect(results).toHaveLength(1);
    expect(results[0].entry).toMatchObject({ name: 'leaf.txt', path: 'Sub/nested/leaf.txt' });

    expect(doneOf(res)).toMatchObject({ matched: 1, truncated: false });
    expect(doneOf(res).scanned).toBeGreaterThan(1);
  });

  it('matches case-insensitively on a substring', async () => {
    const names = resultsOf(await search('root=docs&q=NOTE')).map((r) => r.entry.name);
    expect(names).toEqual(['notes.txt']);
  });

  it('supports glob wildcards', async () => {
    const names = resultsOf(await search('root=docs&q=*.txt')).map((r) => r.entry.name).sort();
    expect(names).toEqual(['alpha.txt', 'deep.txt', 'leaf.txt', 'notes.txt']);
  });

  it('recurses from a subfolder only', async () => {
    const names = resultsOf(await search('root=docs&path=Sub&q=*.txt')).map((r) => r.entry.name);
    expect(names.sort()).toEqual(['deep.txt', 'leaf.txt']);
  });

  it('filters by type', async () => {
    const dirs = resultsOf(await search('root=docs&q=*&type=dir')).map((r) => r.entry.name);
    expect(dirs.sort()).toEqual(['Pictures', 'Sub', 'nested']);

    const text = resultsOf(await search('root=docs&q=*&type=text')).map((r) => r.entry.name);
    expect(text).toContain('notes.txt');
    expect(text).toContain('zebra.md');
    expect(text).not.toContain('big.bin');
  });

  it('filters by size', async () => {
    const big = resultsOf(await search('root=docs&q=*&minSize=1000')).map((r) => r.entry.name);
    expect(big).toEqual(['big.bin']);

    const small = resultsOf(await search('root=docs&q=*&type=file&maxSize=6')).map(
      (r) => r.entry.name,
    );
    expect(small).toContain('alpha.txt');
    expect(small).not.toContain('big.bin');
  });

  it('filters by modification time', async () => {
    const future = Date.now() + 60_000;
    expect(resultsOf(await search(`root=docs&q=*&modifiedAfter=${future}`))).toHaveLength(0);

    const past = Date.now() - 60_000;
    expect(resultsOf(await search(`root=docs&q=*&modifiedAfter=${past}`)).length).toBeGreaterThan(
      0,
    );
  });

  it('stops at the limit and says it was truncated', async () => {
    const res = await search('root=docs&q=*&limit=2');
    expect(resultsOf(res)).toHaveLength(2);
    expect(doneOf(res)).toMatchObject({ matched: 2, truncated: true });
  });

  it('skips hidden files unless asked', async () => {
    const hidden = resultsOf(await search('root=docs&q=hidden')).map((r) => r.entry.name);
    expect(hidden).toEqual([]);

    const shown = resultsOf(await search('root=docs&q=hidden&showHidden=1')).map(
      (r) => r.entry.name,
    );
    expect(shown).toEqual(['.hidden.txt']);
  });

  it('rejects a missing query with a normal error envelope', async () => {
    const res = await search('root=docs');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });

  it('rejects minSize above maxSize', async () => {
    const res = await search('root=docs&q=x&minSize=100&maxSize=10');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });

  it('blocks traversal before streaming anything', async () => {
    const res = await search('root=docs&q=x&path=../../etc');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('caps the limit', async () => {
    const res = await search('root=docs&q=x&limit=999999');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.BAD_REQUEST);
  });
});
