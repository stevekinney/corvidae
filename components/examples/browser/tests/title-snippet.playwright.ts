/// <reference lib="dom" />
import type { Locator } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// String-title rectangles measured on 188c8d52af with the matching Chromium fixture.
const viewports = [
  {
    width: 1280,
    touch: false,
    callout: { x: 24, y: 24, width: 1232, height: 53.796875 },
    drawer: { x: 832, y: 0, width: 448, height: 800 },
  },
  {
    width: 320,
    touch: true,
    callout: { x: 8, y: 8, width: 304, height: 92.796875 },
    drawer: { x: 0, y: 0, width: 320, height: 800 },
  },
  {
    width: 375,
    touch: true,
    callout: { x: 9.375, y: 9.375, width: 356.25, height: 73.296875 },
    drawer: { x: 0, y: 0, width: 375, height: 800 },
  },
];

const neutralTitle = 'Update 7c7d308f-81ed-40d5-abfc-626c1a9e87a2';
const warningTitle = `Update ${'a13f6e9c750d42beac019b53e86f247d'.repeat(4)}`;

async function rect(locator: Locator) {
  return locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

for (const { width, touch, callout: historicalCallout, drawer: historicalDrawer } of viewports) {
  test.describe(`title snippets at ${width}px`, () => {
    test.use({
      viewport: { width, height: 800 },
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: 'reduce',
    });

    test('measures the string-title controls', async ({ page }, testInfo) => {
      await page.goto(fixtureRoute('callout'), { waitUntil: 'load' });
      const callout = page.getByRole('complementary', { name: 'Note', exact: true });
      await expect(callout).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const calloutRect = await rect(callout);
      const calloutTitleRect = await rect(callout.locator('.cinder-callout__title'));
      for (const dimension of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(calloutRect[dimension] - historicalCallout[dimension])).toBeLessThanOrEqual(
          0.5,
        );
      }

      await page.goto(fixtureRoute('drawer'), { waitUntil: 'load' });
      await page.getByRole('button', { name: 'Open drawer', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Drawer panel', exact: true });
      await expect(dialog.getByRole('heading', { level: 2 })).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const drawerRect = await rect(dialog.locator('.cinder-drawer__panel'));
      const drawerTitleRect = await rect(dialog.getByRole('heading', { level: 2 }));

      for (const dimension of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(drawerRect[dimension] - historicalDrawer[dimension])).toBeLessThanOrEqual(
          0.5,
        );
      }
      await testInfo.attach('string-title-rects', {
        body: JSON.stringify({ calloutRect, calloutTitleRect, drawerRect, drawerTitleRect }),
        contentType: 'application/json',
      });
    });

    for (const theme of width === 320 ? (['light'] as const) : (['light', 'dark'] as const)) {
      test(`renders and names the Callout titles in ${theme}`, async ({ page }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          theme,
        );
        await page.goto(`${fixtureRoute('callout')}&titleSnippet=1`, { waitUntil: 'load' });
        const control = page.getByRole('complementary', { name: 'Note', exact: true });
        const controlTitle = control.locator('.cinder-callout__title');
        const controlFontSize = await controlTitle.evaluate((title) =>
          Number.parseFloat(getComputedStyle(title).fontSize),
        );

        for (const name of [neutralTitle, warningTitle]) {
          const callout = page.getByRole('complementary', { name, exact: true });
          const title = callout.locator('p.cinder-callout__title');
          await expect(title).toHaveText(name);
          const code = title.locator('code');
          await expect(code).toHaveText(name.slice('Update '.length));
          const typography = await code.evaluate((code) => {
            const firstFamily = (value: string) =>
              value
                .split(',')[0]
                ?.trim()
                .replace(/^["']|["']$/g, '');
            const style = getComputedStyle(code);
            return {
              family: firstFamily(style.fontFamily),
              monoFamily: firstFamily(style.getPropertyValue('--cinder-font-mono')),
            };
          });
          expect(typography.monoFamily).toBeTruthy();
          expect(typography.family).toBe(typography.monoFamily);
          const fontSize = await title.evaluate((element) =>
            Number.parseFloat(getComputedStyle(element).fontSize),
          );
          expect(Math.abs(fontSize - controlFontSize)).toBeLessThanOrEqual(0.5);
        }

        if (width === 320) {
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            ),
          ).toBeLessThanOrEqual(0);
          const warning = page.getByRole('complementary', { name: warningTitle, exact: true });
          expect(
            await warning.evaluate((element) => element.scrollWidth - element.clientWidth),
          ).toBeLessThanOrEqual(0);
          expect(
            await warning
              .locator('.cinder-callout__title code')
              .evaluate((code) => code.getClientRects().length),
          ).toBeGreaterThan(1);
        } else {
          await testInfo.attach(`callout-${width}-${theme}`, {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
        }
      });

      test(`renders one named heading in each modal Drawer in ${theme}`, async ({
        page,
      }, testInfo) => {
        await page.addInitScript(
          (theme) => localStorage.setItem('browser-fixture-theme', theme),
          theme,
        );
        await page.goto(`${fixtureRoute('drawer')}&titleSnippet=1`, { waitUntil: 'load' });
        for (const placement of ['drawer', 'sheet']) {
          await page.getByRole('button', { name: `Open event ${placement}`, exact: true }).click();
          const dialog = page.getByRole('dialog', { name: 'Event 12', exact: true });
          await expect(dialog).toHaveAttribute('aria-modal', 'true');
          const heading = dialog.getByRole('heading', { level: 2 });
          await expect(heading).toHaveCount(1);
          await expect(heading).toHaveText('Event 12');
          await expect(heading.locator('code')).toHaveText('12');
          if (placement === 'sheet') {
            await expect(dialog.locator('.cinder-drawer__panel')).toHaveAttribute(
              'data-cinder-detent',
              'medium',
            );
          }

          if (width !== 320) {
            await testInfo.attach(`${placement}-${width}-${theme}`, {
              body: await page.screenshot(),
              contentType: 'image/png',
            });
          }
          await dialog.getByRole('button', { name: 'Close drawer', exact: true }).click();
          await expect(dialog).toBeHidden();
        }
      });
    }
  });
}
