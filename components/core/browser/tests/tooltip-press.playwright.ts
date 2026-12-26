/// <reference lib="dom" />
/**
 * COR-3635: pressing a control closes its Tooltip until the pointer or focus leaves and returns, by
 * mouse, touch and keyboard. A tooltip that announces the press (CopyButton) stays, and a trigger
 * with nothing to press, or one whose only job is to explain, still opens on a tap.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

const tooltip = (page: Page, text: string) =>
  page.locator('.cinder-tooltip[data-cinder-visible]:not([data-cinder-closing])', {
    hasText: text,
  });

/** Past the tooltip's 100ms show delay, so a tooltip that was going to open has opened. */
async function afterShowDelay(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
}

async function open(page: Page): Promise<void> {
  await page.goto(fixtureRoute('tooltip-press'), { waitUntil: 'load' });
  await expect(page.getByRole('heading', { name: 'Visit a garden' })).toBeVisible();
}

test.describe('with a mouse and a keyboard', () => {
  test('a mouse press closes the tooltip until the pointer leaves and returns', async ({
    page,
  }) => {
    await open(page);
    const save = page.getByRole('button', { name: 'Save this garden' });
    await save.hover();
    await expect(tooltip(page, 'Save this garden')).toBeVisible();
    await save.click();
    await expect(page.getByTestId('presses')).toHaveText('Saved 1 times');
    await expect(tooltip(page, 'Save this garden')).toHaveCount(0);

    // Moving within the button is not leaving it.
    const box = (await save.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + 4, { steps: 4 });
    await afterShowDelay(page);
    await expect(tooltip(page, 'Save this garden')).toHaveCount(0);

    // The button still holds focus here, which is how a mouse press leaves it.
    await page.mouse.move(0, 0);
    await save.hover();
    await expect(tooltip(page, 'Save this garden')).toBeVisible();
  });

  for (const key of ['Enter', 'Space']) {
    test(`${key} closes the tooltip until focus leaves and returns`, async ({ page }) => {
      await open(page);
      const save = page.getByRole('button', { name: 'Save this garden' });
      await save.focus();
      await expect(tooltip(page, 'Save this garden')).toBeVisible();
      await page.keyboard.press(key);
      await expect(tooltip(page, 'Save this garden')).toHaveCount(0);
      await afterShowDelay(page);
      await expect(tooltip(page, 'Save this garden')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(save).toBeFocused();
      await expect(tooltip(page, 'Save this garden')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(tooltip(page, 'Save this garden')).toHaveCount(0);
      await expect(save).toBeFocused();
    });
  }

  test('a toggle closes on press though its words change', async ({ page }) => {
    await open(page);
    const map = page.getByRole('button', { name: 'Map' });
    await map.hover();
    await expect(tooltip(page, 'Show the map')).toBeVisible();
    await map.click();
    await afterShowDelay(page);
    await expect(tooltip(page, 'the map')).toHaveCount(0);
  });

  test('a copy button still says Copied in its tooltip', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page);
    const copy = page.getByRole('button', { name: 'Copy address' });
    await copy.hover();
    await expect(tooltip(page, 'Copy address')).toBeVisible();
    await copy.click();
    await expect(tooltip(page, 'Copied')).toBeVisible();
  });
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('a tap on a control leaves no tooltip behind', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Save this garden' }).tap();
    await expect(page.getByTestId('presses')).toHaveText('Saved 1 times');
    await afterShowDelay(page);
    await expect(tooltip(page, 'Save this garden')).toHaveCount(0);
  });

  test('a tap still opens a tooltip on a trigger with nothing to do', async ({ page }) => {
    await open(page);
    await page.getByTestId('hours').tap();
    await expect(tooltip(page, 'Open from nine to five')).toBeVisible();
    await page.getByRole('button', { name: 'Why visits are locked' }).tap();
    await expect(tooltip(page, 'Members book visits.')).toBeVisible();
  });

  test('a tap reads the tooltip of a button that only shows it', async ({ page }) => {
    await open(page);
    await page.getByRole('button', { name: 'Visits', exact: true }).tap();
    await expect(page.getByRole('tooltip', { name: 'Counted since March' })).toBeVisible();
  });
});
