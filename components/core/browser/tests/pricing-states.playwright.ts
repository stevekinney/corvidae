/// <reference lib="dom" />
/**
 * COR-3566: every pricing state at 320, 768 and 1280 pixels in light and dark. Each state is
 * captured, nothing overflows sideways or is clipped, and axe reports no violation.
 */

import { runAxe } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const WIDTHS = [320, 768, 1280] as const;
const VIEWPORTS = { 320: 'mobile', 768: 'tablet', 1280: 'desktop' } as const;
const THEMES = ['light', 'dark'] as const;
const STATES = [
  'card-form',
  'comparison-form',
  'summary-active',
  'summary-ending',
  'summary-payment-problem',
  'summary-processing',
  'summary-ended',
  'summary-none',
  'summary-none-link',
  'summary-none-form',
  'long-names',
  'prompt-block-link',
  'prompt-block-form',
  'prompt-row-link',
  'prompt-row-form',
];

/** Elements that leave the viewport sideways or hide part of their own text. */
function clipped(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width) found.push('the page scrolls sideways');
    for (const element of document.querySelectorAll<HTMLElement>('[data-state] *')) {
      // Text for assistive technology only is clipped on purpose.
      if (element.closest('.cinder-sr-only, .cinder-visually-hidden, caption, svg')) continue;
      const box = element.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const style = getComputedStyle(element);
      const name = `${element.closest('[data-state]')?.getAttribute('data-state')}: ${element.tagName}.${element.className}`;
      if (box.right > width + 0.5 || box.left < -0.5) found.push(`${name} leaves the viewport`);
      const hides = style.overflowX !== 'visible' || style.overflowY !== 'visible';
      if (
        hides &&
        (element.scrollWidth > element.clientWidth + 1 ||
          element.scrollHeight > element.clientHeight + 1)
      ) {
        found.push(`${name} clips its content`);
      }
    }
    return found;
  });
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    test(`pricing states at ${width} in ${theme}`, async ({ page }, testInfo) => {
      await page.goto(fixtureRoute('pricing-states'), { waitUntil: 'load' });
      await page.evaluate((name) => {
        const root = document.documentElement;
        root.dataset['theme'] = name;
        root.dataset['cinderTheme'] = name;
        root.style.colorScheme = name;
      }, theme);
      await resizeAndSettle(page, { width, height: 900 });

      for (const state of STATES) {
        const region = page.locator(`[data-state="${state}"]`);
        await expect(region).toBeVisible();
        await testInfo.attach(`${state}-${width}-${theme}`, {
          body: await region.screenshot(),
          contentType: 'image/png',
        });
      }

      expect(await clipped(page)).toEqual([]);

      const buckets = await runAxe(page, {
        slug: 'pricing-states',
        theme,
        viewport: VIEWPORTS[width],
        fixture: 'assertion',
      });
      expect(Object.values(buckets).flat()).toEqual([]);
    });
  }
}
