/// <reference lib="dom" />
/**
 * The chevron Select, Combobox and MultiSelect share, and the MultiSelect option check, paint
 * under a policy that loads no images.
 */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import {
  paints,
  serveWithStrictContentPolicy,
} from '@lostgradient/testing/playwright/strict-content-policy';
import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: field marks paint without loading an image`, async ({ page }) => {
    const violations = await serveWithStrictContentPolicy(page, colorScheme);
    await page.goto(`${fixtureRoute('combobox')}&marks`, { waitUntil: 'load' });

    for (const field of ['native', 'listbox', 'combobox', 'multi-select']) {
      const chevron = page.getByTestId(field).locator('.cinder-_field-chevron');
      expect.soft(await paints(chevron), `${field} chevron`).toBe(true);
    }

    // A loading Select turns the chevron into a ring, which the chevron's shape must not cut.
    await expect(page.getByTestId('loading').locator('.cinder-_field-chevron')).toHaveCSS(
      'clip-path',
      'none',
    );

    await page.getByTestId('multi-select').locator('#mark-multi').click();
    const check = page.locator('#mark-multi-option-0').locator('.cinder-checkbox-field__indicator');
    expect.soft(await paints(check), 'multi-select option check').toBe(true);
    expect(violations).toEqual([]);
  });
}
