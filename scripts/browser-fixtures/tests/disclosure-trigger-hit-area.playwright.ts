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

async function target(page: Page) {
  return page.locator(TRIGGER).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      face: { width: box.width, height: box.height },
      // The target grows toward block and inline start, never toward the adjacent Edit action.
      fineEdge: { x: box.right - 24 + 1, y: box.bottom - 24 + 1 },
      coarseEdge: { x: box.right - 44 + 1, y: box.bottom - 44 + 1 },
    };
  });
}

test('keeps its compact face while a fine-pointer edge press reaches the 24px target', async ({
  page,
}) => {
  await open(page);
  expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
  const geometry = await target(page);
  expect(geometry.face.height).toBeLessThan(24);
  await page.mouse.click(geometry.fineEdge.x, geometry.fineEdge.y);
  await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('fixture-input-schema')).toBeVisible();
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
    const geometry = await target(page);
    expect(geometry.face.height).toBeLessThan(44);
    await page.touchscreen.tap(geometry.coarseEdge.x, geometry.coarseEdge.y);
    await expect(page.locator(TRIGGER)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('fixture-input-schema')).toBeVisible();
    await expect(page.getByTestId('fixture-input-edited')).toHaveText('not edited');
    await page.getByRole('button', { name: 'Edit input' }).tap();
    await expect(page.getByTestId('fixture-input-edited')).toHaveText('edited');
  } finally {
    await context.close();
  }
});
