/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from './layout-fixture.ts';

/**
 * COR-3023: on a coarse pointer a Select is drawn at its size height, not at the 44px control
 * step, and reaches 44px through a hit area that takes no layout. The native presentation cannot
 * draw a pseudo-element, so the span around it does and a tap there opens the list.
 */
const SELECTS = [
  { testId: 'native-md', height: 32 },
  { testId: 'native-lg', height: 40 },
  { testId: 'listbox-md', height: 32 },
  { testId: 'listbox-lg', height: 40 },
] as const;

const heightOf = async (locator: Locator): Promise<number> => (await locator.boundingBox())!.height;

/** Whether each point, so far above or below the select's centre, taps this field's control. */
function taps(select: Locator, offsets: readonly number[]): Promise<boolean[]> {
  return select.evaluate(
    (element, wanted) => {
      const control = element.parentElement!;
      const { x, y, width, height } = element.getBoundingClientRect();
      return wanted.map((offset) =>
        control.contains(document.elementFromPoint(x + width / 2, y + height / 2 + offset)),
      );
    },
    [...offsets],
  );
}

/** Replaces the native picker with a counter: a headless page cannot show an open native list. */
async function countPickers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    HTMLSelectElement.prototype.showPicker = function showPicker(this: HTMLSelectElement) {
      this.dataset['picked'] = String(Number(this.dataset['picked'] ?? 0) + 1);
    };
  });
}

for (const { width, hasTouch } of [
  { width: 375, hasTouch: true },
  { width: 1280, hasTouch: false },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`Select height at ${width}px in ${colorScheme}`, () => {
      test.use({
        viewport: { width, height: 812 },
        hasTouch,
        isMobile: hasTouch,
        colorScheme,
        reducedMotion: 'reduce',
      });

      test.beforeEach(async ({ page }) => {
        await countPickers(page);
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          colorScheme,
        );
        await page.goto(fixtureRoute('select-touch'), { waitUntil: 'load' });
        await expect(page.getByTestId('select-column')).toBeVisible();
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(hasTouch);
      });

      test('draws each size at its height and reaches 44px only on a coarse pointer', async ({
        page,
      }, testInfo) => {
        for (const { testId, height } of SELECTS) {
          const field = page.getByTestId(testId);
          const select = field.locator('.cinder-select');
          await select.scrollIntoViewIfNeeded();
          expect(await heightOf(select), `${testId} drawn height`).toBeCloseTo(height, 0);
          expect(
            await heightOf(field.locator('.cinder-select-field__control')),
            `${testId} layout height`,
          ).toBeCloseTo(height, 0);
          // 22px either side of the centre is a 44px hit area.
          expect(await taps(select, [-23, -21, 0, 21, 23]), `${testId} hit area`).toEqual(
            hasTouch ? [false, true, true, true, false] : [false, false, true, false, false],
          );
          expect(
            await select.evaluate((element) => {
              const { x, y, width: wide, height: tall } = element.getBoundingClientRect();
              return element.contains(document.elementFromPoint(x + wide / 2, y + tall / 2));
            }),
            `${testId} centre is the select itself`,
          ).toBe(true);
        }
        await testInfo.attach(`select-touch-${width}-${colorScheme}`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        });
      });

      test('keeps the height of the other half where a Select is part of a control', async ({
        page,
      }) => {
        const half = hasTouch ? 44 : 32;
        for (const testId of ['phone', 'duration']) {
          const part = page.getByTestId(testId);
          expect(await heightOf(part.locator('select')), `${testId} select`).toBeCloseTo(half, 0);
          const other = part.locator(
            testId === 'phone' ? 'input[type="tel"]' : '.cinder-number-input',
          );
          expect(await heightOf(other), `${testId} other half`).toBeCloseTo(half, 0);
        }
      });

      if (hasTouch) {
        test('opens a native list from the hit area above and below the drawn select', async ({
          page,
        }) => {
          const select = page.getByTestId('native-md').locator('select');
          await select.scrollIntoViewIfNeeded();
          const box = (await select.boundingBox())!;
          const x = box.x + box.width / 2;
          const centre = box.y + box.height / 2;

          await page.touchscreen.tap(x, centre - 19);
          await expect(select).toHaveAttribute('data-picked', '1');
          await expect(select).toBeFocused();
          await page.touchscreen.tap(x, centre + 19);
          await expect(select).toHaveAttribute('data-picked', '2');
        });
      }
    });
  }
}
