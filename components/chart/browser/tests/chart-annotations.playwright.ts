/**
 * Reference lines, markers, end labels and `scrub` mode in a browser: labels are measured as boxes,
 * a pointer move reads every series, and each state is captured in full at 320 and 1280 pixels in
 * light and dark for review.
 */

import { environmentConfiguration } from '@lostgradient/testing/environment-configuration';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { join } from 'node:path';

const VIEWPORTS = [320, 1280] as const;
const THEMES = ['light', 'dark'] as const;

async function open(
  page: Page,
  fixtureName: 'annotations' | 'scrub',
  width: number,
  theme: (typeof THEMES)[number],
): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  // The fixture host takes its theme from storage, not from the media query.
  await page.addInitScript((value) => localStorage.setItem('browser-fixture-theme', value), theme);
  await page.goto(fixtureRoute('line-chart', { fixtureName }), { waitUntil: 'load' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.locator('.cinder-line-chart svg').first().waitFor();
  await page.evaluate('document.fonts.ready');
}

/** Takes the whole page, what the viewport shows, or one element. */
async function capture(
  target: Page | Locator,
  testInfo: TestInfo,
  name: string,
  { fullPage = true } = {},
): Promise<void> {
  const directory = environmentConfiguration().cinderVisualCaptureDirectory;
  const path = directory
    ? join(directory, 'chart-annotations', `${name}.png`)
    : testInfo.outputPath(`${name}.png`);
  if ('goto' in target) await target.screenshot({ path, fullPage, animations: 'disabled' });
  else await target.screenshot({ path, animations: 'disabled' });
}

/**
 * Captures a plot the pointer is reading. A full-page screenshot resizes the viewport on the way,
 * which takes the pointer off the plot and closes the readout, so this takes the viewport alone
 * and checks the readout on both sides of the screenshot.
 */
async function captureHovered(
  page: Page,
  chart: Locator,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const drawn = async () => {
    await expect(page.getByRole('tooltip').getByText('6 July')).toBeVisible();
    await expect(chart.locator('.cinder-chart-scrubber__crosshair')).toHaveCount(1);
    await expect(chart.locator('.cinder-chart-scrubber__dot').first()).toBeVisible();
  };
  await drawn();
  await capture(page, testInfo, name, { fullPage: false });
  await drawn();
}

/** Fails when two of the matched elements share any of the screen. */
async function expectApart(elements: Locator): Promise<void> {
  const boxes = await elements.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return { text: node.textContent, left, right, top, bottom };
    }),
  );
  for (const [index, box] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      const apart =
        box.right <= other.left ||
        other.right <= box.left ||
        box.bottom <= other.top ||
        other.bottom <= box.top;
      expect(apart, JSON.stringify([box, other])).toBe(true);
    }
  }
}

test.describe('chart annotations', () => {
  for (const width of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`labels do not cover each other at ${width} in ${theme}`, async ({ page }, testInfo) => {
        await open(page, 'annotations', width, theme);
        const endLabels = page.locator(
          '[data-testid="end-labels"] .cinder-chart-end-labels__label',
        );
        await expect(endLabels).toHaveCount(3);

        for (const chart of await page.locator('.chart-annotations > [data-testid]').all()) {
          await expectApart(
            chart.locator('.cinder-chart-annotations__label, .cinder-chart-end-labels__label'),
          );
          // The x labels sit under the plot; the y labels are the ones anchored at x = -8.
          await expectApart(
            chart.locator(
              '.cinder-line-chart__tick-label:not([x="-8"]), .cinder-area-chart__tick-label:not([x="-8"])',
            ),
          );
          const yTicks = '.cinder-line-chart__tick-label, .cinder-area-chart__tick-label';
          await expectApart(
            chart.locator(`.cinder-chart-annotations__label, :is(${yTicks})[x="-8"]`),
          );
        }
        await expect(endLabels.first()).toHaveCSS('paint-order', /stroke/);
        await expect(page.locator('.cinder-chart-annotations__reference-line').first()).toHaveCSS(
          'opacity',
          '0.72',
        );
        await capture(page, testInfo, `annotations-${width}-${theme}`);
        // The range cuts one line off at the top of the plot, where its label has to sit.
        const cutOff = page.getByTestId('clipped');
        await capture(cutOff, testInfo, `end-labels-cut-off-${width}-${theme}`);
      });

      test(`scrub reads every series at ${width} in ${theme}`, async ({ page }, testInfo) => {
        await open(page, 'scrub', width, theme);
        const chart = page.locator('[data-testid="scrub"]');
        const slider = chart.getByRole('slider');
        const tooltip = page.getByRole('tooltip');

        await capture(page, testInfo, `scrub-selected-${width}-${theme}`);
        // Keyboard focus, on the week with no 95th percentile.
        await chart.getByRole('button', { name: 'Service level objective' }).focus();
        await page.keyboard.press('Tab');
        await expect(slider).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await expect(slider).toHaveAttribute('aria-valuetext', /No value/);
        await expect(tooltip.getByText('No value')).toBeVisible();
        await capture(page, testInfo, `scrub-keyboard-${width}-${theme}`);

        // The pointer goes where the open tooltip may lie, and still reaches the slider.
        const box = (await slider.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.95, box.y + box.height / 2);
        await expect(slider).toHaveAttribute('aria-valuetext', /6 July/);
        await expect(tooltip.getByText('6 July')).toBeVisible();
        await expect
          .poll(async () => {
            const card = (await tooltip.boundingBox())!;
            return card.x >= 4 && card.x + card.width <= width - 4;
          })
          .toBe(true);
        await captureHovered(page, chart, testInfo, `scrub-pointer-${width}-${theme}`);

        const stackedChart = page.locator('[data-testid="scrub-stacked"]');
        const stacked = stackedChart.getByRole('slider');
        await stacked.scrollIntoViewIfNeeded();
        const area = (await stacked.boundingBox())!;
        await page.mouse.move(area.x + area.width * 0.95, area.y + area.height / 2);
        await expect(stacked).toHaveAttribute('aria-valuetext', /6 July/);
        await captureHovered(page, stackedChart, testInfo, `scrub-stacked-${width}-${theme}`);
      });
    }
  }
});
