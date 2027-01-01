/// <reference lib="dom" />
/**
 * COR-3657: a page that is never hydrated reaches every `Carousel` slide by scrolling, and a
 * `SegmentedControl` used as tabs reaches every panel by following a link. The server HTML of
 * `server-rendered/carousel-and-segments.svelte` is served with every script removed, once with
 * JavaScript off and once with it on. The hydrated cases use that same document and add the client
 * build afterwards, so what a person did first is still there when the script arrives.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  fetchHostPage,
  openServerRenderedPage,
  renderServerPage,
  serverRenderedPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/carousel-and-segments.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/carousel-and-segments';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-carousel-and-segments';
const SLIDES = ['One', 'Two', 'Three', 'Four'];
const DESKTOP = { width: 1280, height: 900 };

let rendered: ServerRenderedPage;
/** The same page with the summary panel far below the tabs, so a jump that is lost shows. */
let distant: ServerRenderedPage;

/** The client build of `hydrate-carousel-and-segments.ts`: its script and the styles it brings. */
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-carousel-'));
  try {
    const entry = new URL('./server-rendered/hydrate-carousel-and-segments.ts', import.meta.url)
      .pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  distant = serverRenderedPage(
    await fetchHostPage(),
    rendered.body,
    '<style>#panel-summary { margin-block: 100vh 200vh; }</style>',
  );
  clientOutputs = await buildHydration();
});

/** The server page, and a `hydrate` that adds the script to the very document that was served. */
async function openHydratable(page: Page, theme?: ServerRenderedTheme, hash = '') {
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await openServerRenderedPage(page, rendered, { path: PATH, ...(theme ? { theme } : {}) });
  for (const url of styles) await page.addStyleTag({ url });
  if (hash) await page.evaluate((value) => (location.hash = value), hash);

  return async function hydrate(): Promise<void> {
    await page.addScriptTag({
      url: '/hydrate-carousel-and-segments.js',
      type: 'module',
    });
    await expect(page.locator('body[data-hydrated]')).toBeVisible();
  };
}

const carousel = (page: Page, name: string) => page.getByTestId(name);
const viewport = (page: Page, name: string) =>
  carousel(page, name).locator('.cinder-carousel__viewport');
const slide = (page: Page, name: string, index: number) =>
  carousel(page, name).locator('.cinder-carousel__slide').nth(index);
const tabs = (page: Page) => page.getByTestId('tabs');
const tab = (page: Page, name: string) => tabs(page).getByRole('tab', { name, exact: true });
const scrollLeftOf = (locator: Locator) => locator.evaluate((element) => element.scrollLeft);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

