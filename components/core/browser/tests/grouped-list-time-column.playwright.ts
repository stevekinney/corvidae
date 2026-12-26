/// <reference lib="dom" />
/**
 * COR-3628: `GroupedList timeColumn="widest"` sizes one time column to the widest window or caption
 * of the whole list, in server HTML that is never hydrated, in both writing directions.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/time-column.svelte', import.meta.url).pathname;
const DIRECTIONS = ['ltr', 'rtl'] as const;
const rendered = new Map<string, ServerRenderedPage>();

test.use({ javaScriptEnabled: false });

test.beforeAll(async () => {
  for (const direction of DIRECTIONS) {
    rendered.set(direction, await renderServerPage(SOURCE, { direction }));
  }
});

/** Each timed row's own column width, its name's inline start, and the text its column holds. */
function readRows(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((box) => {
    const list = box.querySelector('ul, .cinder-skeleton-wrapper') ?? box;
    const rows = [...list.querySelectorAll('.cinder-grouped-list-item--timed')].filter(
      (row) => row.parentElement?.closest('.cinder-grouped-list-item') === null,
    );
    return rows.map((row) => {
      // A `widest` row draws its lead beside its content, any other row inside it.
      const lead = row.querySelector(
        ':scope > .cinder-grouped-list-item__lead, :scope > * > .cinder-grouped-list-item__lead',
      )!;
      const columnEnd = Number.parseFloat(getComputedStyle(lead).paddingInlineEnd);
      const title = row.querySelector('.cinder-grouped-list-item__title')!;
      const rightToLeft = getComputedStyle(row).direction === 'rtl';
      const titleBox = title.getBoundingClientRect();
      const leadBox = lead.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      const widestText = Math.max(
        ...[...lead.children].map((part) => {
          const range = document.createRange();
          range.selectNodeContents(part);
          return range.getBoundingClientRect().width;
        }),
      );
      return {
        column: leadBox.width - columnEnd,
        widestText,
        nameStart: rightToLeft ? rowBox.right - titleBox.right : titleBox.left - rowBox.left,
        nameGap:
          (rightToLeft ? leadBox.left - titleBox.right : titleBox.left - leadBox.right) + columnEnd,
        // How far the photo and the action end from the row's own end.
        endGaps: ['photo', 'action'].flatMap((part) => {
          const found = row.querySelector(`.cinder-grouped-list-item__${part}`);
          if (found === null) return [];
          const box = found.getBoundingClientRect();
          return [rightToLeft ? box.left - rowBox.left : rowBox.right - box.right];
        }),
        photoWidth: row.querySelector('.cinder-grouped-list-item__photo')?.getBoundingClientRect()
          .width,
        overflows: row.scrollWidth > row.clientWidth + 0.5,
      };
    });
  });
}

for (const direction of DIRECTIONS) {
  for (const width of [360, 720]) {
    test(`the list's time column holds its widest text at ${width}px (${direction})`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width: 900, height: 900 });
      await openServerRenderedPage(page, rendered.get(direction)!, {
        path: `/server-rendered/time-column-${direction}`,
      });

      const rows = await readRows(page, `widest-${width}`);
      expect(rows).toHaveLength(4);
      const widest = Math.max(...rows.map((row) => row.widestText));
      for (const row of rows) {
        expect(row.column, 'one column for every row').toBeCloseTo(rows[0]!.column, 0);
        expect(row.column, 'as wide as the widest text').toBeCloseTo(widest, 0);
        expect(row.nameStart, 'the names line up').toBeCloseTo(rows[0]!.nameStart, 0);
        expect(row.nameGap, 'the name clears the column').toBeCloseTo(12, 0);
        expect(row.overflows).toBe(false);
      }

      // The photo keeps its size, and the last of the photo and the action ends the row.
      const photoRow = rows[2]!;
      expect(photoRow.photoWidth).toBeGreaterThanOrEqual(40);
      expect(Math.min(...photoRow.endGaps)).toBeCloseTo(8, 0);

      const [minimum] = await readRows(page, `minimum-${width}`);
      expect(minimum!.column).toBeCloseTo(176, 0);
      const [skeleton] = await readRows(page, `skeleton-${width}`);
      expect(skeleton!.column).toBeCloseTo(176, 0);

      // A list inside a row keeps its own fixed column; the outer one sizes to its own window.
      const [outer] = await readRows(page, `nested-${width}`);
      expect(outer!.column).toBeCloseTo(outer!.widestText, 0);
      const inner = await page
        .getByRole('list', { name: `Inner ${width}` })
        .locator('.cinder-grouped-list-item__lead')
        .boundingBox();
      // The inner row is narrower than the outer one, but wide enough for its own wide column here.
      expect(inner?.width).toBeCloseTo(width === 360 ? 100 : 112, 0);

      // A list that doesn't ask keeps the fixed column: its default, or the page's width. The
      // 360px box draws the narrow row, the 720px box the wide one.
      const [plain] = await readRows(page, `default-${width}`);
      expect(plain!.column).toBeCloseTo(width === 360 ? 100 : 112, 0);
      const [fixed] = await readRows(page, `fixed-${width}`);
      expect(fixed!.column).toBeCloseTo(144, 0);
    });
  }
}

/** Each row's separator, in its two halves: the lead's and the content's. */
function readSeparators(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((box) =>
    [...box.querySelectorAll('.cinder-grouped-list-item')].map((row) =>
      ['lead', 'content'].map((part) => {
        const style = getComputedStyle(row.querySelector(`.cinder-grouped-list-item__${part}`)!);
        return `${style.borderBottomWidth} ${style.borderBottomColor}`;
      }),
    ),
  );
}

test('a row draws one separator in forced colors', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openServerRenderedPage(page, rendered.get('ltr')!, {
    path: '/server-rendered/time-column-ltr',
  });

  const divided = await readSeparators(page, 'widest-720');
  for (const [lead, content] of divided) expect(lead).toBe(content);
  // An undivided list draws none.
  for (const [lead] of await readSeparators(page, 'undivided-720')) expect(lead).toMatch(/^0px /);
});

test('a one-line linked row sits where it does in a fixed column', async ({ page }) => {
  await resizeAndSettle(page, { width: 900, height: 900 });
  await openServerRenderedPage(page, rendered.get('ltr')!, {
    path: '/server-rendered/time-column-ltr',
  });

  for (const width of [360, 720]) {
    const [widest, fixed] = await Promise.all(
      ['widest', 'fixed'].map((mode) =>
        page
          .getByTestId(`one-${mode}-${width}`)
          .evaluate((box) =>
            [...box.querySelectorAll('.cinder-grouped-list-item')].flatMap((row) =>
              ['title', 'lead-window'].map(
                (part) =>
                  row.querySelector(`.cinder-grouped-list-item__${part}`)!.getBoundingClientRect()
                    .top - row.getBoundingClientRect().top,
              ),
            ),
          ),
      ),
    );
    for (const [index, part] of [
      'name',
      'window',
      'captioned name',
      'captioned window',
    ].entries()) {
      expect(widest![index], `${part} at ${width}px`).toBeCloseTo(fixed![index]!, 0);
    }
  }
});
