/// <reference lib="dom" />
/**
 * COR-3476: the browser requests the first source it supports and skips one whose `type` it cannot
 * decode. The page is server HTML with no script, so the choice is the browser's own. Each theme and
 * width is kept as a full-page image beside the sweep's captures for design review.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/image-sources.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/image-sources';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/image-sources';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** A 600 by 338 PNG with a band across the middle, so a capture shows a loaded picture. */
function testPattern(): Buffer {
  const png = new PNG({ width: 600, height: 338 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const shade = y > 120 && y < 220 ? 32 : 200;
      png.data.set([shade, shade, shade, 255], (png.width * y + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

/** Opens the page, answering each picture request, and returns the file names requested. */
async function openProbedPage(
  page: Page,
  width: number,
  theme: ServerRenderedTheme,
): Promise<string[]> {
  const requested: string[] = [];
  const body = testPattern();
  await page.route('**/probe/*', (route) => {
    requested.push(new URL(route.request().url()).pathname.split('/').at(-1)!);
    return route.fulfill({ status: 200, contentType: 'image/png', body });
  });
  await resizeAndSettle(page, { width, height: 900 });
  await openServerRenderedPage(page, rendered, { path: PATH, theme });
  await expect
    .poll(() =>
      page
        .locator('img.cinder-image__img')
        .evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0),
    )
    .toBe(true);
  return requested;
}

test.use({ javaScriptEnabled: false });

test('requests the first supported source and skips an unsupported type', async ({ page }) => {
  const requested = await openProbedPage(page, 1280, 'light');

  expect(requested).toEqual(['first.png']);
  await expect(page.locator('img.cinder-image__img')).toHaveJSProperty(
    'currentSrc',
    new URL('/probe/first.png', page.url()).href,
  );
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`image with sources in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await openProbedPage(page, width, theme);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      // `rootDir` is the repository: the config's `testDir`.
      const name = `sources-${theme}-${width}`;
      const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    });
  }
}
