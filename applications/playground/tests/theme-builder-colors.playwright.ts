import { expect, test, type Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  chooseCategory,
  openAdvanced,
  previewFrame,
  selectContext,
  trackConsoleProblems,
  waitForPreviewApplied,
} from './support/theme-builder.ts';

/**
 * The color editor and Create palette in a real browser: the visual picker and the numeric and
 * text controls editing one authored value, light and dark edited independently, a Display P3
 * source kept exactly as authored, an alias that stays linked until it is detached, and a
 * palette proposal applied and undone as one transaction.
 */

let problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems = trackConsoleProblems(page);
});
test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

const ID = 'theme-builder-color-accent-solid';
const field = (page: Page, suffix: string) => page.locator(`[id="${ID}-${suffix}"]`);
const authored = (page: Page) => page.getByTestId('color-authored-text');

async function openColors(page: Page, path = 'accent.solid'): Promise<void> {
  await resizeAndSettle(page, { width: 1440, height: 900 });
  await page.goto('/theme-builder?filter=color');
  await expect(page.getByTestId('theme-workbench')).toBeVisible();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await waitForPreviewApplied(page);
  await page.locator(`[data-token-path="${path}"]`).click();
  await expect(page.getByTestId('color-token-editor')).toBeVisible();
  // These tests read the color space, channels, authored form and comparison under Advanced.
  await openAdvanced(page);
}

/**
 * Create palette belongs to the Colors category, which the "Colors only" filter replaces; turn
 * the filter off and choose the category before opening the generator.
 */
async function showPaletteGenerator(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Colors only', exact: true }).click();
  await chooseCategory(page, 'Colors');
  await page.getByRole('button', { name: 'Create palette' }).click();
}

const apply = (page: Page) => page.getByRole('button', { name: 'Apply', exact: true });

/** A family's main color sets its whole palette by default; these tests edit one mode. */
async function oneMode(page: Page): Promise<void> {
  await page.getByLabel('Apply to').selectOption('color-mode');
}
// The rounded color was read back as the picker's value, so each small move turned the hue.
test('the hue holds still while the picker is dragged along its vivid edge', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  // In OKLCH, the space the tokens are written in: rounding there moves the hue most.
  await field(page, 'text').fill('oklch(0.887 0.182 166.5)');
  const picker = page.getByTestId('color-picker-region');
  const hue = picker.getByRole('slider', { name: 'Hue' });
  const chosen = (await hue.getAttribute('aria-valuenow'))!;
  const square = (await picker.locator('.cinder-color-picker__gradient').boundingBox())!;
  // Pressed inside the square, whose rounded corner takes no pointer, then held past its edge.
  await page.mouse.move(square.x + square.width - 12, square.y + 12);
  await page.mouse.down();
  for (let move = 0; move < 40; move += 1) {
    await page.mouse.move(square.x + square.width + 5, square.y + 12 + (move % 20) * 4);
  }
  // The text follows the drag, and is not left at what was typed before it.
  await expect(field(page, 'text')).not.toHaveValue('oklch(0.887 0.182 166.5)');
  await expect(hue).toHaveAttribute('aria-valuenow', chosen);
  await page.mouse.up();
  await expect(hue).toHaveAttribute('aria-valuenow', chosen);
});

/** Drags across the picker's square and leaves the pointer down. */
async function startDrag(page: Page): Promise<void> {
  const picker = page.getByTestId('color-picker-region');
  const square = (await picker.locator('.cinder-color-picker__gradient').boundingBox())!;
  await page.mouse.move(square.x + square.width / 2, square.y + square.height / 2);
  await page.mouse.down();
  await page.mouse.move(square.x + square.width / 3, square.y + square.height / 3, { steps: 4 });
}

// The box went on showing the discarded text beside a color that was saved.
test('a typing mistake after an applied drag is cleared with its text', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  await startDrag(page);
  await page.mouse.up();
  const saved = await field(page, 'text').inputValue();
  await apply(page).click();
  await expect(apply(page)).toBeDisabled();
  await field(page, 'text').fill('not a color');
  await expect(page.getByText(/^Not a color/)).toBeVisible();
  await page.getByRole('button', { name: 'Back to saved value', exact: true }).click();
  await expect(page.getByText(/^Not a color/)).toHaveCount(0);
  await expect(field(page, 'text')).toHaveValue(saved);
});

