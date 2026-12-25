/**
 * The theme builder used by touch on a phone. Each test is a complaint from someone using it: the
 * editor sheet could not be dismissed by tapping outside it, a tap there chose a token hidden
 * behind the sheet, and creating a palette took two taps.
 */
import { expect, test, type Page } from '@playwright/test';

import { openBuilder, openWithOlderTheme, waitForPreviewApplied } from './support/theme-builder.ts';

const PHONE = { width: 390, height: 844 };
/** With the keyboard up, Safari's bar starts 54% down the screen, measured on an iPhone 18 Pro. */
const KEYBOARD_TOP = PHONE.height * 0.54;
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

// Safari's bar and the keyboard covered the box being typed in and everything it found.
test('the token search moves to the top of the screen and stays there', async ({ page }) => {
  await openBuilder(page, PHONE);
  await page.getByText('Foundations', { exact: true }).tap();
  const search = page.getByRole('searchbox', { name: 'Search tokens' });
  await search.tap();
  await search.fill('shadow.medium');
  await expect(page.locator('.tokens__list button')).toHaveCount(1);
  const match = page.locator('.tokens__list button');
  await expect
    .poll(async () => {
      const box = (await match.boundingBox())!;
      return box.y + box.height;
    })
    .toBeLessThan(KEYBOARD_TOP);
  expect((await search.boundingBox())!.y).toBeGreaterThan(0);
});

// A floating panel had no side of the field with room, so it ran off the top of the screen.
test('a shadow color opens its picker in the sheet, under its field', async ({ page }) => {
  await openBuilder(page, PHONE);
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  await page.getByTestId('color-swatch').first().tap();
  const panel = page.getByTestId('inline-color-picker');
  await sheetAtRest(page);
  await expect(panel.getByRole('slider', { name: 'Alpha' })).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByTestId('color-swatch').first()).toBeInViewport({ ratio: 0.99 });
  const box = (await panel.boundingBox())!;
  const field = (await page
    .locator('.cinder-input-group')
    .filter({ has: page.getByTestId('color-swatch') })
    .first()
    .boundingBox())!;
  expect(Math.abs(box.x - field.x)).toBeLessThan(1);
  expect(Math.abs(box.width - field.width)).toBeLessThan(1);
  expect(box.y).toBeGreaterThan(field.y + field.height);
  await page.getByTestId('color-swatch').first().tap();
  await expect(panel).toBeHidden();
});

// Opacity matters most in a shadow, and half a small screen cut its slider off above Apply.
test('on the smallest phone the whole picker opens above Apply, and the shadow follows a drag', async ({
  page,
}) => {
  await openBuilder(page, { width: 320, height: 640 });
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  await page.getByTestId('color-swatch').first().tap();
  const alpha = page.getByTestId('inline-color-picker').getByRole('slider', { name: 'Alpha' });
  const apply = page.getByRole('button', { name: 'Apply', exact: true });
  await sheetAtRest(page);
  const [slider, button] = [(await alpha.boundingBox())!, (await apply.boundingBox())!];
  expect(button.y - (slider.y + slider.height)).toBeGreaterThan(16);
  // The shadow is redrawn while the pointer is still down, and the handle stays under it.
  const text = page.locator('input[id$="color-text"]').first();
  const before = await text.inputValue();
  const track = (await alpha.boundingBox())!;
  await page.mouse.move(track.x + 12, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2, { steps: 5 });
  await expect(text).not.toHaveValue(before);
  await expect(alpha).toHaveAttribute('aria-valuenow', '50');
  await page.mouse.up();
  await expect(alpha).toHaveAttribute('aria-valuenow', '50');
});

