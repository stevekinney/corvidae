/// <reference lib="dom" />
/**
 * COR-3465: `RelativeTime` draws a calendar date in server HTML that is never hydrated. The page is
 * served with every script removed. Each theme and width is kept as a full-page image beside the
 * sweep's captures for design review.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/unhydrated-relative-time.svelte', import.meta.url)
  .pathname;
const PATH = '/server-rendered/unhydrated-relative-time';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-relative-time';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`unhydrated dates in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await resizeAndSettle(page, { width, height: 900 });
      await openServerRenderedPage(page, rendered, { path: PATH, theme });
      const time = (place: string) => page.getByTestId(place).locator('time');
      await expect(time('default')).toHaveText('December 22, 2026');
      await expect(time('german')).toHaveText('22. Dezember 2026');
      await expect(time('zoned')).toHaveText('December 21, 2026');
      await expect(time('invalid')).toHaveText('');

      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      // `rootDir` is the repository: the config's `testDir`.
      const name = `unhydrated-${theme}-${width}`;
      const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    });
  }
}
