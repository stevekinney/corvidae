/// <reference lib="dom" />
/**
 * A number typed into the editor and confirmed with Enter is kept. The number field finishes on
 * Enter and on losing focus, and closing the popover takes that focus away in the middle of the
 * key press, an order of events only a browser produces.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

test('Enter keeps a number typed over an empty one', async ({ page }) => {
  await page.goto(fixtureRoute('invocation-rule-builder'), { waitUntil: 'load' });
  await page
    .getByTestId('number-conditions')
    .getByRole('button', { name: /^Edit / })
    .click();
  const part = page.getByTestId('number-conditions').locator('[data-irb-part]');
  await expect(part).toContainText('Retry count is at least 3');

  await part.click();
  const value = page.getByRole('dialog').getByRole('spinbutton');
  await value.fill('');
  await expect(part).toContainText('no value yet');
  await value.fill('7');
  await value.press('Enter');

  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(part).toContainText('Retry count is at least 7');
});
