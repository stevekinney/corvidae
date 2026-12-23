/// <reference lib="dom" />

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const hasTouch of [false, true]) {
  test.describe(hasTouch ? 'touch' : 'mouse', () => {
    test.use({ hasTouch, isMobile: hasTouch, viewport: { width: 390, height: 900 } });

    test('the status action is centred on its title, and clear of the text when it wraps', async ({
      page,
    }) => {
      await page.goto(fixtureRoute('command-palette', { fixtureName: 'status-error' }), {
        waitUntil: 'load',
      });
      const title = page.locator('.cinder-command-palette__status-title:visible');
      const description = page.locator('.cinder-command-palette__status-description:visible');
      const action = page.getByRole('button', { name: 'Try again' });
      await expect(action).toBeVisible();
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished)),
      );
      const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
      const beside = (await action.boundingBox())!;
      expect(Math.abs(middle(beside) - middle((await title.boundingBox())!))).toBeLessThanOrEqual(
        1.5,
      );

      await resizeAndSettle(page, { width: 280, height: 900 });
      const text = (await description.boundingBox())!;
      const wrapped = (await action.boundingBox())!;
      expect(wrapped.y).toBeGreaterThanOrEqual(text.y + text.height + 4);
      expect(Math.abs(wrapped.x + wrapped.width - (text.x + text.width))).toBeLessThanOrEqual(1);
    });
  });
}
