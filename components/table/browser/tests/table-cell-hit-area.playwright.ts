/// <reference lib="dom" />
/**
 * COR-2808: a `fit` Table cuts the value of every `sizing="content"` cell with an ellipsis, in a
 * text wrapper (`.cinder-table__cell-text`) inside a cell that also clips. Cinder draws the touch
 * reach of a link or a button outside its face, so both clips reach past their boxes and a press
 * beside or above a control still lands on it, while the text still ends in an ellipsis.
 *
 * Measured on the `cellControls` section of the Table fixture. The reach is probed with
 * `elementFromPoint`, since it is a pseudo-element with no box of its own. A coarse pointer is
 * resolved by Chromium from the context's `hasTouch` and `isMobile`, not from `page.emulateMedia`.
 */

import { expect, test, type Browser, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

/** Inside the 44px hit area with a 1px margin. */
const TOUCH_REACH = 21;
/** The copy button's 24px floor under a mouse (`copy-button.css`): 12px from its centre. */
const MOUSE_INSIDE = 11;
const MOUSE_OUTSIDE = 14;

const CONTROLS = ['link', 'small', 'extra-small', 'copy'] as const;
type Control = (typeof CONTROLS)[number];
/** The control's column, in the middle row of the section's table. */
const COLUMN: Record<Control, number> = { link: 0, small: 1, 'extra-small': 2, copy: 3 };

async function openPage(
  browser: Browser,
  width: number,
  touch: boolean,
  query = 'cellControls=1',
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    hasTouch: touch,
    isMobile: touch,
    deviceScaleFactor: 1,
    viewport: { width, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(`${fixtureRoute('table')}&${query}`, { waitUntil: 'load' });
  await expect(page.getByTestId('cell-controls').locator('table')).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(touch);
  return { page, close: () => context.close() };
}

/** Scrolls the middle row into view, then asks which of the four offsets from `control`'s centre still land on it. */
async function reached(
  page: Page,
  control: Control,
  offsets: ReadonlyArray<readonly [number, number]>,
): Promise<boolean[]> {
  return page.evaluate(
    ({ column, points }) => {
      const row = document.querySelectorAll('[data-testid="cell-controls"] tbody tr')[1]!;
      row.scrollIntoView({ block: 'center' });
      const element = row.children[column]!.querySelector('a, button')!;
      const box = element.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      return points.map(([dx, dy]) => element.contains(document.elementFromPoint(x + dx, y + dy)));
    },
    { column: COLUMN[control], points: offsets.map(([dx, dy]): [number, number] => [dx, dy]) },
  );
}

const ABOVE_AND_BELOW = (distance: number) =>
  [
    [0, -distance],
    [0, distance],
  ] as const;
const AROUND = (distance: number) =>
  [
    [0, -distance],
    [0, distance],
    [-distance, 0],
    [distance, 0],
  ] as const;

test.describe('a control in a cut cell under a coarse pointer', () => {
  for (const width of [768, 1280]) {
    for (const control of CONTROLS) {
      // The copy button ends its cell's value, so its reach to the right is cut at the span's edge
      // too: all four sides are probed. The others sit in the middle of a wide cell.
      test(`at ${width}px the ${control} control keeps a 44px hit area`, async ({ browser }) => {
        const { page, close } = await openPage(browser, width, true);
        try {
          const hits = await reached(
            page,
            control,
            control === 'copy' ? AROUND(TOUCH_REACH) : ABOVE_AND_BELOW(TOUCH_REACH),
          );
          expect(hits.every(Boolean), `${control} hit at ${TOUCH_REACH}px: ${hits.join(',')}`).toBe(
            true,
          );
        } finally {
          await close();
        }
      });
    }
  }
});

test('under a mouse the copy button keeps its 24px floor, and no further', async ({ browser }) => {
  const { page, close } = await openPage(browser, 1280, false);
  try {
    expect(await reached(page, 'copy', AROUND(MOUSE_INSIDE))).toEqual([true, true, true, true]);
    expect(await reached(page, 'copy', AROUND(MOUSE_OUTSIDE))).toEqual([
      false,
      false,
      false,
      false,
    ]);
  } finally {
    await close();
  }
});

/**
 * The block-axis boxes of this section at the commit the work started from (the merge of COR-2771,
 * c506d7dd2c), and the few inline-axis offsets that no font changes. The widths of the text come
 * from the system font (`--cinder-font-sans` is `system-ui`), so they differ between macOS and
 * Linux and are compared with the old clips drawn on the same page instead (below). On macOS at
 * that commit the cells were 128.69, 83.16, 87.45, 130.25 and 802.45 wide, the value 89.66, the
 * copy button at x 404.55, and the table's `scrollWidth` 1232.
 */
const PINNED = {
  /** Each body row's top edge and height, relative to the table's corner. */
  rows: [
    [35, 36.5],
    [71.5, 45],
    [116.5, 35.5],
  ] as const,
  /** The middle row's spans, left to right: a line, a small button, an extra-small one, then lines. */
  controlSpans: [
    [83.75, 19.5],
    [79.5, 28],
    [81.5, 24],
    // The copy cell's text wraps the copy button, whose box is now its 24px floor.
    [80.75, 25.5],
    [83.75, 19.5],
  ] as const,
  /** The first and third rows' spans are one line high, at these tops. */
  lineTops: [43, 124.5],
  line: 19.5,
  /** Each row's value beside the copy button: its top and height. */
  values: [
    [44, 16],
    [87.75, 16],
    [125.5, 16],
  ] as const,
  /** The copy button's top and box (24px, a pointer's floor), and its distance from its value. */
  copy: { top: 80.75, size: [24, 24], gapAfterValue: 3.59 },
  /** The span starts at its cell's inline padding: the first column's, then the others'. */
  spanInset: [16, 12, 12, 12, 12],
  table: 152,
};

type Rectangles = {
  cells: number[][][];
  spans: Array<Array<number[] | null>>;
  values: number[][];
  copy: number[];
  table: number[];
  scrollWidth: number;
  clientWidth: number;
};

/** Every box of the section's table, relative to the table's own corner. */
function measure(page: Page): Promise<Rectangles> {
  return page.evaluate(() => {
    const table = document.querySelector('[data-testid="cell-controls"] table')!;
    const origin = table.getBoundingClientRect();
    const box = (element: Element) => {
      const rectangle = element.getBoundingClientRect();
      return [rectangle.x - origin.x, rectangle.y - origin.y, rectangle.width, rectangle.height];
    };
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    const scroll = table.closest('.cinder-table-scroll')!;
    return {
      cells: rows.map((row) => Array.from(row.children, box)),
      spans: rows.map((row) =>
        Array.from(row.children, (cell) => {
          const span = cell.querySelector(':scope > .cinder-table__cell-text');
          return span ? box(span) : null;
        }),
      ),
      values: ['first', 'controls', 'last'].map((name) =>
        box(document.querySelector(`[data-testid="cell-controls-value-${name}"]`)!),
      ),
      copy: box(rows[1]!.children[3]!.querySelector('button')!),
      table: box(table),
      scrollWidth: scroll.scrollWidth,
      clientWidth: scroll.clientWidth,
    };
  });
}

test.describe('nothing moves under a fine pointer', () => {
  test('at 1280px the section keeps its heights, and every box matches the one the old clips drew', async ({
    browser,
  }) => {
    const { page, close } = await openPage(browser, 1280, false);
    try {
      const now = await measure(page);
      const near = (actual: number, expected: number, label: string) =>
        expect
          .soft(Math.abs(actual - expected), `${label}: ${actual} against ${expected}`)
          .toBeLessThanOrEqual(1);
      for (const [index, [top, height]] of PINNED.rows.entries()) {
        for (const cell of now.cells[index]!) {
          near(cell[1]!, top, `row ${index} top`);
          near(cell[3]!, height, `row ${index} height`);
        }
      }
      for (const [index, [top, height]] of PINNED.controlSpans.entries()) {
        near(now.spans[1]![index]![1]!, top, `middle span ${index} top`);
        near(now.spans[1]![index]![3]!, height, `middle span ${index} height`);
      }
      for (const [rowIndex, top] of [
        [0, PINNED.lineTops[0]!],
        [2, PINNED.lineTops[1]!],
      ] as const) {
        for (const span of now.spans[rowIndex]!) {
          near(span![1]!, top, `row ${rowIndex} span top`);
          near(span![3]!, PINNED.line, `row ${rowIndex} span height`);
        }
      }
      for (const [rowIndex, row] of now.spans.entries()) {
        for (const [index, span] of row.entries()) {
          near(
            span![0]! - now.cells[rowIndex]![index]![0]!,
            PINNED.spanInset[index]!,
            'span inset',
          );
        }
      }
      for (const [index, [top, height]] of PINNED.values.entries()) {
        near(now.values[index]![1]!, top, `value ${index} top`);
        near(now.values[index]![3]!, height, `value ${index} height`);
      }
      near(now.copy[1]!, PINNED.copy.top, 'copy top');
      near(now.copy[2]!, PINNED.copy.size[0]!, 'copy width');
      near(now.copy[3]!, PINNED.copy.size[1]!, 'copy height');
      near(
        now.copy[0]! - (now.values[1]![0]! + now.values[1]![2]!),
        PINNED.copy.gapAfterValue,
        'copy gap after its value',
      );
      near(now.table[3]!, PINNED.table, 'table height');
      near(now.cells[0]!.at(-1)![0]! + now.cells[0]!.at(-1)![2]!, now.table[2]!, 'last cell end');
      expect(now.scrollWidth).toBeLessThanOrEqual(now.clientWidth);

      // The clips as they were before COR-2808 (`overflow: hidden` on the text, none of the
      // margin), drawn on the same page and font, so the comparison holds on any machine.
      await page.addStyleTag({
        content: `
          .cinder-table__cell-text { overflow: hidden !important; overflow-clip-margin: 0 !important; }
          .cinder-table[data-cinder-fit] .cinder-table__cell { overflow-clip-margin: 0 !important; }`,
      });
      const before = await measure(page);
      const flatten = (rectangles: Rectangles) =>
        [
          ...rectangles.cells.flat(2),
          ...rectangles.spans.flat(2).map((value) => value ?? 0),
          ...rectangles.values.flat(),
          ...rectangles.copy,
          ...rectangles.table,
          rectangles.scrollWidth,
        ] as number[];
      const [pinned, drawn] = [flatten(before), flatten(now)];
      expect(drawn).toHaveLength(pinned.length);
      for (const [index, value] of drawn.entries()) {
        expect(Math.abs(value - pinned[index]!), `box value ${index}`).toBeLessThanOrEqual(1);
      }
    } finally {
      await close();
    }
  });
});

/** What a cut span says: it ends in an ellipsis, is cut, takes focus and opens a tooltip with the whole value. */
async function expectCutWithTooltip(page: Page, selector: string): Promise<void> {
  const span = page.locator(selector).first();
  const state = await span.evaluate((element) => ({
    textOverflow: getComputedStyle(element).textOverflow,
    overflowX: getComputedStyle(element).overflowX,
    cut: element.scrollWidth > element.clientWidth,
    focusable: (element as HTMLElement).tabIndex === 0,
    value: element.textContent?.trim() ?? '',
  }));
  expect(state.textOverflow).toBe('ellipsis');
  expect(state.cut).toBe(true);
  expect(state.focusable).toBe(true);
  await span.focus();
  await expect(page.getByRole('tooltip')).toHaveText(state.value);
}

test('at 1280px with a mouse a truncating cell and a content cell over its cap end in an ellipsis', async ({
  browser,
}) => {
  const { page, close } = await openPage(browser, 1280, false, 'cellControls=1&fitColumns=1');
  try {
    const truncate =
      '[data-testid="cell-controls"] td[data-cinder-sizing="fill"] .cinder-table__cell-text';
    const content =
      '[data-testid="fit-columns-long"] td[data-cinder-sizing="content"] .cinder-table__cell-text';
    for (const selector of [truncate, content]) {
      await expect(page.locator(selector).first()).toHaveCSS('overflow-x', 'clip');
      await expectCutWithTooltip(page, selector);
      await page.locator('body').click({ position: { x: 1, y: 1 } });
    }
  } finally {
    await close();
  }
});

test('at 375px with touch the stacked truncating cell still ends in an ellipsis', async ({
  browser,
}) => {
  const { page, close } = await openPage(browser, 375, true);
  try {
    await expectCutWithTooltip(
      page,
      '[data-testid="cell-controls"] td[data-cinder-sizing="fill"] .cinder-table__cell-text',
    );
  } finally {
    await close();
  }
});

test('at 320px with touch the table does not scroll sideways', async ({ browser }) => {
  const { page, close } = await openPage(browser, 320, true);
  try {
    const box = await page
      .getByTestId('cell-controls')
      .locator('.cinder-table-scroll')
      .evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
    expect(box.scroll).toBeLessThanOrEqual(box.client);
  } finally {
    await close();
  }
});
