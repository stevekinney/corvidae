import { expect, test, type Page } from '@playwright/test';

import {
  chooseCategory,
  openBuilder,
  previewFrame,
  selectToken,
  trackConsoleProblems,
  waitForPreviewApplied,
  waitForScene,
} from './support/theme-builder.ts';

/**
 * The interactions the input-to-render benchmark measures
 * (`scripts/benchmarks/theme-builder-input-to-render.bench.ts`, COR-3209), checked here for what
 * they do and never for how long they take: each reaches its result and the page logs no console
 * error or warning. It runs on the development server and on the static export.
 */
let problems: string[] = [];

test.beforeEach(async ({ page }) => {
  problems = trackConsoleProblems(page);
  await openBuilder(page, { width: 1440, height: 900 });
  await waitForScene(await previewFrame(page));
});

test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

async function framePropertyOf(page: Page, property: string): Promise<string> {
  const frame = await previewFrame(page);
  return frame.evaluate((name) => document.documentElement.style.getPropertyValue(name), property);
}

async function apply(page: Page): Promise<void> {
  const draft = page.getByTestId('draft-ready');
  const before = Number(await draft.getAttribute('data-draft-revision'));
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(draft).toHaveAttribute('data-draft-revision', String(before + 1));
  await waitForPreviewApplied(page);
  await expect(page.getByTestId('live-preview')).toHaveCount(0);
}

test('opening each category shows its rows', async ({ page }) => {
  for (const category of ['Components', 'Foundations', 'Colors'] as const) {
    await chooseCategory(page, category);
    await expect(
      page.locator('#theme-builder-token-categories').getByRole('radio', { name: category }),
    ).toBeChecked();
    await expect
      .poll(async () => {
        const count = (await page.getByTestId('catalogue-count').textContent()) ?? '';
        const rows = await page.locator('[data-token-row-button]').count();
        return count === `${rows} tokens`;
      })
      .toBe(true);
  }
});

test('End and Home reveal and select tokens in distant groups', async ({ page }) => {
  const rows = page.locator('[data-token-row-button]');
  const first = rows.first();
  const last = rows.last();
  await expect(last).not.toBeInViewport();
  await first.focus();
  for (const [key, row] of [
    ['End', last],
    ['Home', first],
  ] as const) {
    await page.keyboard.press(key);
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(row).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('selected-token-path')).toHaveText(
      (await row.getAttribute('data-token-path'))!,
    );
  }
});

test('filtering for radius narrows the catalogue and clearing the filter restores it', async ({
  page,
}) => {
  await chooseCategory(page, 'Foundations');
  const filter = page.locator('#theme-builder-token-filter');
  const count = page.getByTestId('catalogue-count');
  const shown = async () => Number.parseInt((await count.textContent()) ?? '', 10);
  await expect(count).toHaveText(/^\d+ tokens$/);
  const unfiltered = (await count.textContent())!.trim();

  await filter.fill('radius');
  await expect.poll(shown).toBeLessThan(Number.parseInt(unfiltered, 10));
  await expect.poll(shown).toBeGreaterThan(0);

  await filter.fill('');
  await expect(count).toHaveText(unfiltered);
});

test('switching light and dark reaches the preview frame', async ({ page }) => {
  const modes = page.getByRole('radiogroup', { name: 'Color mode', exact: true });
  for (const [label, mode] of [
    ['Dark', 'dark'],
    ['Light', 'light'],
  ] as const) {
    await modes.getByRole('radio', { name: label, exact: true }).click();
    const frame = await previewFrame(page);
    await expect
      .poll(() => frame.evaluate(() => document.documentElement.dataset['theme']))
      .toBe(mode);
  }
});

test('committing a radius edit reaches the preview frame', async ({ page }) => {
  await selectToken(page, 'Foundations', 'radius.medium');
  const field = '#theme-builder-foundation-radius-medium-amount';
  for (const amount of ['4', '7']) {
    await page.locator(field).fill(amount);
    await page.locator(field.replace(/-amount$/, '-unit')).selectOption('px');
    await apply(page);
    await expect.poll(() => framePropertyOf(page, '--cinder-radius-md')).toBe(`${amount}px`);
  }
});

test('committing an accent edit reaches the preview frame', async ({ page }) => {
  await selectToken(page, 'Colors', 'accent.solid');
  const before = await framePropertyOf(page, '--cinder-accent-solid');
  await page.locator('#theme-builder-color-accent-solid-text').fill('oklch(0.45 0.1 250)');
  await apply(page);
  await expect.poll(() => framePropertyOf(page, '--cinder-accent-solid')).not.toBe(before);
});
