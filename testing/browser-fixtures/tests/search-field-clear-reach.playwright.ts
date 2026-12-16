/// <reference lib="dom" />
/**
 * The search field's clear button keeps a 44px target that reaches back over the field and ends
 * at the button's own edge. Centred on the button, it ran past the button and the field, so at
 * any text size the field (and a narrow scrolling column around it) and the button itself read
 * as wider than their boxes.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

for (const textSize of ['100%', '200%']) {
  test(`at ${textSize} text the clear button’s 44px target stays inside the button’s end and the field`, async ({
    page,
  }) => {
    await page.goto(fixtureRoute('search-field'), { waitUntil: 'load' });
    await page.addStyleTag({ content: `html { font-size: ${textSize} !important; }` });
    const clear = page.locator('.cinder-search-field__clear');
    await expect(clear).toBeVisible();
    const read = await clear.evaluate((button) => {
      const group = button.closest<HTMLElement>('.cinder-input-group')!;
      const box = button.getBoundingClientRect();
      const y = box.top + box.height / 2;
      const reaches = (x: number) => button.contains(document.elementFromPoint(x, y));
      return {
        field: group.scrollWidth - group.clientWidth,
        button: button.scrollWidth - button.clientWidth,
        // The far edge of a 44px target that ends at the button's end edge.
        start: reaches(box.right - 43),
        end: reaches(box.right - 1),
      };
    });
    expect(read.field).toBeLessThanOrEqual(1);
    expect(read.button).toBeLessThanOrEqual(1);
    expect(read.start).toBe(true);
    expect(read.end).toBe(true);
  });
}