/** The room a scrollbar takes from the viewport's height: none where scrollbars are drawn over. */
const scrollbarRoom = (locator: Locator) =>
  locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    return (element as HTMLElement).offsetHeight - element.clientHeight - borders;
  });

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled, viewport: DESKTOP });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('no slide is inert, hidden from assistive technology or collapsed', async ({ page }) => {
      const slides = page.locator('.cinder-carousel__slide');
      await expect(slides).toHaveCount(SLIDES.length * 3);
      await expect(page.locator('.cinder-carousel__slide[inert]')).toHaveCount(0);
      await expect(page.locator('.cinder-carousel__slide[aria-hidden]')).toHaveCount(0);
      await expect(page.locator('.cinder-carousel__slide[data-cinder-collapsed]')).toHaveCount(0);
    });

    for (const gesture of ['the wheel', 'the arrow keys'] as const) {
      test(`${gesture} brings every slide into view`, async ({ page }) => {
        const row = viewport(page, 'single');
        const width = await row.evaluate((element) => element.clientWidth);
        await expect(slide(page, 'single', 0)).toBeInViewport({ ratio: 0.9 });
        for (let index = 1; index < SLIDES.length; index += 1) {
          if (gesture === 'the wheel') {
            await row.hover();
            await page.mouse.wheel(width, 0);
          } else {
            await row.focus();
            await page.keyboard.press('ArrowRight');
          }
          // The row snaps to the slide before the next gesture, or the two would be one.
          await expect.poll(() => scrollLeftOf(row)).toBeCloseTo(index * width, -1);
          // Its words, not its box: a collapsed slide has a box in view and draws nothing.
          await expect(slide(page, 'single', index).getByText('Slide')).toBeInViewport();
        }
      });
    }

    test('a link in a later slide takes focus with Tab', async ({ page, browserName }) => {
      await viewport(page, 'single').focus();
      await page.keyboard.press('Tab');
      // Firefox makes a box that scrolls a stop of its own, and the second slide is one.
      if (browserName === 'firefox') {
        await expect(slide(page, 'single', 1)).toBeFocused();
        await page.keyboard.press('Tab');
      }
      await expect(carousel(page, 'single').getByRole('link', { name: 'Open Two' })).toBeFocused();
      await expect(slide(page, 'single', 1)).toBeInViewport();
    });

    test('the viewport shows its native scrollbar', async ({ page, browserName }) => {
      for (const name of ['single', 'multiple', 'automatic']) {
        // The one rule that hides it matches a viewport without this attribute.
        await expect(viewport(page, name)).toHaveAttribute('data-cinder-unhydrated');
        // Headless Firefox computes `none` for every box, one set to `auto` included.
        if (browserName === 'firefox') continue;
        await expect(viewport(page, name)).toHaveCSS('scrollbar-width', 'auto');
      }
    });

    test('a taller slide outside the first view scrolls inside its own box', async ({ page }) => {
      for (const name of ['single', 'multiple']) {
        // The last slide is short and the tall second one decides nothing until it is in view.
        const later = slide(page, name, name === 'single' ? 1 : 3);
        const row = await boxOf(viewport(page, name));
        const box = await boxOf(later);
        expect(box.height).toBeLessThanOrEqual(row.height);
      }
      const tall = slide(page, 'single', 1);
      expect(
        await tall.evaluate((element) => element.scrollHeight - element.clientHeight),
      ).toBeGreaterThan(100);
      // A row of `auto` slides is as tall as its tallest.
      const automatic = await boxOf(viewport(page, 'automatic'));
      expect(automatic.height).toBeGreaterThan(296);
    });

    test('a tab with a panel is a link to it, and one without is not', async ({ page }) => {
      // By selector: headless Firefox never answers a property read with JavaScript off.
      await expect(tabs(page).getByRole('tab')).toHaveCount(5);
      await expect(tabs(page).locator('a[role="tab"]')).toHaveCount(5);
      for (const name of ['Editor', 'Diff', 'Summary']) {
        await expect(tab(page, name)).toHaveAttribute('href', `#panel-${name.toLowerCase()}`);
      }
      for (const name of ['No panel', 'Closed']) {
        await expect(tab(page, name)).not.toHaveAttribute('href');
      }
    });

    for (const gesture of ['pointer', 'keyboard'] as const) {
      test(`a tab shows its panel and scrolls to it by ${gesture}`, async ({ page }) => {
        const panel = tabs(page).getByText('Summary panel.');
        await expect(panel).toBeHidden();
        if (gesture === 'pointer') await tab(page, 'Summary').click();
        else {
          await tab(page, 'Editor').focus();
          await page.keyboard.press('Tab');
          await expect(tab(page, 'Diff')).toBeFocused();
          await page.keyboard.press('Tab');
          await expect(tab(page, 'Summary')).toBeFocused();
          await page.keyboard.press('Enter');
        }
        await expect(panel).toBeVisible();
        await expect(panel).toBeInViewport();
        await expect(tabs(page).getByText('Editor panel.')).toBeVisible();
      });

      // COR-3765: a scroll that focus had started, still going on, swallowed the jump to the panel.
      test(`a tab followed by ${gesture} right after focus moved lands on a distant panel`, async ({
        page,
      }) => {
        await openServerRenderedPage(page, distant, { path: `${PATH}-distant` });
        await tab(page, 'Diff').focus();
        if (gesture === 'pointer') {
          // By coordinates: `click()` waits for the page to rest, and a person does not.
          const box = await boxOf(tab(page, 'Summary'));
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        } else {
          // The cause itself: with a smooth page, what follows depends on when the key is pressed.
          await expect(page.locator('html')).toHaveCSS('scroll-behavior', 'auto');
          await page.keyboard.press('Tab');
          await expect(tab(page, 'Summary')).toBeFocused();
          await page.keyboard.press('Enter');
        }
        const panel = tabs(page).getByText('Summary panel.');
        const distanceFromTop = async () => {
          const box = await boxOf(panel);
          return Math.abs(box.y);
        };
        await expect.poll(distanceFromTop).toBeLessThan(1);
      });
    }
  });
}

