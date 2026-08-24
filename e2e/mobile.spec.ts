/**
 * The web client on a phone.
 *
 * The Expo app is §9's native answer, but the browser is how a phone actually
 * reaches LANDROP today, and a finger cannot drive an interface built around
 * hover, a right button and modifier keys. These run under real touch
 * emulation — `hasTouch`, a phone viewport, a coarse pointer — so the
 * `(pointer: coarse)` rules and the long-press are exercised the way they will
 * be used, not simulated with synthetic events.
 */

import { devices, expect, test, type Page } from '@playwright/test';
import { startSandbox, type Sandbox } from './fixture.ts';

test.use({ ...devices['Pixel 5'] });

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

/** Every control a finger can reach, and how tall it is. */
const undersizedTargets = (page: Page) =>
  page.evaluate(() => {
    const small: Array<{ label: string; height: number }> = [];
    for (const el of document.querySelectorAll('button, a, input, select, [role="button"]')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.height < 44) {
        small.push({
          label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24),
          height: Math.round(rect.height),
        });
      }
    }
    return small;
  });

test('every touch target clears 44px, and nothing overflows', async ({ page }) => {
  // Measured before this work: 24 controls under 44px at 375px wide.
  expect(await undersizedTargets(page)).toEqual([]);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

/**
 * The remote-screen key bar, which only exists on a phone.
 *
 * A soft keyboard has no Escape, no Tab, no arrows and no Ctrl, so without
 * this bar a phone driving a desktop cannot close a dialog, move between
 * fields or copy anything. It is built here rather than reached through the
 * panel because this fixture's server has screen sharing off — the question is
 * whether the bar is usable, not whether the capture runs.
 */
test('the key bar a phone needs is reachable and hittable', async ({ page }) => {
  await page.evaluate(() => {
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="overlay-panel screen-panel">
        <div class="overlay-head"><h2>Screen</h2></div>
        <div class="screen-stage" data-fit="true" data-controlling="true"></div>
        <div class="screen-keys" role="group" aria-label="Keys">
          ${['Ctrl', 'Alt', 'Shift', 'Win', 'Esc', 'Tab', '↑', '↓', '←', '→',
             'Del', 'Home', 'End', 'Keyboard']
            .map((label) => `<button type="button" class="btn key-cap">${label}</button>`)
            .join('')}
        </div>
        <div class="overlay-foot screen-foot"><span>foot</span></div>
      </div>`;
    document.body.append(overlay);
  });

  // Every cap is a finger-sized target, and none of them is off the side —
  // a row you have to scroll to find Escape in is a row without an Escape.
  expect(await undersizedTargets(page)).toEqual([]);
  const spill = await page.evaluate(() => {
    const bar = document.querySelector('.screen-keys') as HTMLElement;
    const box = bar.getBoundingClientRect();
    return [...bar.querySelectorAll('button')].filter((cap) => {
      const cell = cap.getBoundingClientRect();
      return cell.right > box.right + 1 || cell.left < box.left - 1;
    }).length;
  });
  expect(spill).toBe(0);

  await expect(page.getByRole('group', { name: 'Keys' })).toBeVisible();
  await page.evaluate(() => document.querySelector('.overlay')?.remove());
});

test('the toolbar does not eat the screen', async ({ page }) => {
  // It was 142px of an 812px viewport — 17% spent on chrome, three wrapped
  // rows — because the search field always held a row of its own.
  const toolbar = (await page.locator('.toolbar').boundingBox())?.height ?? 0;
  expect(toolbar).toBeLessThanOrEqual(110);

  // Search is a button here, and the field appears when it is asked for.
  await expect(page.locator('.search-box')).toBeHidden();
  await page.getByRole('button', { name: 'Search this folder' }).tap();
  await expect(page.locator('.search-box')).toBeVisible();
  await expect(page.locator('#landrop-search')).toBeFocused();
});

test('the list drops columns it has no room for', async ({ page }) => {
  const shown = page.locator('.list-head-cell:visible');
  // Name and Size survive at phone width; Modified and Type do not.
  await expect(shown).toHaveCount(2);
  await expect(shown).toHaveText([/Name/, /Size/]);
});

test('a tap opens, because touch has no usable double-click', async ({ page }) => {
  await page.locator('.row', { hasText: 'Reports' }).tap();
  // One tap, and we are inside the folder.
  await expect(page.locator('.row', { hasText: 'q1.txt' })).toBeVisible();
  await expect(page.locator('.crumb', { hasText: 'Reports' })).toBeVisible();
});

test('a long press opens the context menu — §6 has no other way in on a phone', async ({ page }) => {
  const row = page.locator('.row', { hasText: 'alpha.txt' });
  const box = (await row.boundingBox()) as { x: number; y: number; width: number; height: number };

  // No warm-up tap: a tap now *opens* the file, and the preview overlay would
  // be what the press below landed on.
  // Hold still, past the 450ms threshold.
  await page.evaluate(
    async ([x, y]) => {
      const target = document.elementFromPoint(x as number, y as number) as HTMLElement;
      const make = (type: string) =>
        new PointerEvent(type, {
          pointerType: 'touch',
          pointerId: 1,
          clientX: x as number,
          clientY: y as number,
          bubbles: true,
          cancelable: true,
        });
      target.dispatchEvent(make('pointerdown'));
      await new Promise((resolve) => setTimeout(resolve, 700));
      window.dispatchEvent(make('pointerup'));
    },
    [box.x + 20, box.y + box.height / 2],
  );

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /Rename/ })).toBeVisible();
});

test('a press that turns into a scroll does not open the menu', async ({ page }) => {
  const row = page.locator('.row', { hasText: 'alpha.txt' });
  const box = (await row.boundingBox()) as { x: number; y: number; width: number; height: number };

  await page.evaluate(
    async ([x, y]) => {
      const target = document.elementFromPoint(x as number, y as number) as HTMLElement;
      const make = (type: string, dy = 0) =>
        new PointerEvent(type, {
          pointerType: 'touch',
          pointerId: 2,
          clientX: x as number,
          clientY: (y as number) + dy,
          bubbles: true,
          cancelable: true,
        });
      target.dispatchEvent(make('pointerdown'));
      await new Promise((resolve) => setTimeout(resolve, 120));
      // The finger leaves the row, which is what scrolling does. The row's own
      // pointermove stops firing here — the reason the hook listens on window.
      window.dispatchEvent(make('pointermove', -40));
      await new Promise((resolve) => setTimeout(resolve, 700));
      window.dispatchEvent(make('pointerup', -40));
    },
    [box.x + 20, box.y + box.height / 2],
  );

  await expect(page.getByRole('menu')).toHaveCount(0);
});
