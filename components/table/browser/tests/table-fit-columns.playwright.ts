/// <reference lib="dom" />
/**
 * COR-2769: a `fit` Table whose short columns set `sizing="content"` gives them the width of their
 * content and the rest to the prose column marked `sizing="fill"`. Measured on the `fitColumns`
 * section of the Table fixture, shaped like the Temporal UI's Connection checks table.
 */

import { expect, test, type Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

type CellMeasure = {
  /** Lines the cell's text occupies. */
  lines: number;
  /** The cell's content-box width less the width of its widest line of text. */
  unused: number;
  /** The width the cell's content needs on one line, plus its inline padding. */
  needed: number;
  /** The cell's border-box width. */
  width: number;
};

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(`${fixtureRoute('table')}&fitColumns=1`, { waitUntil: 'load' });
  await expect(page.getByTestId('fit-columns').locator('table')).toBeVisible();
}

test('a linked row header leaves room for the whole focus ring inside its clip', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(`${fixtureRoute('table')}&rowHeaderWeight=1`, { waitUntil: 'load' });
  const link = page.getByTestId('row-header-weight').getByRole('link', { name: 'order-1024' });
  await expect(link).toBeVisible();
  const room = await link.evaluate((element) => {
    const title = element.closest('.cinder-table__cell-title')!;
    const inner = element.getBoundingClientRect();
    const outer = title.getBoundingClientRect();
    return {
      clips: getComputedStyle(title).overflow,
      start: inner.left - outer.left,
      above: inner.top - outer.top,
      below: outer.bottom - inner.bottom,
    };
  });
  expect(room.clips).toBe('hidden');
  // The ring is 2px wide, drawn just outside the link.
  expect(room.start).toBeGreaterThanOrEqual(2);
  expect(room.above).toBeGreaterThanOrEqual(2);
  expect(room.below).toBeGreaterThanOrEqual(2);
});

test('a row header with no link starts its box where its words start, whole or cut', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(`${fixtureRoute('table')}&rowHeaderWeight=1`, { waitUntil: 'load' });
  const title = page
    .getByTestId('row-header-weight')
    .locator('.cinder-table__cell-title')
    .filter({ hasText: 'A workflow with no page of its own' });
  await expect(title).toBeVisible();
  const startRoom = () =>
    title.evaluate((element) => {
      const words = document.createRange();
      words.selectNodeContents(element);
      return Math.round(words.getBoundingClientRect().left - element.getBoundingClientRect().left);
    });
  await expect(title).not.toHaveAttribute('tabindex');
  expect(await startRoom()).toBe(0);

  // Cut to two lines, the title is a tab stop itself, and draws its ring outside its own clip.
  await title.evaluate((element) => {
    element.textContent = 'A workflow with no page of its own '.repeat(20);
  });
  await expect(title).toHaveAttribute('tabindex', '0');
  expect(await startRoom()).toBe(0);
});

for (const { width, hasTouch, stacked } of [
  { width: 1280, hasTouch: false, stacked: false },
  { width: 1024, hasTouch: false, stacked: false },
  { width: 320, hasTouch: false, stacked: true },
  { width: 375, hasTouch: true, stacked: true },
]) {
  test.describe(`row header weight at ${width}px`, () => {
    test.use({ hasTouch, viewport: { width, height: 900 } });

    test('renders the expected weight on both linked identifiers', async ({ page }) => {
      await page.goto(`${fixtureRoute('table')}&rowHeaderWeight=1`);
      const table = page.getByTestId('row-header-weight').locator('table');
      const regular = table.getByRole('rowheader', { name: 'order-1024', exact: true });
      const standard = table.getByRole('rowheader', { name: 'order-1025', exact: true });

      await expect(regular).toBeVisible();
      await expect(standard).toBeVisible();
      if (stacked) {
        await expect(table).toHaveAttribute('data-cinder-stack-card');
        await expect(regular).toHaveAttribute('data-cinder-stack-title');
        await expect(standard).toHaveAttribute('data-cinder-stack-title');
      } else {
        await expect(table).not.toHaveAttribute('data-cinder-stack-card');
      }
      await expect(regular).toHaveCSS('font-weight', stacked ? '600' : '400');
      await expect(regular.getByRole('link')).toHaveCSS('font-weight', stacked ? '600' : '400');
      await expect(standard).toHaveCSS('font-weight', '600');
      await expect(standard.getByRole('link')).toHaveCSS('font-weight', '600');
    });
  });
}

/** Every body row of the table in `testId`, as one measure per cell. */
async function measureRows(page: Page, testId: string): Promise<CellMeasure[][]> {
  return page.evaluate((id) => {
    // A text node's range has one client rect per line it occupies. Element boxes (a badge's
    // frame) are left out, so a badge's padding never reads as a second line.
    const textRects = (cell: Element): DOMRect[][] => {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const perNode: DOMRect[][] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.textContent ?? '').trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        perNode.push(Array.from(range.getClientRects()).filter((rect) => rect.width > 0));
      }
      return perNode;
    };
    return Array.from(document.querySelectorAll(`[data-testid="${id}"] tbody tr`), (row) =>
      Array.from(row.children, (cell) => {
        const style = getComputedStyle(cell);
        const padding =
          Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
        const perNode = textRects(cell);
        const lines = Math.max(0, ...perNode.map((rects) => rects.length));
        const textWidth = Math.max(0, ...perNode.flat().map((rect) => rect.width));
        // The width the content asks for on one line: measured on a nowrap clone off the page.
        const clone = cell.cloneNode(true) as HTMLElement;
        clone.style.cssText =
          'position:absolute;visibility:hidden;inline-size:max-content;white-space:nowrap;display:block';
        cell.parentElement?.append(clone);
        const needed = clone.getBoundingClientRect().width;
        clone.remove();
        const width = cell.getBoundingClientRect().width;
        return { lines, unused: width - padding - textWidth, needed, width };
      }),
    );
  }, testId);
}

