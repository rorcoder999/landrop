/**
 * The trash view (§4, §5).
 *
 * The backend has always been able to restore exactly, because it keeps the
 * original path in a sidecar row. What this covers is the view over it: that a
 * deleted file is listed with where it came from, that restoring puts it back
 * at that path, and that emptying asks before it does the one irreversible
 * thing in the panel.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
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

const row = (page: import('@playwright/test').Page, name: string) =>
  page.locator('.row', { hasText: name }).first();

const openTrash = async (page: import('@playwright/test').Page) => {
  await page.locator('.nav-item', { hasText: 'Trash' }).click();
  const panel = page.getByRole('dialog', { name: 'Trash' });
  await expect(panel).toBeVisible();
  return panel;
};

/** Deletes a file through the UI and waits for it to leave the folder. */
async function deleteViaUi(page: import('@playwright/test').Page, name: string) {
  await row(page, name).click();
  await page.keyboard.press('Delete');
  await expect
    .poll(async () => (await fsp.readdir(sandbox.archive)).includes(name), { timeout: 15_000 })
    .toBe(false);
}

test('an empty trash says so', async ({ page }) => {
  const panel = await openTrash(page);
  await expect(panel).toContainText('Trash is empty');
  await expect(panel.getByRole('button', { name: 'Empty trash' })).toBeDisabled();

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('lists what was deleted, with where it came from', async ({ page }) => {
  await fsp.writeFile(path.join(sandbox.archive, 'listed.txt'), 'listed');
  await page.reload();
  await deleteViaUi(page, 'listed.txt');

  const panel = await openTrash(page);
  const item = panel.locator('.trash-row', { hasText: 'listed.txt' });
  await expect(item).toBeVisible();
  // Restore is exact because the original path is kept, so the view names it.
  await expect(item).toContainText('archive:/listed.txt');
});

test('restores exactly the item that was chosen', async ({ page }) => {
  await fsp.writeFile(path.join(sandbox.archive, 'keep.txt'), 'keep');
  await fsp.writeFile(path.join(sandbox.archive, 'lose.txt'), 'lose');
  await page.reload();

  await deleteViaUi(page, 'keep.txt');
  await deleteViaUi(page, 'lose.txt');

  const panel = await openTrash(page);
  const keep = panel.locator('.trash-row', { hasText: 'keep.txt' });
  const lose = panel.locator('.trash-row', { hasText: 'lose.txt' });
  await expect(keep).toBeVisible();
  await expect(lose).toBeVisible();

  // Nothing selected, nothing to do.
  const restore = panel.getByRole('button', { name: 'Restore' });
  await expect(restore).toBeDisabled();

  await panel.getByRole('checkbox', { name: 'Select keep.txt' }).check();
  await restore.click();

  await expect
    .poll(async () => (await fsp.readdir(sandbox.archive)).includes('keep.txt'), {
      timeout: 20_000,
    })
    .toBe(true);
  // The one that was not chosen is untouched, in the trash and off the disk.
  expect((await fsp.readdir(sandbox.archive)).includes('lose.txt')).toBe(false);
  await expect(keep).toBeHidden();
  await expect(lose).toBeVisible();
});

test('emptying asks first, and then it is gone', async ({ page }) => {
  // Its own victim: these tests share a server, so nothing here may depend on
  // what an earlier one left in the trash.
  await fsp.writeFile(path.join(sandbox.archive, 'burn.txt'), 'burn');
  await page.reload();
  await deleteViaUi(page, 'burn.txt');

  const panel = await openTrash(page);
  const burn = panel.locator('.trash-row', { hasText: 'burn.txt' });
  await expect(burn).toBeVisible();

  // Dismissing the confirmation leaves the trash alone.
  page.once('dialog', (dialog) => void dialog.dismiss());
  await panel.getByRole('button', { name: 'Empty trash' }).click();
  await expect(burn).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await panel.getByRole('button', { name: 'Empty trash' }).click();

  await expect(panel).toContainText('Trash is empty', { timeout: 20_000 });
  expect((await fsp.readdir(sandbox.archive)).includes('burn.txt')).toBe(false);
});