test('a drag hides a typing mistake, and canceling the drag brings both back', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  await field(page, 'text').fill('oklch(0.6 0.1 250)');
  const shown = () => frameVariable(page, '--cinder-accent-solid');
  await expect.poll(shown).toContain('60% 0.1 250');
  await field(page, 'text').fill('not a color');
  const mistake = page.getByText(/^Not a color/);
  await expect(mistake).toBeVisible();
  // Apply is off, so nothing tells a person to press it.
  await expect(page.getByTestId('live-preview')).not.toContainText('Apply');
  const hue = page.getByTestId('color-picker-region').getByRole('slider', { name: 'Hue' });
  const box = (await hue.boundingBox())!;
  const at = (x: number) => ({
    pointerId: 9,
    pointerType: 'touch',
    isPrimary: true,
    bubbles: true,
    clientX: box.x + x,
    clientY: box.y + box.height / 2,
  });
  await hue.evaluate((slider) => {
    slider.setPointerCapture = () => {};
    slider.releasePointerCapture = () => {};
  });
  await hue.dispatchEvent('pointerdown', at(40));
  await hue.dispatchEvent('pointermove', at(120));
  await expect(field(page, 'text')).toHaveValue(/^oklch/);
  await expect(mistake).toHaveCount(0);
  await expect.poll(shown).not.toContain('60% 0.1 250');
  await hue.dispatchEvent('pointercancel', at(120));
  await expect.poll(shown).toContain('60% 0.1 250');
  await expect(field(page, 'text')).toHaveValue('not a color');
  await expect(mistake).toBeVisible();
  await expect(apply(page)).toBeDisabled();
});

test('a canceled swipe keeps the hue of the color dragged before it', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  const picker = page.getByTestId('color-picker-region');
  const hue = picker.getByRole('slider', { name: 'Hue' });
  const box = (await hue.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.29, box.y + box.height / 2);
  const chosen = (await hue.getAttribute('aria-valuenow'))!;
  // The most vivid corner, where reading the written color back turns the hue furthest.
  const square = (await picker.locator('.cinder-color-picker__gradient').boundingBox())!;
  await page.mouse.move(square.x + square.width - 12, square.y + 12);
  await page.mouse.down();
  await page.mouse.move(square.x + square.width + 5, square.y - 5, { steps: 4 });
  await page.mouse.up();
  await expect(hue).toHaveAttribute('aria-valuenow', chosen);
  const opacity = picker.getByRole('slider', { name: /alpha|opacity/i });
  const track = (await opacity.boundingBox())!;
  const at = (part: number) => ({
    pointerId: 9,
    pointerType: 'touch',
    isPrimary: true,
    bubbles: true,
    clientX: track.x + track.width * part,
    clientY: track.y + track.height / 2,
  });
  await opacity.evaluate((slider) => {
    slider.setPointerCapture = () => {};
    slider.releasePointerCapture = () => {};
  });
  await opacity.dispatchEvent('pointerdown', at(0.8));
  await opacity.dispatchEvent('pointermove', at(0.4));
  await expect(opacity).not.toHaveAttribute('aria-valuenow', '100');
  await opacity.dispatchEvent('pointercancel', at(0.4));
  await expect(opacity).toHaveAttribute('aria-valuenow', '100');
  await expect(hue).toHaveAttribute('aria-valuenow', chosen);
});

test('Escape during a drag drops the color and the rest of the drag', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  const saved = await field(page, 'text').inputValue();
  const square = page.getByTestId('color-picker-region').getByRole('application');
  await square.focus();
  await startDrag(page);
  await expect(field(page, 'text')).not.toHaveValue(saved);
  await page.keyboard.press('Escape');
  await expect(field(page, 'text')).toHaveValue(saved);
  // The square had the keyboard, and the one that replaces it keeps it.
  await expect(square).toBeFocused();
  await page.mouse.move(700, 400, { steps: 4 });
  await page.mouse.up();
  await expect(field(page, 'text')).toHaveValue(saved);
  await expect(apply(page)).toBeDisabled();
  await startDrag(page);
  await page.mouse.up();
  await expect(apply(page)).toBeEnabled();
});

