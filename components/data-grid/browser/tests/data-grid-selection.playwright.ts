import type { Page } from '@playwright/test';

import { loadManifest, runAxe, type AxeBuckets } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';

const entriesBySlug = new Map(loadManifest().map((entry) => [entry.slug, entry] as const));
const desktopViewport = { name: 'desktop', width: 1280, height: 900 } as const;
const lightTheme = 'light' as const;
const ordersExample = '#example-mount-orders';

function getEntry(slug: string) {
  const entry = entriesBySlug.get(slug);
  if (!entry) throw new Error(`Component manifest is missing slug: ${slug}`);
  return entry;
}

function axeViolations(buckets: AxeBuckets): unknown[] {
  return Object.values(buckets).flat();
}

function cellAt(page: Page, rowIndex: number, columnIndex: number) {
  return page
    .locator(`${ordersExample} [role="row"][aria-rowindex="${rowIndex + 2}"] [role="gridcell"]`)
    .nth(columnIndex);
}

async function expectActiveCell(page: Page, rowIndex: number, columnIndex: number): Promise<void> {
  const grid = page.locator(`${ordersExample} [role="grid"]`);
  const cell = cellAt(page, rowIndex, columnIndex);
  const cellId = await cell.getAttribute('id');

  expect(cellId).toBeTruthy();
  await expect(grid).toHaveAttribute('aria-activedescendant', cellId!);
  await expect(cell).toHaveAttribute('data-cinder-active', 'true');
}

test.describe('DataGrid selection keyboard behavior', () => {
  test('copy in an editing input uses the native selected text', async ({ componentPage }) => {
    const page = await componentPage.open({
      entry: getEntry('data-grid'),
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
    });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await cellAt(page, 0, 1).dblclick();
    const input = cellAt(page, 0, 1).locator('input');
    await expect(input).toBeFocused();
    await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(4, 12));
    await page.keyboard.press('Control+C');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Lovelace');
    expect(
      await input.evaluate((element: HTMLInputElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    ).toEqual([4, 12]);
  });
  test('drag and shift-click select cells without selecting browser text', async ({
    componentPage,
  }) => {
    const page = await componentPage.open({
      entry: getEntry('data-grid'),
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (text: string) => {
            Reflect.set(window, '__cinderDataGridCopiedText', text);
            return Promise.resolve();
          },
        },
      });
    });
    const first = cellAt(page, 0, 0);
    const last = cellAt(page, 1, 1);
    const start = (await first.boundingBox())!;
    const end = (await last.boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(
      page.locator(`${ordersExample} [role="gridcell"][aria-selected="true"]`),
    ).toHaveCount(4);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
    await page.keyboard.press('Control+C');
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, '__cinderDataGridCopiedText')))
      .toBe('ORD-1001\tAda Lovelace\nORD-1002\tGrace Hopper');
    await expect(page.locator(`${ordersExample} [role="status"]`)).toHaveText('Copied 4 cells');
    await first.click();
    await last.click({ modifiers: ['Shift'] });
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
    await page.keyboard.press('Control+C');
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, '__cinderDataGridCopiedText')))
      .toBe('ORD-1001\tAda Lovelace\nORD-1002\tGrace Hopper');
    await expect(page.locator(`${ordersExample} [role="status"]`)).toHaveText('Copied 4 cells');
  });
  test('supports range selection, spreadsheet navigation, copy, and axe-clean selected state', async ({
    componentPage,
  }) => {
    const page = await componentPage.open({
      entry: getEntry('data-grid'),
      theme: lightTheme,
      viewport: desktopViewport,
      fixtureName: 'assertion',
    });

    const grid = page.locator(`${ordersExample} [role="grid"]`);
    const selectedCells = page.locator(`${ordersExample} [role="gridcell"][aria-selected="true"]`);

    await expect(grid).toBeVisible();
    await expect(page.locator(`${ordersExample} [role="gridcell"]`)).toHaveCount(20);

    await grid.focus();
    await expect(grid).toBeFocused();
    await expectActiveCell(page, 0, 0);

    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');

    await expectActiveCell(page, 1, 1);
    await expect(selectedCells).toHaveCount(4);
    await expect(grid).toHaveAttribute('aria-multiselectable', 'true');
    await expect(
      page.locator(`${ordersExample} [role="gridcell"][data-cinder-anchor]`),
    ).toHaveCount(1);

    const buckets = await runAxe(
      page,
      { slug: 'data-grid', theme: lightTheme, viewport: desktopViewport.name, fixture: 'orders' },
      { include: ordersExample },
    );
    expect(axeViolations(buckets)).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(selectedCells).toHaveCount(1);

    await page.keyboard.press('End');
    await expectActiveCell(page, 1, 4);

    await page.keyboard.press('Tab');
    await expectActiveCell(page, 2, 0);

    await page.keyboard.press('Control+Home');
    await expectActiveCell(page, 0, 0);

    await page.keyboard.press('Control+End');
    await expectActiveCell(page, 3, 4);

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText(text: string) {
            Reflect.set(window, '__cinderDataGridCopiedText', text);
            return Promise.resolve();
          },
        },
      });
    });

    await page.keyboard.press('Control+A');
    await expect(selectedCells).toHaveCount(20);

    await page.keyboard.press('Control+C');
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, '__cinderDataGridCopiedText')))
      .toBe(
        'ORD-1001\tAda Lovelace\tPacked\t$124\tToday\n' +
          'ORD-1002\tGrace Hopper\tShipped\t$256\tYesterday\n' +
          'ORD-1003\tAlan Turing\tQueued\t$88\tMonday\n' +
          'ORD-1004\tMargaret Hamilton\tDelivered\t$318\tFriday',
      );
  });
});
