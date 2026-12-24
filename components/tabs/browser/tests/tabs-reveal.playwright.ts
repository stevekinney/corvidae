/**
 * COR-3464: a panel the browser itself reveals makes its tab active. The unit tests dispatch a
 * `beforematch` by hand; here Chromium does the revealing, by the same "ancestor revealing" step
 * find-in-page uses, when it scrolls to a fragment inside a hidden panel. The browser's find box
 * itself cannot be driven from a test.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

const ROUTE = `${fixtureRoute('tabs')}&reveal=1`;

test('revealing a hidden panel by a fragment inside it selects its tab', async ({ page }) => {
  await page.goto(ROUTE);
  const second = page.getByRole('tab', { name: 'Second' });
  const panel = page.locator('.cinder-tab-panel[data-cinder-value="second"]');
  await expect(panel).toHaveAttribute('hidden', 'until-found');

  await page.goto(`${page.url()}#reveal-target`);

  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('The marmalade arrives on Friday.')).toBeVisible();
});
