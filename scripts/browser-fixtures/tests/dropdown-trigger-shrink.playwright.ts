/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

for (const { width, hasTouch } of [
  { width: 320, hasTouch: false },
  { width: 1280, hasTouch: false },
  { width: 375, hasTouch: true },
]) {
  test.describe(`Dropdown trigger at ${width}px${hasTouch ? ' with touch' : ''}`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch, isMobile: hasTouch });

    test('truncates a long label and preserves the short trigger width', async ({ page }) => {
      await page.goto(`${fixtureRoute('dropdown')}&narrow=1`, { waitUntil: 'load' });
      const longTrigger = page.locator('#dropdown-narrow-long').getByRole('button');
      const shortTrigger = page.locator('#dropdown-narrow-short').getByRole('button');
      await expect(longTrigger).toBeVisible();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });

      const longWidth = await longTrigger.evaluate(
        (button) => button.getBoundingClientRect().width,
      );
      const { scrollWidth, clientWidth } = await longTrigger
        .locator('.narrow-label')
        .evaluate((label) => ({
          scrollWidth: label.scrollWidth,
          clientWidth: label.clientWidth,
        }));
      expect(longWidth).toBeLessThanOrEqual(160);
      expect(scrollWidth).toBeGreaterThan(clientWidth);

      const reversion = await page.addStyleTag({
        content:
          '.cinder-dropdown__trigger, .cinder-dropdown-trigger { max-inline-size: none !important; min-inline-size: auto !important }',
      });
      const baseline = await shortTrigger.evaluate(
        (button) => button.getBoundingClientRect().width,
      );
      await reversion.evaluate((style) => style.parentNode?.removeChild(style));
      const shortWidth = await shortTrigger.evaluate(
        (button) => button.getBoundingClientRect().width,
      );
      expect(Math.abs(shortWidth - baseline)).toBeLessThanOrEqual(0.5);
    });
  });
}
