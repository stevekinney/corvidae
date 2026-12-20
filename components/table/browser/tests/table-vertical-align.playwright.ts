/// <reference lib="dom" />
/**
 * cinder#1633: a Table with `verticalAlign="top"` puts every body cell's first line at the same
 * offset from its row's top edge, so a reader can follow one line across a row whose cells differ
 * in height (a name over its provider, a figure with a note under it, a list of price versions).
 * The default (`middle`) table centres each cell, so the same row's first lines sit apart.
 *
 * Measured on the `verticalAlign` section of the Table fixture. A cell's first line is the line box
 * of the first character of its first text, read with a Range, since the cell's own box is as tall
 * as the row whatever the alignment.
 */

import { expect, test, type Page } from '@playwright/test';
import { ALIGNMENT_TOLERANCE } from '../../../../testing/testing/src/playwright/first-line-alignment.ts';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

/** Each body cell's first-line top, measured from the top edge of its row. */
async function firstLineOffsets(page: Page, form: 'top' | 'middle'): Promise<number[]> {
  const table = page.getByTestId(`vertical-align-${form}`).locator('table');
  await expect(table).toBeVisible();
  return table
    .locator('tbody tr')
    .first()
    .evaluate((row) => {
      const rowTop = row.getBoundingClientRect().top;
      return [...row.querySelectorAll(':scope > td')].map((cell) => {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
          acceptNode: (node) =>
            (node.textContent ?? '').trim() === ''
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_ACCEPT,
        });
        const text = walker.nextNode();
        if (text === null) throw new Error('A cell of the measured row has no text.');
        const start = (text.textContent ?? '').search(/\S/);
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + 1);
        return range.getBoundingClientRect().top - rowTop;
      });
    });
}

test.describe('Table verticalAlign (cinder#1633)', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a top table puts every cell’s first line at one offset from the row’s top edge', async ({
    page,
  }) => {
    await page.goto(`${fixtureRoute('table')}&verticalAlign=1`, { waitUntil: 'load' });
    const top = await firstLineOffsets(page, 'top');
    expect(top).toHaveLength(4);
    for (const offset of top) {
      expect(Math.abs(offset - top[0]!)).toBeLessThanOrEqual(ALIGNMENT_TOLERANCE);
    }

    // The same row centred (the default) puts its first lines at different heights, so the
    // measurement above is one that alignment changes, and the default is unchanged.
    const middle = await firstLineOffsets(page, 'middle');
    expect(Math.max(...middle) - Math.min(...middle)).toBeGreaterThan(ALIGNMENT_TOLERANCE * 4);
  });
});
