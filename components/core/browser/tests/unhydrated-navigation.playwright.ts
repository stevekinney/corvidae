/// <reference lib="dom" />
/**
 * COR-3468: a collapsible Navigation opens on a page that is never hydrated, because its items are a
 * native popover and the server HTML puts `popovertarget` on the toggle; `overflow="wrap"` lets a
 * bar with no toggle wrap its links. `server-rendered/navigation.svelte` is served inside the
 * fixture host's page with every script removed, once with JavaScript off and once with it on, so
 * nothing that only works with scripting disabled can pass. The hydrating tests serve the same
 * server HTML with a bundle that hydrates it, held back until the unhydrated page has been read.
 */

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { reviewPicturePath } from '@lostgradient/testing/playwright/review-picture';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/navigation.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/navigation';
const SCRIPT_PATH = '/server-rendered/navigation-hydration.js';
const LINKS = ['Product', 'Pricing', 'Documentation'];
const PHONE = { width: 390, height: 800 };

let rendered: ServerRenderedPage;
let hydrationScript: string;
/** The bundle's other scripts, by the root path it imports each one from. */
const hydrationChunks = new Map<string, string>();

test.beforeAll(async () => {
  const testInfo = test.info();
  rendered = await renderServerPage(SOURCE);

  // One directory per worker, so parallel workers never write over each other's bundle.
  const directory = resolve(
    import.meta.dirname,
    `../.playwright/navigation-hydration-${testInfo.workerIndex}`,
  );
  await mkdir(directory, { recursive: true });
  const entry = join(directory, 'entry.ts');
  await Bun.write(
    entry,
    `import { hydrate } from 'svelte';
import Page from ${JSON.stringify(SOURCE)};
hydrate(Page, { target: document.getElementById('app') });
document.documentElement.dataset.hydrated = '';
`,
  );
  const result = await buildBrowser({
    entrypoints: [entry],
    outdir: join(directory, 'build'),
    development: false,
  });
  for (const output of result.outputs) {
    if (!output.path.endsWith('.js')) continue;
    if (output.kind === 'entry-point') hydrationScript = await output.text();
    else hydrationChunks.set(`/${basename(output.path)}`, await output.text());
  }
});

const bar = (page: Page) => page.getByRole('navigation', { name: 'Site' });
const toggle = (page: Page) => bar(page).getByRole('button', { name: 'Menu' });
const link = (page: Page, name: string) =>
  bar(page).getByRole('link', { name, includeHidden: true });
const panel = (page: Page) => bar(page).locator('.cinder-navigation__items');

async function expectMenu(page: Page, state: 'open' | 'closed'): Promise<void> {
  for (const name of LINKS) {
    if (state === 'open') await expect(link(page, name)).toBeVisible();
    else await expect(link(page, name)).toBeHidden();
  }
}

/** The open panel lies inside the viewport and under its toggle, covering neither. */
async function expectPanelUnderToggle(page: Page): Promise<void> {
  const [panelBox, toggleBox] = await Promise.all([
    panel(page).boundingBox(),
    toggle(page).boundingBox(),
  ]);
  expect(panelBox).not.toBeNull();
  expect(toggleBox).not.toBeNull();
  expect(panelBox!.x).toBeGreaterThanOrEqual(0);
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(PHONE.width);
  expect(panelBox!.y).toBeGreaterThanOrEqual(toggleBox!.y + toggleBox!.height - 1);
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const path = reviewPicturePath('unhydrated-navigation', name);
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

/**
 * Serves the server HTML with the hydration script, which waits until `hydrate` is called. Every
 * frame from the first is read for a visible menu link, so a flash between states is caught.
 */
async function openHydrating(
  page: Page,
  theme: ServerRenderedTheme = 'light',
): Promise<{ hydrate: () => Promise<void>; errors: string[] }> {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  let release = (): void => {};
  const held = new Promise<void>((_resolve) => {
    release = _resolve;
  });
  await page.route(new URL(SCRIPT_PATH, FIXTURE_ORIGIN).href, async (route) => {
    await held;
    await route.fulfill({ contentType: 'text/javascript', body: hydrationScript });
  });
  for (const [path, body] of hydrationChunks) {
    await page.route(new URL(path, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ contentType: 'text/javascript', body }),
    );
  }
  const url = new URL(PATH, FIXTURE_ORIGIN).href;
  const html = rendered
    .document(theme)
    .replace('</body>', () => `<script type="module" src="${SCRIPT_PATH}"></script></body>`);
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
  );
  await page.addInitScript(() => {
    const seen = window as Window & { menuLinkShown?: boolean };
    const read = (): void => {
      const links = document.querySelectorAll('nav[aria-label="Site"] a');
      for (const element of links) {
        if (element.checkVisibility({ visibilityProperty: true })) seen.menuLinkShown = true;
      }
      requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
  // A module script delays `load`, so wait only for the document.
  await page.goto(url, { waitUntil: 'commit' });
  await expect(page.locator('nav[aria-label="Chapters"]')).toBeVisible();

  return {
    errors,
    hydrate: async () => {
      release();
      await expect(page.locator('html[data-hydrated]')).toHaveCount(1);
      // A collapsed bar has measured itself once the panel takes its collapsed form.
      if (page.viewportSize()?.width === PHONE.width) {
        await expect(panel(page)).toHaveAttribute('data-cinder-mobile-panel', 'true');
      }
    },
  };
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      await resizeAndSettle(page, PHONE);
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('serves every link and draws the closed menu without them', async ({ page }) => {
      await expect(bar(page).locator('a')).toHaveCount(LINKS.length);
      await expect(toggle(page)).not.toHaveAttribute('aria-expanded');
      await expectMenu(page, 'closed');
    });

    test('opens the menu by pointer and follows a link', async ({ page }) => {
      await expectMenu(page, 'closed');
      await toggle(page).click();
      await expectMenu(page, 'open');
      await expectPanelUnderToggle(page);

      await link(page, 'Pricing').click();
      await expect(page).toHaveURL(/#pricing$/u);
    });

    test('opens by keyboard, follows a link, and Escape closes', async ({ page }) => {
      await toggle(page).focus();
      await page.keyboard.press('Enter');
      await expectMenu(page, 'open');

      await page.keyboard.press('Tab');
      await expect(link(page, 'Product')).toBeFocused();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#pricing$/u);

      await page.keyboard.press('Escape');
      await expectMenu(page, 'closed');
      await expect(toggle(page)).toBeFocused();
    });

    test('a bar with no toggle wraps its links, clipping none', async ({ page }) => {
      const wrapping = page.getByRole('navigation', { name: 'Chapters' });
      const read = await wrapping.evaluate((element) => ({
        scrolls: [element, element.querySelector('.cinder-navigation__items')!].map(
          (box) => box.scrollWidth - box.clientWidth,
        ),
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        links: [...element.querySelectorAll('a')].map((anchor) => {
          const box = anchor.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            top: Math.round(box.top),
            height: Math.round(box.height),
            cut: anchor.scrollWidth - anchor.clientWidth,
          };
        }),
      }));

      expect(read.scrolls).toEqual([0, 0]);
      expect(read.page).toBe(0);
      expect(read.links).toHaveLength(6);
      for (const box of read.links) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(PHONE.width);
        expect(box.cut).toBeLessThanOrEqual(0);
      }
      // Whole labels on further lines: a squeezed row breaks a label and grows its link.
      expect(new Set(read.links.map((box) => box.height)).size).toBe(1);
      expect(new Set(read.links.map((box) => box.top)).size).toBeGreaterThan(1);
    });

    test('a wide bar shows the same links in line, with no toggle', async ({ page }) => {
      await resizeAndSettle(page, { width: 1280, height: 800 });

      await expect(toggle(page)).toBeHidden();
      await expectMenu(page, 'open');
      const boxes = await Promise.all(LINKS.map((name) => link(page, name).boundingBox()));
      expect(new Set(boxes.map((box) => Math.round(box!.y))).size).toBe(1);
      await expect(panel(page)).toHaveCSS('position', 'static');
      await expect(panel(page)).toHaveCSS('border-top-width', '0px');
    });
  });
}

