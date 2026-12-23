/// <reference lib="dom" />
/**
 * COR-2316: a Checkbox's hit area is at least 24px, and at least 44px under a coarse pointer,
 * while the painted box stays 18px (20px for the round task variant).
 *
 * happy-dom performs no layout, so the hit box is measured in a browser on the `alignment`
 * fixture. The row around the box is the hit area, so its box is measured, and a press on its
 * padding, outside the painted box, is dispatched to prove the padding answers a press. A coarse
 * pointer is resolved by Chromium from the context's `hasTouch` and `isMobile`, not from
 * `page.emulateMedia`.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { boxOf } from '../../../../testing/testing/src/playwright/first-line-alignment.ts';

const BOX = 18;
const TASK_BOX = 20;
const FINE_HIT = 24;
const COARSE_HIT = 44;

async function openAlignment(page: Page): Promise<void> {
  await page.goto(fixtureRoute('checkbox', { fixtureName: 'alignment' }), { waitUntil: 'load' });
  await page.locator('[data-testid="single-line"] .cinder-checkbox').waitFor({ state: 'visible' });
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

// The hit box (the row) and the painted box (the input).
async function measure(page: Page, testId: string) {
  const root = page.locator(`[data-testid="${testId}"]`);
  const hit = await boxOf(root.locator('.cinder-checkbox-row'));
  const painted = await boxOf(root.locator('.cinder-checkbox'));
  return { hit, painted };
}

async function groupRows(page: Page) {
  const group = page.locator('[data-testid="coarse-group"]');
  return {
    first: group.locator('.cinder-checkbox-row').nth(0),
    second: group.locator('.cinder-checkbox-row').nth(1),
  };
}

test.describe('Checkbox hit area, fine pointer', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ media: 'screen' });
    await openAlignment(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
  });

  test('the hit box is at least 24px and the painted box stays 18px', async ({ page }) => {
    const { hit, painted } = await measure(page, 'single-line');
    expect(hit.right - hit.left).toBeGreaterThanOrEqual(FINE_HIT);
    expect(hit.bottom - hit.top).toBeGreaterThanOrEqual(FINE_HIT);
    expect(painted.right - painted.left).toBeCloseTo(BOX, 0);
    expect(painted.bottom - painted.top).toBeCloseTo(BOX, 0);
  });

  test('the hit box of the task variant is at least 24px and its painted box is 20px', async ({
    page,
  }) => {
    const { hit, painted } = await measure(page, 'task-long-label');
    expect(hit.right - hit.left).toBeGreaterThanOrEqual(FINE_HIT);
    expect(hit.bottom - hit.top).toBeGreaterThanOrEqual(FINE_HIT);
    expect(painted.right - painted.left).toBeCloseTo(TASK_BOX, 0);
    expect(painted.bottom - painted.top).toBeCloseTo(TASK_BOX, 0);
  });

  test('the hit box is centred on the painted box', async ({ page }) => {
    const { hit, painted } = await measure(page, 'single-line');
    expect(Math.abs(hit.center - painted.center)).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs((hit.left + hit.right) / 2 - (painted.left + painted.right) / 2),
    ).toBeLessThanOrEqual(0.5);
  });

  test('a bare box keeps taking only its own height in layout', async ({ page }) => {
    const root = page.locator('[data-testid="bare"]');
    const field = await boxOf(root.locator('.cinder-checkbox-field'));
    expect(field.bottom - field.top).toBeCloseTo(BOX, 0);
  });

  test('a press on the row outside the painted box toggles the checkbox', async ({ page }) => {
    const root = page.locator('[data-testid="single-line"]');
    const input = root.locator('.cinder-checkbox');
    await expect(input).not.toBeChecked();
    await root.locator('.cinder-checkbox-row').click({ position: { x: 1, y: 1 } });
    await expect(input).toBeChecked();
  });
});

test.describe('Checkbox hit area, coarse pointer', () => {
  test('the hit box is at least 44px and the painted box stays 18px', async ({ browser }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      for (const testId of ['single-line', 'long-label', 'bare']) {
        const { hit, painted } = await measure(page, testId);
        expect(hit.right - hit.left, `${testId} hit width`).toBeGreaterThanOrEqual(COARSE_HIT);
        expect(hit.bottom - hit.top, `${testId} hit height`).toBeGreaterThanOrEqual(COARSE_HIT);
        expect(painted.right - painted.left, `${testId} painted width`).toBeCloseTo(BOX, 0);
        expect(painted.bottom - painted.top, `${testId} painted height`).toBeCloseTo(BOX, 0);
      }
    } finally {
      await close();
    }
  });

  test('the task variant is at least 44px with a 20px painted box', async ({ browser }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      const { hit, painted } = await measure(page, 'task-long-label');
      expect(hit.right - hit.left).toBeGreaterThanOrEqual(COARSE_HIT);
      expect(hit.bottom - hit.top).toBeGreaterThanOrEqual(COARSE_HIT);
      expect(painted.right - painted.left).toBeCloseTo(TASK_BOX, 0);
    } finally {
      await close();
    }
  });

  test('a press on the row outside the painted box toggles the checkbox', async ({ browser }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      const root = page.locator('[data-testid="bare"]');
      const input = root.locator('.cinder-checkbox');
      await expect(input).not.toBeChecked();
      await root.locator('.cinder-checkbox-row').click({ position: { x: 1, y: 1 } });
      await expect(input).toBeChecked();
    } finally {
      await close();
    }
  });

  test('neighboring CheckboxGroup rows leave an 8px gap between 44px hit targets', async ({
    browser,
  }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      const { first, second } = await groupRows(page);
      const firstBox = await boxOf(first);
      const secondBox = await boxOf(second);
      expect(secondBox.top - firstBox.bottom).toBeGreaterThanOrEqual(8);

      await first.click({ position: { x: 1, y: 1 } });
      await expect(page.locator('#coarse-first')).toBeChecked();
      await expect(page.locator('#coarse-second')).not.toBeChecked();
    } finally {
      await close();
    }
  });
});

// COR-3446: the 44px row used to give its extra height back with negative margins, so it overlapped
// whatever came next, and a tap near its edge landed on that neighbour. `elementFromPoint` and a
// box measurement both look right in that state, so these cases send real taps.
test.describe('Checkbox edge taps beside adjacent controls, coarse pointer', () => {
  for (const testId of ['single-line', 'long-label', 'task-long-label', 'described']) {
    test(`${testId}: a tap on either edge reaches only the checkbox`, async ({ browser }) => {
      const { page, close } = await coarsePage(browser);
      try {
        await openAlignment(page);
        const column = page.locator(`[data-testid="${testId}"]`);
        await column.evaluate((element) => {
          element.style.display = 'grid';
          for (const position of ['afterbegin', 'beforeend'] as const) {
            const button = document.createElement('button');
            button.textContent = 'Neighbor';
            button.style.minBlockSize = '44px';
            button.addEventListener('click', () => {
              button.dataset['taps'] = String(Number(button.dataset['taps'] ?? 0) + 1);
            });
            element.insertAdjacentElement(position, button);
          }
          // Put both boundaries on whole pixels. Chromium rounds a tap's position, so a tap 1px from
          // a fractional boundary can land on either side of it, whatever the styles are.
          const above = element.firstElementChild as HTMLElement;
          const below = element.lastElementChild as HTMLElement;
          const { bottom } = above.getBoundingClientRect();
          element.style.marginBlockStart = `${Math.ceil(bottom) - bottom}px`;
          const { top } = below.getBoundingClientRect();
          below.style.marginBlockStart = `${Math.ceil(top) - top}px`;
        });
        const input = column.locator('.cinder-checkbox');
        const row = column.locator('.cinder-checkbox-row');
        const neighbors = column.getByRole('button', { name: 'Neighbor' });
        await row.scrollIntoViewIfNeeded();
        const hit = await boxOf(row);
        const x = (hit.left + hit.right) / 2;

        // Chromium can move a tap to a tappable neighbour a few pixels away, so check more than the
        // outermost pixel.
        for (const inset of [1, 5, 9]) {
          await page.touchscreen.tap(x, hit.top + inset);
          await expect(input, `${inset}px inside the top edge`).toBeChecked();
          await page.touchscreen.tap(x, hit.bottom - inset);
          await expect(input, `${inset}px inside the bottom edge`).not.toBeChecked();
        }
        await expect(column.locator('[data-taps]')).toHaveCount(0);

        // The edges that face the checkbox, where an overlapping row would take the tap.
        const above = await boxOf(neighbors.nth(0));
        const below = await boxOf(neighbors.nth(1));
        await page.touchscreen.tap(x, above.bottom - 1);
        await expect(neighbors.nth(0)).toHaveAttribute('data-taps', '1');
        await page.touchscreen.tap(x, below.top + 1);
        await expect(neighbors.nth(1)).toHaveAttribute('data-taps', '1');
        await expect(input).not.toBeChecked();
      } finally {
        await close();
      }
    });
  }

  test('a group keeps every hit area inside its own box', async ({ browser }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      const { first, second } = await groupRows(page);
      const items = await boxOf(
        page.locator('[data-testid="coarse-group"] .cinder-checkbox-group__items'),
      );
      const firstBox = await boxOf(first);
      const secondBox = await boxOf(second);
      expect(firstBox.top).toBeGreaterThanOrEqual(items.top - 0.5);
      expect(secondBox.bottom).toBeLessThanOrEqual(items.bottom + 0.5);
    } finally {
      await close();
    }
  });

  test('a group of checkboxes without labels keeps its hit areas apart', async ({ browser }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openAlignment(page);
      await page
        .locator('[data-testid="coarse-group"] .cinder-form-field__label')
        .evaluateAll((labels) => labels.forEach((label) => label.remove()));
      const { first, second } = await groupRows(page);
      await first.scrollIntoViewIfNeeded();
      const firstBox = await boxOf(first);
      const secondBox = await boxOf(second);
      expect(secondBox.top - firstBox.bottom).toBeGreaterThanOrEqual(8);

      await page.touchscreen.tap((firstBox.left + firstBox.right) / 2, firstBox.bottom - 1);
      await expect(page.locator('#coarse-first')).toBeChecked();
      await expect(page.locator('#coarse-second')).not.toBeChecked();
    } finally {
      await close();
    }
  });
});
