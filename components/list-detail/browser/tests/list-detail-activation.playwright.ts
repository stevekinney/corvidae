/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

test.describe('ListDetail native row activation', () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test.beforeEach(async ({ page }) => {
    await page.goto(fixtureRoute('list-detail', { fixtureName: 'native-activation' }));
    await expect(page.locator('.cinder-list-detail')).toHaveAttribute(
      'data-cinder-layout',
      'stacked',
    );
  });

  for (const activation of ['Enter', 'Space', 'pointer'] as const) {
    test(`${activation} opens the detail and Back restores the row focus`, async ({ page }) => {
      const row = page.getByRole('button', { name: 'Alpha chat', exact: true });
      const back = page.getByRole('button', { name: 'Back', exact: true });

      await row.focus();
      if (activation === 'pointer') await row.click();
      else await page.keyboard.press(activation);

      await expect(page.getByRole('heading', { name: 'Alpha chat detail' })).toBeVisible();
      await expect(back).toBeFocused();
      await expect(page.getByLabel('Selection changes')).toHaveText('1');
      await back.press('Enter');
      await expect(row).toBeVisible();
      await expect(row).toBeFocused();
      await expect(back).toHaveCount(0);
      await expect(page.getByLabel('Selection changes')).toHaveText('2');
    });
  }

  test('secondary row actions do not open the detail', async ({ page }) => {
    const action = page.getByRole('button', { name: 'More actions for Alpha chat' });
    for (const activation of ['Enter', 'Space', 'pointer'] as const) {
      await action.focus();
      if (activation === 'pointer') await action.click();
      else await page.keyboard.press(activation);
      await expect(action).toBeFocused();
      await expect(page.getByLabel('Selection changes')).toHaveText('0');
      await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
    }
  });

  test('Enter preserves native link navigation', async ({ page }) => {
    await page.goto(fixtureRoute('list-detail', { fixtureName: 'linked-rows' }));
    await expect(page.locator('.cinder-list-detail')).toHaveAttribute(
      'data-cinder-layout',
      'stacked',
    );
    const row = page.getByRole('link', { name: 'Alpha chat', exact: true });
    await expect(row).toHaveAttribute('href', '#alpha');
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#alpha$/);
    await expect(page.getByRole('heading', { name: 'Alpha chat detail' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeFocused();
    await expect(page.getByLabel('Selection changes')).toHaveText('1');
  });
});

test.describe('ListDetail wide row activation', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('Enter and Space keep focus in the visible list and J/K still move between rows', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('list-detail', { fixtureName: 'native-activation' }));
    const root = page.locator('.cinder-list-detail');
    await expect(root).toHaveAttribute('data-cinder-layout', 'split');
    const alpha = page.getByRole('button', { name: 'Alpha chat', exact: true });
    const beta = page.getByRole('button', { name: 'Beta chat', exact: true });
    await alpha.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Alpha chat detail' })).toBeVisible();
    await expect(alpha).toBeFocused();
    await expect(page.getByLabel('Selection changes')).toHaveText('1');
    await page.keyboard.press('Control+j');
    await expect(alpha).toBeFocused();
    await page.keyboard.press('j');
    await expect(beta).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByRole('heading', { name: 'Beta chat detail' })).toBeVisible();
    await expect(beta).toBeFocused();
    await page.keyboard.press('k');
    await expect(page.getByLabel('Selection changes')).toHaveText('2');
    await expect(alpha).toBeFocused();
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  });
});
