/**
 * The picture's arithmetic.
 *
 * Two of these have already been wrong in ways nothing caught. The capture
 * width was derived from the picture it produced, which is a fixed point the
 * picture cannot grow out of — a landscape phone sat at 372px of an 844px
 * stage. And the cursor was placed with layout offsets, which do not know a
 * CSS transform happened, so it drifted from the desktop as you zoomed.
 */

import { describe, expect, it } from 'vitest';
import {
  captureWidth,
  clampView,
  cursorOffset,
  MAX_CAPTURE_WIDTH,
  MAX_ZOOM,
  zoomAbout,
  type Display,
} from '../src/lib/remoteView.ts';

const DESKTOP: Display = { id: 'all', width: 2560, height: 1600 };

describe('captureWidth', () => {
  it('fills a portrait phone by width', () => {
    expect(captureWidth({ width: 390, height: 783 }, DESKTOP)).toBe(390);
  });

  it('fills a landscape phone by height, not by the stage width', () => {
    // 844x337: 337 * 1.6 = 539, so asking for 844 would buy 305px of nothing.
    expect(captureWidth({ width: 844, height: 337 }, DESKTOP)).toBe(539);
  });

  it('does not shrink towards a picture that is already too small', () => {
    /*
     * The latch, stated directly: a 372px picture in an 844x337 stage used to
     * report 372 and stay there. The answer depends on the stage and the
     * desktop only, so it cannot be dragged down by its own output.
     */
    expect(captureWidth({ width: 844, height: 337 }, DESKTOP)).toBeGreaterThan(372);
  });

  it('counts device pixels, because a 3x phone can resolve them', () => {
    expect(captureWidth({ width: 390, height: 783 }, DESKTOP, { dpr: 3 })).toBe(1170);
  });

  it('buys real pixels as you zoom in', () => {
    const fit = captureWidth({ width: 844, height: 337 }, DESKTOP);
    expect(captureWidth({ width: 844, height: 337 }, DESKTOP, { zoom: 2 })).toBe(fit * 2);
  });

  it('stops at the desktop, because past that there are no more pixels', () => {
    expect(captureWidth({ width: 844, height: 337 }, DESKTOP, { zoom: 6, dpr: 3 })).toBe(2560);
  });

  it('falls back to the stage before any display is known', () => {
    expect(captureWidth({ width: 844, height: 337 }, undefined)).toBe(844);
  });

  it('never asks for more than there is any point sending', () => {
    expect(
      captureWidth({ width: 3000, height: 2000 }, { id: 'all', width: 7680, height: 2160 }, {
        dpr: 3,
      }),
    ).toBe(MAX_CAPTURE_WIDTH);
  });

  it('returns nothing to send for a stage that has not been laid out', () => {
    expect(captureWidth({ width: 0, height: 0 }, DESKTOP)).toBe(0);
  });
});

describe('clampView', () => {
  const FIT = { width: 539, height: 337 };
  const STAGE = { width: 844, height: 337 };

  it('keeps a picture that fits exactly centred', () => {
    // Nothing overhangs, so there is no freedom to pan and drifting would only
    // move the picture off the side of the phone with no way back.
    expect(clampView({ zoom: 1, pan: { x: 200, y: 90 } }, FIT, STAGE).pan).toEqual({ x: 0, y: 0 });
  });

  it('allows exactly the overhang and no more', () => {
    // At 2x the picture is 1078x674 in an 844x337 stage: 117 and 168.5 either way.
    const view = clampView({ zoom: 2, pan: { x: 9999, y: -9999 } }, FIT, STAGE);
    expect(view.pan).toEqual({ x: 117, y: -168.5 });
  });

  it('refuses a zoom outside the range', () => {
    expect(clampView({ zoom: 0.2, pan: { x: 0, y: 0 } }, FIT, STAGE).zoom).toBe(1);
    expect(clampView({ zoom: 99, pan: { x: 0, y: 0 } }, FIT, STAGE).zoom).toBe(MAX_ZOOM);
  });
});

