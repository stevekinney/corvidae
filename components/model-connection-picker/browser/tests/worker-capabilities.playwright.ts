/// <reference lib="dom" />
/**
 * COR-3237: one Worker list in an installed health view and a hosted environment view. happy-dom
 * performs no layout and no native button keyboard handling, so widths, clamping and key presses
 * are checked here.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const consumers = [
  'worker-capabilities-installed',
  'worker-capabilities-hosted',
  'worker-capabilities-access',
  'worker-capabilities-empty',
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

test('worker capabilities keep a button on its Worker across a reorder', async ({ page }) => {
  await open(page, 'worker-capabilities-installed');
  const held = await page
    .getByRole('button', { name: 'Drain, Reports worker, wrk-91cc' })
    .elementHandle();
  // Dispatched, so nothing but the order changes between holding the button and pressing it.
  await page.getByRole('button', { name: 'Reorder', exact: true }).dispatchEvent('click');
  await held.click();
  await page.getByRole('button', { name: 'Confirm drain wrk-91cc' }).click();
  await expect(page.getByTestId('events')).toHaveText(
    'action wrk-91cc drain; confirm drain wrk-91cc',
  );
});

test('worker capabilities keep focus on a button that changes places', async ({ page }) => {
  // A reversal leaves at most one row where it was, so one of these two is moved.
  for (const id of ['wrk-7f3a', 'wrk-91cc']) {
    await open(page, 'worker-capabilities-installed');
    const drain = page.getByRole('button', { name: `Drain, Reports worker, ${id}` });
    await drain.focus();
    await page.getByRole('button', { name: 'Reorder', exact: true }).dispatchEvent('click');

    await expect(drain).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: `Confirm drain ${id}` })).toBeVisible();
  }
});

test('worker capabilities move focus to the list when its row goes', async ({ page }) => {
  await open(page, 'worker-capabilities-installed');
  await page.getByRole('button', { name: 'Drain, Reports worker, wrk-91cc' }).focus();
  await page.getByRole('button', { name: 'Remove worker' }).dispatchEvent('click');

  await expect(page.getByRole('list', { name: 'Workers' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('');
});

test('worker capabilities show every identifier inside the list at 320px', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 900 });
  await open(page, 'worker-capabilities-installed');
  const list = await page.locator('.worker-list').boundingBox();
  const identifiers = page.locator('[data-worker-identifier]');
  await expect(identifiers).toHaveCount(await page.locator('[data-worker]').count());
  for (const identifier of await identifiers.all()) {
    await expect(identifier).toBeVisible();
    const bounds = await identifier.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(list!.x + list!.width + 1);
  }
});

test('worker capabilities keep focus when two buttons of a row swap places', async ({ page }) => {
  // Each is held from the same start, because a swap moves only one of the two.
  for (const name of ['Drain, Indexing worker, wrk-drain', 'Resume, Indexing worker, wrk-drain']) {
    await open(page, 'worker-capabilities-installed');
    const button = page.getByRole('button', { name });
    await button.focus();
    await page.getByRole('button', { name: 'Swap actions' }).dispatchEvent('click');

    await expect(button).toBeFocused();
  }
});

test('worker capabilities keep focus in the row when it moves and loses the button', async ({
  page,
}) => {
  for (const id of ['wrk-7f3a', 'wrk-91cc']) {
    await open(page, 'worker-capabilities-installed');
    await page.getByRole('button', { name: `Drain, Reports worker, ${id}` }).focus();
    await page.getByRole('button', { name: 'Reorder and change' }).dispatchEvent('click');

    await expect(page.locator(`[data-worker="${id}"]`)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('events')).toHaveText('');
  }
});

test('worker capabilities never turn a focused button into another action', async ({ page }) => {
  await open(page, 'worker-capabilities-installed');
  await page.getByRole('button', { name: 'Drain, Reports worker, wrk-91cc' }).focus();
  await page.getByRole('button', { name: 'Change actions' }).dispatchEvent('click');

  await expect(page.locator('[data-worker="wrk-91cc"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('events')).toHaveText('');
});

test('worker capabilities choose only a connected, eligible Worker by keyboard', async ({
  page,
}) => {
  await open(page, 'worker-capabilities-installed');
  await expect(page.getByRole('button', { name: /^Use for new work/u })).toHaveCount(1);

  await page.getByRole('button', { name: 'Use for new work, Reports worker, wrk-91cc' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('events')).toHaveText('select wrk-91cc');
  const chosen = page.getByRole('button', { name: 'Chosen, Reports worker, wrk-91cc' });
  await expect(chosen).toBeFocused();
  await expect(chosen).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('events')).toHaveText('select wrk-91cc');
});

test('worker capabilities give read-only and revoked rows nothing that changes them', async ({
  page,
}) => {
  await open(page, 'worker-capabilities-access');
  const rows = page.locator('[data-worker="wrk-locked"], [data-worker="wrk-revoked"]');
  for (const row of await rows.all()) {
    await row.click();
    await page.keyboard.press('Enter');
  }

  // Press Enter on whatever Tab reaches in those rows, so a control there would be recorded.
  const controls = await page.locator('button').count();
  await page.locator('body').click({ position: { x: 0, y: 0 } });
  for (let index = 0; index < controls; index += 1) {
    await page.keyboard.press('Tab');
    const owner = await page.evaluate(
      () => document.activeElement?.closest('[data-worker]')?.getAttribute('data-worker') ?? null,
    );
    if (owner === 'wrk-locked' || owner === 'wrk-revoked') await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('events')).toHaveText('');

  // The same keys do record where a change is permitted.
  await page.getByRole('button', { name: 'Forget, Nightly worker, wrk-offline' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('action wrk-offline forget');
});

test('worker capabilities contain an untrusted name in two lines', async ({ page }) => {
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

  const name = row.locator('[data-cinder-clamp]');
  const clamped = await name.boundingBox();
  await row.getByRole('button', { name: 'Show more' }).click();
  const whole = await row.locator('.worker-list__name > div').first().boundingBox();
  expect(whole!.height).toBeGreaterThan(clamped!.height);
});

test('worker capabilities hosted view offers only what that viewer may do', async ({ page }) => {
  await open(page, 'worker-capabilities-hosted');
  await expect(page.getByRole('button', { name: /^Use for new work/u })).toHaveCount(0);
  await expect(page.locator('.worker-list button')).toHaveCount(2);
  await expect(page.locator('[data-worker-disabled-reason]')).toHaveText('Your plan is paused');

  await page.getByRole('button', { name: 'Restart, Paused environment, env-off' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('');

  await page.getByRole('button', { name: 'Restart, Environment, env-3b2e' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('restart env-3b2e');
});

test('worker capabilities say when no worker is connected', async ({ page }) => {
  await open(page, 'worker-capabilities-empty');
  await expect(page.getByRole('heading', { name: 'No workers connected' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a worker' }).click();
  await expect(page.getByTestId('events')).toHaveText('add');
});
