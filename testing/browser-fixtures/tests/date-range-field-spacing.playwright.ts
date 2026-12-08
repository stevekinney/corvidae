/// <reference lib="dom" />
/**
 * COR-2909: measured at 390 and 1280 on the `spacing` fixture, once for a field with no error and
 * once for one with an error on its row:
 *
 * - the row description's top sits 4 to 8px under the controls row's bottom,
 * - with an error on the field, the two date controls' tops are within 1px of each other,
 * - the calendar button's centre is within 1px of the controls' centre.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 800 });
  await page.goto(fixtureRoute('date-range-field', { fixtureName: 'spacing' }), {
    waitUntil: 'load',
  });
}

async function measure(page: Page, testId: string) {
  const field = page.getByTestId(testId);
  await expect(field.locator('input.cinder-date-range-field__date-input')).toHaveCount(2);
  await expect(field.locator('.cinder-date-range-field__inputs')).toBeAttached();
  await expect(field.locator('.cinder-date-range-field__calendar-trigger')).toBeAttached();
  await expect(field.locator('.cinder-date-range-field__description')).toBeAttached();
  await expect(field.locator('.cinder-date-range-field__error')).toBeAttached();
  return readGeometry(page, testId);
}

function readGeometry(page: Page, testId: string) {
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
    const error = rect('.cinder-date-range-field__error');
    return {
      gap: description.top - row.bottom,
      topsApart: Math.abs(start.top - end.top),
      centreApart: Math.abs(trigger.top + trigger.height / 2 - (start.top + start.height / 2)),
      errorHeight: error.height,
    };
  }, testId);
}

test('waits for the fixture mounted after the document load event', async ({ page }) => {
  await page.route('**/page/date-range-field?*', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const script = html.match(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"[^>]*><\/script>/);
    if (script === null) throw new Error('The fixture page has no module entry.');
    const delayedEntry = `<script>
      window.addEventListener('release-fixture-entry', () => {
        const entry = document.createElement('script');
        entry.type = 'module';
        entry.src = ${JSON.stringify(script[1])};
        document.head.append(entry);
      }, { once: true });
    </script>`;
    await route.fulfill({ response, body: html.replace(script[0], delayedEntry) });
  });

  await open(page, 390);
  expect(await rejectionOf(readGeometry(page, 'plain'))).toMatchObject({
    message: expect.stringContaining('The plain field is not on the page.'),
  });
  const measurement = measure(page, 'plain');
  await page.evaluate(() => window.dispatchEvent(new Event('release-fixture-entry')));
  const result = await measurement;
  expect(result.gap).toBeGreaterThanOrEqual(4);
  expect(result.gap).toBeLessThanOrEqual(8);
});

for (const width of [390, 1280]) {
  for (const testId of ['plain', 'invalid']) {
    test.describe(`the ${testId} field at ${width}px`, () => {
      test('its row description sits 4 to 8px under the controls', async ({ page }) => {
        await open(page, width);
        const read = await measure(page, testId);
        expect(read.gap).toBeGreaterThanOrEqual(4);
        expect(read.gap).toBeLessThanOrEqual(8);
      });

      test('its two date controls stay level', async ({ page }) => {
        await open(page, width);
        const read = await measure(page, testId);
        // The invalid field's error line is drawn, so level controls are not an empty-row accident.
        if (testId === 'invalid') expect(read.errorHeight).toBeGreaterThan(0);
        expect(read.topsApart).toBeLessThanOrEqual(1);
      });

      test('its calendar button is centred on the controls', async ({ page }) => {
        await open(page, width);
        const read = await measure(page, testId);
        expect(read.centreApart).toBeLessThanOrEqual(1);
      });
    });
  }
}
