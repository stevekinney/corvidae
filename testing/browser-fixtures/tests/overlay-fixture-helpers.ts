import { THEME_STORAGE_KEY, type Theme } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, type Page } from '@playwright/test';

export const desktopViewport = { width: 1280, height: 720 };

export async function openOverlayFixture(
  page: Page,
  slug: string,
  theme: Theme = 'light',
  fixtureName = 'assertion',
): Promise<void> {
  await resizeAndSettle(page, desktopViewport);
  await page
    .context()
    .addInitScript(([key, value]) => localStorage.setItem(key, value), [
      THEME_STORAGE_KEY,
      theme,
    ] as const);
  await page.goto(fixtureRoute(slug, { fixtureName }), { waitUntil: 'load' });
  await page.waitForSelector('#app > *', { state: 'visible' });
}

export async function scrollFixtureTo(
  page: Page,
  coordinates: { top: number; left: number },
): Promise<void> {
  const scrollContainer = page.getByTestId('transformed-scroll-container');
  await scrollContainer.evaluate((element, nextCoordinates) => {
    element.scrollTo(nextCoordinates);
  }, coordinates);
  await expect
    .poll(async () =>
      scrollContainer.evaluate((element) => ({ top: element.scrollTop, left: element.scrollLeft })),
    )
    .toEqual(coordinates);
}

export function expectVerticalPlacementGeometry(
  triggerBox: { x: number; y: number; width: number; height: number },
  overlayBox: { x: number; y: number; width: number; height: number },
  placement: string | null,
): void {
  expect(overlayBox.width).toBeGreaterThan(0);
  expect(overlayBox.height).toBeGreaterThan(0);
  expect(placement).toMatch(/^(bottom|top)/);
  const verticalGap = placement?.startsWith('top')
    ? triggerBox.y - (overlayBox.y + overlayBox.height)
    : overlayBox.y - (triggerBox.y + triggerBox.height);
  expect(verticalGap).toBeGreaterThanOrEqual(4);
  expect(verticalGap).toBeLessThanOrEqual(24);
  const triggerCenter = triggerBox.x + triggerBox.width / 2;
  expect(triggerCenter).toBeGreaterThanOrEqual(overlayBox.x - 16);
  expect(triggerCenter).toBeLessThanOrEqual(overlayBox.x + overlayBox.width + 16);
}
