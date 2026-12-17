import { expect, test, type Page } from '@playwright/test';

import {
  chooseThemeMenuItem,
  openBuilder,
  selectToken,
  trackConsoleProblems,
  waitForPreviewApplied,
} from './support/theme-builder.ts';

/*
 * Regressions for the theme builder UX audit of 2026-12-17: each test names the finding it
 * guards, and fails with that finding's fix removed.
 */

const DESKTOP = { width: 1512, height: 806 };

let problems: string[] = [];
test.beforeEach(({ page }) => {
  problems = trackConsoleProblems(page);
});
test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

async function applyAccent(page: Page, value: string): Promise<void> {
  await selectToken(page, 'Colors', 'accent.solid');
  // One mode, so the value lands exactly as typed; the whole palette is tested elsewhere.
  await page.getByLabel('Apply to').selectOption('color-mode');
  await page.locator('[id="theme-builder-color-accent-solid-text"]').fill(value);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('color-authored-text')).toHaveText(value);
  await waitForPreviewApplied(page);
}

test('A10: resetting the whole theme asks first, and Cancel keeps every change', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await applyAccent(page, 'oklch(0.45 0.2 20)');

  await chooseThemeMenuItem(page, /^Reset theme/);
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(dialog).toContainText('Undo brings them back');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('color-authored-text')).toHaveText('oklch(0.45 0.2 20)');

  await chooseThemeMenuItem(page, /^Reset theme/);
  await dialog.getByRole('button', { name: 'Reset theme', exact: true }).click();
  await expect(page.getByTestId('color-authored-text')).not.toHaveText('oklch(0.45 0.2 20)');
});
