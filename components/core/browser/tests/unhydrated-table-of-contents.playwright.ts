/// <reference lib="dom" />
/**
 * COR-3478: a collapsible TableOfContents works in server HTML that is never hydrated. The page is
 * served with every script removed, once with JavaScript off and once with it on, so a fix that
 * only works with scripting disabled fails. Each theme and width is kept as a full-page image,
 * one disclosure open and one closed, beside the sweep's captures for design review.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/unhydrated-table-of-contents.svelte', import.meta.url)
  .pathname;
const PATH = '/server-rendered/unhydrated-table-of-contents';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-table-of-contents';

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

for (const javaScriptEnabled of [false, true]) {
  test.describe(`with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('a person can open the list and follow a link', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      const navigation = page.getByRole('navigation', { name: 'Closed contents' });
      const summary = navigation.locator('summary');
      const link = navigation.getByRole('link', { name: 'Second section' });

      // The landmark wraps the disclosure and keeps its name, closed and open.
      await expect(navigation.locator('> details > summary')).toHaveText('Closed contents');
      await expect(summary).toBeVisible();
      await expect(link).toBeHidden();
      await summary.click();
      await expect(navigation).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(/#second$/);
      await expect(page.locator('#second')).toBeInViewport();
      // Following a link leaves it open.
      await expect(navigation.locator('details')).toHaveAttribute('open', '');
    });

    test('the list is open unless the caller closes it', async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
      const navigation = page.getByRole('navigation', { name: 'Open contents' });
      await expect(navigation.getByRole('link', { name: 'First section' })).toBeVisible();
      await navigation.locator('summary').click();
      await expect(navigation.getByRole('link', { name: 'First section' })).toBeHidden();
      await expect(navigation).toBeVisible();
    });
  });
}

test('the summary draws a chevron that mirrors right to left', async ({ page }) => {
  await openServerRenderedPage(page, rendered, { path: PATH });
  const summary = (name: string) =>
    page.getByRole('navigation', { name }).locator('details > summary');
  const chevron = (name: string) =>
    summary(name).evaluate((element) => {
      const style = getComputedStyle(element, '::before');
      // The rotation in degrees, read back from the computed matrix.
      const [cosine = 1, sine = 0] = style.transform.slice('matrix('.length).split(',').map(Number);
      return {
        marker: getComputedStyle(element).display === 'list-item',
        drawn: style.borderRightStyle,
        degrees: Math.round((Math.atan2(sine, cosine) * 180) / Math.PI),
      };
    });

  const drawn = { marker: false, drawn: 'solid' };
  expect(await chevron('Closed contents')).toEqual({ ...drawn, degrees: -45 });
  expect(await chevron('Open contents')).toEqual({ ...drawn, degrees: 45 });
  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  expect(await chevron('Closed contents')).toEqual({ ...drawn, degrees: 135 });
  expect(await chevron('Open contents')).toEqual({ ...drawn, degrees: 45 });
});

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 1280]) {
    test(`unhydrated contents in ${theme} at ${width}px`, async ({ page }, testInfo) => {
      await resizeAndSettle(page, { width, height: 900 });
      await openServerRenderedPage(page, rendered, { path: PATH, theme });
      await page.evaluate(() => document.fonts.ready);
      // `rootDir` is the repository: the config's `testDir`.
      const name = `unhydrated-contents-${theme}-${width}`;
      const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
      await page.screenshot({
        path,
        clip: { x: 0, y: 0, width, height: 450 },
        animations: 'disabled',
      });
      await testInfo.attach(name, { path, contentType: 'image/png' });
    });
  }
}
