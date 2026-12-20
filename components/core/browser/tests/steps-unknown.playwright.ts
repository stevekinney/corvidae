/// <reference lib="dom" />
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const PIXEL_TOLERANCE = 0.5;
const UNKNOWN_ROUTE = `${fixtureRoute('steps')}&unknown=1`;

for (const width of [1280, 320, 375]) {
  test.describe(`Steps unknown state at ${width}px`, () => {
    test.use({
      viewport: { width, height: 800 },
      hasTouch: width !== 1280,
      isMobile: width !== 1280,
    });

    test('shows a static neutral mark at the pending ring size', async ({ page }) => {
      await page.goto(UNKNOWN_ROUTE);
      const examples = page.getByRole('region', { name: 'Unknown step examples' });
      const unknownBeforePending = examples.getByRole('status', { name: 'Unknown before pending' });
      const unknownLast = examples.getByRole('status', { name: 'Unknown last' });
      const checklist = examples.getByRole('region', { name: 'Workflow checklist' });
      const currentControl = examples.getByRole('status', { name: 'Current step control' });
      const pendingControl = examples.getByRole('status', { name: 'Pending row control' });
      const pendingMarker = pendingControl.locator('.cinder-steps__pending');
      await expect(pendingMarker).toHaveCount(1);
      const pending = await pendingMarker.evaluate((marker) => {
        const { width, height } = marker.getBoundingClientRect();
        return { width, height, color: getComputedStyle(marker).color };
      });

      for (const list of [unknownBeforePending, unknownLast, checklist]) {
        await expect(list.locator('.cinder-steps__spinner')).toHaveCount(0);
        const unknownMarker = list.locator('.cinder-steps__unknown');
        await expect(unknownMarker).toHaveCount(1);
        await expect(unknownMarker).toHaveCSS('border-top-style', 'dashed');
        await expect(unknownMarker).toHaveCSS('animation-name', 'none');
        await expect(unknownMarker).toHaveCSS('color', pending.color);
        const dimensions = await unknownMarker.evaluate((marker) => {
          const { width, height } = marker.getBoundingClientRect();
          return { width, height };
        });
        expect(Math.abs(dimensions.width - pending.width)).toBeLessThanOrEqual(PIXEL_TOLERANCE);
        expect(Math.abs(dimensions.height - pending.height)).toBeLessThanOrEqual(PIXEL_TOLERANCE);
      }
      await expect(currentControl.locator('.cinder-steps__spinner')).toHaveCount(1);
      await expect(checklist.getByRole('button', { name: 'View details' })).toBeVisible();

      const unknownRow = unknownBeforePending.getByRole('listitem').nth(1);
      const pendingRow = pendingControl.getByRole('listitem').last();
      await expect(unknownRow.locator('.cinder-steps__sr-only')).toHaveText('Outcome unknown');
      await expect(unknownRow).toHaveText('Outcome unknown Confirm outcome');
      const pendingFace = await pendingRow.locator('.cinder-steps__label').evaluate((label) => {
        const { color, fontWeight } = getComputedStyle(label);
        return { color, fontWeight };
      });
      const pendingHeight = await pendingRow.evaluate((row) => row.getBoundingClientRect().height);
      for (const row of [unknownRow, unknownLast.getByRole('listitem').last()]) {
        const label = row.locator('.cinder-steps__label');
        await expect(label).toHaveCSS('color', pendingFace.color);
        await expect(label).toHaveCSS('font-weight', pendingFace.fontWeight);
        const unknownHeight = await row.evaluate(
          (element) => element.getBoundingClientRect().height,
        );
        expect(Math.abs(unknownHeight - pendingHeight)).toBeLessThanOrEqual(PIXEL_TOLERANCE);
      }

      if (width === 320) {
        const lists = examples.getByRole('list');
        await expect(lists).toHaveCount(5);
        for (const list of await lists.all()) {
          const { scrollWidth, clientWidth } = await list.evaluate((element) => ({
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
          }));
          expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
        }
      }
    });
  });
}
