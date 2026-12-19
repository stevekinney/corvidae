/// <reference lib="dom" />
import { expect, test } from '@playwright/test';
import {
  fixtureRoute,
  setFixtureWidth,
} from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const profiles = [
  { viewportWidth: 1280, wrapperWidth: 1000, hasTouch: false, stacked: false, namespace: true },
  { viewportWidth: 1280, wrapperWidth: 600, hasTouch: false, stacked: false, namespace: false },
  { viewportWidth: 320, wrapperWidth: 320, hasTouch: false, stacked: true, namespace: true },
  { viewportWidth: 375, wrapperWidth: 375, hasTouch: true, stacked: true, namespace: true },
];

for (const profile of profiles) {
  for (const theme of ['light', 'dark'] as const) {
    const { viewportWidth, wrapperWidth, hasTouch, stacked, namespace } = profile;
    test.describe(`${viewportWidth}px viewport, ${wrapperWidth}px wrapper, ${theme}`, () => {
      test.use({ viewport: { width: viewportWidth, height: 812 }, hasTouch, colorScheme: theme });

      test('fits the available width and exposes only the visible fields', async ({
        page,
      }, testInfo) => {
        await page.addInitScript(
          (value) => localStorage.setItem('browser-fixture-theme', value),
          theme,
        );
        await page.goto(fixtureRoute('table-column-visibility'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const wrapper = page.getByTestId('table-column-visibility');
        await setFixtureWidth(wrapper, `${wrapperWidth}px`);

        const scroll = wrapper.locator('.cinder-table-scroll');
        const table = scroll.locator('table');
        await expect(table).toHaveCSS('display', stacked ? 'block' : 'table');

        const namespaceHeader = table.locator('th[data-cinder-hide-below="md"]');
        const namespaceField = table.locator('td[data-cinder-hide-below="md"]');
        const queueHeader = table.locator('th[data-cinder-show-only="stacked"]');
        const queueField = table.locator('td[data-cinder-show-only="stacked"]');
        const attemptsHeader = table.locator('th[data-cinder-show-only="table"]');
        const attemptsField = table.locator('td[data-cinder-show-only="table"]');
        await expect(namespaceHeader).toHaveCSS('display', namespace ? 'table-cell' : 'none');
        await expect(namespaceField).toHaveCSS(
          'display',
          stacked ? 'flex' : namespace ? 'table-cell' : 'none',
        );
        await expect(queueHeader).toHaveCSS('display', stacked ? 'table-cell' : 'none');
        await expect(queueField).toHaveCSS('display', stacked ? 'flex' : 'none');
        await expect(attemptsHeader).toHaveCSS('display', stacked ? 'none' : 'table-cell');
        await expect(attemptsField).toHaveCSS('display', stacked ? 'none' : 'table-cell');

        if (stacked) {
          expect(
            await namespaceField.evaluate((cell) => getComputedStyle(cell, '::before').content),
          ).toBe('"Namespace"');
          expect(
            await queueField.evaluate((cell) => getComputedStyle(cell, '::before').content),
          ).toBe('"Queue"');
        }

        if (wrapperWidth === 600) {
          const snapshot = await table.ariaSnapshot();
          expect(snapshot).toContain('columnheader "Summary"');
          for (const hidden of ['Namespace', 'Fulfillment', 'Queue', 'Order processing']) {
            expect(snapshot).not.toContain(hidden);
          }
        }

        await page.evaluate(() => document.fonts.ready);
        const dimensions = await scroll.evaluate((box) => {
          const table = box.querySelector('table')!;
          const style = getComputedStyle(box);
          return {
            scrollWidth: box.scrollWidth,
            clientWidth: box.clientWidth,
            contentWidth:
              box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            tableWidth: table.getBoundingClientRect().width,
          };
        });
        if (!stacked) expect(dimensions.contentWidth).toBe(wrapperWidth);
        expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
        expect(Math.abs(dimensions.tableWidth - dimensions.contentWidth)).toBeLessThanOrEqual(1);

        await testInfo.attach(`table-column-visibility-${viewportWidth}-${wrapperWidth}-${theme}`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      });
    });
  }
}
