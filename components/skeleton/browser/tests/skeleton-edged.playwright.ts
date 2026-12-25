/// <reference lib="dom" />
/**
 * COR-3613: a grouped placeholder draws the surface of the GroupedList it stands for, with its edge
 * or without, so the outline and the fill do not change when the rows load.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';

const SCHEMES = [
  { name: 'light', theme: 'light', forcedColors: 'none' },
  { name: 'dark', theme: 'dark', forcedColors: 'none' },
  { name: 'forced colors', theme: 'light', forcedColors: 'active' },
] as const;

async function open(page: Page, scheme: (typeof SCHEMES)[number]) {
  await page.addInitScript(
    (theme) => localStorage.setItem('browser-fixture-theme', theme),
    scheme.theme,
  );
  await page.emulateMedia({ colorScheme: scheme.theme, forcedColors: scheme.forcedColors });
  await page.goto(fixtureRoute('skeleton-edged'), { waitUntil: 'load' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', scheme.theme);
}

/** What a surface draws: its fill, its own border and the overlay that carries the page edge. */
function surface(element: Locator) {
  return element.evaluate((node) => {
    const own = getComputedStyle(node);
    const overlay = getComputedStyle(node, '::after');
    const drawn = overlay.content !== 'none';
    return {
      fill: own.backgroundColor,
      borderWidth: own.borderTopWidth,
      borderStyle: own.borderTopStyle,
      borderColor: own.borderTopWidth === '0px' ? 'none' : own.borderTopColor,
      radius: own.borderTopLeftRadius,
      overlayWidth: drawn ? overlay.borderTopWidth : 'none',
      overlayColor: drawn ? overlay.borderTopColor : 'none',
    };
  });
}

for (const scheme of SCHEMES) {
  for (const testId of ['edged', 'edgeless'] as const) {
    test(`in ${scheme.name} the ${testId} placeholder matches its list`, async ({ page }) => {
      await open(page, scheme);
      const pair = page.getByTestId(testId);
      const placeholder = await surface(pair.locator('.cinder-skeleton-grouped'));
      const loaded = await surface(pair.locator('.cinder-grouped-list__group'));
      expect(placeholder).toEqual(loaded);
    });
  }

  test(`in ${scheme.name} a placeholder with edged unset is the edged one`, async ({ page }) => {
    await open(page, scheme);
    const unset = await surface(page.getByTestId('unset').locator('.cinder-skeleton-grouped'));
    const list = await surface(page.getByTestId('edged').locator('.cinder-grouped-list__group'));
    expect(unset).toEqual(list);
  });
}
