/// <reference lib="dom" />
/** The check and the indeterminate bar paint under a policy that loads no images. */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import {
  paints,
  serveWithStrictContentPolicy,
} from '@lostgradient/testing/playwright/strict-content-policy';
import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: every checkbox mark paints without loading an image`, async ({ page }) => {
    const violations = await serveWithStrictContentPolicy(page, colorScheme);
    await page.goto(`${fixtureRoute('checkbox')}&marks`, { waitUntil: 'load' });

    for (const id of ['mark-checked', 'mark-indeterminate', 'mark-disabled', 'mark-task']) {
      const mark = page
        .locator('.cinder-checkbox-field__control')
        .filter({ has: page.locator(`#${id}`) })
        .locator('.cinder-checkbox-field__indicator');
      expect.soft(await paints(mark), id).toBe(true);
    }
    expect(violations).toEqual([]);
  });
}
