/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

/**
 * COR-3023: on a coarse pointer a Select is drawn at its size height, not at the 44px control
 * step, and reaches 44px through a hit area that takes no layout. The native presentation cannot
 * draw a pseudo-element, so the span around it does, and a press there opens the list.
 *
 * Two routes open it. Chromium retargets a tap near a form control onto the control (it widens the
 * tap and prefers an inner responder over the span that listens), so the browser opens the list
 * itself. A press it leaves on the span opens the list through `showPicker`.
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

/**
 * Records what a press reaches, because a headless page cannot show an open native list: a
 * `mousedown` the select takes opens it natively, and `showPicker` is replaced by its own entry.
 * The listeners sit on the window, past every handler, so `prevented` is final.
 */
async function recordPresses(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const presses: string[] = [];
    Object.assign(window, { presses });
    HTMLSelectElement.prototype.showPicker = function showPicker(this: HTMLSelectElement) {
      presses.push(`showPicker ${this.id}`);
    };
    for (const type of ['mousedown', 'click'] as const) {
      window.addEventListener(type, (event) => {
        const target = event.target as Element;
        const prevented = event.defaultPrevented ? ' prevented' : '';
        presses.push(`${type} ${target.localName} ${target.id}${prevented}`);
      });
    }
  });
}

const pressesOf = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { presses: string[] }).presses);

/** The point 3px outside the drawn `md` select, inside its 44px hit area. */
async function overhangOf(select: Locator, offset: number): Promise<{ x: number; y: number }> {
  await select.scrollIntoViewIfNeeded();
  const box = (await select.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 + offset };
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
        await recordPresses(page);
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

        // ScheduleBuilder's Repeats and Unit stand in rows with a number or a time field.
        const schedule = page.getByTestId('schedule');
        for (const label of ['Repeats', 'Unit']) {
          expect(await heightOf(schedule.getByLabel(label)), label).toBeCloseTo(half, 0);
        }
        expect(await heightOf(schedule.locator('.cinder-number-input')), 'count').toBeCloseTo(
          half,
          0,
        );
      });

      if (hasTouch) {
        // One test for each side: a list the first tap opened could take the second.
        for (const { side, offset } of [
          { side: 'above', offset: -19 },
          { side: 'below', offset: 19 },
        ]) {
          test(`opens the native list once from a tap ${side} the drawn select`, async ({
            page,
          }) => {
            const select = page.getByTestId('native-md').locator('select');
            const { x, y } = await overhangOf(select, offset);
            const opened = /^(showPicker|mousedown select) touch-native-md$/;

            await page.touchscreen.tap(x, y);
            await expect.poll(() => pressesOf(page)).toContainEqual(expect.stringMatching(opened));
            await expect(select).toBeFocused();
            const presses = await pressesOf(page);
            expect(
              presses.filter((press) => opened.test(press)),
              presses.join(', '),
            ).toHaveLength(1);
          });
        }

        test('opens the list with showPicker from a press left on the hit area', async ({
          page,
        }) => {
          const select = page.getByTestId('native-md').locator('select');
          // A mouse press is not retargeted, so it lands on the span as drawn.
          const { x, y } = await overhangOf(select, -19);

          await page.mouse.click(x, y);
          await expect.poll(() => pressesOf(page)).toContain('showPicker touch-native-md');
          await expect(select).toBeFocused();
          const presses = await pressesOf(page);
          expect(
            presses.filter((press) => press.startsWith('showPicker')),
            presses.join(', '),
          ).toHaveLength(1);
        });
      }
    });
  }
}
