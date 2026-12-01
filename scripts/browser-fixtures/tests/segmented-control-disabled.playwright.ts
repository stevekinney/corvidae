/// <reference lib="dom" />
import { expect, test } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

// Capture the same fixture on 188c8d52af and the pinned candidate before product changes.
for (const width of [320, 375, 1280]) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`disabled geometry at ${width}px in ${theme}`, () => {
      test.use({
        viewport: { width, height: 800 },
        hasTouch: width !== 1280,
        isMobile: width !== 1280,
        colorScheme: theme,
      });
      test('records geometry and rendered colors', async ({ page }) => {
        await page.addInitScript(
          (scheme) => localStorage.setItem('browser-fixture-theme', scheme),
          theme,
        );
        await page.goto(`${fixtureRoute('segmented-control')}&disabled=1`, { waitUntil: 'load' });
        await expect(page.getByTestId('disabled-column')).toBeVisible();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const measurement = await page.evaluate(() => {
          const elements = document.querySelectorAll<HTMLElement>(
            '[id^="disabled-"], [id^="disabled-"] .cinder-segmented-control-option, [data-testid="disabled-following"]',
          );
          return Array.from(elements, (element) => {
            const box = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return {
              id: element.id,
              text: element.textContent?.trim(),
              x: box.x,
              y: box.y,
              width: box.width,
              height: box.height,
              color: style.color,
              background: style.backgroundColor,
            };
          });
        });
        console.log('COR-2853 geometry ' + JSON.stringify({ width, theme, measurement }));
        expect(measurement).toHaveLength(21);
      });
    });
  }
}
