/// <reference lib="dom" />
/** The selected radio's dot paints under a policy that loads no images. */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import {
  paints,
  serveWithStrictContentPolicy,
} from '@lostgradient/testing/playwright/strict-content-policy';
import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: the radio dot paints without loading an image`, async ({ page }) => {
    const violations = await serveWithStrictContentPolicy(page, colorScheme);
    await page.goto(`${fixtureRoute('radio-group')}&marks`, { waitUntil: 'load' });

    for (const id of ['mark-enabled-one', 'mark-disabled-one']) {
      const mark = page
        .locator('.cinder-radio-row__control')
        .filter({ has: page.locator(`#${id}`) })
        .locator('.cinder-radio-row__indicator');
      expect.soft(await paints(mark), id).toBe(true);
    }
    expect(violations).toEqual([]);
  });
}
