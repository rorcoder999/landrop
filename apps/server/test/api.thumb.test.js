import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { ErrorCode } from '@landrop/shared';
import { snapWidth } from '../src/lib/thumbs.js';
import { body, startTestServer } from './helpers/server.js';

let server;
const get = (url) => server.app.inject({ method: 'GET', url });

beforeAll(async () => {
  server = await startTestServer({ thumbnails: true });
  await sharp({
    create: { width: 800, height: 400, channels: 3, background: { r: 30, g: 78, b: 140 } },
  })
    .png()
    .toFile(path.join(server.docs, 'Pictures', 'photo.png'));
});
afterAll(() => server.close());

describe('snapWidth', () => {
  it('snaps to the nearest configured width', () => {
    // An open `w=` would let one caller fill the cache with near-identical renders.
    expect(snapWidth(130)).toBe(128);
    expect(snapWidth(256)).toBe(256);
    expect(snapWidth(1)).toBe(96);
    expect(snapWidth(99999)).toBe(1024);
    expect(snapWidth('nonsense')).toBe(256);
  });
});

describe('GET /api/thumb', () => {
  it('renders a WebP thumbnail bounded by the requested width', async () => {
    const res = await get('/api/thumb?root=docs&path=Pictures/photo.png&w=128');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['x-landrop-thumb']).toBe('miss');

    const meta = await sharp(res.rawPayload).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(128);
    // 800x400 fitted inside a 128 box keeps its aspect ratio.
    expect(meta.height).toBe(64);
  });

  it('serves the second request from cache', async () => {
    const res = await get('/api/thumb?root=docs&path=Pictures/photo.png&w=128');
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-landrop-thumb']).toBe('hit');
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('snaps an odd width onto the ladder', async () => {
    const res = await get('/api/thumb?root=docs&path=Pictures/photo.png&w=130');
    expect(res.statusCode).toBe(200);
    expect((await sharp(res.rawPayload).metadata()).width).toBe(128);
  });

  it('re-renders after the file changes', async () => {
    // The cache key carries mtime and size, so new bytes cannot serve an old
    // picture even at the same URL.
    await sharp({
      create: { width: 600, height: 600, channels: 3, background: { r: 184, g: 74, b: 22 } },
    })
      .png()
      .toFile(path.join(server.docs, 'Pictures', 'photo.png'));

    const res = await get('/api/thumb?root=docs&path=Pictures/photo.png&w=128');
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-landrop-thumb']).toBe('miss');
    expect((await sharp(res.rawPayload).metadata()).height).toBe(128);
  });

  it('reports no thumbnail for a text file', async () => {
    const res = await get('/api/thumb?root=docs&path=notes.txt');
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.THUMB_UNAVAILABLE);
  });

  it('reports no thumbnail for a folder', async () => {
    const res = await get('/api/thumb?root=docs&path=Sub');
    expect(res.statusCode).toBe(404);
    expect(body(res).error.code).toBe(ErrorCode.THUMB_UNAVAILABLE);
  });

  it('blocks traversal', async () => {
    const res = await get('/api/thumb?root=docs&path=../../etc/passwd');
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe(ErrorCode.INVALID_PATH);
  });

  it('marks images as thumbnailable in a listing', async () => {
    const { data } = body(await get('/api/list?root=docs&path=Pictures'));
    expect(data.entries.find((e) => e.name === 'photo.png').hasThumb).toBe(true);

    const docsList = body(await get('/api/list?root=docs')).data;
    expect(docsList.entries.find((e) => e.name === 'notes.txt').hasThumb).toBe(false);
  });
});

describe('video thumbnails without ffmpeg', () => {
  it('degrades gracefully rather than failing', async () => {
    // §1: use ffmpeg if the binary is present, else skip. This machine has no
    // ffmpeg, so this asserts the skip path; the render path is unexercised here.
    const available = server.thumbs.hasVideoSupport;
    const res = await get('/api/thumb?root=media&path=clip.mp4');

    if (available) {
      expect(res.statusCode).toBe(200);
    } else {
      expect(res.statusCode).toBe(404);
      expect(body(res).error.code).toBe(ErrorCode.THUMB_UNAVAILABLE);
      const { data } = body(await get('/api/list?root=media'));
      expect(data.entries[0].hasThumb).toBe(false);
    }
  });
});

describe('with thumbnails disabled', () => {
  it('produces no thumbnails at all', async () => {
    const off = await startTestServer({ thumbnails: false });
    try {
      const res = await off.app.inject({ url: '/api/thumb?root=docs&path=notes.txt' });
      expect(res.statusCode).toBe(404);
      expect(off.thumbs.enabled).toBe(false);
      expect(off.thumbs.canThumb('image')).toBe(false);
    } finally {
      await off.close();
    }
  });
});
