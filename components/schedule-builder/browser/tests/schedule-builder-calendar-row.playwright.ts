/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

test('the start date lines up with the fields beside it, its icon centred in its button', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('schedule-builder', { fixtureName: 'calendar-interval' }), {
    waitUntil: 'load',
  });
  const boxOf = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    if (box === null) throw new Error(`${selector} is not drawn.`);
    return box;
  };
  const unit = await boxOf('select[id$="-calendar-unit"]');
  const date = await boxOf('.cinder-date-picker__control');
  expect(Math.abs(date.y - unit.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(date.height - unit.height)).toBeLessThanOrEqual(1);

  const button = await boxOf('.cinder-date-picker__trigger');
  const icon = await boxOf('.cinder-date-picker__trigger svg');
  const middle = (box: { x: number; width: number }) => box.x + box.width / 2;
  expect(Math.abs(middle(icon) - middle(button))).toBeLessThanOrEqual(1);

  // One ring wraps the whole field, and the input inside draws none.
  const input = page.locator('.cinder-date-picker__input');
  const field = page.locator('.cinder-date-picker__control');
  await expect(field).toHaveCSS('box-shadow', 'none');
  await input.focus();
  await expect(field).not.toHaveCSS('box-shadow', 'none');
  await expect(input).toHaveCSS('box-shadow', 'none');
});

test('a repeat that renders alone starts at the top of the builder', async ({ page }) => {
  await page.goto(fixtureRoute('schedule-builder', { fixtureName: 'after-completion' }), {
    waitUntil: 'load',
  });
  const builder = await page.locator('.cinder-schedule-builder').boundingBox();
  const label = await page.getByText('Count', { exact: true }).boundingBox();
  expect(label!.y - builder!.y).toBeLessThanOrEqual(2);
});
