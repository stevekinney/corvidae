/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

const TRIGGER = 'button[aria-label="View Input JSON Schema"]';

async function open(page: Page): Promise<void> {
  await page.goto(fixtureRoute('disclosure-trigger', { fixtureName: 'hit-area' }), {
    waitUntil: 'load',
  });
  await page.locator(TRIGGER).waitFor({ state: 'visible' });
}

/** A point one pixel inside each block edge of a `size` px target centred on the trigger's line. */
async function target(page: Page, size: number) {
  return page.locator(TRIGGER).evaluate((element, size) => {
    const box = element.getBoundingClientRect();
    // The target grows evenly above and below the line, and inline only toward the start, never
    // toward the adjacent Edit action. Its edges come from the measured box and the target size.
    const reach = (size - box.height) / 2;
    const x = box.right - size + 1;
    return {
      face: { width: box.width, height: box.height },
      top: { x, y: box.top - reach + 1 },
      bottom: { x, y: box.bottom + reach - 1 },
    };
  }, size);
}

test('keeps its compact face while a fine-pointer edge press reaches the 24px target', async ({
  page,
}) => {
  await open(page);
  expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
  const geometry = await target(page, 24);
  expect(geometry.face.height).toBeLessThan(24);
  await page.mouse.click(geometry.top.x, geometry.top.y);
  await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('fixture-input-schema')).toBeVisible();
  await page.mouse.click(geometry.bottom.x, geometry.bottom.y);
  await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'false');
  await page.mouse.click(geometry.bottom.x, geometry.bottom.y);
  await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Edit input' }).click();
  await expect(page.getByTestId('fixture-input-edited')).toHaveText('edited');
});

test('keeps the 44px coarse target away from the adjacent action', async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await open(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    const geometry = await target(page, 44);
    expect(geometry.face.height).toBeLessThan(44);
    await page.touchscreen.tap(geometry.top.x, geometry.top.y);
    await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('fixture-input-schema')).toBeVisible();
    await page.touchscreen.tap(geometry.bottom.x, geometry.bottom.y);
    await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'false');
    await page.touchscreen.tap(geometry.bottom.x, geometry.bottom.y);
    await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('fixture-input-edited')).toHaveText('not edited');
    await page.getByRole('button', { name: 'Edit input' }).tap();
    await expect(page.getByTestId('fixture-input-edited')).toHaveText('edited');
  } finally {
    await context.close();
  }
});
