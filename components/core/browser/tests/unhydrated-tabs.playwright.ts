/// <reference lib="dom" />
/**
 * COR-3464: every tab panel is in the server HTML, and on a page that is never hydrated a tab is a
 * link the browser follows into its `hidden="until-found"` panel. `server-rendered/tabs.svelte` is
 * served inside the fixture host's page with every script removed, once with JavaScript off and once
 * with it on, so nothing that only works with scripting disabled can pass.
 */

import { resolve } from 'node:path';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/tabs.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/tabs';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-tabs';
const FIRST = 'Two boxes are on the way.';
const SECOND = 'Placed on Monday, shipped on Tuesday.';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

const tab = (page: Page, name: string) => page.getByTestId('panels').getByRole('tab', { name });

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

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('serves every panel and shows the first', async ({ page }) => {
      await expect(page.getByText(FIRST)).toBeVisible();
      await expect(page.getByText(SECOND)).toHaveCount(1);
      await expect(page.getByText(SECOND)).toBeHidden();
    });

    for (const gesture of ['pointer', 'keyboard'] as const) {
      test(`a tab reveals its panel and scrolls to it by ${gesture}`, async ({ page }) => {
        if (gesture === 'pointer') await tab(page, 'History').click();
        else {
          await page.keyboard.press('Tab');
          await expect(tab(page, 'Summary')).toBeFocused();
          // Every enabled tab is a stop before the panel.
          await page.keyboard.press('Tab');
          await expect(tab(page, 'History')).toBeFocused();
          await page.keyboard.press('Enter');
        }
        await expect(page.getByText(SECOND)).toBeVisible();
        await expect(page.getByText(SECOND)).toBeInViewport();
        // Unhydrated, the first panel stays and the selected style does not move.
        await expect(page.getByText(FIRST)).toBeVisible();
        await expect(tab(page, 'Summary')).toHaveAttribute('aria-selected', 'true');
      });
    }

    test('a disabled tab is not a link', async ({ page }) => {
      await expect(tab(page, 'Billing')).toHaveAttribute('aria-disabled', 'true');
      await expect(tab(page, 'Billing')).not.toHaveAttribute('href');
    });

    test('a links bar is a list of links that scrolls sideways', async ({ page }) => {
      await resizeAndSettle(page, { width: 320, height: 800 });
      const bar = page.getByTestId('links');
      await expect(bar.getByRole('tab')).toHaveCount(0);
      await expect(bar.getByRole('tablist')).toHaveCount(0);
      await expect(bar.getByRole('listitem')).toHaveCount(5);
      await expect(bar.getByRole('link', { name: 'Overview' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      const overflow = await bar
        .locator('.cinder-tab-list')
        .evaluate((list) => list.scrollWidth - list.clientWidth);
      expect(overflow).toBeGreaterThan(0);

      await bar.getByRole('link', { name: 'Audit log' }).click();
      await expect(page).toHaveURL(/#audit-log$/);
    });
  });
}

test.describe('design review captures, unhydrated', () => {
  test.use({ javaScriptEnabled: false });

  for (const theme of ['light', 'dark'] satisfies ServerRenderedTheme[]) {
    for (const width of [320, 1280]) {
      test(`${theme} at ${width}px`, async ({ page }, testInfo) => {
        await resizeAndSettle(page, { width, height: 900 });
        await openServerRenderedPage(page, rendered, { path: PATH, theme });
        const name = `unhydrated-tabs-${theme}-${width}`;
        await capture(page, testInfo, `${name}-first`);

        await tab(page, 'History').click();
        await expect(page.getByText(SECOND)).toBeVisible();
        await capture(page, testInfo, `${name}-revealed`);
      });
    }
  }
});
