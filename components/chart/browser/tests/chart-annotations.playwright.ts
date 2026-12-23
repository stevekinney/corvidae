/**
 * Reference lines, markers, end labels and `scrub` mode in a browser: end labels are measured as
 * boxes, a pointer move reads every series, and each state is captured in full at 320 and 1280
 * pixels in light and dark for review.
 */

import { environmentConfiguration } from '@lostgradient/testing/environment-configuration';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { join } from 'node:path';

const VIEWPORTS = [320, 1280] as const;
const THEMES = ['light', 'dark'] as const;

async function open(page: Page, fixtureName: 'annotations' | 'scrub'): Promise<void> {
  await page.goto(fixtureRoute('line-chart', { fixtureName }), { waitUntil: 'load' });
  await page.locator('.cinder-line-chart svg').first().waitFor();
  await page.evaluate('document.fonts.ready');
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const directory = environmentConfiguration().cinderVisualCaptureDirectory;
  const path = directory
    ? join(directory, 'chart-annotations', `${name}.png`)
    : testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
}

test.describe('chart annotations', () => {
  for (const width of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`end labels do not overlap at ${width} in ${theme}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await open(page, 'annotations');
        const labels = page.locator('[data-testid="end-labels"] .cinder-chart-end-labels__label');
        await expect(labels).toHaveCount(3);

        const boxes = await labels.evaluateAll((elements) =>
          elements.map((element) => {
            const { left, right, top, bottom } = element.getBoundingClientRect();
            return { left, right, top, bottom };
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
        await capture(page, testInfo, `annotations-${width}-${theme}`);
      });

      test(`scrub reads every series at ${width} in ${theme}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await open(page, 'scrub');
        const chart = page.locator('[data-testid="scrub"]');
        const slider = chart.getByRole('slider');

        await capture(page, testInfo, `scrub-selected-${width}-${theme}`);
        // Keyboard focus, on the week with no 95th percentile.
        await chart.getByRole('button', { name: 'Service level objective' }).focus();
        await page.keyboard.press('Tab');
        await expect(slider).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await expect(slider).toHaveAttribute('aria-valuetext', /No value/);
        await expect(page.getByRole('tooltip').getByText('No value')).toBeVisible();
        await capture(page, testInfo, `scrub-keyboard-${width}-${theme}`);

        const box = (await slider.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.95, box.y + box.height / 2);
        await expect(slider).toHaveAttribute('aria-valuetext', /6 July/);
      });
    }
  }
});