// The app bar's Undo.
const undo = (page: Page) =>
  page.locator('header.app-bar').getByRole('button', { name: 'Undo', exact: true });

const frameVariable = async (page: Page, name: string): Promise<string> => {
  const frame = await previewFrame(page);
  return frame.evaluate(
    (property) => document.documentElement.style.getPropertyValue(property),
    name,
  );
};

test('a token named in the editor selects it, and reads as an action rather than a link', async ({
  page,
}) => {
  await openColors(page);
  const tier = page.getByTestId('color-alpha-steps').getByRole('button').first();
  await expect(tier).toBeVisible();
  // Underlines mean links; these buttons select a token in place.
  const underlined = await page
    .getByTestId('color-token-editor')
    .locator('button')
    .evaluateAll((buttons) =>
      buttons
        .filter((button) => getComputedStyle(button).textDecorationLine.includes('underline'))
        .map((button) => button.textContent?.trim()),
    );
  expect(underlined).toEqual([]);
  // The editor is one column. The pinned Apply row overlaps what scrolls under it, which once
  // laid out as a grid read as two items in one row.
  const layout = await page.getByTestId('color-token-editor').evaluate((editor) => ({
    display: getComputedStyle(editor).display,
    wraps: getComputedStyle(editor).flexWrap,
  }));
  expect(layout.display === 'grid' || layout.wraps === 'wrap').toBe(false);
  const path = (await tier.textContent())!.trim();
  await tier.click();
  await expect(page.locator(`[data-token-path="${path}"]`)).toHaveAttribute('aria-current', 'true');
});

