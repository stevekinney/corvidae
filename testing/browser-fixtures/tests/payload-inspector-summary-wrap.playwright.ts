/// <reference lib="dom" />
/**
 * A PayloadInspector's one-line summary wraps at the card's width instead of cutting a value at an
 * ellipsis. Measured on the `payload-inspector` assertion fixture with `?summaryWrap=1`, which adds
 * three cards holding `{ url, width, height }` (the inline layout) in a 180px, a 343px and a 600px
 * column, without touching the default fixture's baselines.
 *
 * Pinned values: the 600px card's line, pair and header rects equal their values at 188c8d52af
 * within 0.5px. Main's CSS stands in for that commit; the values come from a probe on main (CI run
 * 46296092919) and are compared relative to the card's own origin, plus widths and heights.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

const configurations = [
  { name: '320px', viewport: { width: 320, height: 800 }, touch: false },
  { name: '375px with touch', viewport: { width: 375, height: 800 }, touch: true },
  { name: '1280px', viewport: { width: 1280, height: 800 }, touch: false },
];

async function readSummary(page: import('@playwright/test').Page, width: number) {
  await page.goto(`${fixtureRoute('payload-inspector')}&summaryWrap=1`, { waitUntil: 'load' });
  const card = page.locator(`[data-testid="summary-wrap-${width}"]`);
  await card.waitFor({ state: 'visible' });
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

test('a line that fits is unchanged in a 600px card, and so is the header row', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 800 });
  await page.goto(`${fixtureRoute('payload-inspector')}&summaryWrap=1`, { waitUntil: 'load' });
  const card = page.locator('[data-testid="summary-wrap-600"]');
  await card.waitFor({ state: 'visible' });
  const read = await card.evaluate((element) => {
    const origin = element.getBoundingClientRect();
    // Every box is read in one pass, relative to the card's own origin, so the page's offsets
    // (which differ from the probe's) never enter a comparison.
    const box = (found: Element | null) => {
      if (!found) return null;
      const { left, top, width, height } = found.getBoundingClientRect();
      return { left: left - origin.left, top: top - origin.top, width, height };
    };
    const line = element.querySelector('.cinder-payload-inspector__inline')!;
    return {
      card: { width: origin.width, height: origin.height },
      line: box(line),
      pairs: Array.from(line.querySelectorAll('.cinder-payload-inspector__inline-pair')).map(box),
      count: box(element.querySelector('.cinder-payload-inspector__size')),
      copy: box(element.querySelector('.cinder-copy-button')),
      switcher: box(element.querySelector('.cinder-segmented-control')),
      scrollWidth: line.scrollWidth,
      clientWidth: line.clientWidth,
    };
  });
  expect(read.scrollWidth).toBeLessThanOrEqual(read.clientWidth);
  // Pinned from CI run 46296092919 of a probe of this fixture on main, whose CSS stands in for
  // 188c8d52af; each value is within 0.5px.
  const pinned = {
    card: { width: 600, height: 90.5 },
    line: { left: 13, top: 58, width: 574, height: 19.5 },
    pairs: [
      { left: 13, top: 58, width: 249.328125, height: 19.5 },
      { left: 266.21875, top: 58, width: 63.140625, height: 19.5 },
      { left: 333.25, top: 58, width: 63.65625, height: 19.5 },
    ],
    count: { left: 57.09375, top: 13.25, width: 42.59375, height: 19.5 },
    // The copy button's box is its 24px floor, and it sits that much further in from the edge.
    copy: { left: 563, top: 11, width: 24, height: 24 },
    switcher: { left: 446.28125, top: 9, width: 108.71875, height: 28 },
  };
  const close = (
    actual: Record<string, number> | null,
    expected: Record<string, number>,
    label: string,
  ) => {
    expect(actual).not.toBeNull();
    for (const [key, value] of Object.entries(expected)) {
      expect
        .soft(
          Math.abs(actual![key]! - value),
          `${label} ${key} is ${actual![key]}, pinned ${value}`,
        )
        .toBeLessThanOrEqual(0.5);
    }
  };
  close(read.card, pinned.card, 'card');
  close(read.line, pinned.line, 'line');
  expect(read.pairs).toHaveLength(pinned.pairs.length);
  pinned.pairs.forEach((expected, index) => close(read.pairs[index]!, expected, `pair ${index}`));
  close(read.count, pinned.count, 'count');
  close(read.copy, pinned.copy, 'copy');
  close(read.switcher, pinned.switcher, 'switcher');
});
