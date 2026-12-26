/// <reference lib="dom" />
/**
 * A count Badge inside a Button follows the button's corner, inset by its block padding and
 * border, so the curves stay concentric whatever radius a theme gives buttons.
 */

import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test('a badge inside a button is concentric with the button corner', async ({ page }) => {
  await page.goto(fixtureRoute('badge'), { waitUntil: 'load' });
  // The fixture mounts after window load, and `evaluate` does not wait for an element.
  await page.locator('.cinder-badge').first().waitFor({ state: 'attached' });
  const radii = await page.evaluate(() => {
    const badge = document.querySelector('.cinder-badge');
    if (badge === null) throw new Error('Missing Badge.');
    const measure = (buttonRadius: string) => {
      const button = document.createElement('button');
      button.className = 'cinder-button button-variant-ghost button-size-small';
      button.style.setProperty('--cinder-button-radius-sm', buttonRadius);
      button.append('Checks', badge.cloneNode(true));
      document.body.append(button);
      const style = getComputedStyle(button);
      const copy = button.querySelector('.cinder-badge')!;
      const result = {
        expected:
          Math.min(Number.parseFloat(style.borderTopRightRadius), button.offsetHeight / 2) -
          Number.parseFloat(style.paddingTop) -
          Number.parseFloat(style.borderTopWidth),
        badge: Math.min(
          Number.parseFloat(getComputedStyle(copy).borderTopRightRadius),
          copy.getBoundingClientRect().height / 2,
        ),
        badgeHalfHeight: copy.getBoundingClientRect().height / 2,
      };
      button.remove();
      return result;
    };
    return { pill: measure('9999px'), rounded: measure('10px') };
  });
  // A pill button gives a pill badge.
  expect(radii.pill.badge).toBeCloseTo(radii.pill.badgeHalfHeight, 0);
  // A rounded button gives a badge whose corner is the button's minus its inset.
  expect(Math.abs(radii.rounded.badge - radii.rounded.expected)).toBeLessThanOrEqual(1);
});
