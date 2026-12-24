/// <reference lib="dom" />
/**
 * COR-3458: `Image` shows its picture in server HTML that is never hydrated, on its own and inside
 * ArticleHeader, ArticleCard and PersonCard. The page is served with every script removed, once with
 * JavaScript off and once with it on, so a fix that only works with scripting disabled fails. Each
 * theme and width is kept as a full-page image beside the sweep's captures for design review.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { resolve } from 'node:path';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/unhydrated-image.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/unhydrated-image';
const PLACES = [
  'image',
  'article-header',
  'article-card',
  'article-card-horizontal',
  'person-card',
] as const;
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-image';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** Opens the server HTML and waits for every picture to load, so opacity is all that is left. */
async function openLoadedPage(
  page: Page,
  width: number,
  theme: ServerRenderedTheme,
): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await openServerRenderedPage(page, rendered, { path: PATH, theme });
  for (const place of PLACES) {
    const picture = page.getByTestId(place).locator('img.cinder-image__img');
    await expect(picture).toHaveCount(1);
    await picture.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        picture.evaluate(
          (element: HTMLImageElement) => element.complete && element.naturalWidth > 0,
        ),
      )
      .toBe(true);
  }
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
  });
  // `rootDir` is the repository: the config's `testDir`.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('every picture is opaque in server HTML that is never hydrated', async ({ page }) => {
      await openLoadedPage(page, 1280, 'light');
      await expect(page.locator('[data-cinder-loading]')).toHaveCount(0);
      for (const place of PLACES) {
        await expect(page.getByTestId(place).locator('img.cinder-image__img')).toHaveCSS(
          'opacity',
          '1',
        );
      }
    });
  });
}

// COR-3527: the hairline is an overlay over the frame, so its corners have to be the frame's.
const FRAMES = [
  { name: 'square', place: 'image', radius: '0px' },
  { name: 'rounded article header', place: 'article-header' },
  { name: 'rounded portrait', place: 'person-card' },
  { name: 'fully round', place: 'image', radius: '9999px' },
] as const;

for (const frame of FRAMES) {
  test(`the hairline follows a ${frame.name} frame's corners`, async ({ page }) => {
    await openLoadedPage(page, 1280, 'light');
    const radii = await page
      .getByTestId(frame.place)
      .locator('.cinder-image')
      .evaluate(
        (element: HTMLElement, radius) => {
          if (radius !== null) element.style.borderRadius = radius;
          const corners = (style: CSSStyleDeclaration) => [
            style.borderTopLeftRadius,
            style.borderTopRightRadius,
            style.borderBottomRightRadius,
            style.borderBottomLeftRadius,
          ];
          return {
            frame: corners(getComputedStyle(element)),
            overlay: corners(getComputedStyle(element, '::after')),
          };
        },
        'radius' in frame ? frame.radius : null,
      );
    if (!('radius' in frame)) expect(radii.frame[0]).not.toBe('0px');
    expect(radii.overlay).toEqual(radii.frame);
  });
}

// The card clips its picture to its own corners, so the picture and its hairline take the inner
// radius at each one they meet: the top two stacked, the start two with the picture at the side.
const CARD_PICTURES = [
  { place: 'article-card', rounded: [true, true, false, false] },
  { place: 'article-card-horizontal', rounded: [true, false, false, true] },
] as const;

for (const card of CARD_PICTURES) {
  test(`the hairline follows the corners of an ${card.place}`, async ({ page }) => {
    await openLoadedPage(page, 1280, 'light');
    const radii = await page
      .getByTestId(card.place)
      .locator('.cinder-image')
      .evaluate((image: HTMLElement) => {
        const corners = (style: CSSStyleDeclaration) => [
          style.borderTopLeftRadius,
          style.borderTopRightRadius,
          style.borderBottomRightRadius,
          style.borderBottomLeftRadius,
        ];
        const article = image.closest('article')!;
        const outer = getComputedStyle(article);
        const inner = parseFloat(outer.borderTopLeftRadius) - parseFloat(outer.borderTopWidth);
        return { inner: `${inner}px`, overlay: corners(getComputedStyle(image, '::after')) };
      });
    expect(radii.overlay).toEqual(card.rounded.map((rounded) => (rounded ? radii.inner : '0px')));
    // Right to left, the card's start side is its right one.
    await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
    const mirrored = await page
      .getByTestId(card.place)
      .locator('.cinder-image')
      .evaluate((image) => {
        const style = getComputedStyle(image, '::after');
        return [
          style.borderTopRightRadius,
          style.borderTopLeftRadius,
          style.borderBottomLeftRadius,
          style.borderBottomRightRadius,
        ];
      });
    expect(mirrored).toEqual(card.rounded.map((rounded) => (rounded ? radii.inner : '0px')));
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`unhydrated pictures in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await openLoadedPage(page, width, theme);
      await capture(page, testInfo, `unhydrated-${theme}-${width}`);
    });
  }
}
