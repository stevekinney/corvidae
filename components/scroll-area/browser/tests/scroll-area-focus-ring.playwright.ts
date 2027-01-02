/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

const OVERFLOWS = [
  'data-cinder-overflows',
  'data-cinder-overflows-start',
  'data-cinder-overflows-inline-start',
  'data-cinder-overflows-inline-end',
];

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`a focused scroll area in ${colorScheme}`, () => {
    test.use({ colorScheme });

    for (const overflows of [true, false]) {
      test(`has the focus ring when its content ${overflows ? 'overflows' : 'fits'}`, async ({
        page,
      }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        await page.goto(fixtureRoute('scroll-area'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        const region = page.locator('.cinder-scroll-area').first();
        await region.evaluate(
          (element, [block, inline]) => {
            element.style.maxBlockSize = block!;
            element.style.maxInlineSize = inline!;
          },
          overflows ? ['6rem', '12rem'] : ['none', 'none'],
        );
        const marked = () =>
          region.evaluate(
            (element, names) => names.some((name) => element.hasAttribute(name)),
            OVERFLOWS,
          );
        await expect.poll(marked).toBe(overflows);
        const shadow = () => region.evaluate((element) => getComputedStyle(element).boxShadow);
        // At rest only a region with more to scroll to has an edge.
        expect(await shadow()).toMatch(overflows ? /inset/ : /^none$/);

        await page.keyboard.press('Tab');
        await expect(region).toBeFocused();
        const ring = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.boxShadow = 'var(--_cinder-focus-ring-shadow)';
          document.querySelector('.cinder-scroll-area')!.append(probe);
          const painted = getComputedStyle(probe).boxShadow;
          probe.remove();
          return painted;
        });
        expect(ring).not.toBe('none');
        expect(await shadow()).toBe(ring);
        await testInfo.attach(`scroll-area-focus-${overflows}-${colorScheme}`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      });
    }
  });
}
