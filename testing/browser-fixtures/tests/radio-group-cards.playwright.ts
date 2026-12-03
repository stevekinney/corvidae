/// <reference lib="dom" />
/**
 * Card radio rows are flat with a tint on the chosen row, and move 1px while pressed. Computed
 * paint and a held pointer are things the DOM tests cannot see.
 */
import { loadManifest } from '@lostgradient/testing';
import { expect, test } from '@lostgradient/testing/playwright/component-page-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';

const manifest = loadManifest();
function cardsRoute(): string {
  const entry = manifest.find((candidate) => candidate.slug === 'radio-group');
  const hash = entry?.fixtures?.find((fixture) => fixture.name === 'cards')?.fixtureContentHash;
  if (hash === undefined) throw new Error('Cards fixture hash missing for radio-group.');
  return `/page/radio-group?snapshot=1&fixture=cards&fixtureContentHash=${hash}`;
}

for (const theme of ['light', 'dark']) {
  test(`card radio rows are flat, tinted when selected, and move on press in ${theme}`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 375, height: 640 });
    await page.goto(cardsRoute());
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);

    const rows = page.locator('.cinder-radio-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(rows.nth(1)).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await expect(rows.nth(0)).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    await rows.nth(1).hover();
    await page.mouse.down();
    await expect(rows.nth(1)).toHaveCSS('translate', '0px 1px');
    await page.mouse.up();
  });
}
