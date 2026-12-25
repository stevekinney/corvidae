/**
 * A compound part's Playground stage is decided once, not raced.
 *
 * A stage that shows guidance first and swaps in a live preview when a lazily imported module
 * resolves changes under anything that already read it. A part of a compound says which component
 * it belongs to from the first paint, including a part that could mount alone but would draw only
 * a line or a bare label (DropdownSeparator, DropdownGroup), and that never changes.
 */
import { expect, test, type Page } from '@playwright/test';

const PARTS = ['dropdown-separator', 'dropdown-group', 'dropdown-item'] as const;
const PARENT = 'dropdown';

const SWAPPED = '__compoundPartStageSwapped';

/** Record whether the guidance ever leaves the page, or a live preview ever joins it. */
async function watchForSwap(page: Page): Promise<void> {
  await page.addInitScript((flag) => {
    const state = window as unknown as Record<string, boolean>;
    let seen = false;
    state[flag] = false;
    new MutationObserver(() => {
      const guidance = document.querySelector('.dx-playground [data-stage-composed]') !== null;
      const live = document.querySelector('.dx-playground .example-preview') !== null;
      seen ||= guidance;
      if ((seen && !guidance) || live) state[flag] = true;
    }).observe(document, { subtree: true, childList: true, attributes: true });
  }, SWAPPED);
}

for (const name of PARTS) {
  test(`${name} points at its parent from the first paint and never swaps`, async ({ page }) => {
    await watchForSwap(page);
    const response = await page.goto(`/page/${name}`);
    expect(await response!.text()).toContain('data-stage-composed');
    await page.locator('[data-component-page][data-page-hydrated]').waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');

    const composed = page.locator('.dx-playground [data-stage-composed]');
    await expect(composed.locator(`a[href="/page/${PARENT}"]`)).toBeVisible();
    expect(
      await page.evaluate((flag) => (window as unknown as Record<string, boolean>)[flag], SWAPPED),
    ).toBe(false);
  });
}