for (const width of [1280, 1024]) {
  test(`at ${width}px no cell wraps while another column in its row has room to spare`, async ({
    page,
  }) => {
    await open(page, width);
    for (const row of await measureRows(page, 'fit-columns')) {
      for (const [index, cell] of row.entries()) {
        if (cell.lines <= 1) continue;
        const roomElsewhere = row.filter(
          (other, otherIndex) => otherIndex !== index && other.unused >= 80,
        );
        expect(roomElsewhere).toEqual([]);
      }
    }
  });

  test(`at ${width}px the Result column is as wide as its widest cell`, async ({ page }) => {
    await open(page, width);
    const rows = await measureRows(page, 'fit-columns');
    const result = rows.map((row) => row[1]!);
    const widest = Math.max(...result.map((cell) => cell.needed));
    for (const cell of result) {
      expect(cell.lines).toBe(1);
      expect(Math.abs(cell.width - widest)).toBeLessThanOrEqual(8);
    }
  });

  test(`at ${width}px no fit table scrolls sideways, and a long value is held to half the table`, async ({
    page,
  }) => {
    await open(page, width);
    const layout = await page.evaluate(() => {
      // Whether a cell's text is cut, ends in an ellipsis inside its cell, and takes focus to open
      // the tooltip with the whole value.
      const cut = (cell: Element) => {
        const text = cell.querySelector(':scope > .cinder-table__cell-text') as HTMLElement | null;
        if (!text) return undefined;
        return {
          style: getComputedStyle(text).textOverflow,
          cut: text.scrollWidth > text.clientWidth,
          fits: text.getBoundingClientRect().right <= cell.getBoundingClientRect().right + 0.5,
          focusable: text.tabIndex === 0,
        };
      };
      const boxes = ['fit-columns', 'fit-columns-long'].map((id) => {
        const scroll = document.querySelector(`[data-testid="${id}"] .cinder-table-scroll`)!;
        return { client: scroll.clientWidth, scroll: scroll.scrollWidth };
      });
      const longTable = document.querySelector('[data-testid="fit-columns-long"] table')!;
      const [name, key] = Array.from(longTable.querySelectorAll('tbody td'));
      return {
        boxes,
        table: longTable.getBoundingClientRect().width,
        nameWidth: name!.getBoundingClientRect().width,
        name: cut(name!),
        key: cut(key!),
      };
    });
    for (const box of layout.boxes) expect(box.scroll).toBeLessThanOrEqual(box.client);
    expect(layout.nameWidth).toBeLessThanOrEqual(layout.table / 2 + 1);
    const ended = { style: 'ellipsis', cut: true, fits: true, focusable: true };
    expect(layout.name).toEqual(ended);
    expect(layout.key).toEqual(ended);
  });

  // Decided 2026-11-26: a cell holds one finding, not running text, so the fill column's text is not
  // held to a measure. A finding that wraps has used the whole width of its cell first.
  test(`at ${width}px a wrapping finding uses its whole cell before it wraps`, async ({ page }) => {
    await open(page, width);
    for (const row of await measureRows(page, 'fit-columns')) {
      const finding = row[2]!;
      if (finding.lines > 1) expect(finding.unused).toBeLessThan(80);
    }
  });
}

test('at 375px the sized fit table still stacks into flat rows', async ({ page }) => {
  await open(page, 375);
  await expect(
    page.getByTestId('fit-columns').locator('table[data-cinder-stack-card]'),
  ).toBeVisible();
  const scroll = await page
    .getByTestId('fit-columns')
    .locator('.cinder-table-scroll')
    .evaluate((node) => ({ client: node.clientWidth, scroll: node.scrollWidth }));
  expect(scroll.scroll).toBeLessThanOrEqual(scroll.client);
});

// COR-2771: a sized table's truncating text asks for no width in the table layout. Stacked, its
// cell is no column, so the value takes the line its label leaves instead of collapsing to nothing.
test('a stacked truncating value fills the line beside its label', async ({ page }) => {
  await open(page, 375);
  const measured = await page.getByTestId('fit-columns-long').evaluate((root) => {
    // The Key column: `fill`, with a truncating value, so outside a content column.
    const cell = root.querySelector(
      "tbody td[data-cinder-sizing='fill']:has(.cinder-table__cell-text)",
    )!;
    const text = cell.querySelector('.cinder-table__cell-text')!;
    return {
      stacked: getComputedStyle(root.querySelector('thead')!).clipPath === 'inset(50%)',
      cell: cell.getBoundingClientRect().width,
      text: text.getBoundingClientRect().width,
      label: Number.parseFloat(getComputedStyle(cell, '::before').width) || 0,
    };
  });
  expect(measured.stacked).toBe(true);
  // The value has the cell's width less its label and the gap between them.
  expect(measured.text).toBeGreaterThan(measured.cell - measured.label - 24);
  expect(measured.text).toBeLessThanOrEqual(measured.cell);
});

for (const width of [1280, 1024]) {
  test(`keeps the action label whole in a content column at ${width}px`, async ({
    page,
  }, testInfo) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`${fixtureRoute('table')}&fitButton=1`, { waitUntil: 'load' });
    const fixture = page.getByTestId('fit-button');
    const button = fixture.getByRole('button', { name: 'Retry workflow check' });
    const label = button.locator('.cinder-button__label');
    await expect(label).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const { scrollWidth, clientWidth } = await label.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    await testInfo.attach(`table-fit-button-${width}`, {
      body: await fixture.screenshot(),
      contentType: 'image/png',
    });
  });
}
