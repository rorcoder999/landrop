/**
 * The screen panel's chrome fits, and leaves the picture the room.
 *
 * This exists because it did not. Every control the panel owns was in one flex
 * row: twelve of them, which wrapped to three lines on a laptop and pushed
 * Close and Take control off the edge of a phone. Nothing caught it, because
 * the only layout test here measured the *image* — and the image was fine, it
 * just had a third of the panel left to live in.
 *
 * So this measures the chrome instead: how many rows the bar takes, whether
 * anything overflows it, and how much of the panel is left for the desktop.
 */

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

/**
 * Builds the panel's chrome the way the component builds it, and measures it.
 *
 * The server in this fixture has screen sharing off, so the real panel never
 * reaches a running state — the question here is layout, which is the same
 * markup and the same CSS either way.
 */
async function measure(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  return page.evaluate(() => {
    document.querySelector('.overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="overlay-panel screen-panel" data-chrome="true">
        <div class="screen-bar">
          <button class="btn screen-act"><span class="screen-act-label">Control</span></button>
          <button class="btn screen-act"><span class="screen-act-label">Sound</span></button>
          <button class="btn screen-act"><span class="screen-act-label">Full</span></button>
          <span class="screen-readout mono">18 fps</span>
          <button class="btn screen-act"><span class="screen-act-label">More</span></button>
          <button class="btn btn--icon">x</button>
        </div>
        <div class="screen-stage" data-fit="true" data-controlling="false"></div>
      </div>`;
    document.body.append(overlay);

    const panel = overlay.querySelector('.screen-panel') as HTMLElement;
    const bar = overlay.querySelector('.screen-bar') as HTMLElement;
    const stage = overlay.querySelector('.screen-stage') as HTMLElement;
    const panelBox = panel.getBoundingClientRect();
    const barBox = bar.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();

    /*
     * How many rows did the bar wrap onto?
     *
     * Not "how many distinct tops" — controls of different heights sit at
     * different tops on the *same* row once they are vertically centred, and
     * counting those said every bar had wrapped when none had. Cluster the
     * vertical centres instead, at half a control's height.
     */
    const buttons = [...bar.querySelectorAll('button')];
    const tallest = Math.max(...buttons.map((b) => b.getBoundingClientRect().height), 1);
    const centres = buttons
      .map((b) => {
        const box = b.getBoundingClientRect();
        return box.top + box.height / 2;
      })
      .sort((a, b) => a - b);
    const bands: number[] = [];
    for (const centre of centres) {
      if (!bands.length || centre - bands[bands.length - 1]! > tallest / 2) bands.push(centre);
    }
    const tops = bands;
    // Anything sticking out of the bar horizontally is a control you cannot press.
    const spilled = [...bar.querySelectorAll('button')].filter((b) => {
      const box = b.getBoundingClientRect();
      return box.right > barBox.right + 1 || box.left < barBox.left - 1;
    }).length;

    const result = {
      rows: tops.length,
      spilled,
      barHeight: Math.round(barBox.height),
      chromeShare: Math.round((100 * (panelBox.height - stageBox.height)) / panelBox.height),
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
    overlay.remove();
    return result;
  });
}

const SHAPES: Array<[string, { width: number; height: number }]> = [
  ['laptop 16:10', { width: 1440, height: 900 }],
  ['laptop 16:9', { width: 1366, height: 768 }],
  ['phone portrait', { width: 390, height: 844 }],
  ['small phone portrait', { width: 360, height: 740 }],
  ['phone landscape', { width: 844, height: 390 }],
  ['tablet portrait', { width: 768, height: 1024 }],
];

for (const [name, size] of SHAPES) {
  test(`the control bar is one row on ${name}`, async ({ page }) => {
    const box = await measure(page, size);

    // One row. The old bar took three at 1440px and two at 390px.
    expect(box.rows, `bar wrapped onto ${box.rows} rows on ${name}`).toBe(1);
    expect(box.spilled, `${box.spilled} controls are outside the bar on ${name}`).toBe(0);
    expect(box.docOverflowX).toBeLessThanOrEqual(0);

    // And the picture keeps most of the panel. The old chrome took 30%+ on a
    // phone once the bar had wrapped and the hint row was showing.
    expect(box.chromeShare, `chrome is ${box.chromeShare}% of the panel on ${name}`)
      .toBeLessThanOrEqual(15);
  });
}

/**
 * The key bar carries the shortcuts a browser can never deliver.
 *
 * Win, Win+D, Win+E and Alt+Tab are taken by the *local* window manager before
 * the page is told anything, and Ctrl+W and Alt+F4 are taken by the browser.
 * A button is the only route, so the bar has to be there on a laptop too —
 * it started as touch-only, which left a desktop viewer with no way to open
 * Start on the machine they were looking at.
 */
for (const [name, size] of [
  ['laptop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the shortcut keys are reachable on ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.evaluate(() => {
      document.querySelector('.overlay')?.remove();
      const overlay = document.createElement('div');
      overlay.className = 'overlay';
      overlay.innerHTML = `
        <div class="overlay-panel screen-panel" data-chrome="true">
          <div class="screen-bar"><button class="btn screen-act">More</button></div>
          <div class="screen-stage" data-fit="true"></div>
          <div class="screen-keys" role="group" aria-label="Keys">
            <div class="key-group">
              <button class="btn key-cap">Ctrl</button><button class="btn key-cap">Alt</button>
              <button class="btn key-cap">Shift</button><button class="btn key-cap">Win</button>
            </div>
            <div class="key-group key-group--end">
              <button class="btn key-cap">⊞ Start</button>
              <button class="btn key-cap">Alt+Tab</button>
              <button class="btn key-cap">Shortcuts</button>
            </div>
          </div>
        </div>`;
      document.body.append(overlay);
    });

    const bar = page.getByRole('group', { name: 'Keys' });
    await expect(bar).toBeVisible();
    await expect(page.getByRole('button', { name: '⊞ Start' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Alt+Tab' })).toBeVisible();

    const problems = await page.evaluate(() => {
      const keys = document.querySelector('.screen-keys') as HTMLElement;
      const box = keys.getBoundingClientRect();
      return [...keys.querySelectorAll('button')]
        .filter((b) => {
          const cap = b.getBoundingClientRect();
          // Finger-sized, and inside the bar rather than off the side of it.
          return cap.height < 44 || cap.right > box.right + 1 || cap.left < box.left - 1;
        })
        .map((b) => b.textContent?.trim());
    });
    expect(problems, 'keys too small or outside the bar').toEqual([]);

    await page.evaluate(() => document.querySelector('.overlay')?.remove());
  });
}

/**
 * The whole panel, on a phone, with everything it can have on screen at once.
 *
 * The measure above builds the bar alone, which is how a 40% chrome share got
 * past it: the bar was fine and the *rest* of the panel was not. On a phone
 * the panel also carries a hint row and — the moment anybody takes control —
 * seventeen key caps, which in landscape wrap to two rows. Bar plus keys was
 * 154px of a 390px-tall viewport, measured, at the one moment the picture
 * matters most.
 *
 * So this measures the panel: it takes the whole screen, and everything that
 * is not the picture stays inside the same 15% budget with the key bar up.
 */
async function measurePanel(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  return page.evaluate(() => {
    document.querySelector('.overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="overlay-panel screen-panel" data-chrome="true" data-controlling="true">
        <div class="screen-bar">
          <button class="btn screen-act"><span class="screen-act-label">Control</span></button>
          <button class="btn screen-act"><span class="screen-act-label">Sound</span></button>
          <button class="btn screen-act"><span class="screen-act-label">Full</span></button>
          <span class="screen-readout mono">18 fps</span>
          <button class="btn screen-act"><span class="screen-act-label">More</span></button>
          <button class="btn btn--icon">x</button>
        </div>
        <div class="screen-stage" data-fit="true" data-controlling="true"></div>
        <div class="screen-keys" role="group" aria-label="Keys">
          <div class="key-group">
            <button class="btn key-cap">Ctrl</button><button class="btn key-cap">Alt</button>
            <button class="btn key-cap">Shift</button><button class="btn key-cap">Win</button>
          </div>
          <div class="key-group">
            <button class="btn key-cap">Esc</button><button class="btn key-cap">Tab</button>
            <button class="btn key-cap">↑</button><button class="btn key-cap">↓</button>
            <button class="btn key-cap">←</button><button class="btn key-cap">→</button>
            <button class="btn key-cap">Del</button><button class="btn key-cap">Home</button>
            <button class="btn key-cap">End</button>
          </div>
          <div class="key-group key-group--end">
            <button class="btn key-cap">⊞ Start</button>
            <button class="btn key-cap">Alt+Tab</button>
            <button class="btn key-cap">Shortcuts</button>
            <button class="btn key-cap">Keyboard</button>
          </div>
        </div>
        <div class="overlay-foot screen-foot"><span class="mono device-meta">Drag to move, tap to click, two fingers to scroll, two-finger tap for the menu.</span></div>
      </div>`;
    document.body.append(overlay);

    const panel = overlay.querySelector('.screen-panel') as HTMLElement;
    const stage = overlay.querySelector('.screen-stage') as HTMLElement;
    const panelBox = panel.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();
    const result = {
      // How much of the phone the panel actually claims.
      widthShare: Math.round((100 * panelBox.width) / innerWidth),
      heightShare: Math.round((100 * panelBox.height) / innerHeight),
      chromeShare: Math.round((100 * (panelBox.height - stageBox.height)) / panelBox.height),
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
    overlay.remove();
    return result;
  });
}

for (const [name, size] of [
  ['phone portrait', { width: 390, height: 844 }],
  ['small phone portrait', { width: 360, height: 740 }],
  ['phone landscape', { width: 844, height: 390 }],
] as const) {
  test(`the panel takes the whole phone and stays out of the picture on ${name}`, async ({
    page,
  }) => {
    const box = await measurePanel(page, size);

    // A viewer is not a dialog. It had a margin: 374x776 of a 390x844 phone,
    // and width is the expensive half — the desktop is scaled to fit it.
    expect(box.widthShare, `panel is ${box.widthShare}% of the width on ${name}`).toBe(100);
    expect(box.heightShare, `panel is ${box.heightShare}% of the height on ${name}`).toBe(100);
    expect(box.docOverflowX).toBeLessThanOrEqual(0);

    // With the key bar up, which is when it was 40%.
    expect(box.chromeShare, `chrome is ${box.chromeShare}% of the panel on ${name}`)
      .toBeLessThanOrEqual(15);
  });
}

/**
 * The settings menu becomes a sheet on a phone.
 *
 * A popover anchored under a top bar is fine on a laptop and out of reach on
 * an 851px-tall phone, where the thumb is at the *bottom*.
 */
test('the settings menu is a bottom sheet on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.querySelector('.overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
      <div class="overlay-panel screen-panel" data-chrome="true">
        <div class="screen-bar"><button class="btn screen-act">More</button></div>
        <div class="screen-stage" data-fit="true"></div>
        <div class="screen-menu menu" role="menu" aria-label="Screen settings">
          <p class="menu-label">Size</p>
          <div class="screen-menu-row">
            <button class="btn">Fit</button><button class="btn">Actual size</button>
          </div>
          <p class="menu-label">Quality</p>
          <div class="screen-menu-row">
            <button class="btn">Low</button><button class="btn">Medium</button><button class="btn">High</button>
          </div>
          <div class="menu-sep"></div>
          <button class="menu-item">Pause sharing</button>
          <button class="menu-item">Save this frame</button>
        </div>
      </div>`;
    document.body.append(overlay);
  });

  await expect(page.getByRole('menu', { name: 'Screen settings' })).toBeVisible();

  const small = await page.evaluate(() =>
    [...document.querySelectorAll('.screen-menu button')]
      .filter((el) => el.getBoundingClientRect().height < 44)
      .map((el) => `${el.textContent?.trim()} ${Math.round(el.getBoundingClientRect().height)}px`),
  );
  expect(small, 'menu controls under 44px').toEqual([]);

  const box = (await page.locator('.screen-menu').boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 - 2);
  expect(box.width).toBeGreaterThan(360);

  await page.evaluate(() => document.querySelector('.overlay')?.remove());
});
