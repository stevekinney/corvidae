/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/skeleton-table.svelte', import.meta.url).pathname;
const TABLES = ['plain', 'selectable'] as const;
const COLUMN_COUNT = 3;
const ROW_COUNT = 2;
const BAR = '.cinder-skeleton-table-bar';

async function measure(table: Locator) {
  return table.evaluate((node, barSelector) => {
    const header = node.querySelector('thead')!;
    const scroll = node.closest('.cinder-table-scroll')!;
    const selection = node.querySelector('.cinder-table__header-cell--selection');
    return {
      top: node.getBoundingClientRect().top,
      headerHeight: header.getBoundingClientRect().height,
      headerClip: getComputedStyle(header).clipPath,
      selectionWidth: selection?.getBoundingClientRect().width,
      scroll: scroll.scrollWidth,
      client: scroll.clientWidth,
      rows: Array.from(node.querySelectorAll('tbody tr'), (row) => {
        const { top, height } = row.getBoundingClientRect();
        const cells = Array.from(
          row.querySelectorAll('td:not(.cinder-table__cell--selection)'),
          (cell) => {
            const before = getComputedStyle(cell, '::before');
            const style = getComputedStyle(cell);
            const content = before.content;
            const label = content === 'none' || content === 'normal' ? null : content;
            const box = cell.getBoundingClientRect();
            // Each fixture label fits one line. Use the generated label's first line box.
            return {
              label,
              labelBox: label
                ? {
                    x: box.x + Number.parseFloat(style.paddingLeft),
                    y: box.y + Number.parseFloat(style.paddingTop),
                    width: Number.parseFloat(before.width),
                    height: Number.parseFloat(before.lineHeight),
                  }
                : null,
              visible: box.width > 0 && box.height > 0,
              lineHeight: style.lineHeight,
              paddingBlock: style.paddingBlock,
            };
          },
        );
        const bars = Array.from(row.querySelectorAll(barSelector)).filter((bar) => {
          const box = bar.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        }).length;
        return { top, height, cells, bars };
      }),
    };
  }, BAR);
}

type TableGeometry = Awaited<ReturnType<typeof measure>>;

function expectStacked(geometry: TableGeometry, loading: boolean): void {
  expect(geometry.headerClip).toBe('inset(50%)');
  expect(geometry.scroll).toBeLessThanOrEqual(geometry.client);
  expect(geometry.rows).toHaveLength(ROW_COUNT);
  for (const row of geometry.rows) {
    expect(row.cells).toHaveLength(COLUMN_COUNT);
    expect(row.cells.map((cell) => cell.label)).toEqual([null, '"State"', '"Runs"']);
    expect(row.cells.every((cell) => cell.visible)).toBe(true);
    if (loading) expect(row.bars).toBe(row.cells.length);

    const boxes = row.cells.flatMap((cell) => cell.labelBox ?? []);
    for (const [index, box] of boxes.entries()) {
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      for (const other of boxes.slice(index + 1)) {
        expect(
          box.x < other.x + other.width &&
            other.x < box.x + box.width &&
            box.y < other.y + other.height &&
            other.y < box.y + box.height,
          'stacked label line boxes intersect',
        ).toBe(false);
      }
    }
  }
}

function expectWithinPixel(before: number, after: number, description: string): void {
  expect(Math.abs(before - after), description).toBeLessThanOrEqual(1);
}

for (const width of [1280, 375]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width === 375 });

    for (const colorScheme of ['light', 'dark'] as const) {
      test(`the ${colorScheme} placeholder keeps the loaded table's geometry`, async ({
        page,
      }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        await page.goto(fixtureRoute('skeleton-table'), { waitUntil: 'load' });
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        const tables = TABLES.map((id) => page.getByTestId(id).locator('table.cinder-table'));
        for (const table of tables) {
          await expect(table.locator(BAR)).toHaveCount(ROW_COUNT * COLUMN_COUNT);
          if (width === 375) await expect(table).toHaveAttribute('data-cinder-stacked', 'true');
        }
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        const before = await Promise.all(tables.map(measure));
        await testInfo.attach(`skeleton-table-${width}-${colorScheme}-loading`, {
          body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
          contentType: 'image/png',
        });

        await page.getByRole('button', { name: 'Show loaded tables' }).click();
        for (const table of tables) {
          await expect(table.locator(BAR)).toHaveCount(0);
          if (width === 375) await expect(table).toHaveAttribute('data-cinder-stacked', 'true');
        }
        const after = await Promise.all(tables.map(measure));
        await testInfo.attach(`skeleton-table-${width}-${colorScheme}-loaded`, {
          body: await page.screenshot({ fullPage: true, animations: 'disabled' }),
          contentType: 'image/png',
        });

        for (const [index, placeholder] of before.entries()) {
          const loaded = after[index]!;
          const name = TABLES[index];
          expectWithinPixel(placeholder.top, loaded.top, `${name} table top`);
          expect(placeholder.rows).toHaveLength(ROW_COUNT);
          expect(loaded.rows).toHaveLength(ROW_COUNT);
          if (width === 375) {
            expectStacked(placeholder, true);
            expectStacked(loaded, false);
          } else {
            expect(placeholder.headerHeight).toBeGreaterThan(1);
            expectWithinPixel(placeholder.headerHeight, loaded.headerHeight, `${name} header`);
            if (name === 'selectable') {
              expect(placeholder.selectionWidth).toBeGreaterThan(0);
              expectWithinPixel(
                placeholder.selectionWidth!,
                loaded.selectionWidth!,
                'selection width',
              );
            } else {
              expect(placeholder.selectionWidth).toBeUndefined();
              expect(loaded.selectionWidth).toBeUndefined();
            }
          }
          for (const [rowIndex, row] of placeholder.rows.entries()) {
            const loadedRow = loaded.rows[rowIndex]!;
            expectWithinPixel(row.height, loadedRow.height, `${name} row ${rowIndex} height`);
            expectWithinPixel(row.top, loadedRow.top, `${name} row ${rowIndex} top`);
            expect(
              row.cells.map(({ paddingBlock, lineHeight }) => [paddingBlock, lineHeight]),
            ).toEqual(
              loadedRow.cells.map(({ paddingBlock, lineHeight }) => [paddingBlock, lineHeight]),
            );
          }
        }
      });
    }

    test.describe('with JavaScript off', () => {
      test.use({ javaScriptEnabled: false });

      test('the server HTML paints the matching Table form', async ({ page }) => {
        await openServerRenderedPage(page, await renderServerPage(SOURCE), {
          path: '/server-rendered/skeleton-table',
        });
        for (const id of TABLES) {
          const table = page.getByTestId(id).locator('table.cinder-table');
          await expect(table.locator(BAR)).toHaveCount(ROW_COUNT * COLUMN_COUNT);
          const geometry = await measure(table);
          if (width === 375) {
            expectStacked(geometry, true);
          } else {
            expect(geometry.headerHeight).toBeGreaterThan(1);
            expect(geometry.headerClip).toBe('none');
            expect(geometry.rows.flatMap((row) => row.cells.map((cell) => cell.label))).toEqual(
              Array.from({ length: ROW_COUNT * COLUMN_COUNT }, () => null),
            );
          }
        }
      });
    });
  });
}
