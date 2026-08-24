/**
 * §13's Playwright scenario: browse, multi-select, cut, paste into another
 * root, watch the transfer bay, undo.
 *
 * Pairing is Phase 6, so it is not part of this yet.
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
  // Seed the fixture's device token so these tests start in the file browser.
  // Pairing itself is exercised in pairing.spec.ts.
  await page.addInitScript(
    ([token, deviceId]) => {
      localStorage.setItem('landrop.token', token as string);
      localStorage.setItem('landrop.deviceId', deviceId as string);
    },
    [sandbox.token, sandbox.deviceId],
  );

  await page.goto('/');
  // The first listing has landed once the status line reports a count.
  await expect(page.locator('.status-line')).toContainText('file');
});

const row = (page: import('@playwright/test').Page, name: string) =>
  page.locator('.row', { hasText: name }).first();

test('browses roots and folders', async ({ page }) => {
  await expect(page.locator('.brand h1')).toHaveText('LANDROP');

  // Both roots are listed, and the read-only flag is absent because both
  // sandbox roots are writable.
  await expect(page.locator('.nav-item', { hasText: 'Archive' })).toBeVisible();
  await expect(page.locator('.nav-item', { hasText: 'Inbox' })).toBeVisible();

  await expect(row(page, 'alpha.txt')).toBeVisible();
  await expect(row(page, 'Reports')).toBeVisible();

  // Into a folder and back out via the breadcrumb.
  await row(page, 'Reports').dblclick();
  await expect(row(page, 'q1.txt')).toBeVisible();
  await expect(page.locator('.crumb', { hasText: 'Reports' })).toBeVisible();

  await page.locator('.crumb', { hasText: 'Archive' }).click();
  await expect(row(page, 'alpha.txt')).toBeVisible();
});

test('selects one, many and all', async ({ page }) => {
  await row(page, 'alpha.txt').click();
  await expect(page.locator('.status-line')).toContainText('1 item');

  // Ctrl+click adds without clearing.
  await row(page, 'beta.txt').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('.status-line')).toContainText('2 items');

  // Escape clears.
  await page.keyboard.press('Escape');
  await expect(page.locator('.status-line')).not.toContainText('selected');

  // Ctrl+A takes everything in the folder.
  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.status-line')).toContainText('4 items');
});

test('switches between the three views', async ({ page }) => {
  await page.getByRole('button', { name: 'Grid view' }).click();
  await expect(page.locator('.grid')).toBeVisible();

  await page.getByRole('button', { name: 'Gallery view' }).click();
  await expect(page.locator('.gallery')).toBeVisible();

  await page.getByRole('button', { name: 'List view' }).click();
  await expect(page.locator('.list-head')).toBeVisible();
});

test('cuts from one root and pastes into another, then undoes it', async ({ page }) => {
  // --- multi-select two files -------------------------------------
  await row(page, 'alpha.txt').click();
  await row(page, 'beta.txt').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('.status-line')).toContainText('2 items');

  // --- cut ---------------------------------------------------------
  await page.keyboard.press('ControlOrMeta+x');
  // §5: the cut source stays visible at 45% opacity until the paste lands.
  await expect(row(page, 'alpha.txt')).toHaveAttribute('data-cut', 'true');

  // --- into the other root ----------------------------------------
  await page.locator('.nav-item', { hasText: 'Inbox' }).click();
  await expect(page.locator('.crumb', { hasText: 'Inbox' })).toBeVisible();

  // --- paste -------------------------------------------------------
  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.keyboard.press('ControlOrMeta+v');

  // --- the transfer bay reports it --------------------------------
  const bay = page.locator('.bay');
  await expect(bay).toBeVisible();
  await expect(bay.locator('.strip-kind').first()).toHaveText('Move');

  // Both files arrive in the new root.
  await expect(row(page, 'alpha.txt')).toBeVisible();
  await expect(row(page, 'beta.txt')).toBeVisible();

  // ...and really moved on disk, not copied.
  await expect
    .poll(async () => (await fsp.readdir(sandbox.inbox)).sort().join(','), { timeout: 15_000 })
    .toBe('alpha.txt,beta.txt');
  expect((await fsp.readdir(sandbox.archive)).sort()).toEqual(['Reports', 'gamma.md']);

  // --- undo, within the 30-second window --------------------------
  // Scoped to this operation's own strip: the bay also shows recently finished
  // jobs from earlier tests, and any of them may still be offering an Undo.
  const undo = page
    .locator('.strip', { hasText: 'Move' })
    .getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible({ timeout: 15_000 });
  await undo.click();

  await expect
    .poll(async () => (await fsp.readdir(sandbox.archive)).sort().join(','), { timeout: 20_000 })
    .toBe('Reports,alpha.txt,beta.txt,gamma.md');
  expect(await fsp.readdir(sandbox.inbox)).toEqual([]);
});

test('creates a folder and renames a file', async ({ page }) => {
  await page.evaluate(() => {
    // The New folder command prompts; answer it deterministically.
    window.prompt = () => 'Created by test';
  });
  await page.keyboard.press('ControlOrMeta+n');
  await expect(row(page, 'Created by test')).toBeVisible({ timeout: 15_000 });
  expect(await fsp.stat(path.join(sandbox.archive, 'Created by test'))).toBeTruthy();

  // Inline rename: F2, type, Enter. On its own file, so no other test's
  // fixtures move underneath it.
  await fsp.writeFile(path.join(sandbox.archive, 'rename-me.txt'), 'rename me');
  await page.reload();

  await row(page, 'rename-me.txt').click();
  await page.keyboard.press('F2');
  const field = page.locator('.rename-input');
  await expect(field).toBeVisible();
  await field.fill('renamed.txt');
  await field.press('Enter');

  await expect(row(page, 'renamed.txt')).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => (await fsp.readdir(sandbox.archive)).includes('renamed.txt'), {
      timeout: 15_000,
    })
    .toBe(true);
});

test('deletes to trash and restores with undo', async ({ page }) => {
  // Its own file, so this test does not depend on what earlier ones left behind.
  const victim = 'to-delete.txt';
  await fsp.writeFile(path.join(sandbox.archive, victim), 'delete me');
  await page.reload();
  await expect(row(page, victim)).toBeVisible();

  await row(page, victim).click();
  await page.keyboard.press('Delete');

  await expect(row(page, victim)).toBeHidden({ timeout: 15_000 });
  await expect
    .poll(async () => (await fsp.readdir(sandbox.archive)).includes(victim), { timeout: 15_000 })
    .toBe(false);

  const undo = page
    .locator('.strip', { hasText: 'Delete' })
    .getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible({ timeout: 15_000 });
  await undo.click();

  // Restored to the exact original path, which is what the trash sidecar is for.
  await expect
    .poll(async () => (await fsp.readdir(sandbox.archive)).includes(victim), { timeout: 20_000 })
    .toBe(true);
});

test('opens the shortcut sheet with ?', async ({ page }) => {
  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.keyboard.press('?');

  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Paste');
  await expect(sheet).toContainText('Ctrl/Cmd+C');

  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('previews a text file and edits it', async ({ page }) => {
  await fsp.writeFile(path.join(sandbox.archive, 'preview-me.txt'), 'preview');
  await page.reload();

  await row(page, 'preview-me.txt').dblclick();

  const preview = page.getByRole('dialog', { name: /Preview of preview-me\.txt/ });
  await expect(preview).toBeVisible();
  await expect(preview.locator('.cm-content')).toContainText('preview');

  // Save is only offered once something changed.
  const save = preview.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();

  await preview.locator('.cm-content').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  await expect(save).toBeEnabled();
  await save.click();

  await expect
    .poll(async () => fsp.readFile(path.join(sandbox.archive, 'preview-me.txt'), 'utf8'), {
      timeout: 15_000,
    })
    .toContain('edited');
});

test('markdown opens rendered and toggles to editable source', async ({ page }) => {
  await fsp.writeFile(
    path.join(sandbox.archive, 'notes.md'),
    [
      '# Field notes',
      '',
      'A [link](https://example.invalid) and `code`.',
      '',
      '- first',
      '- second',
      '',
      '<script>alert(1)</script>',
      '',
      '```js',
      'const a = 1;',
      '```',
    ].join('\n'),
  );
  await page.reload();
  await row(page, 'notes.md').dblclick();

  const preview = page.getByRole('dialog', { name: /Preview of notes\.md/ });
  await expect(preview).toBeVisible();

  // §6: markdown opens rendered.
  const rendered = preview.locator('.markdown');
  await expect(rendered.locator('h1')).toHaveText('Field notes');
  await expect(rendered.locator('li')).toHaveCount(2);
  await expect(rendered.locator('a')).toHaveAttribute('href', 'https://example.invalid');
  await expect(rendered.locator('pre code')).toContainText('const a = 1;');
  // The script tag in the source is text, not markup — no element was created.
  await expect(rendered.locator('script')).toHaveCount(0);
  await expect(rendered).toContainText('<script>alert(1)</script>');

  // The source half is the same editor every other text file gets.
  await preview.getByRole('button', { name: 'Source' }).click();
  await expect(preview.locator('.cm-content')).toContainText('# Field notes');

  const save = preview.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await preview.locator('.cm-content').click();
  // Clicking lands the cursor at the end of the document; the heading is at
  // the top, so walk back to it.
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  await expect(save).toBeEnabled();
  await save.click();

  await expect
    .poll(async () => fsp.readFile(path.join(sandbox.archive, 'notes.md'), 'utf8'), {
      timeout: 15_000,
    })
    .toContain('# Field notes edited');

  // Back to rendered, showing what was just saved.
  await preview.getByRole('button', { name: 'Rendered' }).click();
  await expect(preview.locator('.markdown h1')).toHaveText('Field notes edited');
});

test('columns resize, re-order, hide and survive a reload', async ({ page }) => {
  const heads = page.locator('.list-head-cell');
  await expect(heads).toHaveCount(4);
  await expect(heads).toHaveText([/Name/, /Size/, /Modified/, /Type/]);

  // --- Resize: drag the Size column's grip 60px to the right.
  const size = heads.nth(1);
  const before = (await size.boundingBox())?.width as number;
  const grip = size.locator('.col-grip');
  const gripBox = (await grip.boundingBox()) as { x: number; y: number; width: number; height: number };

  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(gripBox.x + gripBox.width / 2 + 60, gripBox.y + gripBox.height / 2, {
    steps: 8,
  });
  await page.mouse.up();

  const after = (await size.boundingBox())?.width as number;
  expect(after).toBeGreaterThan(before + 45);

  // A row cell tracks the header, which is the point of sharing one template.
  const rowCell = row(page, 'alpha.txt').locator('.cell').nth(1);
  expect(Math.abs(((await rowCell.boundingBox())?.width as number) - after)).toBeLessThan(2);

  // --- Re-order: drop Type ahead of Size.
  await heads.nth(3).dragTo(heads.nth(1));
  await expect(heads).toHaveText([/Name/, /Type/, /Size/, /Modified/]);

  // --- Persist across a reload (§6: column choice is persisted).
  await page.reload();
  await expect(page.locator('.status-line')).toContainText('file');
  await expect(page.locator('.list-head-cell')).toHaveText([/Name/, /Type/, /Size/, /Modified/]);
  const width = (await page.locator('.list-head-cell', { hasText: 'Size' }).boundingBox())?.width;
  expect(Math.abs((width as number) - after)).toBeLessThan(2);

  // --- Hide one from the header's own menu, then put everything back.
  await page.locator('.list-head').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Columns' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemcheckbox', { name: 'Type' }).click();
  await expect(page.locator('.list-head-cell')).toHaveText([/Name/, /Size/, /Modified/]);

  // Name always shows: it is what identifies the row.
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Name' })).toBeDisabled();

  await menu.getByRole('menuitem', { name: 'Reset columns' }).click();
  await expect(page.locator('.list-head-cell')).toHaveText([/Name/, /Size/, /Modified/, /Type/]);
});

test('the context menu disables rather than hides', async ({ page }) => {
  // §6: unavailable items disable, never hide, with a tooltip saying why.
  await page.locator('.pane').click({ position: { x: 400, y: 400 } });
  await page.locator('.pane').click({ button: 'right', position: { x: 400, y: 400 } });

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();

  const rename = menu.getByRole('menuitem', { name: /Rename/ });
  await expect(rename).toBeVisible();
  await expect(rename).toBeDisabled();
  await expect(rename).toHaveAttribute('title', /Select exactly one item/);

  // Items needing a selection are present, disabled, and say why.
  const link = menu.getByRole('menuitem', { name: /Copy public link/ });
  await expect(link).toBeDisabled();
  await expect(link).toHaveAttribute('title', /Select exactly one item/);

  // "Send to device" explains that there is nowhere to send to, rather than
  // vanishing or failing on click.
  const send = menu.getByRole('menuitem', { name: /Send to/ });
  await expect(send).toBeDisabled();
});

test('is operable at 360px', async ({ page }) => {
  // §8 quality floor: responsive to 360px.
  await page.setViewportSize({ width: 360, height: 720 });
  await page.reload();
  await expect(page.locator('.status-line')).toContainText('file');

  // The sidebar becomes a slide-over reachable from the toolbar.
  await page.getByRole('button', { name: 'Open the sidebar' }).click();
  await expect(page.locator('.sidebar')).toHaveAttribute('data-open', 'true');

  // Nothing overflows horizontally.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
