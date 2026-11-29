/// <reference lib="dom" />
/**
 * COR-2794: `SegmentedControl spacing="compact"` pads each attached option `--cinder-space-2` (8px)
 * inline instead of 12px, so the run page's six tabs (Now, History, Failure, Messages, Payloads,
 * Actions) fit one row of a phone. Measured on the `segmented-control` assertion fixture with
 * `?compact=1`, which leaves the default fixture's baselines alone: a `navigation` control with
 * `density="toolbar"` in a 343px column (a 375px viewport with 16px gutters), once compact and once
 * at the default spacing.
 *
 * The labels either fit at 8px or they do not; the spec asserts that strictly and prints the widths
 * it measured, so a failure names the numbers instead of loosening them.
 */

import { expect, test, type Page } from '@playwright/test';

import { fixtureRoute, setFixtureWidth } from './layout-fixture.ts';

type StripMeasure = {
  clientWidth: number;
  scrollWidth: number;
  optionTops: number[];
  optionWidths: number[];
  /** The gap from each option's left edge to where its label starts, from a range over the text. */
  labelInsets: number[];
  paddingInline: string[];
  touchAreaHeights: number[];
};

async function openCompact(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`${fixtureRoute('segmented-control')}&compact=1`, { waitUntil: 'load' });
  const column = page.getByTestId('compact-column');
  await column.waitFor({ state: 'visible' });
  // A 375px phone with 16px gutters leaves the column 343px.
  await setFixtureWidth(column, '343px');
}

function measure(page: Page, id: string): Promise<StripMeasure> {
  return page.evaluate((controlId) => {
    const strip = document.getElementById(controlId);
    const container = strip?.closest('.cinder-segmented-control-container');
    if (!strip || !(container instanceof HTMLElement)) throw new Error(`${controlId} is missing.`);
    const options = Array.from(
      strip.querySelectorAll<HTMLElement>('.cinder-segmented-control-option'),
    );
    return {
      clientWidth: container.clientWidth,
      scrollWidth: container.scrollWidth,
      optionTops: options.map((option) => Math.round(option.getBoundingClientRect().top)),
      optionWidths: options.map((option) => option.getBoundingClientRect().width),
      labelInsets: options.map((option) => {
        const range = document.createRange();
        range.selectNodeContents(option);
        return range.getBoundingClientRect().left - option.getBoundingClientRect().left;
      }),
      paddingInline: options.map((option) => getComputedStyle(option).paddingInlineStart),
      touchAreaHeights: options.map((option) =>
        Number.parseFloat(getComputedStyle(option, '::after').height),
      ),
    };
  }, id);
}

test.describe('at 375px (a 343px column)', () => {
  test('six tabs at compact spacing sit on one row without scrolling', async ({ page }) => {
    await openCompact(page, 375);
    const compact = await measure(page, 'segmented-compact');
    const detail = `container ${compact.clientWidth}px, content ${compact.scrollWidth}px, options ${compact.optionWidths.map((width) => width.toFixed(1)).join(', ')}`;
    expect(compact.optionWidths, detail).toHaveLength(6);
    expect(compact.scrollWidth, detail).toBeLessThanOrEqual(compact.clientWidth);
    expect(new Set(compact.optionTops).size, `one row: ${compact.optionTops.join(', ')}`).toBe(1);
    expect(compact.paddingInline, detail).toEqual(Array(6).fill('8px'));
    for (const inset of compact.labelInsets) expect(inset, detail).toBeGreaterThanOrEqual(8);
  });

  test('the same six tabs at the default spacing scroll', async ({ page }) => {
    await openCompact(page, 375);
    const standard = await measure(page, 'segmented-default-spacing');
    expect(standard.paddingInline).toEqual(Array(6).fill('12px'));
    expect(standard.scrollWidth).toBeGreaterThan(standard.clientWidth);
  });
});

test.describe('at 1280px under a touch screen', () => {
  test.use({ hasTouch: true });

  for (const id of ['segmented-compact', 'segmented-default-spacing']) {
    test(`${id} renders and keeps its 44px touch area`, async ({ page }) => {
      await openCompact(page, 1280);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      await expect(page.locator(`#${id}`)).toBeVisible();
      const read = await measure(page, id);
      expect(read.optionWidths.length).toBe(6);
      for (const height of read.touchAreaHeights) expect(height).toBeCloseTo(44, 0);
    });
  }
});
