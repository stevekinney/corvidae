/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import {
  fixtureRoute,
  setFixtureWidth,
} from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3619: `size="large"` heads a section at 24px on a wide page and 20px on a phone.

function title(page: Page, testId: string) {
  return page
    .getByTestId(testId)
    .locator('.cinder-section__title')
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
}

/** How far the action's centre sits from the centre of the title's line. */
function actionOffset(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((root) => {
    const heading = root.querySelector('.cinder-section__title')!.getBoundingClientRect();
    const action = root.querySelector('.cinder-section__actions > *')!.getBoundingClientRect();
    return action.top + action.height / 2 - (heading.top + heading.height / 2);
  });
}

for (const { width, large, display } of [
  { width: 390, large: 20, display: 24 },
  { width: 1280, large: 24, display: 48 },
]) {
  test(`Section title sizes at ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(fixtureRoute('section-sizes'), { waitUntil: 'load' });
    expect(await title(page, 'large')).toBe(large);
    expect(await title(page, 'large-nested')).toBe(large);
    // The other sizes keep what they had.
    expect(await title(page, 'default')).toBe(16);
    expect(await title(page, 'default-nested')).toBe(13);
    expect(await title(page, 'display')).toBe(display);
    const inside = page.getByTestId('inside-large').getByRole('heading', { name: 'Mornings' });
    await expect(inside).toHaveCSS('font-size', '16px');
    // The actions sit on the title's line at least as closely as at the default size.
    for (const suffix of ['', '-nested']) {
      const usual = Math.abs(await actionOffset(page, `default${suffix}`));
      const large = Math.abs(await actionOffset(page, `large${suffix}`));
      expect(large).toBeLessThanOrEqual(usual + 0.5);
    }
  });
}

test('a large Section in a narrow column takes the phone size on a wide page', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('section-sizes'), { waitUntil: 'load' });
  await setFixtureWidth(page.getByTestId('large'), '20rem');
  expect(await title(page, 'large')).toBe(20);
});
