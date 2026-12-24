/// <reference lib="dom" />
/**
 * COR-2445: a bottom bar of five tabs in a 320px wrapper never cuts a label. Before, the bar padded
 * 16px each side and each tab 8px, which left about 41px for a label in a 64px slot and the third
 * tab read "Revie...". Every label's `scrollWidth` must fit its `clientWidth`, read in one pass.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

test('five bottom tabs in a 320px bar show every label whole', async ({ page }) => {
  await resizeAndSettle(page, { width: 375, height: 800 });
  await page.goto(fixtureRoute('navigation-bar'), { waitUntil: 'load' });
  const host = page.locator('[data-testid="navigation-bar-five-tabs"]');
  await host.locator('[data-cinder-navigation-label]').first().waitFor();

  const read = await page.evaluate(() => {
    const wrapper = document.querySelector('[data-testid="navigation-bar-five-tabs"]');
    const labels = [...(wrapper?.querySelectorAll('[data-cinder-navigation-label]') ?? [])];
    return {
      width: wrapper?.getBoundingClientRect().width ?? 0,
      labels: labels.map((label) => ({
        text: label.textContent,
        scrollWidth: label.scrollWidth,
        clientWidth: label.clientWidth,
      })),
    };
  });

  expect(read.width).toBeLessThanOrEqual(322);
  expect(read.labels).toHaveLength(5);
  for (const label of read.labels) {
    expect(label.scrollWidth, `${label.text} is cut`).toBeLessThanOrEqual(label.clientWidth);
  }
});

test('bottom tabs set side by side draw no stacked-row divider', async ({ page }) => {
  await page.goto(fixtureRoute('navigation-bar'), { waitUntil: 'load' });
  const tabs = page.locator('[data-testid="navigation-bar-five-tabs"] .cinder-navigation-item');
  await expect(tabs).toHaveCount(5);
  // The shared row attachment still marks every tab but the last; the bar must not draw the mark.
  await expect(tabs.first()).toHaveAttribute('data-cinder-row-divider', '');

  const drawn = await tabs.evaluateAll((items) =>
    items.map((item) => getComputedStyle(item, '::after').content),
  );

  expect(drawn).toEqual(Array.from({ length: 5 }, () => 'none'));
});

test('a page that ends in a bottom bar is no taller than its screen (COR-3572)', async ({
  page,
}) => {
  await page.goto(fixtureRoute('navigation-bar'), { waitUntil: 'load' });
  const screen = page.locator('[data-testid="navigation-bar-page-end"]');
  await expect(screen.locator('.cinder-navigation-item')).toHaveCount(5);

  const heights = await screen.evaluate((element) => [element.scrollHeight, element.clientHeight]);
  expect(heights[0]).toBe(heights[1]);
});

test('divided={false} draws no line on the bar', async ({ page }) => {
  await page.goto(fixtureRoute('navigation-bar'), { waitUntil: 'load' });
  const bar = (testId: string) =>
    page.locator(`[data-testid="${testId}"] .cinder-navigation-bar[data-cinder-placement]`);

  await expect(bar('navigation-bar-page-end')).toHaveCSS('border-top-width', '0px');
  await expect(bar('navigation-bar-five-tabs')).toHaveCSS('border-top-width', '1px');
});

test('a focused bottom tab keeps its whole ring inside itself', async ({ page }) => {
  await page.goto(fixtureRoute('navigation-bar'), { waitUntil: 'load' });
  const tab = page
    .locator('[data-testid="navigation-bar-page-end"] .cinder-navigation-item')
    .first();
  await tab.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');

  await expect(tab).toBeFocused();
  await expect(tab).toHaveCSS('box-shadow', /inset$/);
  await page.emulateMedia({ forcedColors: 'active' });
  expect(
    await tab.evaluate((element) => parseFloat(getComputedStyle(element).outlineOffset)),
  ).toBeLessThan(0);
});
