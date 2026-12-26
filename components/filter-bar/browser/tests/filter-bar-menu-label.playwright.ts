import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const route = () => `${fixtureRoute('filter-bar')}&menuLabel=1`;
const defaultName = 'Default filter menu';
const labeledName = 'Labeled filter menu';
const buttonName = 'Add filter, 1 applied';

for (const width of [768, 1280]) {
  test(`labels the medium Filter menu on request at ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(route());
    const defaultBar = page.getByRole('search', { name: defaultName });
    const labeledBar = page.getByRole('search', { name: labeledName });
    await expect(defaultBar).toHaveAttribute('data-cinder-layout', 'medium');
    await expect(labeledBar).toHaveAttribute('data-cinder-layout', 'medium');
    await expect(labeledBar.locator('..')).toHaveCSS('width', '600px');

    const iconButton = defaultBar.getByRole('button', { name: 'Filter', exact: true });
    await expect(iconButton).toBeVisible();
    await expect(iconButton).toHaveText('', { useInnerText: true });

    const labeledButton = labeledBar.getByRole('button', { name: buttonName, exact: true });
    await expect(labeledButton).toBeVisible();
    await expect(labeledButton).toContainText('Add filter', { useInnerText: true });
    const badge = labeledButton.locator('.cinder-filter-bar__menu-count');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('1');
  });
}

test.describe('FilterBar menu label on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('shows the narrow label with a 44px touch target at 375px', async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.goto(route());
    const defaultBar = page.getByRole('search', { name: defaultName });
    const labeledBar = page.getByRole('search', { name: labeledName });
    await expect(defaultBar).toHaveAttribute('data-cinder-layout', 'narrow');
    await expect(labeledBar).toHaveAttribute('data-cinder-layout', 'narrow');
    const button = labeledBar.getByRole('button', { name: buttonName, exact: true });
    await expect(button).toBeVisible();
    await expect(button).toContainText('Add filter', { useInnerText: true });
    await expect
      .poll(() =>
        button.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [-20, 0, 20].every(
            (offset) =>
              document
                .elementFromPoint(x + width / 2, y + height / 2 + offset)
                ?.closest('button') === element,
          );
        }),
      )
      .toBe(true);
  });

  test('keeps the labeled trigger inside the bar without horizontal scrolling at 320px', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 320, height: 640 });
    await page.goto(route());
    const bar = page.getByRole('search', { name: labeledName });
    await expect(bar).toHaveAttribute('data-cinder-layout', 'narrow');
    const button = bar.getByRole('button', { name: buttonName, exact: true });
    await expect(button).toBeVisible();
    const barRect = (await bar.boundingBox())!;
    const buttonRect = (await button.boundingBox())!;
    expect(buttonRect.x).toBeGreaterThanOrEqual(barRect.x);
    expect(buttonRect.x + buttonRect.width).toBeLessThanOrEqual(barRect.x + barRect.width);
    expect(buttonRect.y).toBeGreaterThanOrEqual(barRect.y);
    expect(buttonRect.y + buttonRect.height).toBeLessThanOrEqual(barRect.y + barRect.height);
    const { scrollWidth, clientWidth } = await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return { scrollWidth, clientWidth };
    });
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

    // The funnel and the count stand for the words, which left no room for the search button.
    await expect(button.locator('.cinder-filter-bar__menu-button-label')).toBeHidden();
    await expect(button.locator('.cinder-filter-bar__menu-count')).toBeVisible();
  });
});
