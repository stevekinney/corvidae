/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

function measureRow(row: Locator) {
  return row.evaluate((element) => {
    const rowBox = element.getBoundingClientRect();
    const measure = (selector: string) => {
      const cell = element.querySelector(selector);
      if (!cell) return null;
      const { x, y, width, height } = cell.getBoundingClientRect();
      return { x: x - rowBox.x, y: y - rowBox.y, width, height };
    };
    return {
      title: measure('th'),
      nextField: measure('td'),
      controls: measure('td[data-cinder-controls]'),
      rowHeight: rowBox.height,
      display: getComputedStyle(element).display,
    };
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto(`${fixtureRoute('table')}&emptyControls=1`);
  await expect(page.getByTestId('version-populated').getByRole('button')).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
});

test.describe('stacked Table with a touch pointer', () => {
  test.use({ viewport: { width: 390, height: 900 }, hasTouch: true, isMobile: true });

  test('an empty controls cell takes the same space as an omitted cell', async ({
    page,
  }, testInfo) => {
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    const emptyRow = page.getByTestId('version-empty');
    await expect(
      emptyRow.locator('[data-cinder-controls] > .cinder-table__cell-text:empty'),
    ).toHaveCount(1);
    const omitted = await measureRow(page.getByTestId('version-absent'));
    const empty = await measureRow(emptyRow);
    await testInfo.attach('stacked-row-boxes', {
      body: JSON.stringify({ omitted, empty }, null, 2),
      contentType: 'application/json',
    });

    expect(omitted.display).toBe('grid');
    expect(empty.display).toBe('grid');
    expect(omitted.controls).toBeNull();
    expect(empty.controls).toMatchObject({ width: 0, height: 0 });
    expect(empty.title).toEqual(omitted.title);
    expect(empty.nextField).toEqual(omitted.nextField);
    expect(empty.rowHeight).toBe(omitted.rowHeight);
  });

  test('a populated controls cell keeps a 44px button target above the linked title', async ({
    page,
  }) => {
    const button = page.getByTestId('version-populated').getByRole('button', { name: 'Remove' });
    await button.scrollIntoViewIfNeeded();
    const target = await button.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const center = box.x + box.width / 2;
      return {
        height: box.height,
        hits: [box.top + 1, box.bottom - 1].map((y) =>
          element.contains(document.elementFromPoint(center, y)),
        ),
      };
    });
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.hits).toEqual([true, true]);
  });
});

test.describe('unstacked desktop Table', () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false });

  test('the empty cell stays in the actions column', async ({ page }) => {
    const empty = await measureRow(page.getByTestId('version-empty'));
    const populated = await measureRow(page.getByTestId('version-populated'));
    expect(empty.display).toBe('table-row');
    expect(populated.display).toBe('table-row');
    expect(empty.controls).not.toBeNull();
    expect(populated.controls).not.toBeNull();
    expect(empty.controls?.width).toBeGreaterThan(0);
    expect(empty.controls?.height).toBeGreaterThan(0);
    expect(empty.controls?.x).toBe(populated.controls?.x);
    expect(empty.controls?.width).toBe(populated.controls?.width);
  });
});
