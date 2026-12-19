import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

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

        test('counts flow children and preserves an open native modal', async ({ page }) => {
          await page.goto(`${fixtureRoute('stack-rhythm')}&overlayControls=1`, {
            waitUntil: 'load',
          });
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          await expect(page.getByTestId('first-flow-block')).toHaveCSS('margin-block-start', '0px');
          await expect(page.getByTestId('second-flow-block')).toHaveCSS(
            'margin-block-start',
            '24px',
          );

          const measureDialog = async (
            trigger: string,
            stack: string,
            dismiss: 'Cancel' | 'Confirm',
          ) => {
            await page.getByRole('button', { name: trigger }).click();
            const dialog = page.getByTestId(stack).getByRole('dialog', { name: 'Confirm change' });
            await expect(dialog).toBeVisible();
            const box = await dialog.evaluate(async (element) => {
              await Promise.all(element.getAnimations().map((animation) => animation.finished));
              const { top, height, bottom } = element.getBoundingClientRect();
              return {
                top,
                bottom,
                height,
                viewport: innerHeight,
                modal: element.matches(':modal'),
              };
            });
            await dialog.getByRole('button', { name: dismiss }).click();
            await expect(dialog).toBeHidden();
            return box;
          };

          const ordinary = await measureDialog(
            'Open ordinary dialog',
            'ordinary-overlay-control',
            'Cancel',
          );
          const pageRhythm = await measureDialog(
            'Open page-rhythm dialog',
            'page-overlay-control',
            'Confirm',
          );
          expect(ordinary.modal).toBe(true);
          expect(pageRhythm.modal).toBe(true);
          expect(pageRhythm.top).toBeCloseTo(ordinary.top, 1);
          expect(pageRhythm.height).toBeCloseTo(ordinary.height, 1);
          if (hasTouch) {
            expect(pageRhythm.bottom).toBeCloseTo(pageRhythm.viewport, 1);
          } else if (width === 1280) {
            expect(pageRhythm.top).toBeCloseTo((pageRhythm.viewport - pageRhythm.height) / 2, 1);
          }
        });
      });
    }
  }
});
