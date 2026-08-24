/**
 * The command palette and batch rename.
 *
 * The palette exists because §6 requires the app be operable from the keyboard
 * alone, and there are now eight panels and about thirty operations — a
 * shortcut nobody can remember is not a shortcut. So these tests drive it the
 * way it is meant to be used: type, arrow, enter, without touching the mouse.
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

const openPalette = async (page: Page) => {
  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Commands' });
  await expect(palette).toBeVisible();
  await expect(page.getByRole('combobox')).toBeFocused();
  return palette;
};

test('opens on Ctrl+K, toggles, and closes on Escape', async ({ page }) => {
  const palette = await openPalette(page);

  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette).toBeHidden();

  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});

test('finds a panel by name and opens it with the keyboard alone', async ({ page }) => {
  await openPalette(page);
  await page.keyboard.type('trash');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Trash' })).toBeVisible();
});

test('finds a command by what it does, not what it is called', async ({ page }) => {
  await openPalette(page);
  // "audit" appears nowhere in the title "Open activity" — only in its keywords.
  await page.keyboard.type('audit');
  await expect(page.getByRole('option').first()).toContainText('Open activity');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Activity' })).toBeVisible();
});

test('jumps to a root', async ({ page }) => {
  await openPalette(page);
  await page.keyboard.type('inbox');
  await page.keyboard.press('Enter');
  await expect(page.locator('.crumb', { hasText: 'Inbox' })).toBeVisible();
});

test('arrow keys move the selection', async ({ page }) => {
  await openPalette(page);
  await page.keyboard.type('view');

  const options = page.getByRole('option');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(options.first()).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('ArrowUp');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
});

test('disables rather than hides, and says why — §6', async ({ page }) => {
  await openPalette(page);
  // Nothing is selected, so Copy cannot run — but it is still listed.
  await page.keyboard.type('copy');
  const copy = page.getByRole('option').filter({ hasText: 'Copy' }).first();
  await expect(copy).toBeVisible();
  await expect(copy).toHaveAttribute('aria-disabled', 'true');
  await expect(copy).toContainText('Select something first');
});

test('says so plainly when nothing matches', async ({ page }) => {
  await openPalette(page);
  await page.keyboard.type('zzzzzz');
  await expect(page.locator('.palette-empty')).toContainText('Nothing matches');
});

test('renames many files at once, with a preview first', async ({ page }) => {
  const dir = path.join(sandbox.archive, 'batch');
  await fsp.mkdir(dir, { recursive: true });
  for (const name of ['DSC_1.JPG', 'DSC_2.JPG', 'DSC_3.JPG']) {
    await fsp.writeFile(path.join(dir, name), name);
  }
  await page.reload();
  await page.locator('.row', { hasText: 'batch' }).dblclick();
  await expect(page.locator('.row', { hasText: 'DSC_1.JPG' })).toBeVisible();

  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.keyboard.press('ControlOrMeta+a');

  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('rename many');
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Rename many at once' });
  await expect(dialog).toBeVisible();

  // The preview updates as the rule is typed, before anything runs.
  await dialog.getByLabel('Find').fill('DSC_');
  await dialog.getByLabel('Replace with').fill('Holiday ');
  await expect(dialog.locator('.rename-row').first()).toContainText('Holiday 1.JPG');

  // Lower-casing the extension is the reason this feature earns its keep.
  await dialog.getByText('Lower-case the extension').click();
  await expect(dialog.locator('.rename-row').first()).toContainText('Holiday 1.jpg');

  await dialog.getByRole('button', { name: 'Rename', exact: true }).click();

  await expect
    .poll(async () => (await fsp.readdir(dir)).sort(), { timeout: 20_000 })
    .toEqual(['Holiday 1.jpg', 'Holiday 2.jpg', 'Holiday 3.jpg']);
});

test('refuses a rule that would make two files the same, before running it', async ({ page }) => {
  const dir = path.join(sandbox.archive, 'clash');
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'aab.txt'), 'one');
  await fsp.writeFile(path.join(dir, 'ab.txt'), 'two');

  await page.reload();
  await page.locator('.row', { hasText: 'clash' }).dblclick();
  await expect(page.locator('.row', { hasText: 'aab.txt' })).toBeVisible();

  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('rename many');
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Rename many at once' });
  // Both stems collapse to "b" — the second rename would overwrite the first.
  await dialog.getByLabel('Find').fill('a');

  await expect(dialog.locator('.rename-row[data-problem="true"]').first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Rename', exact: true })).toBeDisabled();

  // And nothing was touched.
  expect((await fsp.readdir(dir)).sort()).toEqual(['aab.txt', 'ab.txt']);
});