test.describe('hydration', () => {
  test.use({ viewport: DESKTOP });

  test('a row nobody scrolled keeps its box, and a mounted row hides its scrollbar', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    const before: Record<string, { box: Awaited<ReturnType<typeof boxOf>>; room: number }> = {};
    for (const name of ['single', 'multiple']) {
      before[name] = {
        box: await boxOf(carousel(page, name).locator('.cinder-carousel')),
        room: await scrollbarRoom(viewport(page, name)),
      };
    }

    await hydrate();

    for (const name of ['single', 'multiple']) {
      await expect(viewport(page, name)).toHaveCSS('scrollbar-width', 'none');
      const { box, room } = before[name]!;
      const after = await boxOf(carousel(page, name).locator('.cinder-carousel'));
      expect(after.width).toBeCloseTo(box.width, 0);
      // Each carousel above also gave up its scrollbar, so only the height is compared.
      expect(after.height).toBeCloseTo(box.height - room, 0);
      await expect(slide(page, name, 3)).toHaveAttribute('data-cinder-collapsed', '');
      await expect(carousel(page, name).getByTestId('changes')).toHaveText('[]');
    }
  });

  test('an auto row keeps its height, and the slides in view stay in view and usable', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    const row = viewport(page, 'automatic');
    const height = async () => {
      const box = await boxOf(row);
      return box.height - (await scrollbarRoom(row));
    };
    const before = await height();

    await hydrate();

    expect(await height()).toBeCloseTo(before, 0);
    const slides = carousel(page, 'automatic').locator('.cinder-carousel__slide');
    await expect(slides.and(page.locator('[data-cinder-collapsed], [inert]'))).toHaveCount(0);
    await expect(slide(page, 'automatic', 1)).toBeInViewport();
    const link = carousel(page, 'automatic').getByRole('link', { name: 'Open Two' });
    await row.focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
  });

  test('a focused slide is ringed inside its edge, and the row takes its focus at mount', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    const focused = slide(page, 'single', 1);
    await viewport(page, 'single').focus();
    // Firefox focuses a scrolling slide by itself; the others are told to, to reach the same state.
    await focused.evaluate((element: HTMLElement) => {
      element.tabIndex = -1;
      element.focus();
    });
    await expect(focused).toBeFocused();
    await expect(focused).toHaveCSS('outline-style', 'solid');
    expect(
      await focused.evaluate((element) => parseFloat(getComputedStyle(element).outlineOffset)),
    ).toBeLessThan(0);

    await hydrate();

    await expect(viewport(page, 'single')).toBeFocused();
    await expect(carousel(page, 'single').getByTestId('index')).toHaveText('1');
  });

  test('a row scrolled to another slide keeps it and reports it once', async ({ page }) => {
    const hydrate = await openHydratable(page);
    const row = viewport(page, 'single');
    await row.evaluate((element) => element.scrollTo({ left: element.clientWidth * 2 }));
    await expect.poll(() => scrollLeftOf(row)).toBeGreaterThan(0);
    const scrolled = await scrollLeftOf(row);

    await hydrate();

    const section = carousel(page, 'single');
    await expect(section.getByTestId('index')).toHaveText('2');
    await expect(section.getByTestId('changes')).toHaveText('[2]');
    await expect(slide(page, 'single', 2)).not.toHaveAttribute('inert');
    await expect(slide(page, 'single', 0)).toHaveAttribute('inert', '');
    await expect.poll(() => scrollLeftOf(row)).toBeCloseTo(scrolled, 0);
  });

  test('a focused link in a later slide keeps focus and its slide becomes current', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    const link = carousel(page, 'single').getByRole('link', { name: 'Open Two' });
    await link.focus();

    await hydrate();

    await expect(link).toBeFocused();
    await expect(carousel(page, 'single').getByTestId('index')).toHaveText('1');
    await expect(carousel(page, 'single').getByTestId('changes')).toHaveText('[1]');
    await expect(slide(page, 'single', 1)).not.toHaveAttribute('inert');
  });

  test('the tab whose panel the address names is selected and reported once', async ({ page }) => {
    const hydrate = await openHydratable(page);
    await tab(page, 'Summary').click();
    await expect(page).toHaveURL(/#panel-summary$/);

    await hydrate();

    await expect(tab(page, 'Summary')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'Editor')).toHaveAttribute('aria-selected', 'false');
    await expect(tabs(page).getByTestId('selections')).toHaveText('["summary"]');
    await expect(tabs(page).getByText('Summary panel.')).toBeVisible();
    await expect(tabs(page).getByText('Editor panel.')).toBeHidden();
  });

  test('forced colors keeps a hovered tab in the button colour', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    const hydrate = await openHydratable(page);
    await hydrate();
    const colour = (name: string) =>
      tab(page, name).evaluate((element) => getComputedStyle(element).color);
    const idle = await colour('Summary');
    await tab(page, 'Diff').hover();
    await expect.poll(() => colour('Diff')).toBe(idle);
  });

  test('tabs have one stop, arrows, Enter and Space, and leave the address alone', async ({
    page,
  }) => {
    const hydrate = await openHydratable(page);
    await hydrate();
    const list = tabs(page).getByRole('tablist');
    await expect(list.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    await expect(tab(page, 'Editor')).toHaveAttribute('tabindex', '0');

    await tab(page, 'Editor').focus();
    for (const name of ['Diff', 'Summary', 'No panel', 'Editor']) {
      await page.keyboard.press('ArrowRight');
      await expect(tab(page, name)).toBeFocused();
      await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
      await expect(list.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    }

    for (const key of ['Enter', 'Space']) {
      for (const name of ['Diff', 'No panel', 'Editor']) {
        await tab(page, name).focus();
        await page.keyboard.press(key);
        await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
      }
    }
    await tab(page, 'Summary').click();
    await expect(tab(page, 'Summary')).toHaveAttribute('aria-selected', 'true');
    expect(new URL(page.url()).hash).toBe('');
  });

  test('a click with a modifier key is left to the browser', async ({ page }) => {
    const hydrate = await openHydratable(page);
    await hydrate();
    // Read the click after every handler of the component has had it, then stop it: a headless
    // Chromium can open the background tab and never report it, so no tab is opened here.
    await page.evaluate(() =>
      window.addEventListener(
        'click',
        (event) => {
          document.body.dataset['leftToBrowser'] = String(!event.defaultPrevented);
          event.preventDefault();
        },
        { once: true },
      ),
    );

    await expect(tab(page, 'Diff')).toHaveAttribute('href', '#panel-diff');
    await tab(page, 'Diff').click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('body')).toHaveAttribute('data-left-to-browser', 'true');
    await expect(tab(page, 'Editor')).toHaveAttribute('aria-selected', 'true');
  });
});

/** A full-page image for design review, in the folder the browser workflow uploads. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

test.describe('design review captures', () => {
  for (const theme of ['light', 'dark'] satisfies ServerRenderedTheme[]) {
    for (const width of [320, 390, 1280]) {
      for (const variant of ['left to right', 'right to left', 'forced colors'] as const) {
        test(`${theme} at ${width}px, ${variant}`, async ({ page }, testInfo) => {
          await resizeAndSettle(page, { width, height: 900 });
          if (variant === 'forced colors') await page.emulateMedia({ forcedColors: 'active' });
          const hydrate = await openHydratable(page, theme);
          if (variant === 'right to left') {
            await page.locator('html').evaluate((element) => element.setAttribute('dir', 'rtl'));
          }
          const name = `${theme}-${width}-${variant.replaceAll(' ', '-')}`;
          await capture(page, testInfo, `${name}-unhydrated`);
          await hydrate();
          await capture(page, testInfo, `${name}-hydrated`);
        });
      }
    }
  }
});
