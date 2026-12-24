/// <reference lib="dom" />
/**
 * COR-3516: a page can load the shared row stylesheet again, with a component of its own, after the
 * layout has loaded a component that restyles its rows. The row stylesheet's defaults must lose
 * whichever loads last.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

test('navigation items look the same when the row stylesheet loads last', async ({ page }) => {
  await page.goto(fixtureRoute('navigation-bar'), { waitUntil: 'load' });
  const items = page.locator('.cinder-navigation-item');
  await expect(items.first()).toHaveAttribute('data-cinder-row-divider', '');
  // A bar sets its tabs' padding itself, so measure an item outside one as well.
  await items.first().evaluate((item) => document.body.append(item.cloneNode(true)));
  const read = () =>
    items.evaluateAll((elements) =>
      elements.map((element) => {
        const { display, gap, padding, borderRadius } = getComputedStyle(element);
        const divider = getComputedStyle(element, '::after').content;
        return { display, gap, padding, borderRadius, divider };
      }),
    );
  const before = await read();
  expect(before.map(({ divider }) => divider)).not.toContain('""');

  await page.addStyleTag({
    path: Bun.resolveSync('@lostgradient/foundation/components/_row-item.css', import.meta.dirname),
  });

  expect(await read()).toEqual(before);
});
