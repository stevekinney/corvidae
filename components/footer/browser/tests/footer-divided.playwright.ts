import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3600: `divided={false}` draws neither of a footer's lines, and its parts stay apart.

function measure(footer: Locator) {
  return footer.evaluate((element) => {
    const main = element.querySelector('.cinder-footer__main')!;
    const legal = element.querySelector('.cinder-footer__legal')!;
    const widths = (node: Element) => {
      const style = getComputedStyle(node);
      return [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ];
    };
    return {
      root: widths(element),
      legal: widths(legal),
      gap:
        legal.firstElementChild!.getBoundingClientRect().top - main.getBoundingClientRect().bottom,
    };
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const forcedColors of ['none', 'active'] as const) {
    test(`a footer with divided={false} draws no line (${colorScheme}, forced colors ${forcedColors})`, async ({
      page,
    }) => {
      await page.addInitScript(
        (theme) => localStorage.setItem('browser-fixture-theme', theme),
        colorScheme,
      );
      await page.emulateMedia({ colorScheme, forcedColors });
      await resizeAndSettle(page, { width: 1280, height: 900 });
      await page.goto(fixtureRoute('footer-divided'), { waitUntil: 'load' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);

      const divided = await measure(page.getByTestId('divided').locator('.cinder-footer'));
      expect(divided.root).toEqual(['1px', '0px', '0px', '0px']);
      expect(divided.legal).toEqual(['1px', '0px', '0px', '0px']);

      const undivided = await measure(page.getByTestId('undivided').locator('.cinder-footer'));
      expect(undivided.root).toEqual(['0px', '0px', '0px', '0px']);
      expect(undivided.legal).toEqual(['0px', '0px', '0px', '0px']);
      // The footer's parts stand apart by more than the 24px inside its main region.
      expect(undivided.gap).toBeGreaterThanOrEqual(32);

      // The centred layout has no legal row, only the line across its top.
      const centred = (testId: string) => page.getByTestId(testId).locator('.cinder-footer');
      await expect(centred('centered-divided')).toHaveCSS('border-top-width', '1px');
      await expect(centred('centered-undivided')).toHaveCSS('border-top-width', '0px');
    });
  }
}
