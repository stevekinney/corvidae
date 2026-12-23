/// <reference lib="dom" />
/**
 * COR-3239: one usage breakdown for a local subscription reply and an organization ledger.
 * happy-dom performs no layout and its `Intl` is Bun's, so widths and large figures are checked
 * here. Every state is kept as a full-page image in both themes, beside the sweep's captures so CI
 * uploads it from a passing run too, and attached to the report.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { resolve } from 'node:path';

const consumers = [
  'usage-local-reply',
  'usage-local-reply-states',
  'usage-organization-ledger',
  'usage-organization-ledger-states',
] as const;

const widths = [320, 375, 1280, 1920] as const;

// Not `CINDER_VISUAL_CAPTURE_DIRECTORY`: the visual renderer points that elsewhere and refuses an
// image its inventory does not list. These are for people to look at and are compared with nothing.
const images =
  'components/examples/browser/fixture-support/test-results/fixture-screenshots/usage-breakdown';

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function open(page: Page, consumer: (typeof consumers)[number]): Promise<void> {
  await page.goto(fixtureRoute(consumer, { fixtureName: 'assertion' }), { waitUntil: 'load' });
  await page.locator('.usage-breakdown').first().waitFor({ state: 'visible' });
}

/** What reaches past the right edge of its breakdown, and whether the page scrolls sideways. */
async function expectNothingCutOff(page: Page, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
  const overflowing = await page.locator('.usage-breakdown').evaluateAll((breakdowns) =>
    breakdowns.flatMap((breakdown) => {
      const { left, right } = breakdown.getBoundingClientRect();
      return [...breakdown.querySelectorAll('dt, dd, [role="meter"], bdi, [data-usage-caption]')]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return box.right > right + 1 || box.left < left - 1;
        })
        .map((element) => element.textContent);
    }),
  );
  expect(overflowing).toEqual([]);
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // `rootDir` is the config's `testDir`: the repository under the aggregate configuration CI runs,
  // and not under a package's own.
  const path = resolve(testInfo.config.rootDir, images, `${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

for (const consumer of consumers) {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of widths) {
      test(`usage breakdown ${consumer} in ${theme} at ${width}px`, async ({ page }, testInfo) => {
        const errors = collectConsoleErrors(page);
        await page.addInitScript(
          (chosen) => localStorage.setItem('browser-fixture-theme', chosen),
          theme,
        );
        await resizeAndSettle(page, { width, height: 900 });
        await open(page, consumer);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        await expectNothingCutOff(page, width);
        await attach(page, testInfo, `${consumer}-${theme}-${width}`);
        expect(errors).toEqual([]);
      });
    }
  }
}

test('usage breakdown keeps each token label on one line beside its value', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await open(page, 'usage-local-reply');
  const terms = page.locator('[data-usage-section="tokens"] dt');
  const rows = await terms.evaluateAll((elements) =>
    elements.map((term) => {
      const label = term.getBoundingClientRect();
      const value = term.nextElementSibling!.getBoundingClientRect();
      return {
        height: label.height,
        beside: value.left >= label.right - 1 && value.top < label.bottom,
      };
    }),
  );

  expect(rows.length).toBeGreaterThan(0);
  expect(new Set(rows.map((row) => row.height)).size).toBe(1);
  expect(rows.every((row) => row.beside)).toBe(true);
});

test('usage breakdown keeps every digit of a count above 2^53', async ({ page }) => {
  await open(page, 'usage-organization-ledger-states');
  const exhausted = page.getByTestId('exhausted');

  await expect(exhausted.getByText('9,007,199,254,740,993', { exact: true })).toBeVisible();
  await expect(exhausted.getByText('12,345,678,901,234,567,890', { exact: true })).toBeVisible();
});

test('usage breakdown gives each meter the line above it', async ({ page }) => {
  await open(page, 'usage-local-reply');
  const meter = page.getByRole('meter', { name: 'Provider quota, Five-hour allowance' });
  await expect(meter).toHaveAttribute('aria-valuetext', '38% left');
  await expect(meter).toHaveAttribute('aria-valuenow', '38');
  await expect(meter).toHaveAccessibleDescription(
    'Figures are as reported unless marked estimated.',
  );
  await expect(page.getByTestId('allowance-unknown').getByRole('meter')).toHaveCount(0);
  await expect(page.getByTestId('allowance-unknown')).not.toContainText('%');

  await open(page, 'usage-organization-ledger');
  await expect(
    page.getByRole('meter', { name: 'Budget, Engineering monthly budget' }),
  ).toHaveAttribute('aria-valuetext', '$412.55 of $1,000.00 used');
  await expect(page.locator('[data-usage-section="budgets"]')).toContainText('Enforced');
  await expect(page.locator('[data-usage-section="details"]')).toContainText('Hosted service');
});

test('usage breakdown says where, whether a limit holds and what is missing', async ({ page }) => {
  await open(page, 'usage-local-reply-states');
  const local = page.getByTestId('partial');
  await expect(local.locator('[data-usage-section="details"]')).toContainText('Local Worker');
  await expect(local).toContainText('Observed only, not enforced');
  await expect(local.locator('[data-usage-partial]')).toHaveText(
    'Partial usage. Covers the first 2 steps. The rest is missing.',
  );
  await expect(page.getByTestId('exhausted').locator('[data-usage-reached]')).toHaveText(
    'Limit reached',
  );

  await open(page, 'usage-organization-ledger');
  await expect(page.locator('[data-usage-partial]')).toHaveText(
    'Partial usage. Covers 1,180 of 1,204 calls. The rest is missing.',
  );

  await open(page, 'usage-organization-ledger-states');
  await expect(page.getByTestId('exhausted')).toContainText('Observed only, not enforced');
});

test('usage breakdown shows a corrected value once', async ({ page }, testInfo) => {
  await open(page, 'usage-local-reply-states');
  const corrected = page.getByTestId('corrected');
  await expect(corrected).toContainText('1,042');

  await corrected.getByRole('button', { name: 'Correct the count' }).click();
  await expect(corrected.getByText('1,057', { exact: true })).toHaveCount(1);
  await expect(corrected).not.toContainText('1,042');
  await expect(corrected).toContainText('Corrected since first reported');
  await attach(page, testInfo, 'usage-local-reply-states-corrected');
});

test('usage breakdown keeps one-line statuses the same height', async ({ page }) => {
  await open(page, 'usage-local-reply-states');
  const heights: number[] = [];
  for (const state of ['loading', 'empty', 'delayed', 'failed']) {
    const bounds = await page.getByTestId(state).locator('.usage-breakdown').boundingBox();
    heights.push(bounds!.height);
  }
  expect(new Set(heights).size).toBe(1);
});

for (const consumer of consumers) {
  test(`usage breakdown ${consumer} reads right to left`, async ({ page }, testInfo) => {
    const errors = collectConsoleErrors(page);
    await resizeAndSettle(page, { width: 320, height: 900 });
    await open(page, consumer);
    await page.evaluate(() => {
      document.documentElement.dir = 'rtl';
    });

    await expectNothingCutOff(page, 320);
    await attach(page, testInfo, `${consumer}-rtl-320`);
    expect(errors).toEqual([]);
  });
}
