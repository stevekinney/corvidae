/// <reference lib="dom" />
/**
 * A PayloadInspector's one-line summary wraps at the card's width instead of cutting a value at an
 * ellipsis. Measured on the `payload-inspector` assertion fixture with `?summaryWrap=1`, which adds
 * three cards holding `{ url, width, height }` (the inline layout) in a 180px, a 343px and a 600px
 * column, without touching the default fixture's baselines.
 *
 * Pinned values: the issue asks for the 600px card's line and pair rects, and the header's
 * rects, to equal their values at 188c8d52af within 0.5px. Those need a browser at that commit, so
 * they are not recorded here; the 600px test holds the line to the relation that does not depend on
 * them (one line, every value inside it) and the coordinator pins the values from CI.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

import { setFixtureWidth } from './layout-fixture.ts';

const configurations = [
  { name: '320px', viewport: { width: 320, height: 800 }, touch: false },
  { name: '375px with touch', viewport: { width: 375, height: 800 }, touch: true },
  { name: '1280px', viewport: { width: 1280, height: 800 }, touch: false },
];

async function readSummary(page: import('@playwright/test').Page, width: number) {
  await page.goto(`${fixtureRoute('payload-inspector')}&summaryWrap=1`, { waitUntil: 'load' });
  const card = page.locator(`[data-testid="summary-wrap-${width}"]`);
  await card.waitFor({ state: 'visible' });
  await setFixtureWidth(card, `${width}px`);
  return card.evaluate((element) => {
    const line = element.querySelector('.cinder-payload-inspector__inline')!;
    const lineBox = line.getBoundingClientRect();
    const style = getComputedStyle(line);
    const lineHeight = Number.parseFloat(style.lineHeight);
    return {
      scrollWidth: line.scrollWidth,
      clientWidth: line.clientWidth,
      height: lineBox.height,
      lineHeight: Number.isNaN(lineHeight) ? Number.parseFloat(style.fontSize) * 1.2 : lineHeight,
      line: { left: lineBox.left, right: lineBox.right },
      values: Array.from(line.querySelectorAll('.cinder-payload-inspector__inline-value')).map(
        (value) => {
          const box = value.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            textOverflow: getComputedStyle(value).textOverflow,
          };
        },
      ),
    };
  });
}

for (const { name, viewport, touch } of configurations) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test('in a 180px card every pair is fully visible and the line wraps', async ({ page }) => {
      const read = await readSummary(page, 180);
      expect(read.scrollWidth).toBeLessThanOrEqual(read.clientWidth);
      expect(read.values).toHaveLength(3);
      for (const value of read.values) {
        expect(value.left).toBeGreaterThanOrEqual(read.line.left - 0.5);
        expect(value.right).toBeLessThanOrEqual(read.line.right + 0.5);
        expect(value.textOverflow).toBe('clip');
      }
      expect(read.height).toBeGreaterThan(read.lineHeight);
    });
  });
}

test.describe('at 375px with touch, in a 343px card', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

  test('every pair is fully visible', async ({ page }) => {
    const read = await readSummary(page, 343);
    expect(read.scrollWidth).toBeLessThanOrEqual(read.clientWidth);
    for (const value of read.values) {
      expect(value.left).toBeGreaterThanOrEqual(read.line.left - 0.5);
      expect(value.right).toBeLessThanOrEqual(read.line.right + 0.5);
      expect(value.textOverflow).toBe('clip');
    }
  });
});

test('a line that fits stays one line in a 600px card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const read = await readSummary(page, 600);
  expect(read.height).toBeLessThanOrEqual(read.lineHeight + 0.5);
  expect(read.scrollWidth).toBeLessThanOrEqual(read.clientWidth);
  for (const value of read.values) {
    expect(value.left).toBeGreaterThanOrEqual(read.line.left - 0.5);
    expect(value.right).toBeLessThanOrEqual(read.line.right + 0.5);
  }
});

test('the header row keeps its count, Copy and switch on one row in the 600px card', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixtureRoute('payload-inspector')}&summaryWrap=1`, { waitUntil: 'load' });
  const card = page.locator('[data-testid="summary-wrap-600"]');
  await card.waitFor({ state: 'visible' });
  await setFixtureWidth(card, '600px');
  const read = await card.evaluate((element) => {
    const box = (selector: string) => {
      const found = element.querySelector(selector);
      if (!found) return null;
      const { top, bottom, left, right } = found.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    return {
      count: box('.cinder-payload-inspector__size'),
      copy: box('.cinder-copy-button'),
      switcher: box('.cinder-segmented-control'),
    };
  });
  expect(read.count).not.toBeNull();
  expect(read.copy).not.toBeNull();
  expect(read.switcher).not.toBeNull();
  // One row: Copy's top falls within the switch's vertical extent, with the count before Copy.
  expect(read.copy!.top).toBeLessThan(read.switcher!.bottom);
  expect(read.count!.right).toBeLessThanOrEqual(read.copy!.left + 0.5);
});
