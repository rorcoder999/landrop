/**
 * The remote screen fits, on every shape of device.
 *
 * This exists because it did not. The image carried `max-height: 78vh` — a
 * *viewport* fraction unrelated to the box it sat in — inside a stage with
 * `overflow: hidden`, so on a short landscape phone a 16:10 desktop was taller
 * than the thing clipping it and the bottom of the screen simply vanished.
 *
 * A real frame is not needed to test the geometry: a stand-in image of the same
 * aspect ratio is placed into the stage and measured. What matters is that the
 * whole picture ends up inside the stage, at the right shape, at every size.
 */

import { expect, test, type Page } from '@playwright/test';
import { startSandbox, type Sandbox } from './fixture.ts';

/** The desktop being shared here: 1707x1067, which is 16:10. */
const DESKTOP = { width: 1707, height: 1067 };
const ASPECT = DESKTOP.width / DESKTOP.height;

let sandbox: Sandbox;

test.beforeAll(async () => {
  sandbox = await startSandbox();
});

test.afterAll(async () => {
  await sandbox?.stop();
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('landrop.token', token as string);
      localStorage.setItem('landrop.deviceId', deviceId as string);
    },
    [sandbox.token, sandbox.deviceId],
  );
  await page.goto('/');
  await expect(page.locator('.status-line')).toContainText('file');
});

/**
 * Mounts the screen panel with a stand-in frame of the desktop's aspect ratio,
 * then measures where the picture actually lands.
 *
 * The server in this fixture has screen sharing off, which is the point: the
 * question here is layout, not capture.
 */
async function measure(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  return page.evaluate(
    async ([w, h]) => {
      // A JPEG of exactly the desktop's proportions, drawn on a canvas.
      const canvas = document.createElement('canvas');
      canvas.width = w as number;
      canvas.height = h as number;
      const context = canvas.getContext('2d');
      if (context) {
        context.fillStyle = '#345';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      const dataUrl = canvas.toDataURL('image/jpeg', 0.4);

      // Build the same DOM the panel builds, so the same CSS applies.
      const overlay = document.createElement('div');
      overlay.className = 'overlay';
      overlay.innerHTML = `
        <div class="overlay-panel screen-panel">
          <div class="overlay-head"><h2>Screen</h2></div>
          <div class="screen-stage" data-fit="true" data-controlling="false"></div>
          <div class="overlay-foot screen-foot"><span>foot</span></div>
        </div>`;
      document.body.append(overlay);

      const stage = overlay.querySelector('.screen-stage') as HTMLElement;
      const image = document.createElement('img');
      await new Promise<void>((resolve) => {
        image.onload = () => resolve();
        image.src = dataUrl;
      });
      stage.append(image);
      await new Promise((resolve) => requestAnimationFrame(resolve));

      const stageBox = stage.getBoundingClientRect();
      const imageBox = image.getBoundingClientRect();
      const result = {
        stage: { w: Math.round(stageBox.width), h: Math.round(stageBox.height) },
        image: { w: Math.round(imageBox.width), h: Math.round(imageBox.height) },
        // Positive means the picture is spilling out of the box that clips it.
        overflowX: Math.round(imageBox.width - stageBox.width),
        overflowY: Math.round(imageBox.height - stageBox.height),
        docOverflowX:
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
      overlay.remove();
      return result;
    },
    [DESKTOP.width, DESKTOP.height],
  );
}

const SHAPES: Array<[string, { width: number; height: number }]> = [
  ['laptop 16:10', { width: 1440, height: 900 }],
  ['laptop 16:9', { width: 1366, height: 768 }],
  ['big desktop', { width: 1920, height: 1080 }],
  ['phone portrait', { width: 390, height: 844 }],
  ['phone landscape', { width: 844, height: 390 }],
  ['small phone landscape', { width: 667, height: 375 }],
  ['tablet portrait', { width: 768, height: 1024 }],
];

for (const [name, size] of SHAPES) {
  test(`the whole 16:10 desktop is visible on ${name}`, async ({ page }) => {
    const box = await measure(page, size);

    // Nothing is cut off: the picture is inside the box that clips it.
    expect(box.overflowX, `overflowing horizontally on ${name}`).toBeLessThanOrEqual(1);
    expect(box.overflowY, `overflowing vertically on ${name}`).toBeLessThanOrEqual(1);

    // And it is still the right shape — fitting must not stretch the desktop.
    const shown = box.image.w / box.image.h;
    expect(Math.abs(shown - ASPECT), `aspect distorted on ${name}`).toBeLessThan(0.02);

    // It should also be worth looking at: filling one axis of the stage.
    const fillsWidth = box.image.w >= box.stage.w - 2;
    const fillsHeight = box.image.h >= box.stage.h - 2;
    expect(fillsWidth || fillsHeight, `not filling either axis on ${name}`).toBe(true);

    expect(box.docOverflowX).toBeLessThanOrEqual(0);
  });
}
