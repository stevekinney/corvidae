import { expect, test, type Page } from '@playwright/test';

import { openAdvanced, trackConsoleProblems } from './support/theme-builder.ts';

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

test('waits for theme styles before navigating to the builder', async ({ page }) => {
  let releaseStyles!: () => void;
  const stylesReleased = new Promise<void>((resolve) => {
    releaseStyles = resolve;
  });
  await page.route('**/playground-styles/theme-builder.css', async (route) => {
    await stylesReleased;
    await route.continue();
  });
  await page.goto('/');
  const stylesheet = page.waitForRequest('**/playground-styles/theme-builder.css');
  const navigation = entry(page).click();
  try {
    await stylesheet;
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('theme-workbench')).toHaveCount(0);
  } finally {
    releaseStyles();
  }
  await navigation;
  await expect(page).toHaveURL(/\/theme-builder\?filter=color$/);
  await expect(page.getByTestId('draft-ready')).toBeAttached();
});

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
  // The count sits beside the Colors only filter it describes, and wrapping never strands one
  // filter alone beside the count.
  const middle = async (locator: typeof count) => {
    const box = (await locator.boundingBox())!;
    return box.y + box.height / 2;
  };
  expect(Math.abs((await middle(count)) - (await middle(colors)))).toBeLessThanOrEqual(2);
  const rows = await page.getByRole('group', { name: 'Filters' }).evaluate((group) => {
    const middles = [...group.children].map((child) => {
      const box = child.getBoundingClientRect();
      return Math.round(box.top + box.height / 2);
    });
    return [...new Set(middles)].map((y) => middles.filter((other) => other === y).length);
  });
  expect(Math.min(...rows)).toBeGreaterThanOrEqual(2);
  // Every color's value reads in full: a literal keeps its hue, and a derived color names the
  // tokens it comes from instead of a cut-off expression.
  const values = page.getByTestId('row-value');
  await expect(values.first()).toBeVisible();
  const cut = await values.evaluateAll((nodes) =>
    nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent),
  );
  expect(cut).toEqual([]);
  await expect(
    page.locator('[data-token-path="accent.solid.hover"]').getByTestId('row-value'),
  ).toHaveText('from accent.solid');
  // The list opens on the selected token's family, with no row half hidden under a sticky
  // family heading.
  const covered = await page.locator('.tokens__list').evaluate((list) => {
    const top = list.getBoundingClientRect().top;
    const headings = [...list.querySelectorAll<HTMLElement>('.family > h3')].map((heading) =>
      heading.getBoundingClientRect(),
    );
    const stuck = headings.filter((box) => Math.abs(box.top - top) < 1);
    const bottom = Math.max(top, ...stuck.map((box) => box.bottom));
    return (
      [...list.querySelectorAll<HTMLElement>('[data-token-path]')]
        .map((row) => row.getBoundingClientRect())
        // Cut across the heading's lower edge; a row wholly behind the heading is simply
        // scrolled past.
        .filter((box) => box.top < bottom - 1 && box.bottom > bottom + 1).length
    );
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
  await openAdvanced(page);
  await expect(page.getByTestId('color-space')).toHaveText('OKLCH');
});
