import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

test('focus goes to what survives when a delete removes the button that opened the dialog', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).click();
  await page.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByTestId('rows')).toBeFocused();
});

test('a dialog opened from a menu item hands focus back to the menu button', async ({ page }) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: 'Review rows' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByRole('button', { name: 'Row actions' })).toBeFocused();
});
