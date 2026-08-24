/**
 * Public links, end to end (§3.8).
 *
 * The point of these is the *second* browser context: one that has never
 * paired, holds no token, and should still be able to open the link — and
 * should be able to do nothing else.
 */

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

test('creates a link from the context menu and a stranger can open it', async ({
  page,
  browser,
}) => {
  await row(page, 'alpha.txt').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy public link/ }).click();

  const dialog = page.getByRole('dialog', { name: /Share alpha\.txt/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Create link' }).click();

  const url = await dialog.locator('.share-url').textContent();
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]+$/);

  // A completely separate browser context: no token, no storage, nothing.
  const stranger = await browser.newContext();
  try {
    const strangerPage = await stranger.newPage();
    await strangerPage.goto(url!);

    await expect(strangerPage.getByRole('heading', { name: 'alpha.txt' })).toBeVisible();
    const download = strangerPage.getByRole('link', { name: 'Download' });
    await expect(download).toBeVisible();

    // ...and the file really comes down.
    const [downloaded] = await Promise.all([
      strangerPage.waitForEvent('download'),
      download.click(),
    ]);
    expect(downloaded.suggestedFilename()).toBe('alpha.txt');

    // The same stranger still cannot reach anything else.
    const denied = await strangerPage.request.get('/api/list?root=archive');
    expect(denied.status()).toBe(401);
  } finally {
    await stranger.close();
  }
});

test('a password-gated link asks before it shows anything', async ({ page, browser }) => {
  await row(page, 'beta.txt').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy public link/ }).click();

  const dialog = page.getByRole('dialog', { name: /Share beta\.txt/ });
  await dialog.getByLabel(/Password/i).fill('open sesame');
  await dialog.getByRole('button', { name: 'Create link' }).click();

  const url = await dialog.locator('.share-url').textContent();

  const stranger = await browser.newContext();
  try {
    const strangerPage = await stranger.newPage();
    await strangerPage.goto(url!);

    // The gate, not the file.
    await expect(strangerPage.getByRole('heading', { name: /needs a password/i })).toBeVisible();
    await expect(strangerPage.getByRole('link', { name: 'Download' })).toBeHidden();

    // A wrong password is refused.
    await strangerPage.getByLabel('Password').fill('wrong');
    await strangerPage.getByRole('button', { name: 'Unlock' }).click();
    await expect(strangerPage.getByText(/not right/i)).toBeVisible();

    // The right one opens it, and the cookie keeps it open.
    await strangerPage.getByLabel('Password').fill('open sesame');
    await strangerPage.getByRole('button', { name: 'Unlock' }).click();
    await expect(strangerPage.getByRole('heading', { name: 'beta.txt' })).toBeVisible();

    await strangerPage.reload();
    await expect(strangerPage.getByRole('heading', { name: 'beta.txt' })).toBeVisible();
  } finally {
    await stranger.close();
  }
});

test('revoking a link kills it immediately', async ({ page, browser }) => {
  await row(page, 'gamma.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy public link/ }).click();

  const dialog = page.getByRole('dialog', { name: /Share gamma\.md/ });
  await dialog.getByRole('button', { name: 'Create link' }).click();
  const url = await dialog.locator('.share-url').textContent();
  await dialog.getByRole('button', { name: 'Close' }).click();

  const stranger = await browser.newContext();
  try {
    const strangerPage = await stranger.newPage();
    await strangerPage.goto(url!);
    await expect(strangerPage.getByRole('heading', { name: 'gamma.md' })).toBeVisible();

    // Revoke from the owner's side.
    await page.locator('.nav-item', { hasText: 'Public links' }).click();
    const list = page.getByRole('dialog', { name: 'Public links' });
    await expect(list).toBeVisible();

    page.once('dialog', (confirmation) => void confirmation.accept());
    await list.locator('.device-row', { hasText: 'gamma.md' }).getByRole('button', {
      name: 'Revoke',
    }).click();

    await strangerPage.reload();
    await expect(strangerPage.getByRole('heading', { name: /not available/i })).toBeVisible();
  } finally {
    await stranger.close();
  }
});

test('a shared folder shows its children and nothing above them', async ({ page, browser }) => {
  await row(page, 'Reports').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy public link/ }).click();

  const dialog = page.getByRole('dialog', { name: /Share Reports/ });
  await dialog.getByRole('button', { name: 'Create link' }).click();
  const url = await dialog.locator('.share-url').textContent();

  const stranger = await browser.newContext();
  try {
    const strangerPage = await stranger.newPage();
    await strangerPage.goto(url!);

    await expect(strangerPage.getByText('q1.txt')).toBeVisible();
    // Siblings of the shared folder are not reachable from it.
    await expect(strangerPage.getByText('alpha.txt')).toBeHidden();

    // Nor by asking for one directly.
    const escaped = await strangerPage.request.get(`${url}/download?f=${encodeURIComponent('../alpha.txt')}`);
    expect([403, 404]).toContain(escaped.status());
  } finally {
    await stranger.close();
  }
});
