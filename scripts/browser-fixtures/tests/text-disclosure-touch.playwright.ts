/**
 * COR-2023 B15: Text's clamped disclosure keeps its compact painted text line on a fine pointer,
 * but owns a 44px vertical target on touch. The optional adjacent Link keeps its own target, so a
 * tap in either control's target cannot invoke the other one.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Browser, type Page } from '@playwright/test';

const TOGGLE = '.cinder-text__toggle';
const ACTION = '[data-testid="clamped-text-action"]';

async function openText(page: Page): Promise<void> {
  await page.goto(`${fixtureRoute('text')}&case=text-disclosure`, { waitUntil: 'load' });
  await page.locator(TOGGLE).waitFor({ state: 'visible' });
}

async function readTargets(page: Page) {
  return page.getByTestId('clamped-text-disclosure').evaluate(
    (root, { action, toggle }) => {
      const control = (selector: string) => {
        const element = root.querySelector<HTMLElement>(selector);
        if (element === null) throw new Error(`Missing ${selector}.`);
        return element;
      };
      const read = (selector: string) => {
        const element = control(selector);
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const owns = (pointX: number, pointY: number) => {
          const hit = document.elementFromPoint(pointX, pointY);
          return hit !== null && element.contains(hit);
        };
        return {
          box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
          center: { x, y },
          upper: owns(x, y - 21),
          centerHit: owns(x, y),
          lower: owns(x, y + 21),
        };
      };
      return { toggle: read(toggle), action: read(action) };
    },
    { action: ACTION, toggle: TOGGLE },
  );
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

test.describe('Text clamped disclosure, fine pointer', () => {
  test('keeps the compact painted Show more control', async ({ page }) => {
    await resizeAndSettle(page, { width: 390, height: 844 });
    await openText(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    const read = await readTargets(page);
    expect(read.toggle.box.bottom - read.toggle.box.top).toBeLessThan(44);
    expect(read.toggle.upper).toBe(false);
    expect(read.toggle.centerHit).toBe(true);
    expect(read.toggle.lower).toBe(false);
  });
});

test.describe('Text clamped disclosure, coarse pointer', () => {
  test('owns 44px touch targets without interposing on its adjacent action', async ({
    browser,
  }) => {
    const { close, page } = await coarsePage(browser);
    try {
      await openText(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      const read = await readTargets(page);
      expect(read.toggle.box.right).toBeLessThanOrEqual(read.action.box.left);
      expect(read.toggle).toMatchObject({ upper: true, centerHit: true, lower: true });
      expect(read.action).toMatchObject({ upper: true, centerHit: true, lower: true });

      await page.touchscreen.tap(read.toggle.center.x, read.toggle.center.y - 21);
      await expect(page.getByRole('button', { name: 'Show less' })).toBeVisible();
      await page.getByTestId('clamped-text-action').focus();
      await expect(page.getByTestId('clamped-text-action')).toBeFocused();
    } finally {
      await close();
    }
  });
});
