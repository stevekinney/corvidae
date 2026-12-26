/// <reference lib="dom" />
/**
 * COR-3634: `narrowActions="hidden"` shows `actions` on a wide header only. On a phone the header is
 * as tall as one with no actions, its headline as wide, and the actions are neither focusable nor
 * read out.
 */

import { renderSvelteOnServer } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pageHeader = resolve(import.meta.dirname, '../../../page-header/src/components/page-header');

async function open(page: Page, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(fixtureRoute('page-header-wide-actions'), { waitUntil: 'load' });
  await page.getByTestId('hidden-hero').waitFor({ state: 'visible' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function measure(page: Page, testId: string): Promise<{ header: number; headline: number }> {
  return page.getByTestId(testId).evaluate((element) => ({
    header: element.querySelector('.cinder-page-header')!.getBoundingClientRect().height,
    headline: element.querySelector('.cinder-page-header__title')!.getBoundingClientRect().width,
  }));
}

test('on a phone the hidden actions take no room', async ({ page }) => {
  await open(page, 390);
  const plain = await measure(page, 'no-actions');
  expect(await measure(page, 'hidden')).toEqual(plain);
  expect(await measure(page, 'note')).toEqual(plain);
  expect(await measure(page, 'note-create')).toEqual(await measure(page, 'no-actions-create'));
  expect(await measure(page, 'hidden-hero')).toEqual(await measure(page, 'no-actions-hero'));
  // The default is unchanged: its actions still take a row of their own.
  const usual = await measure(page, 'default');
  expect(usual.header).toBeGreaterThan(plain.header);
});

test('on a phone the hidden actions are not focusable or read out, and decisions stay', async ({
  page,
}) => {
  await open(page, 390);
  for (const testId of ['hidden', 'note', 'hidden-hero', 'with-decisions']) {
    const header = page.getByTestId(testId);
    await expect(header.getByRole('button', { name: 'Share this page' })).toHaveCount(0);
    expect(await header.ariaSnapshot()).not.toContain('Share');
    // Still in the markup, so this asks the hidden button itself to take focus.
    const hidden = header.locator('button', { hasText: 'Share this page' });
    await expect(hidden).toHaveCount(1);
    const focused = await hidden.evaluate((button: HTMLElement) => {
      button.focus();
      return document.activeElement === button;
    });
    expect(focused).toBe(false);
  }
  const decisions = page.getByTestId('with-decisions');
  await expect(decisions.getByRole('button', { name: 'Book a visit' })).toBeVisible();
});

test('on a wide page the hidden actions show as the default ones do', async ({ page }) => {
  await open(page, 1280);
  for (const testId of ['hidden', 'note', 'hidden-hero', 'with-decisions']) {
    await expect(
      page.getByTestId(testId).getByRole('button', { name: 'Share this page' }),
    ).toBeVisible();
  }
  await expect(page.getByTestId('note').getByText("Sharing sends today's list.")).toBeVisible();
  expect(await measure(page, 'hidden')).toEqual(await measure(page, 'default'));
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 900 } });

  test('server-rendered markup hides them on a phone', async ({ page }) => {
    const html = await renderSvelteOnServer(
      resolve(pageHeader, 'page-header-harness.test.svelte'),
      {
        withActions: true,
        withCreate: false,
        narrowActions: 'hidden',
      },
    );
    const stylesheet = readFileSync(resolve(pageHeader, 'page-header.css'), 'utf8');
    await page.setContent(`<!doctype html><style>${stylesheet}</style>${html}`);
    const action = page.locator('button', { hasText: 'Add a memory' });
    await expect(action).toHaveCount(1);
    await expect(action).toBeHidden();
    await resizeAndSettle(page, { width: 1280, height: 900 });
    await expect(action).toBeVisible();
  });
});
