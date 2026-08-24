/**
 * §15 item: "a 50k-entry directory scrolls at 60fps".
 *
 * Frame rate cannot be asserted exactly from Playwright, so this measures the
 * two things that produce it and would regress first:
 *
 *  - the DOM stays small while scrolling — virtualisation is real, not
 *    decorative;
 *  - rAF-to-rAF frame times during a programmatic scroll stay under budget.
 *
 * The frame budget is asserted at the median rather than the worst frame: CI
 * boxes hiccup, but a virtualisation regression moves the median, which is the
 * signal wanted here.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startSandbox, type Sandbox } from './fixture.ts';

const ENTRY_COUNT = 50_000;

let sandbox: Sandbox;

test.beforeAll(async () => {
  sandbox = await startSandbox();

  // 50k empty files. Writing them one at a time takes minutes; open handles in
  // parallel batches instead.
  const dir = path.join(sandbox.inbox, 'many');
  await fsp.mkdir(dir);
  const BATCH = 500;
  for (let start = 0; start < ENTRY_COUNT; start += BATCH) {
    await Promise.all(
      Array.from({ length: Math.min(BATCH, ENTRY_COUNT - start) }, (_ignored, offset) => {
        const n = start + offset;
        return fsp.writeFile(path.join(dir, `file-${String(n).padStart(5, '0')}.txt`), '');
      }),
    );
  }
});

test.afterAll(async () => {
  await sandbox?.stop();
});

test('a 50k-entry directory lists, virtualises, and scrolls inside budget', async ({ page }) => {
  test.setTimeout(180_000);

  await page.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('landrop.token', token as string);
      localStorage.setItem('landrop.deviceId', deviceId as string);
    },
    [sandbox.token, sandbox.deviceId],
  );
  await page.goto('/');
  await expect(page.locator('.status-line')).toContainText('file');

  await page.locator('.nav-item', { hasText: 'Inbox' }).click();
  await page.locator('.row', { hasText: 'many' }).dblclick();

  // The full listing arrived: the status line counts all 50k.
  await expect(page.locator('.status-line')).toContainText('50000 files', { timeout: 60_000 });

  // Virtualisation: a 50k listing renders a screenful of rows, not 50k nodes.
  const rendered = await page.locator('.row').count();
  expect(rendered).toBeLessThan(100);

  // Scroll the pane hard while sampling rAF deltas.
  const frames = await page.evaluate(async () => {
    const pane = document.querySelector('.pane') as HTMLElement;
    const deltas: number[] = [];
    let last = performance.now();
    let running = true;

    const sample = (now: number) => {
      deltas.push(now - last);
      last = now;
      if (running) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);

    // Sweep the whole 50k-row height in steps, twice, ~2.5s of scrolling.
    const max = pane.scrollHeight - pane.clientHeight;
    const STEPS = 150;
    for (let pass = 0; pass < 2; pass += 1) {
      for (let step = 0; step <= STEPS; step += 1) {
        pane.scrollTop = (max * (pass % 2 === 0 ? step : STEPS - step)) / STEPS;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    }

    running = false;
    // Throw away the first frame: it includes listing work, not scrolling.
    return deltas.slice(1);
  });

  const sorted = [...frames].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] as number;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] as number;

  // eslint-disable-next-line no-console
  console.log(
    `[scale] 50k scroll: ${frames.length} frames, median ${median.toFixed(1)}ms, p95 ${p95.toFixed(1)}ms`,
  );

  // 60fps is a 16.7ms budget. The median must hold it; p95 gets headroom for
  // the machine, not the app.
  expect(median).toBeLessThanOrEqual(17);
  expect(p95).toBeLessThanOrEqual(34);

  // After all that scrolling the DOM is still a screenful.
  expect(await page.locator('.row').count()).toBeLessThan(100);
});
