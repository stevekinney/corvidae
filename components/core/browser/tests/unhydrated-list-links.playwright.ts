/// <reference lib="dom" />
/**
 * COR-3467: on a page that is never hydrated, a LoadMore with an `href` and a Table with
 * `sortLinks` still page and sort, because both are links. `server-rendered/list-links.svelte` is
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

const SOURCE = new URL('./server-rendered/list-links.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/list-links';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-list-links';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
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

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    test('the load-more link navigates', async ({ page }) => {
      await page.getByTestId('link').getByRole('link', { name: 'Load more' }).click();
      await expect(page).toHaveURL(/#page-2$/);
    });

    test('the header sort link navigates to the next direction', async ({ page }) => {
      await resizeAndSettle(page, { width: 1280, height: 800 });
      const header = page.getByTestId('table').getByRole('columnheader', { name: /Name/ });
      await expect(header).toHaveAttribute('aria-sort', 'ascending');
      await header.getByRole('link', { name: 'Name', exact: true }).click();
      await expect(page).toHaveURL(/#sort-name-down$/);
    });

    test('the stacked form lists the sorts as links, the current one marked', async ({ page }) => {
      await resizeAndSettle(page, { width: 320, height: 800 });
      const table = page.getByTestId('table');
      const list = table.getByRole('list', { name: 'Sort by' });
      await expect(list).toBeVisible();
      await expect(table.getByRole('combobox')).toHaveCount(0);
      await expect(list.getByRole('link', { name: 'Name, A to Z' })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await list.getByRole('link', { name: 'Name, Z to A' }).click();
      await expect(page).toHaveURL(/#sort-name-down$/);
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
        await capture(page, testInfo, `unhydrated-list-links-${theme}-${width}`);
      });
    }
  }
});
