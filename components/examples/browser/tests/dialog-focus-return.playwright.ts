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
  // A click asks for no ring.
  await expect(page.getByTestId('rows')).toHaveCSS('outline-style', 'none');
});

test('a delete made from the keyboard rings the list it leaves focus on, inside its edge', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).focus();
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('button', { name: 'Confirm delete' });
  await expect(confirm).toBeVisible();
  for (let presses = 0; presses < 4; presses += 1) {
    if (await confirm.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');

  const rows = page.getByTestId('rows');
  await expect(rows).toBeFocused();
  await expect(rows).toHaveCSS('outline-style', 'solid');
  await expect(rows).toHaveCSS('outline-width', '2px');
  await expect(rows).toHaveCSS('outline-offset', '-2px');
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
