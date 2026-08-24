/**
 * Downloading, through a real browser, all the way to a saved file.
 *
 * The server side of this has been well covered since Phase 4 — thirteen tests
 * over the zip endpoint, including folders recursively. None of them caught
 * that downloading was broken in the app, because none of them went through
 * the app: the failure was in how the client asked, not in what the server
 * answered.
 *
 * So this drives the actual UI and checks a file actually arrives.
 */

import { expect, test } from '@playwright/test';
import fsp from 'node:fs/promises';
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

/** Right-click a row and pick an item from the context menu. */
async function contextMenu(page: import('@playwright/test').Page, row: string, item: string) {
  await page.getByRole('row', { name: new RegExp(row) }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('a folder downloads as a zip with its contents', async ({ page }) => {
  const wait = page.waitForEvent('download', { timeout: 15_000 });
  await contextMenu(page, 'Reports', 'Download as zip');
  const download = await wait;

  expect(download.suggestedFilename()).toMatch(/\.zip$/i);
  const target = await download.path();
  expect(target, 'the download produced no file').toBeTruthy();

  const bytes = await fsp.readFile(target!);
  // A zip, not an error page: every zip starts "PK".
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  // And it has the folder's file in it, by name.
  expect(bytes.toString('latin1')).toContain('q1.txt');
});

test('a single file downloads', async ({ page }) => {
  const wait = page.waitForEvent('download', { timeout: 15_000 });
  await contextMenu(page, 'alpha.txt', 'Download');
  const download = await wait;

  const target = await download.path();
  expect(target, 'the download produced no file').toBeTruthy();
  // The actual contents, which is what proves it was not a 401 body.
  expect(await fsp.readFile(target!, 'utf8')).toBe('alpha contents');
});

test('several items download as one zip', async ({ page }) => {
  await page.getByRole('row', { name: /alpha\.txt/ }).first().click();
  await page.getByRole('row', { name: /beta\.txt/ }).first().click({ modifiers: ['Control'] });

  const wait = page.waitForEvent('download', { timeout: 15_000 });
  await page.getByRole('row', { name: /beta\.txt/ }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Download as zip', exact: true }).click();
  const download = await wait;

  const bytes = await fsp.readFile((await download.path())!);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  const text = bytes.toString('latin1');
  expect(text).toContain('alpha.txt');
  expect(text).toContain('beta.txt');
});
