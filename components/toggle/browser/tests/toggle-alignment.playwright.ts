/// <reference lib="dom" />
/**
 * COR-2360: a Toggle sits beside the first line of its label, not the middle of a label that
 * wraps. happy-dom performs no layout, so the geometry is measured in a browser on the
 * `alignment` fixture: a one-line label, a label that takes three or more lines at 16rem, and the
 * same label with its description below. The switch's centre is the centre of its hit area, which
 * is also the centre of the painted track.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  ALIGNMENT_TOLERANCE,
  boxOf,
  firstLineOf,
} from '../../../../testing/testing/src/playwright/first-line-alignment.ts';

async function openAlignment(page: Page): Promise<void> {
  await page.goto(fixtureRoute('toggle', { fixtureName: 'alignment' }), { waitUntil: 'load' });
  await page.locator('[data-testid="single-line"] .cinder-toggle').waitFor({
    state: 'visible',
  });
}

async function coarsePage(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width: 390, height: 844 },
  });
  return { page: await context.newPage(), close: () => context.close() };
}

// The switch's centre meets the centre of the label's first line, and the switch is beside the
// label, not above it. Returns how many lines the label takes.
async function expectBesideFirstLine(page: Page, testId: string): Promise<number> {
  const root = page.locator(`[data-testid="${testId}"]`);
  const box = await boxOf(root.locator('.cinder-toggle'));
  const label = root.locator('.cinder-toggle-field__label');
  const line = await firstLineOf(label);
  const labelBox = await boxOf(label);
  expect(box.right).toBeLessThanOrEqual(labelBox.left + ALIGNMENT_TOLERANCE);
  expect(Math.abs(box.center - line.center)).toBeLessThanOrEqual(ALIGNMENT_TOLERANCE);
  return line.lines;
}

test.describe('Toggle first-line alignment', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ media: 'screen' });
    await openAlignment(page);
  });

  test('a one-line label: the switch centre is the line centre', async ({ page }) => {
    expect(await expectBesideFirstLine(page, 'single-line')).toBe(1);
  });

  test('a one-line field is as tall as the switch hit area, as it was when centred', async ({
    page,
  }) => {
    const field = await boxOf(page.locator('[data-testid="single-line"] .cinder-toggle-field'));
    const button = await boxOf(page.locator('[data-testid="single-line"] .cinder-toggle'));
    expect(field.bottom - field.top).toBeCloseTo(button.bottom - button.top, 0);
  });

  test('a three-line label: the switch sits beside the first line', async ({ page }) => {
    expect(await expectBesideFirstLine(page, 'long-label')).toBeGreaterThanOrEqual(3);
  });

  test('a three-line label with its description below: the switch sits beside the first line', async ({
    page,
  }) => {
    expect(await expectBesideFirstLine(page, 'below')).toBeGreaterThanOrEqual(3);
  });
});

test.describe('Toggle first-line alignment, coarse pointer', () => {
  test('the 44px hit area keeps the switch beside the first line of a three-line label', async ({
    browser,
  }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      expect(await expectBesideFirstLine(page, 'long-label')).toBeGreaterThanOrEqual(3);
      expect(await expectBesideFirstLine(page, 'single-line')).toBe(1);
    } finally {
      await close();
    }
  });

  test('the words start where the hit area ends, and keep their own gap after that', async ({
    browser,
  }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      // The hit area already holds twelve pixels after the track, so no gap is added to it.
      for (const [testId, words] of [
        ['single-line', '.cinder-toggle-field__label'],
        ['state-word', '.cinder-toggle-field__state'],
        ['locked', '.cinder-toggle-field__label'],
      ] as const) {
        const root = page.locator(`[data-testid="${testId}"]`);
        const control = await boxOf(root.locator('.cinder-toggle'));
        const first = await boxOf(root.locator(words));
        expect(Math.abs(first.left - control.right), testId).toBeLessThanOrEqual(
          ALIGNMENT_TOLERANCE,
        );
      }
      const stateWord = page.locator('[data-testid="state-word"]');
      const state = await boxOf(stateWord.locator('.cinder-toggle-field__state'));
      const label = await boxOf(stateWord.locator('.cinder-toggle-field__label'));
      expect(Math.abs(label.left - state.right - 8)).toBeLessThanOrEqual(ALIGNMENT_TOLERANCE);
    } finally {
      await close();
    }
  });
});
