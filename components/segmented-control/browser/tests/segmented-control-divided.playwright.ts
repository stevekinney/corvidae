/// <reference lib="dom" />
/**
 * COR-3617: an attached SegmentedControl with `divided={false}` draws no line between two options
 * in any state, size or direction, and moves nothing.
 */

import { THEME_STORAGE_KEY } from '@lostgradient/testing';
import { expect, test, type Page } from '@playwright/test';

import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const CASES = [
  'first',
  'last',
  'small',
  'large',
  'vertical',
  'right-to-left',
  'disabled',
  'multiple',
  'navigation',
] as const;
const OPTION = '.cinder-segmented-control-option';

async function open(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    [THEME_STORAGE_KEY, theme],
  );
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${fixtureRoute('segmented-control')}&divided=1`, { waitUntil: 'load' });
  await expect(page.getByTestId('undivided')).toBeVisible();
}

/** What each option of one control draws and where, relative to the control. */
function options(page: Page, column: 'divided' | 'undivided', name: (typeof CASES)[number]) {
  return page
    .getByTestId(column)
    .locator(`[data-case="${name}"] .cinder-segmented-control`)
    .evaluate((control, selector) => {
      const origin = control.getBoundingClientRect();
      return {
        size: [origin.width, origin.height],
        outline: getComputedStyle(control).outlineStyle,
        options: [...control.querySelectorAll(selector)].map((option) => {
          const box = option.getBoundingClientRect();
          const style = getComputedStyle(option);
          const line = getComputedStyle(option, '::before');
          return {
            box: [box.x - origin.x, box.y - origin.y, box.width, box.height],
            padding: style.padding,
            line: line.content !== 'none' && line.opacity !== '0',
            reach: getComputedStyle(option, '::after').height,
            fill: style.backgroundColor,
            outline: style.outlineStyle,
          };
        }),
      };
    }, OPTION);
}

for (const theme of ['light', 'dark'] as const) {
  for (const name of CASES) {
    test(`in ${theme} the ${name} control loses its lines and keeps its geometry`, async ({
      page,
    }) => {
      await open(page, theme);
      const before = await options(page, 'divided', name);
      const after = await options(page, 'undivided', name);
      expect(after.options.filter((option) => option.line)).toEqual([]);
      expect(after.size).toEqual(before.size);
      expect(after.options.map(({ box, padding, reach, fill }) => [box, padding, reach, fill]))
        // The same control with its lines, option for option.
        .toEqual(
          before.options.map(({ box, padding, reach, fill }) => [box, padding, reach, fill]),
        );
    });
  }
}

/** Whether each option of one control draws a line. */
async function lines(page: Page, column: 'divided' | 'undivided') {
  const control = await options(page, column, 'first');
  return control.options.map((option) => option.line);
}

test('the default still draws a line between two unchosen neighbours', async ({ page }) => {
  await open(page);
  expect(await lines(page, 'divided')).toEqual([false, false, true]);
});

test('hover and keyboard focus bring no line back', async ({ page }) => {
  await open(page);
  const control = page.getByTestId('undivided').locator('[data-case="first"]');
  await control.locator(OPTION).nth(2).hover();
  expect(await lines(page, 'undivided')).not.toContain(true);
  await control.locator(OPTION).first().focus();
  await page.keyboard.press('ArrowRight');
  expect(await lines(page, 'undivided')).not.toContain(true);
});

test('a host that draws its own separator does not override divided={false}', async ({ page }) => {
  await open(page);
  await page.getByTestId('undivided').evaluate((column) => {
    column.style.setProperty('--_cinder-segmented-control-separator', "''");
  });
  expect(await lines(page, 'undivided')).not.toContain(true);
});

for (const name of ['first', 'last', 'vertical', 'multiple', 'navigation'] as const) {
  test(`under forced colors the ${name} control has one outline and a distinct choice`, async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await open(page);
    const control = await options(page, 'undivided', name);
    // One outline around the group: an outline on each option would read as lines between them.
    expect(control.outline).toBe('solid');
    const chosen = name === 'last' ? 2 : 0;
    for (const [index, option] of control.options.entries()) {
      if (index !== chosen) {
        expect(option.outline).toBe('none');
        expect(option.fill).not.toBe(control.options[chosen]!.fill);
      }
    }
  });
}

test('under forced colors a keyboard focus ring still draws', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  const option = page.getByTestId('undivided').locator('[data-case="first"]').locator(OPTION);
  await option.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(option.nth(1)).toHaveCSS('outline-style', 'solid');
});
