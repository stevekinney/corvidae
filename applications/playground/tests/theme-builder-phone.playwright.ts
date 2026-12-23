/**
 * The theme builder used by touch on a phone. Each test is a complaint from someone using it: the
 * editor sheet could not be dismissed by tapping outside it, a tap there chose a token hidden
 * behind the sheet, and creating a palette took two taps.
 */
import { expect, test, type Page } from '@playwright/test';

import { openBuilder, waitForPreviewApplied } from './support/theme-builder.ts';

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

test('a color opens on its picker, and one touch there is ready to apply', async ({ page }) => {
  await openBuilder(page, PHONE);
  await page.getByRole('button', { name: 'Edit the brand color' }).tap();
  const editor = page.getByRole('dialog', { name: 'Accent solid', exact: true });
  const picker = editor.getByTestId('color-picker-region');
  const apply = editor.getByRole('button', { name: 'Apply', exact: true });
  await expect(apply).toBeDisabled();
  const actionsTop = (await apply.boundingBox())!.y;
  const hue = picker.getByRole('slider', { name: 'Hue' });
  const hueBox = (await hue.boundingBox())!;
  expect(hueBox.y + hueBox.height).toBeLessThan(actionsTop);
  const before = await editor.getByRole('textbox', { name: 'Color value' }).inputValue();
  await hue.tap({ position: { x: hueBox.width / 3, y: hueBox.height / 2 } });
  await expect(editor.getByRole('textbox', { name: 'Color value' })).not.toHaveValue(before);
  await expect(apply).toBeEnabled();
});

// The page never said it was being tapped, so Safari ringed the whole body of the second sheet.
test('a sheet opened by a tap draws no focus ring round its body', async ({ page }) => {
  await openBuilder(page, PHONE);
  await createPalette(page).tap();
  await expect(page.locator('html')).toHaveAttribute('data-cinder-input-modality', 'pointer');
  const body = sheet(page).locator('.cinder-drawer__body');
  // Chromium rings script focus only when told to, which is what Safari does by itself.
  await body.evaluate((element: HTMLElement) => {
    element.blur();
    element.focus({ focusVisible: true });
  });
  expect(await body.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await expect(body).toHaveCSS('box-shadow', 'none');
});

// Leaving without Apply said "Changed 6 places" and moved the whole list up over the hint it hid.
test('a palette closed without Apply reports no change and moves nothing', async ({ page }) => {
  await openBuilder(page, PHONE);
  await waitForPreviewApplied(page);
  const before = await createPalette(page).boundingBox();
  await createPalette(page).tap();
  await expect(sheet(page).getByTestId('palette-swatches')).toBeVisible();
  await waitForPreviewApplied(page);
  await tapOutside(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await waitForPreviewApplied(page);
  await expect(page.getByTestId('change-report')).toHaveCount(0);
  await expect(page.getByTestId('start-brand-color')).toBeVisible();
  expect(await createPalette(page).boundingBox()).toEqual(before);
});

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
