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
const SCENES_SOURCE = new URL('./server-rendered/navigation-scenes.svelte', import.meta.url)
  .pathname;
const SCENES_SCRIPT_PATH = '/server-rendered/navigation-scenes-hydration.js';
const SCENES = [
  'default',
  'flush',
  'dropdown',
  'mega',
  'long',
  'dialog',
  'wrap-current',
  'before-brand',
  'right-to-left',
] as const;
type Scene = (typeof SCENES)[number];
const scenePath = (scene: Scene): string => `/server-rendered/navigation-scene-${scene}`;
const LINKS = ['Product', 'Pricing', 'Documentation'];
const PHONE = { width: 390, height: 800 };

let rendered: ServerRenderedPage;
let hydrationScript: string;
let scenesScript: string;
const renderedScenes = new Map<Scene, ServerRenderedPage>();
/** The bundle's other scripts, by the root path it imports each one from. */
const hydrationChunks = new Map<string, string>();

/** A browser bundle that hydrates the imported `Page` with `props`; returns its entry script. */
async function bundle(
  name: string,
  importPage: string,
  props: string,
  testInfo: TestInfo,
): Promise<string> {
  // One directory per worker, so parallel workers never write over each other's bundle.
  const directory = resolve(
    import.meta.dirname,
    `../.playwright/navigation-hydration-${name}-${testInfo.project.name}-${testInfo.workerIndex}`,
  );
  await mkdir(directory, { recursive: true });
  const entry = join(directory, 'entry.ts');
  await Bun.write(
    entry,
    `import { hydrate } from 'svelte';
${importPage}
hydrate(Page, { target: document.getElementById('app'), props: ${props} });
document.documentElement.dataset.hydrated = '';
`,
  );
  const result = await buildBrowser({
    entrypoints: [entry],
    outdir: join(directory, 'build'),
    development: false,
  });
  let script = '';
  for (const output of result.outputs) {
    if (!output.path.endsWith('.js')) continue;
    if (output.kind === 'entry-point') script = await output.text();
    else hydrationChunks.set(`/${basename(output.path)}`, await output.text());
  }
  return script;
}

