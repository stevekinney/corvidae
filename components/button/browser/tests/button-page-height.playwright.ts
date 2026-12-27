/// <reference lib="dom" />
/**
 * COR-3662: a height the page sets through `--cinder-button-height-*` holds on a touch screen, where
 * a Button with none set keeps its painted height and ignores the raised control step.
 */
import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const PAINTED = { xs: 24, sm: 28, md: 32, lg: 40 };
const COMFORTABLE = { xs: 24, sm: 32, md: 40, lg: 48 };

/** Every button of a row, by its `data-probe`, as `[width, height]` in whole pixels. */
function measure(page: Page, row: string) {
  return page
    .getByTestId(row)
    .locator('[data-probe]')
    .evaluateAll((buttons) =>
      Object.fromEntries(
        buttons.map((button) => {
          const { width, height } = button.getBoundingClientRect();
          return [button.getAttribute('data-probe'), [Math.round(width), Math.round(height)]];
        }),
      ),
    );
}

function expectRow(read: Record<string, number[]>, heights: typeof PAINTED, face: number): void {
  for (const size of ['xs', 'sm', 'md', 'lg'] as const) {
    expect(read[size]![1], size).toBe(heights[size]);
  }
  expect(read['icon'], 'icon-only is square').toEqual([heights.md, heights.md]);
  expect(read['face']![1], 'touchFace').toBe(face);
  expect(read['face-icon'], 'icon-only touchFace is square').toEqual([face, face]);
}

const every = (height: number) => ({ xs: height, sm: height, md: height, lg: height });

test.describe('a page-set Button height on a coarse pointer', () => {
  // `isMobile` is not a Firefox option, so these say only what every engine resolves.
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    // Chromium needs both to report a coarse pointer; Firefox does not take `isMobile`.
    isMobile: async ({ browserName }, use) => use(browserName !== 'firefox'),
  });

  test.beforeEach(async ({ page }) => {
    await page.goto(`${fixtureRoute('button')}&heights=1`, { waitUntil: 'load' });
    await expect(page.getByTestId('button-heights')).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
  });

  test('holds at every size, from an ancestor', async ({ page }) => {
    expectRow(await measure(page, 'tall'), every(48), 48);
    // Exactly the 44px the raised control step computes to.
    expectRow(await measure(page, 'target'), every(44), 44);
  });

  test('holds from the root and from the button itself, below the painted height too', async ({
    page,
  }) => {
    await page.evaluate(() => {
      // 38px: under the 40px painted height, over the 37px the large label and padding need.
      document.documentElement.style.setProperty('--cinder-button-height-lg', '2.375rem');
    });
    const fromRoot = await measure(page, 'default');
    expect(fromRoot['lg']![1]).toBe(38);
    await page
      .getByTestId('default')
      .locator('[data-probe="sm"]')
      .evaluate((button) => button.style.setProperty('--cinder-button-height-sm', '3.5rem'));
    const fromButton = await measure(page, 'default');
    expect(fromButton['sm']![1]).toBe(56);
  });

  test('is the painted height when the page sets none', async ({ page }) => {
    expectRow(await measure(page, 'default'), PAINTED, 44);
    expectRow(await measure(page, 'raised'), PAINTED, 44);
    expectRow(await measure(page, 'comfortable'), COMFORTABLE, 44);
  });
});

test.describe('a page-set Button height on a fine pointer', () => {
  test('is unchanged', async ({ page }) => {
    await page.goto(`${fixtureRoute('button')}&heights=1`, { waitUntil: 'load' });
    await expect(page.getByTestId('button-heights')).toBeVisible();
    expectRow(await measure(page, 'default'), PAINTED, 28);
    expectRow(await measure(page, 'tall'), every(48), 48);
  });
});
