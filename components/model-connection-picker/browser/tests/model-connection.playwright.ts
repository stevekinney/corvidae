/// <reference lib="dom" />
/**
 * COR-3219: two consumers of one model connection picker, an installed home and a read-only hosted
 * view. happy-dom performs no layout and no native radio keyboard handling, so widths and arrow keys
 * are checked here.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

const consumers = ['model-connection-installed', 'model-connection-hosted'] as const;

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
  await page.locator('.model-connection-picker').waitFor({ state: 'visible' });
}

for (const consumer of consumers) {
  for (const width of [320, 1280] as const) {
    test(`model connection ${consumer} names every state and fits ${width}px`, async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await resizeAndSettle(page, { width, height: 900 });
      await open(page, consumer);

      const connections = page.locator('[data-connection]');
      const names = await connections.evaluateAll((groups) =>
        groups.map((group) => group.getAttribute('aria-label')),
      );
      expect(new Set(names).size).toBe(names.length);
      for (const status of ['connected', 'disconnected', 'pending', 'denied', 'refresh-failed']) {
        await expect(page.locator(`[data-status="${status}"]`).first()).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(errors).toEqual([]);
    });
  }
}

test('model connection selection reports one event per keyboard or pointer activation', async ({
  page,
}) => {
  await open(page, 'model-connection-installed');
  const events = page.getByTestId('events');
  const work = page.getByRole('radiogroup', { name: 'OpenAI models for work@example.com' });
  const personal = page.getByRole('group', { name: 'OpenAI models for personal@example.com' });
  const workGroup = page.getByRole('group', { name: 'OpenAI models for work@example.com' });

  // The unlisted selection stays checked and unavailable, and nothing else is chosen for it.
  await expect(page.locator('input[type="radio"]:checked')).toHaveValue('work/retired');
  await expect(page.locator('input[type="radio"]:checked')).toBeDisabled();
  await expect(events).toHaveText('');
  await expect(work).toHaveCount(0);

  await personal.getByRole('radio', { name: 'GPT', exact: true }).click();
  await expect(events).toHaveText('select connection-91cc personal/gpt');

  await page.keyboard.press('ArrowDown');
  await expect(events).toHaveText(
    'select connection-91cc personal/gpt; select connection-91cc personal/gpt-mini',
  );
  await expect(personal.getByRole('radio', { name: 'GPT mini' })).toBeFocused();

  await expect(workGroup.getByRole('radio', { name: 'GPT pro' })).toBeDisabled();
});

test('model connection actions name their account and are reachable by keyboard', async ({
  page,
}) => {
  await open(page, 'model-connection-installed');
  const signOut = page.getByRole('button', { name: 'Sign out, OpenAI, work@example.com' });
  await signOut.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('events')).toHaveText('action connection-7f3a sign-out');
});

test('model connection hosted view only reads', async ({ page }) => {
  await open(page, 'model-connection-hosted');
  await expect(page.locator('.model-connection-picker button')).toHaveCount(0);
  await expect(page.locator('input[type="radio"]:enabled')).toHaveCount(0);
});
