/// <reference lib="dom" />
/**
 * COR-2909: a DateRangeField's row description sits 4 to 8px under its controls, with and without
 * an error on the row, and its two date controls and calendar button stay level. Measured at 390
 * and 1280 on the `spacing` fixture, in one pass per field.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

function measure(page: Page, testId: string) {
  return page.evaluate((id) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    if (root === null) throw new Error(`The ${id} field is not on the page.`);
    const rect = (selector: string) => {
      const element = root.querySelector(selector);
      if (element === null) throw new Error(`${selector} is not in the ${id} field.`);
      return element.getBoundingClientRect();
    };
    const [start, end] = [
      ...root.querySelectorAll('input.cinder-date-range-field__date-input'),
    ].map((input) => input.getBoundingClientRect());
    if (start === undefined || end === undefined) throw new Error('The date controls are missing.');
    const row = rect('.cinder-date-range-field__inputs');
    const trigger = rect('.cinder-date-range-field__calendar-trigger');
    const description = rect('.cinder-date-range-field__description');
    return {
      gap: description.top - row.bottom,
      topsApart: Math.abs(start.top - end.top),
      centreApart: Math.abs(trigger.top + trigger.height / 2 - (start.top + start.height / 2)),
    };
  }, testId);
}

for (const width of [390, 1280]) {
  for (const testId of ['plain', 'invalid']) {
    test(`the ${testId} row description sits 4 to 8px under the controls at ${width}px`, async ({
      page,
    }) => {
      await resizeAndSettle(page, { width, height: 800 });
      await page.goto(fixtureRoute('date-range-field', { fixtureName: 'spacing' }), {
        waitUntil: 'load',
      });
      const read = await measure(page, testId);
      expect(read.gap).toBeGreaterThanOrEqual(4);
      expect(read.gap).toBeLessThanOrEqual(8);
      expect(read.topsApart).toBeLessThanOrEqual(1);
      expect(read.centreApart).toBeLessThanOrEqual(1);
    });
  }
}
