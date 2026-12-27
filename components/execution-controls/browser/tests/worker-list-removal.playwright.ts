/// <reference lib="dom" />
/**
 * COR-3649: a Worker row with a long name, a two-line status and one destructive action with an
 * icon fits a 320px phone in both writing directions. happy-dom performs no layout.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const direction of ['ltr', 'rtl'] as const) {
  test(`a long ${direction} Worker row with a removal action fits 320px`, async ({ page }) => {
    await resizeAndSettle(page, { width: 320, height: 900 });
    await page.goto(fixtureRoute('worker-list-removal', { fixtureName: 'assertion' }), {
      waitUntil: 'load',
    });
    await page.locator('.worker-list').waitFor({ state: 'visible' });
    await page.evaluate((dir) => {
      document.documentElement.dir = dir;
    }, direction);

    const measured = await page.locator('[data-worker="wrk-long"]').evaluate((row) => {
      const own = row.getBoundingClientRect();
      const word = row.querySelector<HTMLElement>('.cinder-status-dot__label')!;
      const button = row.querySelector<HTMLElement>('button')!;
      const past = [...row.querySelectorAll('*')].filter((element) => {
        // A visually hidden element paints nothing.
        if (element.closest('.cinder-sr-only')) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && (rect.left < own.left - 0.5 || rect.right > own.right + 0.5);
      });
      return {
        page: document.documentElement.scrollWidth,
        past: past.map((element) => element.getAttribute('class')),
        statusLines: Math.round(
          word.getBoundingClientRect().height /
            Number.parseFloat(getComputedStyle(word).lineHeight),
        ),
        buttons: row.querySelectorAll('button').length,
        danger: button.classList.contains('button-variant-ghost-danger'),
        icon: button.querySelector('svg')!.getBoundingClientRect().width,
        clipped: button.scrollWidth - button.clientWidth,
        // From the title's start edge to the icon's, in the writing direction.
        inset: (() => {
          const title = row
            .querySelector('.cinder-grouped-list-item__title')!
            .getBoundingClientRect();
          const icon = button.querySelector('svg')!.getBoundingClientRect();
          return getComputedStyle(row).direction === 'rtl'
            ? title.right - icon.right
            : icon.left - title.left;
        })(),
      };
    });

    expect(measured.statusLines).toBeGreaterThanOrEqual(2);
    expect(measured.buttons).toBe(1);
    expect(measured.danger).toBe(true);
    expect(measured.icon).toBeGreaterThan(0);
    expect(measured.page).toBeLessThanOrEqual(320);
    expect(measured.past).toEqual([]);
    expect(measured.clipped).toBeLessThanOrEqual(0);
    expect(Math.abs(measured.inset)).toBeLessThanOrEqual(0.5);
  });
}
