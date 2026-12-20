/// <reference lib="dom" />
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

for (const { width, hasTouch } of [
  { width: 375, hasTouch: true },
  { width: 1280, hasTouch: false },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`touch face at ${width}px in ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 812 }, hasTouch, isMobile: hasTouch, colorScheme });

      test('draws the full target according to the touch face option', async ({
        page,
      }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        const route = fixtureRoute('button');
        const row = page.getByTestId('button-touch-face');
        const label = row.getByRole('button', { name: 'Read details' });
        const icon = row.getByRole('button', { name: 'Search' });

        await page.goto(`${route}&touchFace=0`, { waitUntil: 'load' });
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(
          hasTouch,
        );
        await expect(label).toBeInViewport({ ratio: 1 });
        await expect(icon).toBeInViewport({ ratio: 1 });
        const defaultLabel = (await label.boundingBox())!;
        const defaultIcon = (await icon.boundingBox())!;
        expect(Math.abs(defaultLabel.height - 28)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(defaultIcon.height - 28)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(defaultIcon.width - 28)).toBeLessThanOrEqual(0.5);
        await testInfo.attach('default button faces', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });

        await page.goto(`${route}&touchFace=1`, { waitUntil: 'load' });
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        await expect(label).toBeInViewport({ ratio: 1 });
        await expect(icon).toBeInViewport({ ratio: 1 });
        const touchLabel = (await label.boundingBox())!;
        const touchIcon = (await icon.boundingBox())!;
        if (hasTouch) {
          expect(touchLabel.height).toBeGreaterThanOrEqual(43.5);
          expect(touchIcon.height).toBeGreaterThanOrEqual(43.5);
          expect(touchIcon.width).toBeGreaterThanOrEqual(43.5);
          expect(Math.abs(touchIcon.width - touchIcon.height)).toBeLessThanOrEqual(0.5);
          for (const button of [label, icon]) {
            const hits = await button.evaluate((node) => {
              const { x, y, width, height } = node.getBoundingClientRect();
              return [-23, -21, 21, 23].map((offset) => {
                const hit = document.elementFromPoint(x + width / 2, y + height / 2 + offset);
                if (hit === node) return 'button';
                if (hit === node.parentElement) return 'row';
                return 'other';
              });
            });
            expect(hits).toEqual(['row', 'button', 'button', 'row']);
          }
        } else {
          expect(Math.abs(touchLabel.height - defaultLabel.height)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(touchIcon.height - defaultIcon.height)).toBeLessThanOrEqual(0.5);
          expect(Math.abs(touchIcon.width - defaultIcon.width)).toBeLessThanOrEqual(0.5);
        }
        await testInfo.attach('opted-in button faces', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });

        await page.goto(`${route}&touchFace=always`, { waitUntil: 'load' });
        await expect(label).toBeInViewport({ ratio: 1 });
        await expect(icon).toBeInViewport({ ratio: 1 });
        const alwaysLabel = (await label.boundingBox())!;
        const alwaysIcon = (await icon.boundingBox())!;
        expect(alwaysLabel.height).toBeGreaterThanOrEqual(43.5);
        expect(alwaysIcon.height).toBeGreaterThanOrEqual(43.5);
        expect(alwaysIcon.width).toBeGreaterThanOrEqual(43.5);
      });
    });
  }
}
