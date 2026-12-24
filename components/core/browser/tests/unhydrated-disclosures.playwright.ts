/// <reference lib="dom" />
/**
 * COR-3463: closed Accordion, Collapsible and Faq content is in the server HTML, and native
 * `<details>` opens it on a page that is never hydrated. `server-rendered/disclosures.svelte` is
 * served inside the fixture host's page with every script removed, once with JavaScript off and
 * once with it on, so nothing that only works with scripting disabled can pass.
 */

import { resolve } from 'node:path';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
  type ServerRenderedTheme,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/disclosures.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/disclosures';
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/unhydrated-disclosures';
const CLOSED_TEXT = [
  'Orders ship in two days.',
  'Returns are free for thirty days.',
  'Order 1042 has two boxes.',
  'Yes, for fourteen days.',
];

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

/** The `<details>` whose summary reads `title`, inside the named block. */
function item(page: Page, block: string, title: string): { details: Locator; summary: Locator } {
  const details = page
    .getByTestId(block)
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: title }) });
  return { details, summary: details.locator(':scope > summary') };
}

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

    test('serves closed content and hides it', async ({ page }) => {
      for (const text of CLOSED_TEXT) {
        await expect(page.getByText(text)).toHaveCount(1);
        await expect(page.getByText(text)).toBeHidden();
      }
    });

    for (const [block, title, text] of [
      ['accordion', 'Shipping', 'Orders ship in two days.'],
      ['collapsible', 'Order details', 'Order 1042 has two boxes.'],
      ['faq', 'Is there a free trial?', 'Yes, for fourteen days.'],
    ] as const) {
      test(`opens and closes ${block} by pointer, Enter and Space`, async ({ page }) => {
        const { summary } = item(page, block, title);
        const content = page.getByText(text);

        await summary.click();
        await expect(content).toBeVisible();
        await summary.click();
        await expect(content).toBeHidden();

        for (const key of ['Enter', 'Space']) {
          await summary.focus();
          await page.keyboard.press(key);
          await expect(content).toBeVisible();
          await page.keyboard.press(key);
          await expect(content).toBeHidden();
        }
      });
    }

    test('a single-open accordion closes the open item', async ({ page }) => {
      const shipping = item(page, 'accordion', 'Shipping');
      const returns = item(page, 'accordion', 'Returns');

      await shipping.summary.click();
      await returns.summary.click();

      await expect(returns.details).toHaveAttribute('open', '');
      await expect(shipping.details).not.toHaveAttribute('open');
      await expect(page.getByText('Orders ship in two days.')).toBeHidden();
    });

    test('a disabled item cannot be opened by pointer or keyboard', async ({ page }) => {
      for (const [block, title] of [
        ['accordion', 'Warranty'],
        ['collapsible', 'Locked section'],
      ] as const) {
        const { details, summary } = item(page, block, title);
        await expect(summary).toHaveAttribute('aria-disabled', 'true');
        const box = await summary.boundingBox();
        expect(box).not.toBeNull();
        await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
        await expect(details).not.toHaveAttribute('open');
      }

      // Tab through every stop on the page: neither disabled summary is one of them.
      const stops = await page.locator('summary').count();
      for (let index = 0; index <= stops; index += 1) {
        await page.keyboard.press('Tab');
        await expect(page.locator('summary[aria-disabled="true"]:focus')).toHaveCount(0);
      }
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
        const name = `unhydrated-disclosures-${theme}-${width}`;
        await capture(page, testInfo, `${name}-closed`);

        // By key, not click: with scripting off, Playwright's wait for a still element can outlast
        // the test once the first panels have slid open, though the box no longer moves. Clicks
        // are tested above, each on a fresh page.
        for (const [block, title] of [
          ['accordion', 'Shipping'],
          ['collapsible', 'Order details'],
          ['faq', 'Is there a free trial?'],
        ] as const) {
          await item(page, block, title).summary.focus();
          await page.keyboard.press('Enter');
        }
        await expect(page.getByText('Orders ship in two days.')).toBeVisible();
        // The panels slide open, and a screenshot does not finish a `::details-content` transition.
        await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
        await capture(page, testInfo, `${name}-open`);
      });
    }
  }
});