test('the picker, the text field and the channel fields edit one authored value', async ({
  page,
}) => {
  await openColors(page);
  await expect(authored(page)).toHaveText('oklch(0.52 0.24 272)');

  // Picker to fields: a keyboard step on the picker's hue slider moves every other control.
  const hue = page.getByTestId('color-picker-region').getByRole('slider', { name: 'Hue' });
  await hue.focus();
  await hue.press('Shift+ArrowRight');
  const afterPicker = await field(page, 'text').inputValue();
  expect(afterPicker).toMatch(/^oklch\(/);
  expect(afterPicker).not.toBe('oklch(0.52 0.24 272)');
  const hueText = afterPicker.replace(')', '').split(' ').at(-1)!;
  await expect(field(page, 'h-input')).toHaveValue(hueText);

  // Fields to text: a channel edit rewrites the text field in the same authored space.
  await field(page, 'l-input').fill('0.45');
  await expect(field(page, 'text')).toHaveValue(new RegExp(`^oklch\\(0\\.45 `));
  // Within sRGB: the palette moves a stronger color, and this test is about keeping the typed one.
  await field(page, 'text').fill('oklch(0.4 0.1 250)');
  await expect(field(page, 'l-input')).toHaveValue('0.4');
  await expect(field(page, 'c-input')).toHaveValue('0.1');
  await expect(field(page, 'h-input')).toHaveValue('250');

  await apply(page).click();
  await expect(undo(page)).toBeEnabled();
  await expect(authored(page)).toHaveText('oklch(0.4 0.1 250)');
  await waitForPreviewApplied(page);
  // The editor rounds the value it shows; the preview is given the exact CSS behind it.
  const value = page.getByTestId('draft-value');
  expect(await frameVariable(page, '--cinder-accent-solid')).toBe(
    await value.getAttribute('data-css-value'),
  );
});

test('the preview follows a typed color before Apply, and Escape puts it back', async ({
  page,
}) => {
  await openColors(page);
  const before = await frameVariable(page, '--cinder-accent-solid');
  const resting = (await page.getByTestId('theme-preview-frame').boundingBox())!;
  await field(page, 'l-input').fill('0.8');
  await expect(page.getByTestId('live-preview')).toBeVisible();
  // The note covers none of the preview it describes, and the scene does not jump when it
  // appears: the frame's top edge stays where it was.
  const note = (await page.getByTestId('live-preview').boundingBox())!;
  const frame = (await page.getByTestId('theme-preview-frame').boundingBox())!;
  expect(frame.y).toBe(resting.y);
  expect(note.y).toBeGreaterThanOrEqual(frame.y + frame.height);
  await expect.poll(() => frameVariable(page, '--cinder-accent-solid')).not.toBe(before);
  // Nothing is committed while it previews.
  await expect(undo(page)).toBeDisabled();

  await field(page, 'l-input').press('Escape');
  await expect(page.getByTestId('live-preview')).toHaveCount(0);
  await expect.poll(() => frameVariable(page, '--cinder-accent-solid')).toBe(before);

  await field(page, 'l-input').fill('0.8');
  await expect.poll(() => frameVariable(page, '--cinder-accent-solid')).not.toBe(before);
  await apply(page).click();
  await expect(page.getByTestId('live-preview')).toHaveCount(0);
  await expect(undo(page)).toBeEnabled();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a typed color adds no note to the editor sheet, and keeps the field and Apply in view', async ({
    page,
  }) => {
    await page.goto('/theme-builder?filter=color');
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await waitForPreviewApplied(page);
    await page.locator(`[data-token-path="accent.solid"]`).click();
    await expect(page.getByTestId('color-token-editor')).toBeVisible();
    await field(page, 'text').fill('oklch(0.62 0.2 30)');
    await expect(apply(page)).toBeEnabled();
    // A note above Apply appeared mid-drag and pushed the picker away: the sheet has none.
    await expect(page.locator('.cinder-drawer').getByTestId('live-preview')).toHaveCount(0);
    await expect(apply(page)).toBeInViewport();
    // The field being typed in is in full view, not half under the pinned Apply row.
    await expect
      .poll(async () => {
        const fieldBox = (await field(page, 'text').boundingBox())!;
        const applyBox = (await apply(page).boundingBox())!;
        return fieldBox.y + fieldBox.height <= applyBox.y;
      })
      .toBe(true);
    // The picker sits in the half-height sheet without pushing Apply out of view.
    await expect(page.getByTestId('color-picker-region')).toBeVisible();
    await expect(apply(page)).toBeInViewport();
  });

  test('Enter on a button in the editor presses that button instead of applying the color', async ({
    page,
  }) => {
    await page.goto('/theme-builder?filter=color');
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await page.locator(`[data-token-path="accent.solid"]`).click();
    // The sheet's one disclosure: Enter toggles it and never applies the color.
    const more = page.locator('summary').filter({ hasText: /^\s*Advanced\s*$/ });
    await expect(more).toBeVisible();
    await more.focus();
    await expect(more.locator('..')).toHaveJSProperty('open', false);
    await page.keyboard.press('Enter');
    await expect(more.locator('..')).toHaveJSProperty('open', true);
    await page.keyboard.press('Enter');
    await expect(more.locator('..')).toHaveJSProperty('open', false);
  });

  test('the editor sheet keeps its body and grabber focus outlines inside the panel', async ({
    page,
  }) => {
    await page.goto('/theme-builder?filter=color');
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await page.locator(`[data-token-path="accent.solid"]`).click();
    await expect(page.locator('.cinder-drawer__body')).toBeVisible();
    // A key press first, so programmatic focus matches :focus-visible as a keyboard user's would.
    await page.keyboard.press('Shift');
    const reaches = await page.evaluate(() => {
      const panel = document.querySelector('.cinder-drawer__panel')!.getBoundingClientRect();
      const found: Record<string, number> = {};
      for (const selector of [
        '.cinder-drawer__body',
        '.cinder-drawer__drag-handle[data-cinder-resizable]',
      ]) {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) continue;
        element.tabIndex = element.tabIndex < 0 ? 0 : element.tabIndex;
        element.focus({ preventScroll: true });
        const style = getComputedStyle(element);
        const reach =
          style.outlineStyle === 'none'
            ? 0
            : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset || '0');
        const box = element.getBoundingClientRect();
        found[selector] = Math.max(
          panel.left - (box.left - reach),
          box.right + reach - panel.right,
          box.bottom + reach - panel.bottom,
        );
      }
      return found;
    });
    expect(Object.keys(reaches)).toContain('.cinder-drawer__body');
    for (const [selector, past] of Object.entries(reaches)) {
      expect(past, selector).toBeLessThanOrEqual(0);
    }
  });

  test('tabbing through the editor sheet never leaves a control under the pinned Apply row', async ({
    page,
  }) => {
    await page.goto('/theme-builder?filter=color');
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await page.locator(`[data-token-path="accent.solid"]`).click();
    const editor = page.getByTestId('color-token-editor');
    await expect(editor).toBeVisible();
    // Every control the keyboard reaches in the editor, a select and buttons included, is
    // scrolled clear of the pinned row when focus moves down the sheet to it. The sheet starts
    // scrolled to the top each time, so focusing a control lower down has to scroll to it.
    const covered = await editor.evaluate((root) => {
      // In the sheet the Apply row is the sheet's own footer, under its scrolling body.
      const pinned = root.closest('.cinder-drawer')?.querySelector('.cinder-drawer__footer');
      const sheet = root.closest('.cinder-drawer__body');
      if (!pinned || !sheet) return ['no pinned row or sheet'];
      const controls = [
        ...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea'),
      ].filter((control) => !pinned.contains(control) && control.getClientRects().length > 0);
      const names: string[] = [];
      for (const control of controls) {
        sheet.scrollTop = 0;
        control.focus();
        if (document.activeElement !== control) continue;
        const box = control.getBoundingClientRect();
        const row = pinned.getBoundingClientRect();
        if (Math.min(box.bottom, row.bottom) - Math.max(box.top, row.top) > 0.5)
          names.push(`${control.tagName.toLowerCase()} ${control.id}`);
      }
      return names;
    });
    expect(covered).toEqual([]);
  });
});

