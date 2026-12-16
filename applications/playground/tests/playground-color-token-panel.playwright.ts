import { expect, test, type Page } from '@playwright/test';

import { trackConsoleProblems } from './support/theme-builder.ts';

/**
 * The documentation shell's color-token entry point: a link into the theme builder's catalogue
 * editor, filtered to colors.
 */

let problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems = trackConsoleProblems(page);
});
test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

const entry = (page: Page) => page.getByRole('link', { name: 'Edit color tokens', exact: true });

test('the documentation shell links its color entry point to the filtered builder editor', async ({
  page,
}) => {
  await page.goto('/');
  await expect(entry(page)).toBeVisible();
  await expect(entry(page)).toHaveAttribute('href', '/theme-builder?filter=color');

  await entry(page).click();
  await expect(page).toHaveURL(/\/theme-builder\?filter=color$/);
  await expect(page.getByTestId('theme-workbench')).toBeVisible();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });

  const colors = page.getByRole('button', { name: 'Colors only', exact: true });
  await expect(colors).toHaveAttribute('aria-pressed', 'true');
  const count = page.getByTestId('catalogue-count');
  await expect(count).toHaveText(/^\d+ colors, every category$/);
  // The count shares the filters' row instead of wrapping onto one of its own.
  const recipes = page.getByRole('button', { name: 'Recipes', exact: true });
  const [countBox, recipesBox] = [(await count.boundingBox())!, (await recipes.boundingBox())!];
  expect(
    Math.abs(countBox.y + countBox.height / 2 - (recipesBox.y + recipesBox.height / 2)),
  ).toBeLessThanOrEqual(2);
  // The list opens on the selected token's family, with no row half hidden under a sticky
  // family heading.
  const covered = await page.locator('.tokens__list').evaluate((list) => {
    const top = list.getBoundingClientRect().top;
    const headings = [...list.querySelectorAll<HTMLElement>('.family > h3')].map((heading) =>
      heading.getBoundingClientRect(),
    );
    const stuck = headings.filter((box) => Math.abs(box.top - top) < 1);
    const bottom = Math.max(top, ...stuck.map((box) => box.bottom));
    return [...list.querySelectorAll<HTMLElement>('[data-token-path]')]
      .map((row) => row.getBoundingClientRect())
      .filter((box) => box.top < bottom - 1 && box.bottom > top + 1).length;
  });
  expect(covered).toBe(0);
  // Colors from every category can still start a palette.
  await expect(page.getByRole('button', { name: 'Create palette' })).toBeVisible();
  const total = Number((await count.textContent())!.split(' ')[0]);
  expect(total).toBeGreaterThan(83);
  await expect(page.locator('[data-token-row-button]:visible')).toHaveCount(total);
  // Colors from the semantic and component groups are listed together.
  await expect(page.locator('[data-token-path="accent.solid"]')).toBeVisible();
  await expect(page.locator('[data-token-path="button.background"]')).toBeVisible();

  await page.locator('[data-token-path="accent.solid"]').click();
  await expect(page.getByTestId('color-token-editor')).toBeVisible();
  await expect(page.getByTestId('color-space')).toHaveText('OKLCH');
});