test.beforeAll(async () => {
  const testInfo = test.info();
  rendered = await renderServerPage(SOURCE);

  hydrationScript = await bundle(
    'page',
    `import Page from ${JSON.stringify(SOURCE)};`,
    '{}',
    testInfo,
  );
  scenesScript = await bundle(
    'scenes',
    `import Page from ${JSON.stringify(SCENES_SOURCE)};`,
    "{ scene: location.pathname.split('navigation-scene-')[1] }",
    testInfo,
  );
  for (const scene of SCENES) {
    renderedScenes.set(scene, await renderServerPage(SCENES_SOURCE, { scene }));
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

/**
 * The open panel takes the bar's inline edges and starts on its bottom hairline, or, where the
 * engine has no anchor positioning and no script has run, sits along the bottom of the screen.
 */
async function expectPanelAgainstBar(page: Page, name = 'Site'): Promise<void> {
  // The hydrated panel slides into place, so its box is read once nothing is moving.
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
  const read = await page.getByRole('navigation', { name }).evaluate((element) => {
    const items = element.querySelector('.cinder-navigation__items')!;
    const box = (target: Element) => target.getBoundingClientRect().toJSON() as DOMRect;
    return {
      bar: box(element),
      panel: box(items),
      line: Number.parseFloat(getComputedStyle(element).borderBottomWidth),
      positioned: items.hasAttribute('data-cinder-position-ready'),
      anchored:
        CSS.supports('top: anchor(bottom)') && CSS.supports('position-area: bottom span-all'),
      viewport: { width: innerWidth, height: innerHeight },
    };
  });
  expect(read.panel.left).toBeGreaterThanOrEqual(0);
  expect(read.panel.right).toBeLessThanOrEqual(read.viewport.width);
  if (!read.anchored && !read.positioned) {
    expect(read.viewport.height - read.panel.bottom).toBeCloseTo(8, 0);
    expect(read.panel.top).toBeGreaterThanOrEqual(read.bar.bottom);
    return;
  }
  expect(read.panel.left).toBeCloseTo(read.bar.left, 0);
  expect(read.panel.right).toBeCloseTo(read.bar.right, 0);
  expect(read.panel.top).toBeCloseTo(read.bar.bottom - read.line, 0);
}

/** The open panel's box and its first link's, for comparing across hydration. */
async function readOpenMenu(page: Page, name: string): Promise<number[]> {
  return page.getByRole('navigation', { name }).evaluate((element) =>
    [
      element.querySelector('.cinder-navigation__items')!,
      element.querySelector('.cinder-navigation__items a')!,
    ].flatMap((target) => {
      const box = target.getBoundingClientRect();
      return [box.x, box.y, box.width, box.height].map((value) => Math.round(value));
    }),
  );
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const path = reviewPicturePath('unhydrated-navigation', `${testInfo.project.name}-${name}`);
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
  scene?: Scene,
): Promise<{ hydrate: () => Promise<void>; errors: string[] }> {
  const path = scene ? scenePath(scene) : PATH;
  const scriptPath = scene ? SCENES_SCRIPT_PATH : SCRIPT_PATH;
  const served = scene ? renderedScenes.get(scene)! : rendered;
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error' && message.type() !== 'warning') return;
    // Firefox says this about the spec's own `evaluate` calls while the bundle is held back.
    const text = message.text();
    if (text.includes('Layout was forced') && text.includes('debugger eval code')) return;
    errors.push(text);
  });
  page.on('pageerror', (error) => errors.push(error.message));

  let release = (): void => {};
  const held = new Promise<void>((_resolve) => {
    release = _resolve;
  });
  await page.route(new URL(scriptPath, FIXTURE_ORIGIN).href, async (route) => {
    await held;
    const body = scene ? scenesScript : hydrationScript;
    await route.fulfill({ contentType: 'text/javascript', body });
  });
  for (const [path, body] of hydrationChunks) {
    await page.route(new URL(path, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ contentType: 'text/javascript', body }),
    );
  }
  const url = new URL(path, FIXTURE_ORIGIN).href;
  const html = served
    .document(theme)
    .replace('</body>', () => `<script type="module" src="${scriptPath}"></script></body>`);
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
  await expect(page.locator(`nav[aria-label="${scene ? 'Scene' : 'Site'}"]`)).toBeVisible();

  return {
    errors,
    hydrate: async () => {
      release();
      await expect(page.locator('html[data-hydrated]')).toHaveCount(1);
      // A collapsed bar has measured itself once the panel takes its collapsed form.
      if ((page.viewportSize()?.width ?? 0) < 700) {
        const collapsed = page.locator(
          `nav[aria-label="${scene ? 'Scene' : 'Site'}"] .cinder-navigation__items`,
        );
        await expect(collapsed).toHaveAttribute('data-cinder-mobile-panel', 'true');
      }
    },
  };
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    // The viewport is set before the page opens: Firefox never finishes the frames
    // `resizeAndSettle` waits for on a page with scripting off.
    test.use({ javaScriptEnabled, viewport: PHONE });

    test.beforeEach(async ({ page }) => {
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
      await expectPanelAgainstBar(page);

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
  });
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated and wide, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled, viewport: { width: 1280, height: 800 } });

    test('shows the same links in line, with no toggle', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });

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
      await expectPanelAgainstBar(page);
      await close();
      await expectMenu(page, 'closed');
      await expect(panel(page)).toHaveAttribute('data-open', 'false');
      await expect(panel(page)).not.toHaveAttribute('data-cinder-visible');
    }
    expect(hydrating.errors).toEqual([]);
  });
});

/** Rewrites each stylesheet so an `@supports` block the engine would take is skipped. */
async function withoutSupport(page: Page, prelude: RegExp, replacement: string): Promise<void> {
  await page.route(/\.css(\?.*)?$/u, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replaceAll(prelude, replacement);
    await route.fulfill({ response, body });
  });
}