// The most vivid colors sit in the corner, and reaching it closed the picker under the pointer.
test('the picker survives a drag into its most vivid corner', async ({ page }) => {
  await openBuilder(page, { width: 1280, height: 800 });
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  await page.getByTestId('color-swatch').first().tap();
  const picker = page.getByTestId('inline-color-picker');
  const text = page.locator('input[id$="color-text"]').first();
  const square = (await picker.locator('.cinder-color-picker__gradient').boundingBox())!;
  await page.mouse.move(square.x + square.width / 2, square.y + square.height / 2);
  await page.mouse.down();
  await page.mouse.move(square.x + square.width - 1, square.y + 1, { steps: 8 });
  await expect(text).toHaveValue(/oklch\(0\.628 0\.25\d 29/);
  await expect(picker.getByRole('slider', { name: 'Hue' })).toBeVisible();
  await page.mouse.up();
  await expect(picker.getByRole('slider', { name: 'Hue' })).toBeVisible();
});

test("Escape during a drag drops a shadow's color and the rest of the drag", async ({ page }) => {
  await openBuilder(page, { width: 1280, height: 800 });
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  const text = page.locator('input[id$="color-text"]').first();
  const saved = await text.inputValue();
  await page.getByTestId('color-swatch').first().tap();
  const gradient = page.getByTestId('inline-color-picker').getByRole('application');
  const square = (await gradient.boundingBox())!;
  await gradient.focus();
  await page.mouse.move(square.x + square.width / 2, square.y + square.height / 2);
  await page.mouse.down();
  await page.mouse.move(square.x + square.width / 3, square.y + square.height / 3, { steps: 4 });
  await expect(text).not.toHaveValue(saved);
  await page.keyboard.press('Escape');
  await expect(text).toHaveValue(saved);
  await expect(gradient).toBeFocused();
  await page.mouse.move(square.x + 20, square.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect(text).toHaveValue(saved);
});

test('a drag the browser takes for a scroll puts back the text as it was typed', async ({
  page,
}) => {
  await openBuilder(page, { width: 390, height: 844 });
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  const text = page.locator('input[id$="color-text"]').first();
  await text.fill('#3366FF');
  await page.getByTestId('color-swatch').first().tap();
  await sheetAtRest(page);
  const hue = page.getByTestId('inline-color-picker').getByRole('slider', { name: 'Hue' });
  const box = (await hue.boundingBox())!;
  const touch = { pointerId: 9, pointerType: 'touch', isPrimary: true, bubbles: true };
  const at = (x: number) => ({ ...touch, clientX: box.x + x, clientY: box.y + box.height / 2 });
  await hue.evaluate((slider) => {
    slider.setPointerCapture = () => {};
    slider.releasePointerCapture = () => {};
  });
  await hue.dispatchEvent('pointerdown', at(40));
  await hue.dispatchEvent('pointermove', at(90));
  await expect(text).not.toHaveValue('#3366FF');
  await hue.dispatchEvent('pointercancel', at(90));
  await expect(text).toHaveValue('#3366FF');
});

// The note told people to press Apply while Apply was off.
test('a value that is not a color is asked to be corrected, not applied', async ({ page }) => {
  await openBuilder(page, { width: 1280, height: 800 });
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  const text = page.locator('input[id$="color-text"]').first();
  await text.fill('not a color');
  await expect(page.getByTestId('stale-preview')).toContainText('Correct the value');
  await text.fill('#3366ff');
  await expect(page.getByTestId('stale-preview')).toContainText('Press Enter or Apply');
});

// The icon is hidden on a phone, but its empty wrapper kept its gap and pushed the word aside.
test('Export is centered in its button', async ({ page }) => {
  await openBuilder(page, PHONE);
  const offset = await page.getByTestId('open-export').evaluate((button) => {
    const range = document.createRange();
    range.selectNodeContents(button.querySelector('.cinder-button__label')!);
    const word = range.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return word.left - box.left - (box.right - word.right);
  });
  expect(Math.abs(offset)).toBeLessThan(1);
});

// A floating panel covered the shadow layer's name and its sample, which it was changing.
for (const viewport of [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
])
  test(`at ${viewport.width}x${viewport.height} the shadow picker opens in the form and covers none of it`, async ({
    page,
  }) => {
    await openBuilder(page, viewport);
    await page.getByText('Foundations', { exact: true }).tap();
    await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
    await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
    await page.getByTestId('color-swatch').first().tap();
    const panel = page.getByTestId('inline-color-picker');
    await expect(panel.getByRole('slider', { name: 'Alpha' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('color-swatch').first()).toBeInViewport({ ratio: 1 });
    const picker = (await panel.boundingBox())!;
    const next = (await page
      .getByTestId('editor-slot')
      .getByLabel('Blur', { exact: true })
      .first()
      .boundingBox())!;
    expect(picker.y + picker.height).toBeLessThan(next.y);
    expect(picker.width).toBeLessThanOrEqual(384);
  });

// An iPhone's decimal keypad has no minus key, so a shadow could not be moved up or left.
test('a shadow length that may be negative asks for a keyboard with a minus key', async ({
  page,
}) => {
  await openBuilder(page, PHONE);
  await page.getByText('Foundations', { exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Search tokens' }).fill('shadow.medium');
  await page.locator('.tokens__list button').filter({ hasText: 'medium' }).first().tap();
  const layer = page.getByTestId('editor-slot');
  await expect(layer.getByLabel('Spread', { exact: true }).first()).toHaveAttribute(
    'inputmode',
    'text',
  );
  await expect(layer.getByLabel('Blur', { exact: true }).first()).toHaveAttribute(
    'inputmode',
    'decimal',
  );
});

// The page never said it was being tapped, so Safari ringed the whole body of the second sheet.
// The opacity slider's touch area lay over the hue slider, so a finger on hue changed the opacity.
test('a finger anywhere on the hue slider changes the hue, never the opacity', async ({ page }) => {
  await openBuilder(page, PHONE);
  await page.getByRole('button', { name: 'Edit the brand color' }).tap();
  const picker = page
    .getByRole('dialog', { name: 'Accent solid' })
    .getByTestId('color-picker-region');
  const hue = picker.getByRole('slider', { name: 'Hue' });
  const alpha = picker.getByRole('slider', { name: 'Alpha' });
  await expect(alpha).toHaveAttribute('aria-valuenow', '100');
  const box = (await hue.boundingBox())!;
  for (const [share, y] of [
    [0.25, 1],
    [0.75, box.height - 1],
  ] as const) {
    const before = await hue.getAttribute('aria-valuenow');
    // From the slider itself, which waits for the sheet to stop moving.
    await hue.tap({ position: { x: box.width * share, y } });
    await expect(hue).not.toHaveAttribute('aria-valuenow', before!);
    await expect(alpha).toHaveAttribute('aria-valuenow', '100');
  }
});

/** Two boxes read one after the other while a sheet moves are not the same distance apart. */
async function sheetAtRest(page: Page): Promise<void> {
  const editor = page.getByRole('dialog');
  await expect(editor).toBeVisible();
  await editor.evaluate((dialog) =>
    Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
}

test('on its side the phone shows the picker as the sheet opens', async ({ page }) => {
  await openBuilder(page, { width: 750, height: 340 });
  await page.getByRole('button', { name: 'Edit the brand color' }).tap();
  const editor = page.getByRole('dialog', { name: 'Accent solid', exact: true });
  await sheetAtRest(page);
  const field = (await editor.getByRole('textbox', { name: 'Color value' }).boundingBox())!;
  const apply = (await editor.getByRole('button', { name: 'Apply', exact: true }).boundingBox())!;
  expect(apply.y - (field.y + field.height)).toBeGreaterThan(80);
});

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

test('applying a palette from down the list leaves the preview pinned in view', async ({
  page,
}) => {
  await openBuilder(page, PHONE);
  await createPalette(page).evaluate((button) => button.scrollIntoView({ block: 'center' }));
  await page.evaluate(() => window.scrollBy(0, 200));
  await createPalette(page).evaluate((button) => (button as HTMLButtonElement).click());
  const panel = sheet(page);
  await panel.getByRole('textbox', { name: 'Seed color' }).fill('#e0447c');
  await panel.getByRole('button', { name: 'Apply palette' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('toggle-preview-size')).toHaveAccessibleName('Full preview');
  await expect(page.getByTestId('theme-preview-frame')).toBeInViewport({ ratio: 0.9 });
});

test('one tap on Apply counts even while the palette is still being fitted', async ({ page }) => {
  await openBuilder(page, PHONE);
  await createPalette(page).tap();
  const panel = sheet(page);
  await panel.getByRole('textbox', { name: 'Seed color' }).fill('#e0447c');
  // Fitting starts as the color changes and takes a moment; this tap lands inside it.
  await panel.getByRole('button', { name: 'Apply palette' }).evaluate((button) => {
    const panel = button.closest('[data-testid="palette-panel"]');
    if (panel?.querySelector('[data-testid="palette-fit"][data-state="fitted"]')) {
      throw new Error('The palette was already fitted, so this would prove nothing.');
    }
    (button as HTMLButtonElement).click();
  });
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('workbench-announcer')).toContainText('Applied the Accent palette');
});

// The notice of an older theme once listed every change on the page, and with the preview's own
// rows of controls it pushed the token list below the screen (owner report, 2026-12-24).
test('an older theme that cannot update has a slim notice, and a sheet to review it in', async ({
  page,
}) => {
  await openWithOlderTheme(page, PHONE);
  const notice = page.getByTestId('base-blocked-notice');
  await expect(notice).toContainText('2 changes don’t fit today’s Cinder');
  await expect(createPalette(page)).toBeDisabled();
  await expect(page.locator('[data-token-row-button]').first()).toBeInViewport({ ratio: 1 });

  const reviewButton = notice.getByRole('button', { name: 'Review', exact: true });
  await reviewButton.tap();
  const review = page.getByRole('dialog', { name: '2 changes don’t fit today’s Cinder' });
  await expect(review.getByRole('listitem')).toHaveText([
    /Accent solid\s*Cinder can’t use this value now\s*3px/,
    /Radius retired\s*No longer in Cinder\s*6px/,
  ]);
  await tapOutside(page);
  await expect(review).toBeHidden();
  await expect(reviewButton).toBeFocused();

  await reviewButton.tap();
  // Nothing is left of the changes while the sheet slides away, but it goes on saying what it asked.
  const words = await review.evaluateHandle((dialog) => {
    const seen = new Set<string>();
    new MutationObserver(() => seen.add(dialog.textContent ?? '')).observe(dialog, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    return seen;
  });
  await review.getByRole('button', { name: 'Remove both' }).tap();
  await expect(review).toBeHidden();
  expect(await words.evaluate((seen) => [...seen].filter((text) => /\b0\b/.test(text)))).toEqual(
    [],
  );
  await expect(page.getByTestId('base-updated-notice')).toBeFocused();
  await expect(page.getByTestId('base-updated-notice')).toContainText(
    'Your other changes are kept',
  );
  await expect(notice).toHaveCount(0);
  await expect(createPalette(page)).toBeEnabled();
});

test('the preview controls take one row, and finding a token moves nothing', async ({ page }) => {
  await openBuilder(page, PHONE);
  const middle = async (locator: ReturnType<typeof page.getByTestId>) => {
    const box = (await locator.boundingBox())!;
    return Math.round(box.y + box.height / 2);
  };
  const picker = page.locator('#theme-builder-preview-show');
  const row = [
    picker,
    page.getByTestId('preview-settings'),
    page.getByTestId('toggle-preview-size'),
  ];
  expect(new Set(await Promise.all(row.map(middle))).size).toBe(1);

  const find = page.getByTestId('find-token');
  const before = await middle(find);
  await find.tap();
  await expect(page.getByTestId('pick-bar')).toBeVisible();
  expect(await middle(find)).toBe(before);
  // The bar lies over the list, and a token brought into view stops below it.
  const last = page.locator('[data-token-row-button]').nth(12);
  await page.locator('[data-token-row-button]').nth(40).scrollIntoViewIfNeeded();
  await last.evaluate((element) =>
    element.closest('.row')!.scrollIntoView({ block: 'start', behavior: 'instant' }),
  );
  const bar = (await page.getByTestId('pick-bar').boundingBox())!;
  const row12 = (await last.boundingBox())!;
  expect(row12.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(row12.y).toBeLessThan(bar.y + bar.height + 80);
  await page.evaluate(() => window.scrollTo(0, 0));
  await find.tap();

  // Far down the list the preview is still there, and can still be made larger.
  await page.locator('[data-token-row-button]').nth(30).scrollIntoViewIfNeeded();
  await expect(page.getByTestId('toggle-preview-size')).toBeInViewport({ ratio: 1 });
  const pinned = (await page.getByTestId('preview-pane').boundingBox())!;
  expect(pinned.height).toBeLessThanOrEqual(PHONE.height * 0.4);
  const place = await page.evaluate(() => window.scrollY);
  await page.getByTestId('toggle-preview-size').tap();
  await expect(page.getByTestId('preview-pane')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('toggle-preview-size').tap();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(place);
});

test('nothing under the finder’s bar can be reached unseen', async ({ page }) => {
  await openWithOlderTheme(page, PHONE);
  await page.getByTestId('find-token').tap();
  const bar = (await page.getByTestId('pick-bar').boundingBox())!;
  const covered = await page.locator('section.tokens :is(button, input, a)').evaluateAll(
    (controls, bottom) =>
      controls
        .filter((control) => control.getBoundingClientRect().top < bottom - 2)
        .filter((control) => control.closest('[inert]') === null)
        .filter((control) => control.checkVisibility())
        .map((control) => control.outerHTML),
    bar.y + bar.height,
  );
  expect(covered).toEqual([]);
});

test('one word on a small phone’s notice stays whole beside its message', async ({ page }) => {
  await openWithOlderTheme(page, { width: 320, height: 640 });
  const button = page.getByTestId('base-blocked-notice').getByRole('button', { name: 'Review' });
  const { lines, beside } = await button.evaluate((element) => {
    const text = [...element.querySelectorAll('*')].findLast(
      (child) => child.textContent?.trim() === 'Review',
    )!;
    const range = document.createRange();
    range.selectNodeContents(text);
    const message = element.closest('.cinder-callout')!.querySelector('strong')!;
    return {
      lines: new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size,
      beside: element.getBoundingClientRect().left >= message.getBoundingClientRect().right,
    };
  });
  expect(lines).toBe(1);
  expect(beside).toBe(true);
});
