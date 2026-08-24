/**
 * Pairing through the actual UI, and what the token buys afterwards.
 *
 * §13's Playwright list starts with "pair" — this is that.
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

test('an unpaired browser is offered the pairing screen, not the files', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'LANDROP' })).toBeVisible();
  await expect(page.getByLabel(/pairing PIN/i)).toBeVisible();
  // Nothing about the filesystem is reachable before pairing.
  await expect(page.locator('.list-head')).toBeHidden();
});

test('rejects a wrong PIN and says so without giving anything away', async ({ page }) => {
  await page.goto('/');

  const wrong = sandbox.pin === '000000' ? '111111' : '000000';
  await page.getByLabel(/pairing PIN/i).fill(wrong);
  await page.getByRole('button', { name: 'Pair', exact: true }).click();

  await expect(page.getByRole('alert')).toContainText(/not valid/i);
  await expect(page.locator('.list-head')).toBeHidden();
});

test('pairs with the PIN from the terminal and lands in the files', async ({ page }) => {
  await page.goto('/');

  await page.getByLabel(/pairing PIN/i).fill(sandbox.pin);
  await page.getByLabel(/name for this device/i).fill('Playwright');
  await page.getByRole('button', { name: 'Pair', exact: true }).click();

  // Straight into the browser, with a real listing.
  await expect(page.locator('.status-line')).toContainText('file', { timeout: 15_000 });
  await expect(page.locator('.row', { hasText: 'alpha.txt' })).toBeVisible();

  // The token was kept, so a reload does not ask again.
  await page.reload();
  await expect(page.locator('.status-line')).toContainText('file');
});

test('a scanned QR arrives with the PIN already filled in', async ({ page }) => {
  // This is the URL behind the terminal QR code.
  await page.goto(`/pair?pin=${sandbox.pin}`);
  await expect(page.getByLabel(/pairing PIN/i)).toHaveValue(sandbox.pin);

  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(page.locator('.status-line')).toContainText('file', { timeout: 15_000 });

  // The PIN does not stay in the address bar.
  expect(new URL(page.url()).search).toBe('');
});

test('lists paired devices and unpairs one', async ({ page }) => {
  await page.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('landrop.token', token as string);
      localStorage.setItem('landrop.deviceId', deviceId as string);
    },
    [sandbox.token, sandbox.deviceId],
  );
  await page.goto('/');
  await expect(page.locator('.status-line')).toContainText('file');

  await page.locator('.nav-item', { hasText: 'Paired devices' }).click();
  const dialog = page.getByRole('dialog', { name: 'Paired devices' });
  await expect(dialog).toBeVisible();

  // The fixture's device, plus whatever the pairing tests above created.
  await expect(dialog).toContainText('E2E Browser');
  await expect(dialog).toContainText('this device');

  // Unpair one that is not us.
  const other = dialog.locator('.device-row', { hasText: 'Playwright' }).first();
  if (await other.count()) {
    page.once('dialog', (confirmation) => void confirmation.accept());
    await other.getByRole('button', { name: 'Unpair', exact: true }).click();
    await expect(dialog.locator('.device-row', { hasText: 'Playwright' })).toContainText(
      'revoked',
    );
  }
});

test('a revoked token sends the browser back to pairing', async ({ page }) => {
  // Pair a throwaway device, then revoke it out from under the page.
  const paired = await fetch(`${test.info().project.use.baseURL}/api/pair/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: sandbox.pin, deviceName: 'Doomed', platform: 'web' }),
  }).then((response) => response.json() as Promise<{ data: { token: string; deviceId: string } }>);

  await page.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('landrop.token', token as string);
      localStorage.setItem('landrop.deviceId', deviceId as string);
    },
    [paired.data.token, paired.data.deviceId],
  );
  await page.goto('/');
  await expect(page.locator('.status-line')).toContainText('file');

  await fetch(`${test.info().project.use.baseURL}/api/devices/${paired.data.deviceId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${sandbox.token}` },
  });

  // The socket closes with 4003, and the app returns to the pairing screen
  // rather than sitting there showing a listing it can no longer refresh.
  await expect(page.getByLabel(/pairing PIN/i)).toBeVisible({ timeout: 20_000 });
});