describe('zoomAbout', () => {
  const FIT = { width: 539, height: 337 };
  const STAGE = { width: 844, height: 337 };
  const start = { zoom: 1, pan: { x: 0, y: 0 } };

  it('holds the centre still when you zoom about the centre', () => {
    expect(zoomAbout(start, 2, { x: 0, y: 0 }, FIT, STAGE).pan).toEqual({ x: 0, y: 0 });
  });

  it('keeps the point under the finger under the finger', () => {
    /*
     * The whole reason for the anchor. Zooming about the panel's centre slides
     * whatever you were reading off to one side, so every zoom is followed by
     * a hunt for it.
     */
    const focal = { x: 100, y: 40 };
    const after = zoomAbout(start, 2, focal, FIT, STAGE);
    // The picture point under the focal before and after must be the same one.
    const before = { x: (focal.x - start.pan.x) / start.zoom, y: (focal.y - start.pan.y) / start.zoom };
    const now = { x: (focal.x - after.pan.x) / after.zoom, y: (focal.y - after.pan.y) / after.zoom };
    expect(now.x).toBeCloseTo(before.x, 6);
    expect(now.y).toBeCloseTo(before.y, 6);
  });

  it('comes back to dead centre when it comes back to fit', () => {
    const inned = zoomAbout(start, 3, { x: 200, y: 100 }, FIT, STAGE);
    expect(zoomAbout(inned, 1, { x: 200, y: 100 }, FIT, STAGE).pan).toEqual({ x: 0, y: 0 });
  });
});

describe('cursorOffset', () => {
  // A 539x337 picture centred in an 844x337 stage: letterboxed 152.5 either side.
  const FIT = { width: 539, height: 337 };
  const STAGE = { width: 844, height: 337 };

  it('places the pointer against the picture, not the stage', () => {
    expect(cursorOffset({ x: 0.5, y: 0.5 }, FIT, STAGE)).toEqual({ left: 422, top: 168.5 });
  });

  it('lands the corners on the corners', () => {
    expect(cursorOffset({ x: 0, y: 0 }, FIT, STAGE)).toEqual({ left: 152.5, top: 0 });
    expect(cursorOffset({ x: 1, y: 1 }, FIT, STAGE)).toEqual({ left: 691.5, top: 337 });
  });

  it('follows a zoom the picture has not been repainted for yet', () => {
    /*
     * The bug this replaced: the position was measured off the picture's own
     * box during render, which still held the transform from *before* the
     * commit — so a zoom left the arrow on the old geometry until the pointer
     * next moved. Computed from the same numbers the CSS uses, it cannot lag.
     */
    const view = { zoom: 2, pan: { x: 0, y: 0 } };
    // The centre is the transform's origin, so it does not move.
    expect(cursorOffset({ x: 0.5, y: 0.5 }, FIT, STAGE, view)).toEqual({ left: 422, top: 168.5 });
    // And a point half way to the left edge moves twice as far from it.
    expect(cursorOffset({ x: 0.25, y: 0.5 }, FIT, STAGE, view)).toEqual({ left: 152.5, top: 168.5 });
  });

  it('follows a pan', () => {
    const view = { zoom: 2, pan: { x: 60, y: -25 } };
    expect(cursorOffset({ x: 0.5, y: 0.5 }, FIT, STAGE, view)).toEqual({ left: 482, top: 143.5 });
  });

  it('draws nothing when there is no pointer to draw', () => {
    expect(cursorOffset(null, FIT, STAGE)).toBeNull();
  });

  it('draws nothing before the first frame has laid out', () => {
    expect(cursorOffset({ x: 0.5, y: 0.5 }, null, STAGE)).toBeNull();
    expect(cursorOffset({ x: 0.5, y: 0.5 }, { width: 0, height: 0 }, STAGE)).toBeNull();
  });
});