test("a family's main color sets light and dark mode, and the colors drawn from it, in one step", async ({
  page,
}) => {
  await openColors(page);
  await expect(page.getByLabel('Apply to')).toHaveValue('palette');
  await field(page, 'text').fill('oklch(0.6 0.1 250)');
  await apply(page).click();
  // Dark mode moves too, and where readable text on the color needed it to move, it says so.
  await expect(page.getByTestId('compare-dark')).toContainText(/oklch\([\d.]+ 0\.1 250\)/);
  await expect(page.getByTestId('compare-light')).toContainText(/oklch\([\d.]+ 0\.1 250\)/);
  await expect(page.getByTestId('color-editor-notice')).toContainText(
    'text on it stays readable, your color became',
  );
  await waitForPreviewApplied(page);
  // One step: a single Undo takes the whole family back.
  await undo(page).click();
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.72 0.14 270)');
  await expect(undo(page)).toBeDisabled();

  await page.getByRole('button', { name: 'Adjust each color in the palette' }).click();
  await expect(
    page.getByRole('heading', { name: 'Create a palette from one color' }),
  ).toBeVisible();
});

test('light and dark are edited independently and compared side by side', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  await field(page, 'text').fill('oklch(0.6 0.1 250)');
  await apply(page).click();
  await expect(page.getByTestId('compare-light')).toContainText('oklch(0.6 0.1 250)');
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.72 0.14 270)');

  await selectContext(page, { colorMode: 'dark', motion: 'default' });
  await expect(authored(page)).toHaveText('oklch(0.72 0.14 270)');
  await field(page, 'text').fill('oklch(0.8 0.1 200)');
  await apply(page).click();
  await expect(authored(page)).toHaveText('oklch(0.8 0.1 200)');
  await expect(page.getByTestId('compare-light')).toContainText('oklch(0.6 0.1 250)');
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.8 0.1 200)');

  await selectContext(page, { colorMode: 'light', motion: 'default' });
  await expect(authored(page)).toHaveText('oklch(0.6 0.1 250)');

  // Resetting one mode's field leaves the other mode's edit in place.
  await undo(page).click();
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.72 0.14 270)');
  await expect(page.getByTestId('compare-light')).toContainText('oklch(0.6 0.1 250)');
});