const withoutAnchorPositioning = (page: Page): Promise<void> =>
  withoutSupport(
    page,
    /@supports[^{]*anchor\(bottom\)[^{]*\{/gu,
    '@supports (top: unsupported(x)){',
  );

const scene = (page: Page) => page.getByRole('navigation', { name: 'Scene' });
const sceneToggle = (page: Page) => scene(page).getByRole('button', { name: 'Menu' });
const scenePanel = (page: Page) => scene(page).locator('.cinder-navigation__items');

async function openSceneHydrated(page: Page, name: Scene): Promise<string[]> {
  const hydrating = await openHydrating(page, 'light', name);
  await hydrating.hydrate();
  await sceneToggle(page).click();
  await expect(scenePanel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
  return hydrating.errors;
}

test.describe('the open menu', () => {
  test.beforeEach(async ({ page }) => {
    await resizeAndSettle(page, PHONE);
  });

  for (const name of ['default', 'flush', 'before-brand', 'right-to-left'] as const) {
    test(`does not move on hydration (${name})`, async ({ page }) => {
      const hydrating = await openHydrating(page, 'light', name);
      await sceneToggle(page).click();
      await expect(scenePanel(page)).toBeVisible();
      await expectPanelAgainstBar(page, 'Scene');
      const before = await readOpenMenu(page, 'Scene');
      const anchored = await page.evaluate(
        () => CSS.supports('top: anchor(bottom)') && CSS.supports('position-area: bottom'),
      );

      await hydrating.hydrate();
      await expect(scenePanel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
      await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
      await expectPanelAgainstBar(page, 'Scene');
      if (anchored) expect(await readOpenMenu(page, 'Scene')).toEqual(before);
      expect(hydrating.errors).toEqual([]);
    });
  }

  test('opens along the bottom of the screen without anchor positioning', async ({ page }) => {
    await withoutAnchorPositioning(page);
    await openServerRenderedPage(page, renderedScenes.get('default')!, {
      path: scenePath('default'),
    });
    await sceneToggle(page).click();

    const [items, navigation] = await Promise.all([
      scenePanel(page).boundingBox(),
      scene(page).boundingBox(),
    ]);
    expect(PHONE.height - (items!.y + items!.height)).toBeCloseTo(8, 0);
    expect(items!.x).toBeCloseTo(8, 0);
    expect(items!.y).toBeGreaterThanOrEqual(navigation!.y + navigation!.height);
  });

  test('is drawn only under the bar when the script opens it without anchor positioning', async ({
    page,
  }) => {
    await withoutAnchorPositioning(page);
    const hydrating = await openHydrating(page, 'light', 'default');
    await hydrating.hydrate();
    await page.evaluate(() => {
      const seen = window as Window & { tops?: number[] };
      seen.tops = [];
      const items = document.querySelector('nav[aria-label="Scene"] .cinder-navigation__items')!;
      const read = (): void => {
        if (items.checkVisibility({ visibilityProperty: true })) {
          seen.tops!.push(items.getBoundingClientRect().top);
        }
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    });

    await sceneToggle(page).click();
    await expectPanelAgainstBar(page, 'Scene');

    const settled = (await scenePanel(page).boundingBox())!.y;
    const tops = await page.evaluate(() => (window as Window & { tops?: number[] }).tops!);
    expect(Math.max(...tops)).toBeLessThanOrEqual(settled + 1);
    expect(hydrating.errors).toEqual([]);
  });

  for (const anchored of [true, false]) {
    test(`keeps focus and stays drawn while it hydrates, ${anchored ? 'with' : 'without'} anchor positioning`, async ({
      page,
    }) => {
      if (!anchored) await withoutAnchorPositioning(page);
      const hydrating = await openHydrating(page, 'light', 'default');
      await sceneToggle(page).click();
      const pricing = scene(page).getByRole('link', { name: 'Pricing' });
      await pricing.focus();
      await page.evaluate(() => {
        const seen = window as Window & { lost?: string[] };
        seen.lost = [];
        const read = (): void => {
          const links = document.querySelectorAll('nav[aria-label="Scene"] a');
          for (const element of links) {
            if (!element.checkVisibility({ visibilityProperty: true })) seen.lost!.push('hidden');
          }
          if (document.activeElement === document.body) seen.lost!.push('focus');
          requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      });
      await page.evaluate(() => {
        document.addEventListener('focusout', (event) => {
          const next = event.relatedTarget;
          if (!next) (window as Window & { lost?: string[] }).lost!.push('focusout');
        });
      });

      await hydrating.hydrate();
      await expect(scenePanel(page)).toHaveAttribute('data-cinder-position-ready', 'true');
      await expect(pricing).toBeFocused();
      expect(await page.evaluate(() => (window as Window & { lost?: string[] }).lost)).toEqual([]);
      expect(hydrating.errors).toEqual([]);
    });
  }

  for (const { name, item } of [
    { name: 'More', item: 'Settings' },
    { name: 'Actions', item: 'Archive' },
  ]) {
    test(`returns focus to the ${name} Dropdown trigger inside it on Escape`, async ({ page }) => {
      const errors = await openSceneHydrated(page, 'dropdown');
      const trigger = scene(page).getByRole('button', { name });
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(scene(page).getByRole('menuitem', { name: item })).toBeVisible();
      if (name === 'More') {
        await expect(scene(page).getByRole('menuitem', { name: item })).toBeFocused();
      }

      await page.keyboard.press('Escape');
      await expect(scene(page).getByRole('menuitem', { name: item })).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(sceneToggle(page)).toHaveAttribute('aria-expanded', 'true');
      expect(errors).toEqual([]);
    });
  }

  test('closes a MegaMenu panel on the first Escape and itself on the second', async ({ page }) => {
    const errors = await openSceneHydrated(page, 'mega');
    const products = scene(page).locator('summary', { hasText: 'Products' });
    await products.focus();
    await page.keyboard.press('Enter');
    await expect(products).toHaveAttribute('aria-expanded', 'true');

    await page.keyboard.press('Escape');
    await expect(products).toHaveAttribute('aria-expanded', 'false');
    await expect(sceneToggle(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(products).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(sceneToggle(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(sceneToggle(page)).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('follows the browser when a modal dialog closes it', async ({ page }) => {
    const errors = await openSceneHydrated(page, 'dialog');
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());

    await expect(scenePanel(page)).toHaveAttribute('data-open', 'false');
    await expect(sceneToggle(page)).toHaveAttribute('aria-expanded', 'false');
    expect(errors).toEqual([]);
  });

  for (const hydrated of [false, true]) {
    test(`reaches the last link of a long menu on a short screen (${hydrated ? 'hydrated' : 'unhydrated'})`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: 390, height: 360 });
      if (hydrated) await openSceneHydrated(page, 'long');
      else {
        await openServerRenderedPage(page, renderedScenes.get('long')!, {
          path: scenePath('long'),
        });
        await sceneToggle(page).click();
      }

      const last = scene(page).getByRole('link', { name: 'Section 20' });
      await last.scrollIntoViewIfNeeded();
      const [link, items] = await Promise.all([last.boundingBox(), scenePanel(page).boundingBox()]);
      // A gap of `--cinder-space-2` stays between the panel and the bottom of the screen.
      expect(360 - (items!.y + items!.height)).toBeCloseTo(8, 0);
      expect(link!.y + link!.height).toBeLessThanOrEqual(360);
      await last.click();
      await expect(page).toHaveURL(/#section-20$/u);
    });
  }

  for (const hydrated of [false, true]) {
    test(`draws no item borders in forced colors (${hydrated ? 'hydrated' : 'unhydrated'})`, async ({
      page,
    }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      if (hydrated) await openSceneHydrated(page, 'default');
      else {
        await openServerRenderedPage(page, renderedScenes.get('default')!, {
          path: scenePath('default'),
        });
        await sceneToggle(page).click();
      }

      const borders = await scenePanel(page)
        .locator('a')
        .evaluateAll((links) =>
          links.map((element) => {
            const style = getComputedStyle(element);
            return `${style.borderTopWidth} ${style.borderBottomWidth}`;
          }),
        );
      expect(borders).toEqual(['0px 0px', '0px 0px', '0px 0px']);
    });
  }

  test('keeps the current link underlined in a wide bar in forced colors', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await resizeAndSettle(page, { width: 1280, height: 800 });
    await openServerRenderedPage(page, renderedScenes.get('default')!, {
      path: scenePath('default'),
    });

    const line = await scene(page)
      .getByRole('link', { name: 'Product' })
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          width: Number.parseFloat(style.borderBottomWidth),
          color: style.borderBottomColor,
        };
      });
    expect(line.width).toBeGreaterThan(0);
    expect(line.color).not.toBe('rgba(0, 0, 0, 0)');
  });

  for (const theme of ['light', 'dark'] satisfies ServerRenderedTheme[]) {
    test(`marks the current row with the selected fill in ${theme}`, async ({ page }) => {
      await openServerRenderedPage(page, renderedScenes.get('default')!, {
        path: scenePath('default'),
        theme,
      });
      await sceneToggle(page).click();

      const current = scene(page).getByRole('link', { name: 'Product' });
      const selected = await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('div'));
        probe.style.background = 'var(--cinder-selected-background)';
        return getComputedStyle(probe).backgroundColor;
      });
      await expect(current).toHaveCSS('background-color', selected);
    });
  }
});

test.describe('wrapped links on touch', () => {
  test.use({ hasTouch: true });

  test('press areas are 44px tall and do not overlap', async ({ page }) => {
    await resizeAndSettle(page, PHONE);
    await openServerRenderedPage(page, renderedScenes.get('wrap-current')!, {
      path: scenePath('wrap-current'),
    });
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);

    const boxes = await page
      .getByRole('navigation', { name: 'Chapters' })
      .locator('a')
      .evaluateAll((links) =>
        links.map((element) => {
          const box = element.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: box.height };
        }),
      );
    const rows = [...new Set(boxes.map((box) => box.top))].toSorted(
      (first, second) => first - second,
    );
    expect(rows.length).toBeGreaterThan(1);
    for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
    for (let index = 1; index < rows.length; index += 1) {
      const above = boxes.find((box) => box.top === rows[index - 1])!;
      expect(rows[index]! - above.bottom).toBeGreaterThanOrEqual(8);
    }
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

type Shot = {
  name: string;
  scene: Scene;
  width: number;
  height?: number;
  hydrated?: boolean;
  closed?: boolean;
  focus?: boolean;
  forcedColors?: boolean;
  /** A button inside the open menu to press, to expand what it holds. */
  expand?: string;
  simulate?: 'no-anchor' | 'no-popover';
};

const SHOTS: Shot[] = [
  { name: 'flush-open-390-unhydrated', scene: 'flush', width: 390 },
  { name: 'flush-open-390-hydrated', scene: 'flush', width: 390, hydrated: true },
  { name: 'open-390-unhydrated', scene: 'default', width: 390 },
  { name: 'open-390-hydrated', scene: 'default', width: 390, hydrated: true },
  { name: 'open-320-unhydrated', scene: 'default', width: 320 },
  { name: 'open-320-hydrated', scene: 'default', width: 320, hydrated: true },
  { name: 'open-375-unhydrated', scene: 'default', width: 375 },
  { name: 'open-375-hydrated', scene: 'default', width: 375, hydrated: true },
  { name: 'no-anchor-simulated-390', scene: 'default', width: 390, simulate: 'no-anchor' },
  {
    name: 'no-popover-simulated-390',
    scene: 'default',
    width: 390,
    simulate: 'no-popover',
    closed: true,
  },
  { name: 'wrapped-current-320', scene: 'wrap-current', width: 320, closed: true },
  { name: 'wrapped-current-375', scene: 'wrap-current', width: 375, closed: true },
  { name: 'wrapped-current-390', scene: 'wrap-current', width: 390, closed: true },
  { name: 'keyboard-focus-390', scene: 'default', width: 390, hydrated: true, focus: true },
  { name: 'long-short-screen-unhydrated', scene: 'long', width: 390, height: 360 },
  { name: 'long-short-screen-hydrated', scene: 'long', width: 390, height: 360, hydrated: true },
  { name: 'dropdown-390', scene: 'dropdown', width: 390, hydrated: true },
  { name: 'mega-390', scene: 'mega', width: 390, hydrated: true },
  { name: 'mega-expanded-390', scene: 'mega', width: 390, hydrated: true, expand: 'Products' },
  { name: 'right-to-left-390', scene: 'right-to-left', width: 390, hydrated: true },
  { name: 'before-brand-390', scene: 'before-brand', width: 390, hydrated: true },
  { name: 'forced-colors-390', scene: 'default', width: 390, hydrated: true, forcedColors: true },
  { name: 'at-768', scene: 'default', width: 768, closed: true },
  { name: 'at-1920', scene: 'default', width: 1920, closed: true },
];

test.describe('open menu captures', () => {
  for (const theme of ['light', 'dark'] satisfies ServerRenderedTheme[]) {
    for (const shot of SHOTS) {
      test(`${shot.name} ${theme}`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, { width: shot.width, height: shot.height ?? 800 });
        if (shot.forcedColors) await page.emulateMedia({ forcedColors: 'active' });
        if (shot.simulate === 'no-anchor') await withoutAnchorPositioning(page);
        if (shot.simulate === 'no-popover') {
          await withoutSupport(
            page,
            /@supports\s+not\s*\(?\s*selector\(:popover-open\)\)?/gu,
            '@supports (display: block)',
          );
        }
        if (shot.hydrated) {
          const hydrating = await openHydrating(page, theme, shot.scene);
          await hydrating.hydrate();
        } else {
          await openServerRenderedPage(page, renderedScenes.get(shot.scene)!, {
            path: scenePath(shot.scene),
            theme,
          });
        }
        if (!shot.closed) {
          await sceneToggle(page).click();
          await expect(scenePanel(page)).toBeVisible();
        }
        if (shot.focus) await page.keyboard.press('Tab');
        if (shot.expand) {
          const trigger = scene(page).locator('summary', { hasText: shot.expand });
          await trigger.click();
          await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        }
        await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
        await capture(page, testInfo, `${shot.name}-${theme}`);
      });
    }

    test.describe('on touch', () => {
      test.use({ hasTouch: true });

      test(`wrapped links ${theme}`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, PHONE);
        await openServerRenderedPage(page, renderedScenes.get('wrap-current')!, {
          path: scenePath('wrap-current'),
          theme,
        });
        await capture(page, testInfo, `wrapped-touch-390-${theme}`);
      });
    });
  }
});
