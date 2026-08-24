/**
 * Sync pairs (§10).
 *
 * The rule this file exists to hold down is §10's: *always offer a dry-run and
 * show the full plan before executing.* So one test asserts an absence — a pair
 * you have not previewed offers no way to run — and the rest walk the
 * plan-then-run path and check that what the plan promised is what landed.
 *
 * Every test builds its own folders and its own pair, named after itself. These
 * specs share one server, and a pair that syncs a whole root would otherwise
 * quietly move files out from under the next test.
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

const openSync = async (page: Page) => {
  await page.locator('.nav-item', { hasText: 'Sync' }).click();
  const panel = page.getByRole('dialog', { name: 'Sync' });
  await expect(panel).toBeVisible();
  return panel;
};

/**
 * A pair of folders on disk and the pair record joining them, both named after
 * the test that asked for them.
 */
async function makePair(page: Page, name: string, options: { seed?: boolean } = {}) {
  const { seed = true } = options;
  await fsp.mkdir(path.join(sandbox.archive, name), { recursive: true });
  await fsp.mkdir(path.join(sandbox.inbox, name), { recursive: true });
  if (seed) {
    await fsp.writeFile(path.join(sandbox.archive, name, 'one.txt'), `${name} one`);
    await fsp.writeFile(path.join(sandbox.archive, name, 'two.txt'), `${name} two`);
  }

  const panel = await openSync(page);
  await panel.getByRole('button', { name: 'New pair' }).click();
  await panel.getByLabel('Name').fill(name);
  await panel.getByLabel('First side path').fill(name);
  await panel.getByLabel('Second side path').fill(name);
  await panel.getByRole('button', { name: 'Create pair' }).click();

  const row = panel.locator('.sync-row', { hasText: name });
  await expect(row).toBeVisible();
  return { panel, row };
}

test('creates a pair between two roots', async ({ page }) => {
  const name = 'made';
  const { row } = await makePair(page, name);

  await expect(row).toContainText(`archive:/${name} ↔ inbox:/${name}`);
  await expect(row).toContainText('never run');
  // §10: deletions do not propagate unless a pair opts in.
  await expect(row).toContainText('deletions stay put');
});

test('a pair cannot be run without reading the plan first', async ({ page }) => {
  const { row } = await makePair(page, 'unpreviewed');

  // The absence is the assertion: Preview, Pause and Remove — no Run.
  await expect(row.getByRole('button', { name: 'Preview' })).toBeVisible();
  await expect(row.getByRole('button', { name: /^Run/ })).toHaveCount(0);
});

test('the dry run shows what will happen and touches nothing', async ({ page }) => {
  const name = 'dry';
  const { row } = await makePair(page, name);
  await row.getByRole('button', { name: 'Preview' }).click();

  const plan = page.getByRole('dialog', { name: `Sync plan for ${name}` });
  await expect(plan).toBeVisible();
  await expect(plan).toContainText('nothing has been touched');

  // Everything on the first side is new to the second, so the plan is copies.
  await expect(plan.locator('.plan-row[data-action="copy"]', { hasText: 'one.txt' })).toHaveCount(1);
  await expect(plan.locator('.plan-row[data-action="delete"]')).toHaveCount(0);

  // A dry run is a dry run: the second side is still empty on disk.
  expect(await fsp.readdir(path.join(sandbox.inbox, name))).toEqual([]);

  await plan.getByRole('button', { name: 'Cancel' }).click();
  await expect(plan).toBeHidden();
});

test('running the plan copies the files it promised', async ({ page }) => {
  const name = 'ran';
  const { row } = await makePair(page, name);
  await row.getByRole('button', { name: 'Preview' }).click();

  const plan = page.getByRole('dialog', { name: `Sync plan for ${name}` });
  await plan.getByRole('button', { name: 'Run this plan' }).click();

  await expect
    .poll(async () => (await fsp.readdir(path.join(sandbox.inbox, name))).sort(), {
      timeout: 30_000,
    })
    .toEqual(['one.txt', 'two.txt']);

  // Contents, not just names — a sync that creates empty files is not a sync.
  expect(await fsp.readFile(path.join(sandbox.inbox, name, 'one.txt'), 'utf8')).toBe(`${name} one`);

  // A successful run drops back to the pair list, which is still open — so the
  // second plan is reached from there, not by re-opening from the sidebar.
  const list = page.getByRole('dialog', { name: 'Sync' });
  await expect(list).toBeVisible();
  await expect(list.locator('.sync-row', { hasText: name })).toContainText('last run');

  await list.locator('.sync-row', { hasText: name }).getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('dialog', { name: `Sync plan for ${name}` })).toContainText(
    'Both sides already match',
  );
});

test('a paused pair is refused by the server, not just hidden in the UI', async ({ page }) => {
  // Not named "paused": the row's own text would then match the badge and the
  // assertions below could never fail.
  const name = 'halted';
  const { row } = await makePair(page, name);

  await row.getByRole('button', { name: 'Pause' }).click();
  await expect(row).toHaveAttribute('data-paused', 'true');

  await row.getByRole('button', { name: 'Preview' }).click();
  const plan = page.getByRole('dialog', { name: `Sync plan for ${name}` });
  await plan.getByRole('button', { name: 'Run this plan' }).click();

  // The refusal comes from /api/sync/:id/run, which is the wiring worth proving.
  await expect(page.locator('.toast')).toContainText('paused');
  expect(await fsp.readdir(path.join(sandbox.inbox, name))).toEqual([]);

  // A failed run leaves the plan up so it can be retried; step back to the list.
  await plan.getByRole('button', { name: 'Cancel' }).click();
  const back = page.getByRole('dialog', { name: 'Sync' });
  const resumed = back.locator('.sync-row', { hasText: name });
  await resumed.getByRole('button', { name: 'Resume' }).click();
  await expect(resumed).toHaveAttribute('data-paused', 'false');
});

test('removing a pair says what is lost, and leaves the files alone', async ({ page }) => {
  const name = 'removed';
  const { panel, row } = await makePair(page, name);

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('No files are touched');
    void dialog.accept();
  });
  await row.getByRole('button', { name: 'Remove' }).click();

  await expect(row).toBeHidden();
  await expect(panel).toBeVisible();
  // The folders and their contents survive the pair being forgotten.
  expect((await fsp.readdir(path.join(sandbox.archive, name))).sort()).toEqual([
    'one.txt',
    'two.txt',
  ]);
});

test('settings opens with Ctrl+, and writes straight through', async ({ page }) => {
  await page.locator('.pane').click({ position: { x: 400, y: 300 } });
  await page.keyboard.press('ControlOrMeta+,');

  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();

  // The server half is read-only and names where the real config lives.
  await expect(settings).toContainText('E2E-Laptop');
  await expect(settings).toContainText('landrop.config.json');
  await expect(settings.locator('.settings-root')).toHaveCount(2);

  // Theme writes through with no Apply button. `exact` matters: "Glass dark"
  // also contains "Dark", and a substring match resolves to two buttons.
  await settings.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await settings.getByRole('button', { name: 'Light', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // So does the view, and the pane behind the dialog follows it.
  await settings.getByRole('button', { name: 'Grid', exact: true }).click();
  await expect(page.locator('.grid')).toBeVisible();
  await settings.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('.list-head')).toBeVisible();

  // Ctrl+, toggles rather than only opening.
  await page.keyboard.press('ControlOrMeta+,');
  await expect(settings).toBeHidden();
});