test.describe('hydrating', () => {
  test.beforeEach(async ({ page }) => {
    await resizeAndSettle(page, PHONE);
  });

  test('never shows the closed menu links before or after hydration', async ({ page }) => {
    const hydrating = await openHydrating(page);
    await expectMenu(page, 'closed');
    await hydrating.hydrate();
    await expectMenu(page, 'closed');
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');

    expect(
      await page.evaluate(() => (window as Window & { menuLinkShown?: boolean }).menuLinkShown),
    ).toBeUndefined();
    expect(hydrating.errors).toEqual([]);
  });

  test('keeps a menu opened before hydration open', async ({ page }) => {
    const hydrating = await openHydrating(page);
    await toggle(page).click();
    await expectMenu(page, 'open');

    await hydrating.hydrate();
    await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
    await expectMenu(page, 'open');

    await toggle(page).click();
    await expectMenu(page, 'closed');
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
    expect(hydrating.errors).toEqual([]);
  });

  test('closes by the toggle, Escape and a press outside, and reopens', async ({ page }) => {
    const hydrating = await openHydrating(page);
    await hydrating.hydrate();

    for (const close of [
      () => toggle(page).click(),
      () => page.keyboard.press('Escape'),
      // The open panel covers the text after the bars, so press below it.
      () => page.mouse.click(PHONE.width / 2, PHONE.height - 8),
    ]) {
      await toggle(page).click();
      await expectMenu(page, 'open');
      await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
      await expectPanelUnderToggle(page);
      await close();
      await expectMenu(page, 'closed');
      await expect(panel(page)).toHaveAttribute('data-open', 'false');
      await expect(panel(page)).not.toHaveAttribute('data-cinder-visible');
    }
    expect(hydrating.errors).toEqual([]);
  });
});

test.describe('design review captures', () => {
  for (const theme of ['light', 'dark'] satisfies ServerRenderedTheme[]) {
    for (const width of [390, 1280]) {
      test(`unhydrated ${theme} at ${width}px`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, { width, height: 800 });
        await openServerRenderedPage(page, rendered, { path: PATH, theme });
        await capture(page, testInfo, `unhydrated-${theme}-${width}-closed`);
        if (width === 390) {
          await toggle(page).click();
          await expectMenu(page, 'open');
          await capture(page, testInfo, `unhydrated-${theme}-${width}-open`);
        }
      });

      test(`hydrated ${theme} at ${width}px`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, { width, height: 800 });
        const hydrating = await openHydrating(page, theme);
        await hydrating.hydrate();
        await capture(page, testInfo, `hydrated-${theme}-${width}-closed`);
        if (width !== PHONE.width) return;
        await toggle(page).click();
        await expect(panel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
        await expectMenu(page, 'open');
        await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
        await capture(page, testInfo, `hydrated-${theme}-${width}-open`);
      });
    }
  }
});
