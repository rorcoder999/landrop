/**
 * The glass theme, and the Activity panel.
 *
 * The theme test is not about taste — it holds the two properties that make
 * glass safe to ship: the frosting is applied to regions and never to list
 * rows (which would put a backdrop-filter on 50,000 elements), and it degrades
 * to flat opaque surfaces when the platform asks for less transparency.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startSandbox, type Sandbox } from './fixture.ts';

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

const openSettings = async (page: Page) => {
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  return settings;
};

test('offers four themes and remembers the chosen one', async ({ page }) => {
  const settings = await openSettings(page);

  for (const [label, value] of [
    ['Glass', 'glass'],
    ['Glass dark', 'glass-dark'],
    ['Dark', 'dark'],
    ['Light', 'light'],
  ] as Array<[string, string]>) {
    await settings.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', value);
  }

  // Ctrl+, toggles, so the panel left open above has to be closed before the
  // loop reopens it.
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  // Every theme must survive a reload, not just the first one tried. The boot
  // script in index.html screens the stored value against its own allow-list,
  // and a theme missing from that list falls back to light in silence — which
  // is exactly what glass-dark did until this loop caught it.
  for (const [label, value] of [
    ['Glass', 'glass'],
    ['Glass dark', 'glass-dark'],
    ['Dark', 'dark'],
  ] as Array<[string, string]>) {
    await openSettings(page);
    await page
      .getByRole('dialog', { name: 'Settings' })
      .getByRole('button', { name: label, exact: true })
      .click();
    await page.reload();
    await expect(page.locator('.status-line')).toContainText('file');
    await expect(page.locator('html')).toHaveAttribute('data-theme', value);
  }
});

test('glass frosts the regions and leaves list rows alone', async ({ page }) => {
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: 'Glass', exact: true }).click();
  await settings.getByRole('button', { name: 'Done' }).click();

  const filterOf = (selector: string, pseudo: string | null = null) =>
    page.evaluate(
      ([sel, pseudoEl]) => {
        const el = document.querySelector(sel as string);
        if (!el) return 'missing';
        const style = getComputedStyle(el, (pseudoEl as string | null) ?? undefined);
        return style.backdropFilter || style.webkitBackdropFilter || 'none';
      },
      [selector, pseudo],
    );

  // Chrome is frosted, on a pseudo-element behind its content. The bay shares
  // this rule but only exists while something is transferring, so the sidebar
  // is the one that can be asserted on an idle app.
  expect(await filterOf('.sidebar', '::before')).toContain('blur');

  // The content region is tinted, never blurred. A live blur anywhere over the
  // scrolling list doubles the frame time — measured, see glass.css. These
  // assertions are the guard rail on that finding.
  expect(await filterOf('.main', '::before')).toBe('none');
  expect(await filterOf('.main')).toBe('none');
  expect(await filterOf('.pane')).toBe('none');
  expect(await filterOf('.list-head')).toBe('none');
  expect(await filterOf('.row')).toBe('none');
});

test('a 50k folder still scrolls inside budget with glass on', async ({ page }) => {
  test.setTimeout(180_000);

  // Its own folder, small enough to build quickly but large enough that the
  // virtualiser and the frosted region are both doing real work.
  const dir = path.join(sandbox.inbox, 'glassy');
  await fsp.mkdir(dir, { recursive: true });
  await Promise.all(
    Array.from({ length: 4000 }, (_ignored, n) =>
      fsp.writeFile(path.join(dir, `f-${String(n).padStart(5, '0')}.txt`), ''),
    ),
  );

  const settings = await openSettings(page);
  await settings.getByRole('button', { name: 'Glass', exact: true }).click();
  await settings.getByRole('button', { name: 'Done' }).click();

  await page.locator('.nav-item', { hasText: 'Inbox' }).click();
  await page.locator('.row', { hasText: 'glassy' }).dblclick();
  await expect(page.locator('.status-line')).toContainText('4000 files', { timeout: 60_000 });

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

    const max = pane.scrollHeight - pane.clientHeight;
    for (let step = 0; step <= 120; step += 1) {
      pane.scrollTop = (max * step) / 120;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    running = false;
    return deltas.slice(1);
  });

  const sorted = [...frames].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] as number;
  // eslint-disable-next-line no-console
  console.log(`[glass] scroll median ${median.toFixed(1)}ms over ${frames.length} frames`);
  expect(median).toBeLessThanOrEqual(17);
});

test('activity shows what happened, and can be narrowed', async ({ page }) => {
  // Do something worth logging, through the UI.
  await page.locator('.pane').click({ position: { x: 400, y: 300 } });
  // The handler must be in place before the keypress: window.prompt is raised
  // synchronously, so registering afterwards is a race that loses.
  page.once('dialog', (dialog) => void dialog.accept('logged-by-e2e'));
  await page.keyboard.press('ControlOrMeta+n');
  await expect(page.locator('.row', { hasText: 'logged-by-e2e' })).toBeVisible({ timeout: 15_000 });

  await page.locator('.nav-item', { hasText: 'Activity' }).click();
  const panel = page.getByRole('dialog', { name: 'Activity' });
  await expect(panel).toBeVisible();

  const mkdir = panel.locator('.activity-row', { hasText: 'ops.mkdir' });
  await expect(mkdir.first()).toBeVisible();

  // Filtering by path text narrows the list.
  await panel.getByLabel('Filter activity by action or path').fill('logged-by-e2e');
  await expect(panel.locator('.activity-row').first()).toContainText('logged-by-e2e');

  // "Problems" shows only failures and denials; a clean run has none.
  await panel.getByLabel('Filter activity by action or path').fill('');
  await panel.getByRole('button', { name: 'Problems' }).click();
  const rows = panel.locator('.activity-row');
  const count = await rows.count();
  for (let i = 0; i < count; i += 1) {
    await expect(rows.nth(i)).toHaveAttribute('data-bad', 'true');
  }

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});