test('a Display P3 source survives edits, a reload and the picker unconverted', async ({
  page,
}) => {
  await openColors(page);
  await field(page, 'text').fill('color(display-p3 0.2 0.3 0.9)');
  await expect(field(page, 'text')).toHaveValue('color(display-p3 0.2 0.3 0.9)');
  await apply(page).click();
  await expect(page.getByTestId('color-space')).toHaveText('Display P3');
  await expect(authored(page)).toHaveText('color(display-p3 0.2 0.3 0.9)');
  await expect(page.getByTestId('picker-preview-note')).toContainText(
    'leaves the source unchanged',
  );
  await expect(page.getByTestId('color-gamut')).toContainText('Display P3');
  await expect(apply(page)).toBeDisabled();

  // The picker is a disabled preview until the user explicitly chooses to edit through it.
  const hue = page.getByTestId('color-picker-region').getByRole('slider', { name: 'Hue' });
  await expect(hue).toHaveAttribute('aria-disabled', 'true');

  await expect(page.getByTestId('save-state')).toHaveText('Saved locally');
  await page.reload();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await page.locator('[data-token-path="accent.solid"]').click();
  // Advanced starts closed on a fresh page.
  await openAdvanced(page);
  await expect(page.getByTestId('color-space')).toHaveText('Display P3');
  await expect(authored(page)).toHaveText('color(display-p3 0.2 0.3 0.9)');
  await expect.poll(() => frameVariable(page, '--cinder-accent-solid')).toContain('display-p3');

  // Choosing the picker explicitly is the only way it rewrites the source, and it says so.
  await page.getByRole('button', { name: 'Edit with the picker (writes OKLCH)' }).click();
  await expect(page.getByTestId('color-editor-notice')).toContainText('written as OKLCH');
  await expect(authored(page)).toHaveText('color(display-p3 0.2 0.3 0.9)');
  await startDrag(page);
  await page.mouse.up();
  await expect(page.getByTestId('color-editor-notice')).toContainText('is now written as OKLCH');
});

test('an alias stays linked until it is detached, and undo restores the link', async ({ page }) => {
  await openColors(page, 'status.neutral.text');
  await expect(page.getByTestId('alias-note')).toContainText('text.default');
  await expect(page.locator('[id="theme-builder-color-status-neutral-text-text"]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Unlink', exact: true }).click();
  // Detaching proposes first: every change is listed, and nothing is committed until Apply.
  const impact = page.getByTestId('impact-list');
  await expect(impact).toBeVisible();
  await expect(undo(page)).toBeDisabled();
  await impact.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByTestId('alias-note')).toHaveCount(0);
  await expect(page.locator('[id="theme-builder-color-status-neutral-text-text"]')).toBeVisible();
  await expect(undo(page)).toBeEnabled();

  await undo(page).click();
  await expect(page.getByTestId('alias-note')).toBeVisible();
});

