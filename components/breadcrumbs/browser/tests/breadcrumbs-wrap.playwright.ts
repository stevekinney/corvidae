/// <reference lib="dom" />
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

test.use({ hasTouch: true });

test('wrapping breadcrumbs show every full label at 390 pixels', async ({ page }) => {
  await resizeAndSettle(page, { width: 390, height: 800 });
  await page.goto(`${fixtureRoute('breadcrumbs')}&wrap=1`);
  const trail = page.getByRole('navigation', { name: 'Wrapping trail' });
  const crumbs = trail.getByRole('listitem');
  await expect(crumbs).toHaveCount(4);
  await expect(trail.getByRole('button', { name: 'Show earlier pages' })).toHaveCount(0);
  await expect(trail.getByRole('link', { name: /^Back to/ })).toHaveCount(0);
  await expect(trail.locator('[aria-current="page"]')).toHaveText('Customer Support Agent Runs');
  const measured = await crumbs.evaluateAll((items) =>
    items.map((item) => {
      const label = item.querySelector('a, [aria-current="page"]');
      if (label === null) throw new Error('Missing breadcrumb label');
      const box = label.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - 1);
      return {
        top: item.getBoundingClientRect().top,
        clipped: label.scrollWidth > label.clientWidth + 1,
        wrongLink: label.matches('a') && hit?.closest('a') !== label,
      };
    }),
  );
  expect(new Set(measured.map(({ top }) => top)).size).toBeGreaterThan(1);
  expect(measured.some(({ clipped, wrongLink }) => clipped || wrongLink)).toBe(false);
});

test('a wrapped popover trigger shows a title that needs more than two lines', async ({ page }) => {
  await resizeAndSettle(page, { width: 390, height: 800 });
  await page.goto(`${fixtureRoute('breadcrumbs')}&wrap=popover`);
  const title = page
    .getByRole('navigation', { name: 'Wrapping trail' })
    .getByRole('button', { name: /^Customer Support Agent Runs/ });
  await expect(title).toBeVisible();
  const label = title.locator('.cinder-breadcrumbs__trigger-label');
  const measured = await label.evaluate((element) => {
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    return {
      lines: element.clientHeight / lineHeight,
      clipped: element.scrollHeight > element.clientHeight + 1,
    };
  });
  expect(measured.lines).toBeGreaterThan(2);
  expect(measured.clipped).toBe(false);
});
