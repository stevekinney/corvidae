import { expect, test } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

test.describe('Stack page rhythm', () => {
  for (const { width, hasTouch, schemes } of [
    { width: 320, hasTouch: false, schemes: ['light'] },
    { width: 1280, hasTouch: false, schemes: ['light', 'dark'] },
    { width: 375, hasTouch: true, schemes: ['light', 'dark'] },
  ] as const) {
    for (const colorScheme of schemes) {
      test.describe(`${width}px ${colorScheme}`, () => {
        test.use({ viewport: { width, height: 900 }, hasTouch, colorScheme });

        test('spaces page blocks and Sections around a closed dialog', async ({
          page,
        }, testInfo) => {
          await page.addInitScript(
            (theme) => localStorage.setItem('browser-fixture-theme', theme),
            colorScheme,
          );
          await page.goto(fixtureRoute('stack-rhythm'), { waitUntil: 'load' });
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);

          const stack = page.getByTestId('page-rhythm');
          const blocks = stack.locator(':scope > :not(dialog)');
          const dialog = stack.locator(':scope > dialog');
          await expect(blocks).toHaveCount(5);
          const measureSteps = () =>
            blocks.evaluateAll((elements) => {
              const boxes = elements.map((element) => element.getBoundingClientRect());
              return boxes.slice(1).map((box, index) => box.top - boxes[index]!.bottom);
            });

          await expect(dialog).toBeAttached();
          await expect(dialog).toBeHidden();
          const steps = await measureSteps();
          expect(steps).toEqual([24, 32, 32, 32]);
          await testInfo.attach('stack-rhythm', {
            body: await page.screenshot({ fullPage: true }),
            contentType: 'image/png',
          });
          await dialog.evaluate((element) => element.remove());
          expect(await measureSteps()).toEqual(steps);

          const overlaySection = stack.locator(':scope > .cinder-section').nth(1);
          await expect(overlaySection).toHaveCSS('margin-block-start', '32px');
          await overlaySection.evaluate((element) => element.setAttribute('role', 'dialog'));
          await expect(overlaySection).toHaveCSS('margin-block-start', '0px');
        });
      });
    }
  }
});
