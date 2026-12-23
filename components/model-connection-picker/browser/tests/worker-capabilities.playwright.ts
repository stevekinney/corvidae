/// <reference lib="dom" />
/**
 * COR-3237: two consumers of one Worker list, an installed health view and a hosted environment
 * view. happy-dom performs no layout and no native button keyboard handling, so widths and key
 * presses are checked here.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const consumers = ['worker-capabilities-installed', 'worker-capabilities-hosted'] as const;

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
  await page.locator('.worker-list').waitFor({ state: 'visible' });
}

for (const consumer of consumers) {
  for (const width of [320, 1280] as const) {
    test(`worker capabilities ${consumer} fits ${width}px`, async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await resizeAndSettle(page, { width, height: 900 });
      await open(page, consumer);

      const rows = page.locator('[data-worker]');
      const names = await rows.evaluateAll((items) =>
        items.map((item) => item.getAttribute('aria-label')),
      );
      expect(new Set(names).size).toBe(names.length);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(errors).toEqual([]);
    });
  }
}

test('worker capabilities keep a pending action on its Worker across a reorder', async ({
  page,
}) => {
  await open(page, 'worker-capabilities-installed');
  await page.getByRole('button', { name: 'Drain, Reports worker, wrk-91cc' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Reorder' }).click();
  await page.getByRole('button', { name: 'Confirm drain wrk-91cc' }).click();
  await expect(page.getByTestId('events')).toHaveText('confirm drain wrk-91cc');
});

test('worker capabilities choose only a connected, eligible Worker by keyboard', async ({
  page,
}) => {
  await open(page, 'worker-capabilities-installed');
  await expect(page.getByRole('button', { name: /^Use for new work/u })).toHaveCount(2);

  const choice = page.getByRole('button', { name: 'Use for new work, Reports worker, wrk-7f3a' });
  await choice.focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('events')).toHaveText('select wrk-7f3a');
  await expect(choice).toBeFocused();
  await expect(choice).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('events')).toHaveText('select wrk-7f3a');
});

test('worker capabilities give read-only and revoked rows nothing to reach', async ({ page }) => {
  await open(page, 'worker-capabilities-installed');
  for (const id of ['wrk-locked', 'wrk-revoked']) {
    const row = page.locator(`[data-worker="${id}"]`);
    await expect(row.locator('button, a[href], input, [tabindex]')).toHaveCount(0);
    await row.click();
  }
  // Tab through everything the page offers and press Enter only on what belongs to those rows.
  const controls = await page.locator('button').count();
  for (let index = 0; index < controls; index += 1) {
    await page.keyboard.press('Tab');
    const owner = await page.evaluate(
      () => document.activeElement?.closest('[data-worker]')?.getAttribute('data-worker') ?? null,
    );
    expect(['wrk-locked', 'wrk-revoked']).not.toContain(owner);
  }
  await expect(page.getByTestId('events')).toHaveText('');
});

test('worker capabilities contain an untrusted name', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 900 });
  await open(page, 'worker-capabilities-installed');
  const row = page.locator('[data-worker^="wrk-long-"]');
  await expect(row.locator('bdi').first()).toContainText('<b>Deploy</b>');
  await expect(row.locator('b')).toHaveCount(0);
  const list = await page.locator('.worker-list').boundingBox();
  for (const box of await row.locator('bdi').all()) {
    const bounds = await box.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(list!.x);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(list!.x + list!.width + 1);
  }
});

test('worker capabilities hosted view offers only what that viewer may do', async ({ page }) => {
  await open(page, 'worker-capabilities-hosted');
  await expect(page.getByRole('button', { name: /^Use for new work/u })).toHaveCount(0);
  await expect(page.locator('.worker-list button')).toHaveCount(2);

  await page.getByRole('button', { name: 'Restart, Paused environment, env-off' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('');

  await page.getByRole('button', { name: 'Restart, Environment, env-3b2e' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('restart env-3b2e');
});
