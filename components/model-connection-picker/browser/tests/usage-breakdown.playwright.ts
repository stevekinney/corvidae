/// <reference lib="dom" />
/**
 * COR-3239: one usage breakdown for a local subscription reply and an organization ledger.
 * happy-dom performs no layout and its `Intl` is Bun's, so widths and large figures are checked
 * here. The component sweep captures both consumers in each theme and viewport.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const consumers = [
  'usage-local-reply',
  'usage-local-reply-states',
  'usage-organization-ledger',
  'usage-organization-ledger-states',
] as const;

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function open(page: Page, consumer: (typeof consumers)[number]): Promise<void> {
  await page.goto(fixtureRoute(consumer, { fixtureName: 'assertion' }), { waitUntil: 'load' });
  await page.locator('.usage-breakdown').first().waitFor({ state: 'visible' });
}

for (const consumer of consumers) {
  for (const width of [320, 1280] as const) {
    test(`usage breakdown ${consumer} fits ${width}px`, async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await resizeAndSettle(page, { width, height: 900 });
      await open(page, consumer);

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const overflowing = await page.locator('.usage-breakdown').evaluateAll((breakdowns) =>
        breakdowns.flatMap((breakdown) => {
          const edge = breakdown.getBoundingClientRect().right + 1;
          return [...breakdown.querySelectorAll('dt, dd, [role="meter"], bdi')]
            .filter((element) => element.getBoundingClientRect().right > edge)
            .map((element) => element.textContent);
        }),
      );
      expect(overflowing).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}

test('usage breakdown keeps every digit of a count above 2^53', async ({ page }) => {
  await open(page, 'usage-organization-ledger-states');
  const exhausted = page.getByTestId('exhausted');

  await expect(exhausted.getByText('9,007,199,254,740,993 (measured)')).toBeVisible();
  await expect(exhausted.getByText('12,345,678,901,234,567,890 (measured)')).toBeVisible();
});

test('usage breakdown gives each meter a name and the words beside it', async ({ page }) => {
  await open(page, 'usage-local-reply');
  const meter = page.getByRole('meter', { name: 'Provider quota, Five-hour allowance' });
  await expect(meter).toHaveAttribute('aria-valuetext', 'Remaining: 38% (measured)');
  await expect(meter).toHaveAttribute('aria-valuenow', '38');
  await expect(page.getByTestId('allowance-unknown').getByRole('meter')).toHaveCount(0);
  await expect(page.getByTestId('allowance-unknown')).not.toContainText('%');

  await open(page, 'usage-organization-ledger');
  await expect(
    page.getByRole('meter', { name: 'Budget, Engineering monthly budget' }),
  ).toHaveAttribute('aria-valuetext', 'Used: $412.55 (measured). Limit: $1,000.00 (measured)');
  await expect(page.locator('[data-usage-section="budget"]')).toContainText('Enforced');
  await expect(page.locator('[data-usage-section="details"]')).toContainText('Hosted service');
});

test('usage breakdown says where, whether a limit holds and what is missing', async ({ page }) => {
  await open(page, 'usage-local-reply-states');
  const local = page.getByTestId('partial');
  await expect(local.locator('[data-usage-section="details"]')).toContainText('Worker');
  await expect(local).toContainText('Observed only, not enforced');
  await expect(local.locator('[data-usage-partial]')).toHaveText(
    'Partial usage. Covers the first 2 steps. The rest is missing.',
  );
  await expect(page.getByTestId('exhausted').locator('[data-usage-section="quota"]')).toContainText(
    'Enforced',
  );

  await open(page, 'usage-organization-ledger');
  await expect(page.locator('[data-usage-partial]')).toHaveText(
    'Partial usage. Covers 1,180 of 1,204 calls. The rest is missing.',
  );

  await open(page, 'usage-organization-ledger-states');
  await expect(page.getByTestId('exhausted')).toContainText('Observed only, not enforced');
});

test('usage breakdown shows a corrected value once', async ({ page }) => {
  await open(page, 'usage-local-reply-states');
  const corrected = page.getByTestId('corrected');
  await expect(corrected).toContainText('1,042 (measured)');

  await corrected.getByRole('button', { name: 'Correct the count' }).click();
  await expect(corrected.getByText('1,057 (measured)')).toHaveCount(1);
  await expect(corrected).not.toContainText('1,042');
  await expect(corrected).toContainText('Corrected since first reported');
});

test('usage breakdown keeps delayed, empty and failed the same height', async ({ page }) => {
  await open(page, 'usage-local-reply-states');
  const heights: number[] = [];
  for (const state of ['empty', 'delayed', 'failed']) {
    const bounds = await page.getByTestId(state).locator('.usage-breakdown').boundingBox();
    heights.push(bounds!.height);
  }
  expect(new Set(heights).size).toBe(1);
});
