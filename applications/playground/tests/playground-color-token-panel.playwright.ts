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
  await expect(count).toHaveText(/^\d+ color tokens from every category$/);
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
