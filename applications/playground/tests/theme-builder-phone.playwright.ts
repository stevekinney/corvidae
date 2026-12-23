/**
 * The theme builder used by touch on a phone. Each test is a complaint from someone using it: the
 * editor sheet could not be dismissed by tapping outside it, a tap there chose a token hidden
 * behind the sheet, and creating a palette took two taps.
 */
import { expect, test, type Page } from '@playwright/test';

import { openBuilder } from './support/theme-builder.ts';

const PHONE = { width: 390, height: 844 };
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Create palette', exact: true });
const createPalette = (page: Page) =>
  page.getByRole('button', { name: 'Create palette', exact: true });

/** Tap the page above the open sheet. */
async function tapOutside(page: Page): Promise<void> {
  await page.touchscreen.tap(PHONE.width / 2, 20);
}

test('a tap outside the editor sheet closes it and reaches nothing behind it', async ({ page }) => {
  await openBuilder(page, PHONE);
  await page.getByRole('button', { name: 'Edit the brand color' }).tap();
  const editor = page.getByRole('dialog', { name: 'Accent solid', exact: true });
  await expect(editor).toBeVisible();
  const backdrop = await editor.evaluate((element) => {
    const style = getComputedStyle(element, '::backdrop');
    return { blur: style.backdropFilter, color: style.backgroundColor };
  });
  expect(backdrop.blur).toMatch(/blur\((?!0)/);
  expect(backdrop.color).not.toBe('rgba(0, 0, 0, 0)');

  await tapOutside(page);
  await expect(editor).toBeHidden();
  // The theme menu is under that tap; it stays closed.
  await expect(page.getByRole('menu')).toHaveCount(0);
});

for (const [how, dismiss] of [
  ['a tap outside', tapOutside],
  ['its close button', (page: Page) => page.getByRole('button', { name: 'Close drawer' }).tap()],
  ['Cancel', (page: Page) => page.getByRole('button', { name: 'Cancel', exact: true }).tap()],
] as const) {
  test(`after ${how} closes the palette, one tap opens it again`, async ({ page }) => {
    await openBuilder(page, PHONE);
    await createPalette(page).tap();
    await expect(sheet(page)).toBeVisible();
    await dismiss(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await createPalette(page).tap();
    await expect(sheet(page)).toBeVisible();
  });
}

test('the palette opens with its color, its swatches, the picker and Apply all in view', async ({
  page,
}) => {
  await openBuilder(page, PHONE);
  await createPalette(page).tap();
  const panel = sheet(page);
  await expect(panel.getByRole('textbox', { name: 'Seed color' })).toBeInViewport({ ratio: 1 });
  await expect(panel.getByTestId('palette-picker')).toBeInViewport({ ratio: 1 });
  await expect(panel.getByTestId('palette-swatches')).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole('button', { name: 'Apply palette' })).toBeInViewport({ ratio: 1 });
});

test('one tap on Apply counts even while the palette is still being fitted', async ({ page }) => {
  await openBuilder(page, PHONE);
  await createPalette(page).tap();
  const panel = sheet(page);
  await panel.getByRole('textbox', { name: 'Seed color' }).fill('#e0447c');
  // Fitting starts as the color changes and takes a moment; this tap lands inside it.
  await panel.getByRole('button', { name: 'Apply palette' }).evaluate((button) => {
    if (button.closest('[data-testid="palette-panel"]')?.textContent?.includes('Fitted to')) {
      throw new Error('The palette was already fitted, so this would prove nothing.');
    }
    (button as HTMLButtonElement).click();
  });
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('workbench-announcer')).toContainText('Applied the Accent palette');
});
