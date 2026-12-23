/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

test('the start date lines up with the fields beside it, its icon centred in its button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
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
});
