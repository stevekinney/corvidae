/// <reference lib="dom" />
/** COR-3578: the connecting mark turns inside its still icon without any of it being cut off. */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { turningReach } from '@lostgradient/testing/playwright/turning-geometry';
import { expect, test } from '@playwright/test';

test('the connecting mark stays whole all through its turn', async ({ page }) => {
  await page.goto(
    `${fixtureRoute('connection-indicator', { snapshot: false })}&status=connecting`,
    {
      waitUntil: 'load',
    },
  );
  const icon = page.locator('.cinder-connection-indicator__icon svg');
  await expect(icon).toBeVisible();

  expect(await turningReach(icon)).toBeLessThanOrEqual(1);
});
