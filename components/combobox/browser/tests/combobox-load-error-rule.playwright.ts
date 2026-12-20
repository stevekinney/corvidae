/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

const profiles = [
  { width: 1280, touch: false },
  { width: 320, touch: false },
  { width: 375, touch: true },
];
const states = ['only', 'options', 'empty', 'footer'];

for (const { width, touch } of profiles) {
  test.describe(`Combobox load errors at ${width}px`, () => {
    test.use({
      viewport: { width, height: 844 },
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: 'reduce',
    });

    for (const state of states) {
      test(`renders the divider for the ${state} state`, async ({ page }) => {
        await page.goto(`${fixtureRoute('combobox')}&loadError=1`);
        const id = `error-${state}`;
        const input = page.locator(`#${id}`);
        await input.click();
        if (state === 'empty') await input.fill('NoSuchAttribute');

        const panel = page.locator(`#${id}-panel`);
        const error = panel.getByRole('alert');
        await expect(error).toBeVisible();

        const listbox = panel.locator('.cinder-combobox__listbox');
        const empty = panel.locator('.cinder-combobox__empty');
        const footer = panel.locator('.cinder-combobox__footer');
        if (state === 'options') {
          await expect(listbox.getByRole('option')).toHaveCount(6);
        } else {
          await expect(listbox).toBeHidden();
        }
        if (state === 'empty') {
          await expect(empty).toHaveText('No results for “NoSuchAttribute”');
        } else {
          await expect(empty).toHaveCount(0);
        }

        const followedByResults = state === 'options' || state === 'empty';
        await expect(error).toHaveCSS('border-block-end-width', followedByResults ? '1px' : '0px');
        await expect(error).toHaveCSS('margin-block-end', followedByResults ? '4px' : '0px');

        if (state === 'footer') {
          await expect(footer).toBeVisible();
          await expect(footer).toHaveCSS('border-block-start-width', '1px');
        } else {
          await expect(footer).toHaveCount(0);
        }

        if (state === 'only') {
          const bottomGap = await panel.evaluate((element) => {
            const style = getComputedStyle(element);
            const contentBottom =
              element.getBoundingClientRect().bottom -
              Number.parseFloat(style.borderBlockEndWidth) -
              Number.parseFloat(style.paddingBlockEnd);
            const errorBottom = element
              .querySelector('[role="alert"]')!
              .getBoundingClientRect().bottom;
            return contentBottom - errorBottom;
          });
          expect(Math.abs(bottomGap)).toBeLessThanOrEqual(1);

          if (touch) {
            const retry = error.getByRole('button', { name: 'Try again' });
            const hits = await retry.evaluate((button) => {
              const { x, y, width, height } = button.getBoundingClientRect();
              return [-20, 20].map((offset) =>
                button.contains(document.elementFromPoint(x + width / 2, y + height / 2 + offset)),
              );
            });
            expect(hits).toEqual([true, true]);
          }
        }
      });
    }
  });
}
