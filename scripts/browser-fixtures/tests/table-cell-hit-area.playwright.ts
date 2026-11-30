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
import { fixtureRoute } from './layout-fixture.ts';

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

/** The heights this section is drawn with, which the fonts of the machine do not change. */
const PINNED_HEIGHTS = {
  /** The three body rows' cells. */
  cells: [36.5, 45, 35.5],
  /** The middle row's spans, left to right: a line, a small button, an extra-small one, then lines. */
  controlSpans: [19.5, 28, 24, 19.5, 19.5],
  /** A line of text, the value beside the copy button, and the copy button's own box. */
  line: 19.5,
  value: 16,
  copy: [13, 13],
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
      expect(now.cells.map((row) => row[0]![3])).toEqual(PINNED_HEIGHTS.cells);
      expect(now.spans[1]!.map((span) => span![3])).toEqual(PINNED_HEIGHTS.controlSpans);
      expect(now.spans[0]!.every((span) => span![3] === PINNED_HEIGHTS.line)).toBe(true);
      expect(now.values.map((value) => value[3])).toEqual([PINNED_HEIGHTS.value, 16, 16]);
      expect(now.copy.slice(2)).toEqual(PINNED_HEIGHTS.copy);
      expect(now.table[3]).toBe(PINNED_HEIGHTS.table);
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