test('a palette proposal previews, applies as one transaction, and undoes', async ({ page }) => {
  await openColors(page);
  const shipped = (await authored(page).textContent())!;

  await showPaletteGenerator(page);
  await expect(page.getByTestId('palette-panel')).toBeVisible();
  await page.locator('[id="palette-seed"]').fill('#0ea5e9');
  await page.locator('summary').filter({ hasText: 'Review each color' }).click();
  // The note on the gamut says what happens to a color in words, with no internal identifier.
  await expect(page.getByTestId('palette-algorithm')).not.toContainText(/grid|\(/);
  await expect(page.getByTestId('palette-roles-light')).toBeVisible();
  await expect(page.getByTestId('palette-roles-dark')).toBeVisible();
  await expect(
    page.getByTestId('palette-roles-light').getByTestId('palette-proposed').first(),
  ).toHaveText(/^oklch\(/);
  // The sky blue is too light for white labels in light mode: the fit moves the anchor's
  // lightness, keeps its hue, and the role says so. Dark mode keeps the seed.
  await expect(page.getByTestId('palette-fit')).toContainText(
    'Some colors were adjusted so text stays readable.',
  );
  const lightAnchor = page.getByTestId('palette-roles-light').getByTestId('palette-role').first();
  await expect(lightAnchor.getByTestId('palette-proposed')).toHaveText(
    /^oklch\(0\.5\d* [\d.]+ 237\.322\)$/,
  );
  await expect(lightAnchor.getByTestId('palette-contrast-note')).toContainText(
    'oklch(0.68469 0.14787 237.322)',
  );

  // The preview shows the proposal before Apply, saying so in the bar under it; the draft is
  // untouched.
  await expect(page.getByTestId('proposal-preview-note')).toBeVisible();
  await waitForPreviewApplied(page);
  expect(await frameVariable(page, '--cinder-accent-solid')).toMatch(/^oklch\(5\d/);
  await expect(undo(page)).toBeDisabled();

  await page.getByRole('button', { name: 'Apply palette' }).click();
  await expect(page.getByTestId('palette-panel')).toHaveCount(0);
  await expect(authored(page)).toHaveText(/^oklch\(0\.5\d* [\d.]+ 237\.322\)$/);
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.68469 0.14787 237.322)');
  // Applying a fitted palette leaves no accessibility error behind.
  await expect(page.getByTestId('export-readiness')).toHaveAttribute(
    'data-readiness',
    /^(ready|needs-review)$/,
    { timeout: 30_000 },
  );

  // One undo reverts both modes' roles.
  await undo(page).click();
  await expect(authored(page)).toHaveText(shipped);
  await expect(undo(page)).toBeDisabled();
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.72 0.14 270)');
});

// UX audit B3: no toast for an edit; the app bar says what happened, beside its Undo.
test('applying a palette says so in the app bar, and its Undo takes it back', async ({ page }) => {
  await openColors(page);
  const shipped = (await authored(page).textContent())!;
  await showPaletteGenerator(page);
  await page.locator('[id="palette-seed"]').fill('#0ea5e9');
  await expect(page.getByTestId('palette-fit')).toHaveAttribute('data-state', 'fitted');
  await page.getByRole('button', { name: 'Apply palette' }).click();
  await expect(page.getByTestId('history-notice')).toHaveText(
    'Applied the Accent palette. Undo brings it back.',
  );
  await expect(page.locator('.cinder-toast-region')).toHaveCount(0);
  await undo(page).click();
  await expect(authored(page)).toHaveText(shipped);
  await expect(undo(page)).toBeDisabled();
});

test('a locked role and an existing override are never silently replaced', async ({ page }) => {
  await openColors(page);
  await oneMode(page);
  await field(page, 'text').fill('oklch(0.6 0.1 250)');
  await apply(page).click();
  await expect(authored(page)).toHaveText('oklch(0.6 0.1 250)');

  await showPaletteGenerator(page);
  await page.locator('[id="palette-seed"]').fill('#0ea5e9');
  await expect(page.getByText(/you set by hand (is|are) left alone/)).toBeVisible();
  await page.getByRole('button', { name: 'Apply palette' }).click();
  // The light accent.solid override was not included, so it keeps its value.
  await expect(authored(page)).toHaveText('oklch(0.6 0.1 250)');
  await expect(page.getByTestId('compare-dark')).toContainText('oklch(0.68469 0.14787 237.322)');
});

test('the Checks count and a changed row keep their words centred in the button', async ({
  page,
}) => {
  await openColors(page, 'accent.text');
  await page.locator('#theme-builder-color-accent-text-text').fill('oklch(0.92 0.05 150)');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('findings-count')).toBeVisible();
  // Hidden words left at their static place hung below the visible label, so every line of text
  // together sat low in its button: off centre by 2px in Checks and 3px in the row.
  const offsets = await page
    .locator('[data-testid="open-checks"], [data-token-path="accent.text"]')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect();
        let top = Infinity;
        let bottom = -Infinity;
        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const line of range.getClientRects()) {
            if (line.width === 0) continue;
            top = Math.min(top, line.top);
            bottom = Math.max(bottom, line.bottom);
          }
        }
        return Math.abs((top + bottom) / 2 - (box.top + box.height / 2));
      }),
    );
  for (const offset of offsets) expect(offset).toBeLessThanOrEqual(1);
});
