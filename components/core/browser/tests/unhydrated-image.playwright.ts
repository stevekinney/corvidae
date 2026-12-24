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
const PLACES = ['image', 'article-header', 'article-card', 'person-card'] as const;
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

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`unhydrated pictures in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await openLoadedPage(page, width, theme);
      await capture(page, testInfo, `unhydrated-${theme}-${width}`);
    });
  }
}
