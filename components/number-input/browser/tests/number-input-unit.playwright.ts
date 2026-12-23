/// <reference lib="dom" />
/**
 * COR-2449 (AC8): a NumberInput's unit sits beside its number, whether the field takes its own
 * width or a fixed one. Content sizing of the text area needs an automatic width, which only a
 * browser resolves, so the distance between the digits and the unit is measured here.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const testId of ['number-input-unit', 'number-input-unit-fixed'] as const) {
  test(`the unit follows the digits (${testId})`, async ({ page }) => {
    await page.goto(fixtureRoute('number-input'), { waitUntil: 'load' });
    const host = page.getByTestId(testId);
    const input = host.locator('.cinder-number-input__input');
    const adornment = host.locator('.cinder-number-input__adornment');
    await expect(input).toBeVisible();
    await expect(adornment).toBeVisible();

    const gap = await host.evaluate((element) => {
      const field = element.querySelector<HTMLInputElement>('.cinder-number-input__input');
      const unit = element.querySelector<HTMLElement>('.cinder-number-input__adornment');
      if (field === null || unit === null) throw new Error('The field or its unit is missing.');
      // Where the unit's text starts, less where the text area ends: both read in one pass.
      const range = document.createRange();
      range.selectNodeContents(unit);
      return range.getBoundingClientRect().left - field.getBoundingClientRect().right;
    });
    // The text area ends a few characters after the digits (its minimum is 4ch), and the unit
    // starts beside it: never a field's width away.
    expect(gap).toBeGreaterThanOrEqual(-1);
    expect(gap).toBeLessThanOrEqual(16);

    const width = await input.evaluate((element) => element.getBoundingClientRect().width);
    expect(width).toBeLessThanOrEqual(80);
  });
}

for (const scale of ['computed', 'root'] as const) {
  test(`unit and steppers remain reachable at double ${scale} text size`, async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 800 });
    await page.goto(fixtureRoute('number-input'), { waitUntil: 'load' });
    await page.evaluate((mode) => {
      if (mode === 'root') {
        document.documentElement.style.fontSize = '200%';
      } else {
        const elements = Array.from(document.querySelectorAll<HTMLElement>('*'));
        const sizes = elements.map((element) => parseFloat(getComputedStyle(element).fontSize));
        elements.forEach((element, index) => {
          element.style.fontSize = `${sizes[index]! * 2}px`;
        });
      }
    }, scale);
    const host = page.getByTestId('number-input-unit');
    await host.evaluate(
      (element, width) => {
        element.style.inlineSize = `${width}px`;
      },
      scale === 'root' ? 228 : 222,
    );
    const group = host.locator('.cinder-number-input');
    const input = host.getByRole('spinbutton');
    const unit = host.locator('.cinder-number-input__adornment');
    const increment = host.getByRole('button', { name: 'Increment Timeout by 1' });
    const decrement = host.getByRole('button', { name: 'Decrement Timeout by 1' });
    for (const part of [input, unit, decrement, increment]) {
      const fits = await part.evaluate((element) => {
        const group = element.closest('.cinder-number-input')!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return box.left >= group.left && box.right <= group.right && box.bottom <= group.bottom;
      });
      expect(fits).toBe(true);
    }
    await expect(group).toBeVisible();
    await increment.click();
    await expect(input).toHaveValue('16');
    await decrement.click();
    await expect(input).toHaveValue('15');
    await input.fill('42');
    await expect(input).toHaveValue('42');
  });
}
