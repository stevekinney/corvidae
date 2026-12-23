/**
 * COR-15 active-revision badges on the list-row surfaces, at 375/768/1280 in
 * both themes: the workflows list Revision column and the run page's Related
 * runs (the runs it started and the runs started alongside it). Read-only
 * against the seeded server.
 */
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { assertedViewports } from './asserted-widths.ts';
import { expect, test } from './fixtures.ts';

const BADGE = /Active|Differs from active/;

const VIEWPORTS = assertedViewports([
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
]);

test('list-row active-revision badges fit across widths and themes', async ({ page }) => {
  for (const theme of ['light', 'dark'] as const) {
    for (const viewport of VIEWPORTS) {
      await resizeAndSettle(page, viewport);
      await page.addInitScript((selectedTheme) => {
        localStorage.setItem('weft-ui-theme', selectedTheme);
      }, theme);
      const noOverflow = () =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

      await page.goto('/workflows/order-processing/runs');
      const row = page.locator('.weft-workflows-table tbody tr').first();
      await expect(row).toBeVisible();
      // The Revision column repeats on every row, so it is quiet: a revision that is the active one
      // draws nothing, and one that differs draws the short word "Differs", whole, in its cell.
      const revisionCell = row.locator('.weft-workflows-table__revision-cell');
      // A phone leaves the revision to the run's own page, and says in words that it is not active.
      if (viewport.width > 375) await expect(revisionCell).toBeVisible();
      else await expect(revisionCell).toBeHidden();
      await expect(row.getByText('Active', { exact: true })).toHaveCount(0);
      const differs = revisionCell.getByText('Differs', { exact: true });
      if (viewport.width <= 375) {
        const notActive = row.getByText('Not the active version', { exact: true });
        await expect(notActive).toHaveCount(await differs.count());
        if ((await differs.count()) > 0) await expect(notActive).toBeVisible();
      } else if ((await differs.count()) > 0) {
        await expect(differs).toBeVisible();
        // One read of both boxes, so a layout shift between two reads cannot pass or fail it.
        const insideCell = await differs.first().evaluate((badge) => {
          const cell = badge.closest('.weft-workflows-table__revision-cell')!;
          const badgeBox = badge.getBoundingClientRect();
          const cellBox = cell.getBoundingClientRect();
          return badgeBox.left >= cellBox.left - 1 && badgeBox.right <= cellBox.right + 1;
        });
        expect(insideCell).toBe(true);
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await noOverflow()).toBe(true);

      await page.goto('/workflows/fulfillment-parent/runs');
      const parentLink = page.getByRole('table', { name: 'Workflows' }).getByRole('link').first();
      await expect(parentLink).toBeVisible();
      await parentLink.click();
      await expect(
        // The run's type heads its page in words (row S68).
        page.getByRole('heading', { level: 1, name: 'Fulfillment parent' }),
      ).toBeVisible();

      // Related runs, in the Details rail: the runs this one started, each with its badge.
      const related = page.locator('[data-related-run]').filter({ hasText: BADGE });
      await expect(related.first()).toBeVisible();
      expect(await noOverflow()).toBe(true);
    }
  }
});
