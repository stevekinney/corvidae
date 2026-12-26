import { readFile } from 'node:fs/promises';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  chooseCategory,
  chooseThemeMenuItem,
  openAdvanced,
  openBuilder,
  openChecks,
  previewFrame,
  selectToken,
  showInPreview,
  trackConsoleProblems,
  waitForPreviewApplied,
} from './support/theme-builder.ts';
import { offScaleText, typePairs } from './support/type-scale.ts';

/*
 * Regressions for the theme builder UX audit of 2026-12-17: each test names the finding it
 * guards, and fails with that finding's fix removed.
 */

const DESKTOP = { width: 1512, height: 806 };

let problems: string[] = [];
test.beforeEach(({ page }) => {
  problems = trackConsoleProblems(page);
});
test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

async function applyAccent(page: Page, value: string): Promise<void> {
  await selectToken(page, 'Colors', 'accent.solid');
  await openAdvanced(page);
  // One mode, so the value lands exactly as typed; the whole palette is tested elsewhere.
  await page.getByLabel('Apply to').selectOption('color-mode');
  await page.locator('[id="theme-builder-color-accent-solid-text"]').fill(value);
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('color-authored-text')).toHaveText(value);
  await waitForPreviewApplied(page);
}

test('A10: resetting the whole theme asks first, and Cancel keeps every change', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await applyAccent(page, 'oklch(0.45 0.2 20)');

  await chooseThemeMenuItem(page, /^Reset theme/);
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(dialog).toContainText('Undo brings them back');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('color-authored-text')).toHaveText('oklch(0.45 0.2 20)');

  await chooseThemeMenuItem(page, /^Reset theme/);
  await dialog.getByRole('button', { name: 'Reset theme', exact: true }).click();
  await expect(page.getByTestId('color-authored-text')).not.toHaveText('oklch(0.45 0.2 20)');
});

test('A6: outlines mark only what can be seen, and they and their note go after a moment', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  const frame = await previewFrame(page);
  // Record each outline as it is drawn, with the boxes of every changed-looking element the
  // eye cannot see: hidden by visibility, as an overflow menu's measuring copies are.
  await frame.evaluate(() => {
    const record = window as unknown as { outlinedHidden: string[]; outlines: number };
    record.outlinedHidden = [];
    record.outlines = 0;
    new MutationObserver(() => {
      const layer = document.querySelector('[data-theme-preview-marks]');
      if (layer === null) return;
      const hidden = [...document.querySelectorAll('main.stage *')].filter(
        (element) =>
          element.getClientRects().length > 0 &&
          !element.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
      );
      for (const mark of layer.children) {
        record.outlines += 1;
        const box = mark.getBoundingClientRect();
        const over = hidden.find((element) => {
          const rect = element.getBoundingClientRect();
          // All four edges: a closed tab panel's content, in the page but not shown, can share a
          // corner with the visible tab an outline is rightly drawn around.
          return (
            Math.abs(rect.left - box.left - 2) < 1 &&
            Math.abs(rect.top - box.top - 2) < 1 &&
            Math.abs(rect.width - box.width + 4) < 1 &&
            Math.abs(rect.height - box.height + 4) < 1
          );
        });
        if (over !== undefined) record.outlinedHidden.push(over.tagName + '.' + over.className);
      }
    }).observe(document.body, { childList: true });
  });
  // A radius change reaches the navigation's hidden measuring copies, as in the audit.
  await selectToken(page, 'Foundations', 'radius.medium');
  const radius = page.getByTestId('presets-radius');
  await radius.getByLabel('Radius custom multiplier').fill('3');
  await radius.getByRole('button', { name: 'Apply multiplier' }).click();
  await waitForPreviewApplied(page);
  const report = page.getByTestId('change-report');
  await expect(report).toContainText(/Changed \d+ places? in the preview/);
  const recorded = await frame.evaluate(() => {
    const record = window as unknown as { outlinedHidden: string[]; outlines: number };
    return { outlinedHidden: record.outlinedHidden, outlines: record.outlines };
  });
  expect(recorded.outlines).toBeGreaterThan(0);
  expect(recorded.outlinedHidden).toEqual([]);
  // The outlines fade, and the sentence that names them goes with them.
  await expect(report).toHaveCount(0, { timeout: 15_000 });
  await expect(frame.locator('[data-theme-preview-marks]')).toHaveCount(0);
});

test('A7: Undo and Redo stay where they are while the app bar says what happened', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await applyAccent(page, 'oklch(0.45 0.2 20)');
  const undo = page.locator('header.app-bar').getByRole('button', { name: 'Undo', exact: true });
  const before = await undo.boundingBox();
  await undo.click();
  await expect(page.getByTestId('history-notice')).toContainText('Undid');
  expect(await undo.boundingBox()).toEqual(before);
  // A theme that cannot be exported says so beside Checks; that moves nothing either.
  await applyAccent(page, 'oklch(0.85 0.1 237)');
  await expect(page.getByTestId('export-blocked')).toBeVisible({ timeout: 30_000 });
  expect(await undo.boundingBox()).toEqual(before);
});

test('A7 at 900px: a long message keeps the bar one row and Undo where it was', async ({
  page,
}) => {
  await openBuilder(page, { width: 900, height: 806 });
  const bar = page.locator('header.app-bar');
  const undo = bar.getByRole('button', { name: 'Undo', exact: true });
  const before = { undo: await undo.boundingBox(), bar: (await bar.boundingBox())!.height };
  await chooseCategory(page, 'Colors');
  await page.getByRole('button', { name: 'Create palette' }).click();
  await page.locator('[id="palette-seed"]').fill('#0ea5e9');
  await expect(page.getByTestId('palette-fit')).toHaveAttribute('data-state', 'fitted', {
    timeout: 60_000,
  });
  await page.getByRole('button', { name: 'Apply palette' }).click();
  await expect(page.getByTestId('history-notice')).toHaveText(
    'Applied the Accent palette. Undo brings it back.',
  );
  expect(await undo.boundingBox()).toEqual(before.undo);
  expect((await bar.boundingBox())!.height).toBe(before.bar);
});

test('B1: Cinder’s own values and swatches are in the page before any script runs', async ({
  browser,
}) => {
  const baseURL = test.info().project.use.baseURL;
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: DESKTOP,
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  const page = await context.newPage();
  await page.goto('/theme-builder?filter=color');
  const values = page.getByTestId('row-value');
  await expect(values.first()).toBeAttached();
  expect(await values.allTextContents()).not.toContain('…');
  const solid = page.locator('[data-token-path="accent.solid"] .row__swatch');
  await expect(solid).not.toHaveAttribute('data-empty', 'true');
  await context.close();
});

test('B1: a token you changed ends on your value once your theme loads', async ({ page }) => {
  await openBuilder(page, DESKTOP);
  await applyAccent(page, 'oklch(0.45 0.2 20)');
  await expect(page.getByTestId('save-state')).toHaveText('Saved locally');
  await page.reload();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await expect(
    page.locator('[data-token-path="accent.solid"]').getByTestId('row-value'),
  ).toHaveText('oklch(0.45 0.2 20)');
  const row = page.locator('[data-token-path="accent.solid"]');
  await expect(row).toHaveAttribute('aria-label', /, changed$/);
  await expect
    .poll(() =>
      row.locator('.row__name').evaluate((name) => getComputedStyle(name, '::after').content),
    )
    .toBe('""');
});

test('B2: a derived color shows the color it resolves to, and follows its source', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await expect(page.locator('.row__swatch[data-empty="true"]')).toHaveCount(0);
  const hover = page.locator('[data-token-path="accent.solid.hover"] .row__swatch');
  const swatch = () =>
    hover.evaluate((node) => getComputedStyle(node).getPropertyValue('--swatch'));
  const before = await swatch();
  expect(before).not.toBe('');
  await chooseCategory(page, 'Foundations');
  await chooseCategory(page, 'Colors');
  await expect.poll(swatch).toBe(before);
  await applyAccent(page, 'oklch(0.45 0.2 20)');
  await expect.poll(swatch).not.toBe(before);
});

test('C3: the token list names what a value reads by its path, never by a CSS name', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  for (const category of ['Foundations', 'Colors', 'Components'] as const) {
    await chooseCategory(page, category);
    const values = page.getByTestId('row-value');
    await expect(values.first()).toBeVisible();
    const texts = await values.allTextContents();
    const raw = texts.filter((text) => text.includes('var('));
    expect(raw, category).toEqual([]);
  }
});

/** Whether the color value field is whole on screen and clear of the editor's pinned Apply row. */
async function valueFieldClear(page: Page, path = 'accent.solid'): Promise<boolean> {
  const value = page.locator(`[id="theme-builder-color-${path.replaceAll('.', '-')}-text"]`);
  const field = (await value.boundingBox())!;
  // On a phone the Apply row is the sheet's footer, outside the editor.
  const actions = (await page
    .locator('[data-testid="color-token-editor"] .actions, .cinder-drawer__footer .actions')
    .filter({ visible: true })
    .boundingBox())!;
  const height = page.viewportSize()!.height;
  return field.y >= 0 && field.y + field.height <= Math.min(actions.y, height);
}

/** A field with something at its end, whole: the input inside is clipped by a pixel all round. */
const wholeField = (page: Page, input: Locator): Locator =>
  page.locator('.cinder-input-group').filter({ has: input });

test('enlarged text leaves the focused value clear of the pinned actions in a short window', async ({
  page,
}) => {
  await openBuilder(page, { width: 800, height: 450 });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const value = page.locator('#theme-builder-color-accent-solid-text');
  await value.focus();
  await expect(value).toBeFocused();
  await expect.poll(() => valueFieldClear(page)).toBe(true);
  await expect(wholeField(page, value)).toBeInViewport({ ratio: 1 });
  // The picker is under the value it edits, and "Apply to" after it.
  await value.press('Tab');
  await expect(page.getByLabel(/^Color saturation/)).toBeFocused();
  await page.getByLabel('Apply to', { exact: true }).focus();
  await expect(page.getByLabel('Apply to', { exact: true })).toBeInViewport({ ratio: 1 });
  await value.focus();
  await value.press('Tab');
  await resizeAndSettle(page, { width: 768, height: 450 });
  await page.keyboard.press('Shift+Tab');
  await expect(value).toBeFocused();
  await expect.poll(() => valueFieldClear(page)).toBe(true);
  await expect(wholeField(page, value)).toBeInViewport({ ratio: 1 });
});

test('a tablet shows the hue slider whole above the pinned Apply row', async ({ page }) => {
  await resizeAndSettle(page, { width: 1024, height: 1000 });
  await page.goto('/theme-builder?filter=color');
  await expect(page.getByTestId('draft-ready')).toBeAttached();
  const hue = page.getByTestId('editor-slot').getByRole('slider', { name: 'Hue' });
  await expect(hue).toBeInViewport({ ratio: 1 });
  const hueBox = (await hue.boundingBox())!;
  // What scrolls under the pinned row fades out just above it, so clear the fade as well.
  const covered = await page
    .locator('[data-testid="color-token-editor"] .actions--pinned')
    .evaluate(
      (row) =>
        row.getBoundingClientRect().top -
        Number.parseFloat(getComputedStyle(row, '::before').height),
    );
  expect(hueBox.y + hueBox.height).toBeLessThanOrEqual(covered);
});

for (const width of [768, 800]) {
  test(`a short ${width}px window shows the selected color, its controls and a live preview together`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height: 450 });
    await page.goto('/theme-builder?filter=color');
    await expect(page.getByTestId('draft-ready')).toBeAttached();
    await waitForPreviewApplied(page);

    const value = page.locator('#theme-builder-color-accent-solid-text');
    const apply = page.getByRole('button', { name: 'Apply', exact: true });
    const scope = page.getByLabel('Apply to', { exact: true });
    const scene = await previewFrame(page);
    const project = scene.getByRole('heading', { name: 'Workspace overview' });
    await expect(project).toBeInViewport({ ratio: 1 });
    const selected = page.locator('[data-token-path="accent.solid"]');
    await expect(selected).toBeInViewport({ ratio: 1 });
    await expect(selected).toHaveCSS('border-radius', '0px');
    await expect(selected.locator('.row__swatch')).toHaveCSS('border-radius', '0px');
    // The owner ruled out accent stripes: a selected row is a tint and a weight.
    await expect(selected).toHaveCSS('border-inline-start-width', '0px');
    const list = page.locator('[data-scroll-region="catalogue"]');
    const rowBox = (await selected.boundingBox())!;
    const listBox = (await list.boundingBox())!;
    expect(rowBox.x).toBe(listBox.x);
    expect(Math.round(rowBox.width)).toBe(await list.evaluate((node) => node.clientWidth));
    await expect(wholeField(page, value)).toBeInViewport({ ratio: 1 });
    // The hue slider is in view above the pinned Apply row, not behind it.
    const hue = page.getByTestId('editor-slot').getByRole('slider', { name: 'Hue' });
    await expect(hue).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
    const hueBox = (await hue.boundingBox())!;
    expect(hueBox.y + hueBox.height).toBeLessThan((await apply.boundingBox())!.y);
    expect(await valueFieldClear(page)).toBe(true);
    const save = (await page.getByTestId('save-state').boundingBox())!;
    const menu = (await page.getByTestId('theme-name').boundingBox())!;
    expect(save.y).toBeLessThan(menu.y + menu.height);
    // One line: "Saved locally" once broke inside both words here.
    expect(save.height).toBeLessThan(24);

    await scope.selectOption('color-mode');
    const color = 'oklch(0.45 0.2 20)';
    await value.fill(color);
    await expect(apply).toBeEnabled();
    await apply.click();
    await waitForPreviewApplied(page);
    await expect(
      page.locator('[data-token-path="accent.solid"]').getByTestId('row-value'),
    ).toHaveText('oklch(0.45 0.2 20)');
  });
}

for (const size of [
  { width: 1280, height: 800 },
  { width: 1512, height: 806 },
]) {
  test(`B4: at ${size.width} by ${size.height} a color opens on its value and picker; space and channels wait under Advanced`, async ({
    page,
  }) => {
    await openBuilder(page, size);
    await selectToken(page, 'Colors', 'accent.solid');
    const editor = page.getByTestId('color-token-editor');
    const picker = editor.getByTestId('color-picker-region');
    const value = page.locator('[id="theme-builder-color-accent-solid-text"]');
    await expect(picker).toBeVisible();
    // The value leads and is in view, uncovered by the pinned Apply row; the picker follows.
    expect(await valueFieldClear(page)).toBe(true);
    expect((await value.boundingBox())!.y).toBeLessThan((await picker.boundingBox())!.y);
    await expect(page.getByLabel('Color space')).toHaveCount(0);
    await expect(editor.getByTestId('color-authored-text')).toHaveCount(0);
    // One disclosure for the rest, not a header "Details" as well.
    await expect(page.getByRole('button', { name: 'Details', exact: true })).toHaveCount(0);
    await expect(page.locator('summary').filter({ hasText: /^\s*Details\s*$/ })).toHaveCount(0);
    const advanced = page.locator('summary').filter({ hasText: /^\s*Advanced\s*$/ });
    await expect(advanced.locator('..')).toHaveJSProperty('open', false);
    await advanced.click();
    await expect(page.getByLabel('Color space')).toBeVisible();
    // Opened once, it stays open for the next color, so a reader of channels is not asked again.
    await selectToken(page, 'Colors', 'accent.text');
    await expect(
      page
        .locator('summary')
        .filter({ hasText: /^\s*Advanced\s*$/ })
        .locator('..'),
    ).toHaveJSProperty('open', true);
  });
}

for (const size of [
  { width: 375, height: 740 },
  { width: 320, height: 640 },
]) {
  test(`B4: at ${size.width} by ${size.height} the phone sheet opens with the value field in view and the picker under it`, async ({
    page,
  }) => {
    await resizeAndSettle(page, size);
    await page.goto('/theme-builder?filter=color');
    await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
    await waitForPreviewApplied(page);
    await page.locator('[data-token-path="accent.solid"]').click();
    await expect(page.getByTestId('color-token-editor')).toBeVisible();
    await expect.poll(() => valueFieldClear(page)).toBe(true);
    // The picker is there without opening anything: folded into Advanced, it went unnoticed.
    await expect(page.getByRole('button', { name: 'More ways to set the color' })).toHaveCount(0);
    await expect(
      page
        .locator('summary')
        .filter({ hasText: /^\s*Advanced\s*$/ })
        .locator('..'),
    ).toHaveJSProperty('open', false);
    await expect(page.getByTestId('color-picker-region')).toBeVisible();
    // Apply stays pinned in view while the picker is, so a picked color can be applied.
    await page.getByTestId('color-picker-region').scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport();
  });
}

test('C1 and C8: the builder speaks plainly and draws no box inside the editor', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await selectToken(page, 'Colors', 'accent.solid');
  // Open everything the editor folds away, so the check covers every surface it shows.
  await openAdvanced(page);
  const disclosures = ['Colors that follow this one', 'Where this value comes from'];
  for (const name of disclosures) {
    const toggle = page.locator('summary').filter({ hasText: name });
    const open = await toggle.locator('..').evaluate((details) => details.hasAttribute('open'));
    if (!open) await toggle.click();
  }
  await expect(page.getByTestId('source-revision')).toBeVisible();
  // A long token path may wrap. The action for each path still belongs in one column.
  const followEdges = await page
    .getByRole('button', { name: /^Follow dependent / })
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().right));
  expect(followEdges.length).toBeGreaterThan(1);
  expect(Math.max(...followEdges) - Math.min(...followEdges)).toBeLessThanOrEqual(1);
  const text = await page.getByTestId('theme-workbench').innerText();
  for (const jargon of [
    'Authored color space',
    'Effective background',
    'Tiers drawn',
    'Dependent roles',
    'Source and dependencies',
    'Rebind alias',
    'Cinder limit',
    'finite',
    'Linked',
    'Computed',
  ]) {
    expect(text, jargon).not.toContain(jargon);
  }
  // A box is a container bordered on all four sides; the owner wants flat rows instead.
  const boxes = await page.getByTestId('editor-slot').evaluate((slot) =>
    [...slot.querySelectorAll<HTMLElement>('div, section, li, ul, details, dl')]
      .filter((element) => {
        const style = getComputedStyle(element);
        return (
          // A text field with something at its end draws its own edge on a wrapper.
          !element.matches('.cinder-input-group') &&
          element.getBoundingClientRect().width > 60 &&
          (['Top', 'Right', 'Bottom', 'Left'] as const).every(
            (side) =>
              parseFloat(style[`border${side}Width`]) >= 1 &&
              style[`border${side}Style`] !== 'none',
          )
        );
      })
      .map((element) => element.className),
  );
  expect(boxes).toEqual([]);

  // Moving the editor into the phone sheet and back must preserve the open inspector.
  await resizeAndSettle(page, { width: 375, height: 667 });
  await expect(page.locator('summary').filter({ hasText: /^\s*Advanced\s*$/ })).toBeHidden();
  await resizeAndSettle(page, DESKTOP);
  for (const name of ['Advanced', ...disclosures]) {
    await expect(page.locator('summary').filter({ hasText: name }).locator('..')).toHaveJSProperty(
      'open',
      true,
    );
  }
});

// UX audit B6: Create palette starts somewhere, Apply is in reach, and previewing the proposal
// does not push the preview down.
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1512, height: 806 },
]) {
  test(`B6: Create palette opens on the selected color with Apply in view at ${viewport.width}`, async ({
    page,
  }) => {
    await openBuilder(page, viewport);
    await selectToken(page, 'Colors', 'status.success.text');
    const frame = page.getByTestId('theme-preview-frame');
    const frameTop = (await frame.boundingBox())!.y;
    await page.getByRole('button', { name: 'Create palette' }).click();
    const panel = page.getByTestId('palette-panel');
    await expect(panel.locator('[id="palette-family"]')).toHaveValue('success');
    await expect(panel.locator('[id="palette-seed"]')).toHaveValue(/^(#|oklch\()/);
    await expect(panel.getByTestId('palette-picker')).toBeVisible();
    await expect(page.getByTestId('palette-fit')).toHaveAttribute('data-state', 'fitted', {
      timeout: 60_000,
    });
    const apply = panel.getByRole('button', { name: 'Apply palette' });
    await expect(apply).toBeEnabled();
    await expect(apply).toBeInViewport({ ratio: 1 });
    await expect(panel.getByTestId('palette-roles-light')).toHaveCount(0);
    await expect(
      panel.getByRole('button', { name: /^Preview (Application|Components)$/ }),
    ).toHaveCount(0);
    await expect(page.getByTestId('proposal-preview-note')).toBeVisible();
    expect((await frame.boundingBox())!.y).toBe(frameTop);
  });
}

// UX audit B7 and B8: a corner preset applies at once with Undo beside it, its names are about
// corners, Standard shows as active on an untouched theme, and buttons can follow the corners.
test('B7 and B8: a corner preset applies at once, and buttons can follow it', async ({ page }) => {
  await openBuilder(page, DESKTOP);
  await selectToken(page, 'Foundations', 'radius.medium');
  const radius = page.getByTestId('presets-radius');
  await expect(page.getByTestId('presets-radius-active')).toHaveText('Active: Standard.');
  await radius.getByRole('button', { name: 'Rounder (1.25)' }).click();
  await expect(page.getByTestId('proposal-radius')).toHaveCount(0);
  await expect(page.getByTestId('history-notice')).toHaveText(
    'Applied Rounder corners. Undo brings it back.',
  );
  await expect(page.getByTestId('presets-radius-active')).toHaveText('Active: Rounder.');
  await waitForPreviewApplied(page);
  const frame = await previewFrame(page);
  const buttonCorner = () =>
    frame
      .locator('button.cinder-button')
      .first()
      .evaluate((node) => getComputedStyle(node).borderTopLeftRadius);
  // Cinder's buttons are pills, so the preset alone leaves them as they were.
  expect(Number.parseFloat(await buttonCorner())).toBeGreaterThan(100);
  await radius.getByLabel('Buttons follow these corners').check();
  await expect(page.getByTestId('history-notice')).toHaveText(
    'Buttons now follow the corners. Undo brings it back.',
  );
  await waitForPreviewApplied(page);
  // One of Rounder's steps: small 0.375rem, medium 0.5rem or large 0.75rem, each × 1.25.
  await expect.poll(buttonCorner).toMatch(/^(7\.5|10|15)px$/);
});

// UX audit B11, B14 and C4: a search covers every category, the arrow keys select, and each
// category opens on a token whose change shows, at the top of its list.
test('B11, B14 and C4: search every category, select with the arrows, open on what shows', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await chooseCategory(page, 'Foundations');
  await expect(page.getByTestId('selected-token-path')).toHaveText('radius.medium');
  const list = page.locator('[data-scroll-region="catalogue"]');
  await expect(list.locator('.family > h3').first()).toHaveText('Radius');

  // The arrow keys move the selection with the focus.
  const row = list.locator('[data-token-path="radius.medium"]');
  await row.focus();
  await page.keyboard.press('ArrowDown');
  const focused = await page.evaluate(
    () => (document.activeElement as HTMLElement).dataset['tokenPath'],
  );
  expect(focused).not.toBe('radius.medium');
  await expect(page.getByTestId('selected-token-path')).toHaveText(focused!);
  // The row can sit flush against the scrollport. Both ring layers must stay inside it.
  const selected = list.locator('[data-token-row-button]:focus-visible');
  await expect(selected).toHaveCSS('box-shadow', /inset/);
  expect(
    await selected.evaluate((element) => {
      const style = getComputedStyle(element);
      return parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    }),
  ).toBeLessThanOrEqual(0);

  // A search lists matches from the other categories under this one's.
  await page.locator('#theme-builder-token-filter').fill('button');
  await expect(list).toContainText('Nothing in Foundations matches');
  const fromComponents = list.locator('.family > h3', { hasText: /^Components: / }).first();
  await expect(fromComponents).toBeVisible();
  await list.locator('[data-token-path^="button."]').first().click();
  await expect(
    page
      .locator('#theme-builder-token-categories')
      .getByRole('radio', { name: 'Components', exact: true }),
  ).toBeChecked();
  await expect(page.getByTestId('selected-token-path')).toHaveText(/^button\./);
});

// UX audit C5: the checks count each finding once everywhere, name only what differs, and a
// finding shown in the editor is shown somewhere the drawer does not cover.
async function failingDraft(page: Page): Promise<void> {
  await openBuilder(page, DESKTOP);
  await selectToken(page, 'Colors', 'text.default');
  await page.getByLabel('Apply to').selectOption('color-mode');
  await page.locator('[id="theme-builder-color-text-default-text"]').fill('oklch(0.93 0.01 245)');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
}

test('C5: one count per finding, a short context, and Show in editor beside the drawer', async ({
  page,
}) => {
  await failingDraft(page);
  const panel = await openChecks(page);
  await expect(panel).toHaveAttribute('data-readiness', 'blocked-accessibility-errors', {
    timeout: 30_000,
  });
  // The badge, the heading and the announcement give one number.
  const badgeText = await page.getByTestId('findings-count').innerText();
  const badge = badgeText.replace(/\D+/g, '');
  const summary = await panel.getByTestId('count-accessibility-error').innerText();
  expect(summary).toBe(`Too faint to read (${badge})`);
  await expect(panel.getByTestId('checks-announcer')).toContainText(
    `: ${badge} too faint to read,`,
  );
  // A finding that holds in every motion setting names only its color mode.
  const context = panel.locator('[data-severity="accessibility-error"] .finding__context').first();
  await expect(context).toHaveText(/^(light|dark) mode$/);

  // The drawer sits over the token list; the editor column stays in view beside it.
  const drawer = page.locator('.theme-checks-drawer .cinder-drawer__panel');
  const editor = page.locator('[data-scroll-region="editor"]');
  const drawerBox = (await drawer.boundingBox())!;
  const editorBox = (await editor.boundingBox())!;
  expect(drawerBox.x + drawerBox.width).toBeLessThanOrEqual(editorBox.x);
  await page
    .getByRole('button', { name: /^Show in editor/ })
    .first()
    .click();
  await expect(page.getByTestId('selected-token-path')).toHaveText(/^text\./);
  await expect(panel).toBeVisible();

  // In two columns the editor sits under the preview where the drawer would cover it, so Show in
  // editor closes the drawer there and the token's editor is in view.
  await resizeAndSettle(page, { width: 1024, height: 800 });
  await openChecks(page);
  await page
    .getByRole('button', { name: /^Show in editor/ })
    .first()
    .click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('selected-token-path').first()).toBeInViewport();

  // On a phone the drawer fills the screen, so Show in editor closes it and opens the sheet.
  await resizeAndSettle(page, { width: 375, height: 812 });
  // The phone bar keeps one row with the issue count inside the Checks button.
  const start = (await page.locator('.app-bar__start').boundingBox())!;
  const end = (await page.locator('.app-bar__end').boundingBox())!;
  expect(end.y).toBe(start.y);
  // ...and covers nothing: not the word Checks, not Export, not a wrapped row above it.
  const covered = () =>
    page.evaluate(() => {
      const box = (node: Element) => node.getBoundingClientRect();
      const meets = (a: DOMRect, b: DOMRect) =>
        a.left < b.right - 0.5 &&
        b.left < a.right - 0.5 &&
        a.top < b.bottom - 0.5 &&
        b.top < a.bottom - 0.5;
      const count = box(document.querySelector('[data-testid="findings-count"]')!);
      const button = document.querySelector('[data-testid="open-checks"]')!;
      const holder = box(button);
      const inside =
        count.left >= holder.left &&
        count.right <= holder.right &&
        count.top >= holder.top &&
        count.bottom <= holder.bottom;
      const word = box(button.querySelector('.app-bar__checks-word')!);
      const others = ['[data-testid="theme-library"]', '.interchange', '.app-bar__status'];
      return [
        ...(inside ? [] : ['outside its button']),
        // At 320px the icon stands for the word, which is then there only to be read out.
        ...(word.width > 1 && meets(count, word) ? ['Checks'] : []),
        ...others.filter((selector) => meets(count, box(document.querySelector(selector)!))),
      ];
    });
  expect(await covered()).toEqual([]);
  await resizeAndSettle(page, { width: 320, height: 812 });
  expect(await covered()).toEqual([]);
  await expect(page.getByTestId('open-checks')).toHaveAccessibleName(/^Checks/);
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  expect(await covered()).toEqual([]);
  // Even with a count and enlarged text, More stays beside Export on the actions row.
  const more = await page.getByRole('button', { name: 'More actions' }).boundingBox();
  const exportButton = await page.getByTestId('open-export').boundingBox();
  expect(more!.y).toBe(exportButton!.y);
  await page.evaluate(() => (document.documentElement.style.fontSize = ''));
  await resizeAndSettle(page, { width: 375, height: 812 });
  await openChecks(page);
  await page
    .getByRole('button', { name: /^Show in editor/ })
    .first()
    .click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('selected-token-path').last()).toBeVisible();
});

// UX audit C6: Export asks for the theme's name and names the files after it, shows how to load
// the CSS from a stylesheet as well as from JavaScript, and keeps its last line inside the dialog.
test('C6: Export names the files after the theme, shows both ways to load it, and fits', async ({
  page,
}) => {
  await openBuilder(page, { width: 375, height: 812 });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export theme' });
  await expect(dialog.getByTestId('export-formats')).toBeVisible({ timeout: 60_000 });
  const name = dialog.getByLabel('Theme name');
  await expect(name).toHaveValue('Cinder default');
  await expect(dialog).toContainText('give it a name of your own');
  await name.fill('Harbor');
  await name.press('Enter');
  await expect(page.getByTestId('theme-name')).toHaveText('Harbor');
  await expect(dialog.getByTestId('export-css-usage')).toContainText('harbor.css');
  // Exactly the two lines a person copies, with no stray indentation.
  const usage = await dialog.getByTestId('export-css-usage').evaluate((node) => node.textContent);
  expect(usage).toBe("import '@lostgradient/cinder';\nimport './harbor.css';");
  await expect(dialog.getByTestId('export-css-usage-stylesheet')).toContainText(
    "@import './harbor.css';",
  );
  await expect(dialog.getByTestId('export-source')).toContainText('harbor.cinder-theme.json');
  // A name typed and then Download clicked straight away renames on the field's blur; the
  // download still happens, under the new name.
  await name.fill('Harbor Lights');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /^Download CSS/ }).click();
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe('harbor-lights.css');
  // With every format open, nothing runs off the dialog's edge, and one button closes it.
  await dialog.locator('summary').filter({ hasText: 'Other formats' }).click();
  const overflow = await dialog
    .getByTestId('export-dialog')
    .evaluate((body) => body.scrollWidth - body.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(dialog.getByRole('button', { name: /close/i })).toHaveCount(1);
});

test('a ready-made theme opens as its own theme, without outlines, and leaves the open one alone', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  const menu = page.getByRole('button', { name: /^Theme: / });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Paperback' }).click();
  await expect(page.getByTestId('theme-name')).toHaveText('Paperback');
  await expect(page.getByTestId('history-notice')).toContainText('Started from Paperback', {
    timeout: 30_000,
  });
  await waitForPreviewApplied(page);
  const frame = await previewFrame(page);
  const canvas = () => frame.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const paperback = await canvas();
  // It changes nearly every element, so outlining each one would cover the theme just chosen.
  await expect(frame.locator('[data-theme-preview-marks]')).toHaveCount(0);

  await menu.click();
  await page.getByRole('menuitemradio', { name: 'Cinder default' }).click();
  await expect(page.getByTestId('theme-name')).toHaveText('Cinder default');
  await waitForPreviewApplied(page);
  await expect.poll(canvas).not.toBe(paperback);
  await selectToken(page, 'Colors', 'accent.solid');
  const shipped = await page.getByTestId('shipped-value').first().innerText();
  await expect(page.getByTestId('draft-value').first()).toHaveText(shipped);
});

// An Apply pressed while the palette is still being fitted waits for that. The panel stays open
// across a theme switch, so the waiting Apply once landed on the theme switched to.
test('switching themes drops an Apply that is waiting for its palette', async ({ page }) => {
  await openBuilder(page, DESKTOP);
  await chooseThemeMenuItem(page, 'Paperback');
  await expect(page.getByTestId('theme-name')).toHaveText('Paperback');
  await waitForPreviewApplied(page);
  await chooseCategory(page, 'Colors');
  await page.getByRole('button', { name: 'Create palette' }).click();
  const panel = page.getByTestId('palette-panel');
  await panel.getByRole('textbox', { name: 'Seed color' }).fill('#0f766e');
  // Both presses land inside the fit, which waits a quarter of a second before it even starts.
  await page.evaluate(async () => {
    const find = (selector: string, text: RegExp) =>
      [...document.querySelectorAll<HTMLElement>(selector)].find((node) =>
        text.test(node.getAttribute('aria-label') ?? node.textContent ?? ''),
      );
    find('[data-testid="palette-panel"] button', /Apply palette/)!.click();
    find('button', /^Theme: /)!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (document.querySelector('[data-testid="palette-fit"][data-state="fitted"]')) {
      throw new Error('The palette was already fitted, so this would prove nothing.');
    }
    find('[role="menuitemradio"]', /Cinder default/)!.click();
  });
  await expect(page.getByTestId('theme-name')).toHaveText('Cinder default');
  await expect(page.locator('[data-testid="palette-fit"][data-state="fitted"]')).toBeAttached({
    timeout: 30_000,
  });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Apply palette' })).toBeEnabled();
  await expect(page.getByTestId('workbench-announcer')).not.toContainText('Applied the');
  await expect(
    page.locator('header.app-bar').getByRole('button', { name: 'Undo', exact: true }),
  ).toBeDisabled();
});

test('a key in running text leaves the lines of its paragraph evenly spaced', async ({ page }) => {
  await openBuilder(page, DESKTOP);
  const frame = await previewFrame(page);
  const prose = frame.locator('.everything__prose');
  await prose.scrollIntoViewIfNeeded();
  const { height, lineHeight } = await prose.evaluate((node) => ({
    height: node.getBoundingClientRect().height,
    lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight),
  }));
  const lines = height / lineHeight;
  expect(lines).toBeGreaterThan(1.5);
  // Whole lines only: a key taller than its line adds a fraction of one.
  expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.02);
});

// UX audit C7: the theme menu lists your themes even when there is one, and New theme says what
// it starts from: Cinder's default, a copy of this theme, or a starting look.
test('C7: a new theme starts from a look, and Duplicate asks for the copy’s name', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await page.getByRole('button', { name: /^Theme: / }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Cinder default' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'New theme' }).click();
  const dialog = page.getByRole('dialog', { name: 'New theme' });
  await dialog.getByLabel('Theme name').fill('Sunset');
  await dialog.getByRole('radio', { name: 'Ember' }).check();
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByTestId('theme-name')).toHaveText('Sunset');
  // The look lands as one edit: the brand color and the corners change, buttons included.
  await expect(page.getByTestId('history-notice')).toContainText('Started from Ember', {
    timeout: 30_000,
  });
  await selectToken(page, 'Colors', 'accent.solid');
  const shipped = await page.getByTestId('shipped-value').first().innerText();
  await expect(page.getByTestId('draft-value').first()).not.toHaveText(shipped);
  await waitForPreviewApplied(page);
  const frame = await previewFrame(page);
  const corner = await frame
    .locator('button.cinder-button')
    .first()
    .evaluate((node) => getComputedStyle(node).borderTopLeftRadius);
  expect(Number.parseFloat(corner)).toBeLessThan(100);

  // Duplicate opens the same dialog with the copy chosen and a name to change.
  await page.getByRole('button', { name: /^Theme: / }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(dialog.getByLabel('Theme name')).toHaveValue('Sunset copy');
  await expect(dialog.getByRole('radio', { name: 'A copy of “Sunset”' })).toBeChecked();
  await dialog.getByLabel('Theme name').fill('Sunset, softer');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByTestId('theme-name')).toHaveText('Sunset, softer');
});

// UX audit B13: a component shows every variant at every size, and each state a prop can set,
// above its examples, so a size token lands somewhere; the Button scene shows sizes and states.
test('B13: a component’s grid shows each variant at each size, and a size token lands on it', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  await showInPreview(page, 'Button', 'Components');
  const frame = await previewFrame(page);
  const grid = frame.getByTestId('component-matrix');
  await expect(grid.locator('tbody tr')).toHaveCount(9);
  await expect(grid.locator('thead th')).toHaveText(['Extra small', 'Small', 'Medium', 'Large']);
  await expect(grid.locator('[data-state="loading"] button')).toBeVisible();
  // On Cinder's type scale, and inside the page's budget of 11 size and weight pairs (UI-024).
  expect(await offScaleText(grid)).toEqual([]);
  const pairs = await typePairs(frame.locator('body'));
  expect(pairs.length).toBeLessThanOrEqual(11);
  const smallest = grid.locator('td[data-cell="primary/xs"] button');
  const height = () => smallest.evaluate((node) => node.getBoundingClientRect().height);
  expect(await height()).toBeLessThan(40);

  // The button's extra-small height is the same as the control height it reads from.
  await selectToken(page, 'Foundations', 'control.height.xs');
  await page.locator('#theme-builder-foundation-control-height-xs-amount-unit').selectOption('px');
  await page.locator('#theme-builder-foundation-control-height-xs-amount').fill('48');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await waitForPreviewApplied(page);
  await expect.poll(height).toBe(48);

  // The scene the checks use draws the sizes and a disabled button too.
  await showInPreview(page, 'Button variants');
  const scene = await previewFrame(page);
  await expect(scene.locator('[data-example="button/sizes"]')).toBeVisible();
  await expect(
    scene.locator('[data-example="button/disabled"] button:disabled').first(),
  ).toBeVisible();
});

// On a phone the grid’s larger sizes run past the edge. Its cells take focus, so no fade may sit
// on that edge: the hint says the grid scrolls, and only when it does.
test('B13 on a phone: the grid’s hint says it scrolls sideways only when it does', async ({
  page,
}) => {
  const hint = page.getByTestId('component-matrix').locator('.matrix__hint');
  const sideways = 'Scroll the grid sideways for the larger sizes.';
  await resizeAndSettle(page, { width: 375, height: 800 });
  await page.goto('/theme-builder/preview?scene=component:button');
  const scroller = page.getByTestId('component-matrix').locator('.matrix__scroll');
  await expect(scroller.locator('tbody tr')).toHaveCount(9);
  expect(await scroller.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  // Two sentences, with a space between them.
  await expect(hint).toContainText(`colors. ${sideways}`);

  // Tab through the first row and back to the second: each focused cell, ring and all, is
  // brought inside the scroll box, whichever side it was hidden past.
  const ringInside = () =>
    page.evaluate(() => {
      const cell = document.activeElement as HTMLElement;
      const scroller = cell.closest<HTMLElement>('.matrix__scroll')!;
      const box = scroller.getBoundingClientRect();
      const rect = cell.getBoundingClientRect();
      // The ring's reach past the cell, which the scroller keeps as its padding.
      const ring = parseFloat(getComputedStyle(scroller).paddingInlineStart);
      return rect.left - ring >= box.left - 0.5 && rect.right + ring <= box.right + 0.5;
    });
  await scroller.locator('td[data-cell="primary/xs"] button').focus();
  for (const cell of ['primary/sm', 'primary/md', 'primary/lg', 'secondary/xs']) {
    await page.keyboard.press('Tab');
    await expect(scroller.locator(`td[data-cell="${cell}"] button`)).toBeFocused();
    await expect.poll(ringInside).toBe(true);
  }

  await resizeAndSettle(page, { width: 1280, height: 800 });
  await expect(hint).not.toContainText(sideways);
});

// Two Cinder defects the grid brought into view: a one-digit count badge was narrower than tall,
// and a link button's label reached past its box at 200% text, having no padding to absorb the
// label's overhang.
test('the Button page: a one-digit badge is round, and a link keeps its label inside at 200% text', async ({
  page,
}) => {
  await resizeAndSettle(page, { width: 375, height: 800 });
  await page.goto('/theme-builder/preview?scene=component:button');
  const badge = page.locator('[data-example="button/top-bar-icons"] .cinder-badge').first();
  await expect(badge).toBeVisible();
  const box = await badge.evaluate((node) => {
    node.textContent = '1';
    const rect = node.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  expect(box.width).toBeGreaterThanOrEqual(box.height);

  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const links = page.locator('td[data-cell^="link/"] button');
  await expect(links).toHaveCount(4);
  const outside = await links.evaluateAll((buttons) =>
    buttons.flatMap((button) => {
      const label = button.querySelector('.cinder-button__label')!;
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return text.top >= rect.top - 0.5 && text.bottom <= rect.bottom + 0.5
        ? []
        : [
            `${button.closest('td')?.dataset['cell']}: ${text.top}..${text.bottom} in ${rect.top}..${rect.bottom}`,
          ];
    }),
  );
  expect(outside).toEqual([]);
});

// UX audit B12: Find a token names the tokens a part of the preview reads, by pointer or by
// keyboard, without acting on the part, and opens the chosen one in the editor.
test('B12: Find a token lists what a clicked part reads, and opens one in the editor', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  const toggle = page.getByTestId('find-token');
  const bar = page.getByTestId('pick-bar');
  const picked = bar.getByRole('list', { name: 'Tokens it uses' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(bar).toContainText('Choose part of the preview');

  const frame = await previewFrame(page);
  const address = frame.url();
  // A link is named, not followed.
  await frame.getByRole('link', { name: 'Theme builder', exact: true }).first().click();
  await expect(bar).toContainText('Link “Theme builder” uses');
  expect(frame.url()).toBe(address);

  // The primary button reads the accent: colors come first, and the rest wait behind Show all.
  await frame.getByRole('button', { name: 'Sign up' }).first().click();
  await expect(bar).toContainText('Button “Sign up” uses');
  await expect(picked.getByRole('button', { name: 'accent.solid', exact: true })).toBeVisible();
  await expect(picked.getByRole('button', { name: 'button.height.md', exact: true })).toHaveCount(
    0,
  );
  await bar.getByRole('button', { name: /^Show all \d+$/ }).click();
  await picked.getByRole('button', { name: 'button.height.md', exact: true }).click();
  await expect(page.getByTestId('selected-token-path')).toHaveText('button.height.md');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(bar).toHaveCount(0);

  // By keyboard: Enter on the part with focus names it, and Escape stops picking.
  await toggle.click();
  await frame.getByRole('button', { name: 'Invite' }).first().focus();
  await page.keyboard.press('Enter');
  await expect(bar).toContainText('Button “Invite” uses');
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('B12 on a phone: Find a token sits beside the search, and a pick opens the editor sheet', async ({
  page,
}) => {
  await openBuilder(page, { width: 375, height: 812 });
  const toggle = page.getByTestId('find-token');
  await expect(toggle).toBeInViewport();
  await toggle.click();
  const frame = await previewFrame(page);
  await frame.getByRole('button', { name: 'Sign up' }).first().click();
  const bar = page.getByTestId('pick-bar');
  // It hangs over the token list, which once showed through its words.
  await expect(bar).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await bar.getByRole('button', { name: 'accent.contrast', exact: true }).click();
  await expect(
    page.getByTestId('selected-token-path').filter({ visible: true }).first(),
  ).toHaveText('accent.contrast');
  // The sheet opens on the chosen color's value, as it does from the token list.
  await expect(page.getByTestId('color-token-editor')).toBeVisible();
  await expect.poll(() => valueFieldClear(page, 'accent.contrast')).toBe(true);
});

// Done after a pick read the finder's own element once it was gone, and the whole page was
// replaced by "Something went wrong".
test('B12: Done after a pick closes the finder and leaves the builder as it was', async ({
  page,
}) => {
  await openBuilder(page, { width: 375, height: 812 });
  await page.getByTestId('find-token').click();
  const frame = await previewFrame(page);
  await frame.getByRole('button', { name: 'Sign up' }).first().click();
  const bar = page.getByTestId('pick-bar');
  await expect(bar).toContainText('Button “Sign up” uses');
  await bar.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId('theme-workbench')).toBeVisible();
  await expect(page.getByTestId('find-token')).toHaveAttribute('aria-pressed', 'false');
});

// UX audit C10: a switch between light and dark lands at once. Left to Cinder's transitions,
// buttons faded between the modes for a few frames while surfaces had already switched.
test('C10: switching light and dark starts no transition, and gives the page its transitions back', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  const frame = await previewFrame(page);
  for (const mode of ['Dark', 'Light']) {
    // Counted in frames, from the click until 24 frames after the new mode is on the page:
    // longer than Cinder's slowest control transition at any frame rate a browser keeps.
    await frame.evaluate((next) => {
      const record = window as unknown as { transitions: number; framesLeft: number };
      record.transitions = 0;
      record.framesLeft = 24;
      const tick = () => {
        record.transitions += document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition).length;
        if (document.documentElement.dataset['theme'] === next) record.framesLeft -= 1;
        if (record.framesLeft > 0) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, mode.toLowerCase());
    await page.getByRole('radio', { name: mode, exact: true }).click();
    await waitForPreviewApplied(page);
    const record = () =>
      frame.evaluate(() => {
        const { transitions, framesLeft } = window as unknown as {
          transitions: number;
          framesLeft: number;
        };
        return { transitions, framesLeft };
      });
    await expect
      .poll(async () => {
        const { framesLeft } = await record();
        return framesLeft;
      })
      .toBe(0);
    const { transitions } = await record();
    expect(transitions, `transitions while switching to ${mode}`).toBe(0);
    await expect(frame.locator('#theme-preview-still')).toHaveCount(0);
  }
});

// UX audit C9: Everything names each section once, with no label inside it saying the same, and
// fills the column beside the callouts instead of leaving a block of nothing.
test('C9: Everything’s headings say something no label repeats, and the callouts have company', async ({
  page,
}) => {
  await openBuilder(page, DESKTOP);
  const frame = await previewFrame(page);
  const everything = frame.getByTestId('everything');
  const texts = await everything.locator('h2').allInnerTexts();
  const headings = texts.map((text) => text.trim());
  expect(new Set(headings).size).toBe(headings.length);
  const labels = await everything
    .locator('[data-example] label, [data-example] [class*="label"]')
    .allTextContents();
  for (const label of labels) expect(headings).not.toContain(label.trim());

  const box = async (id: string) => (await frame.locator(`[data-example="${id}"]`).boundingBox())!;
  const callouts = await box('callout/variants');
  const steps = await box('steps/status');
  expect(steps.x).toBeGreaterThan(callouts.x + callouts.width);
  expect(steps.y).toBeLessThan(callouts.y + callouts.height);

  // The same in Settings: the radio group’s column goes on under it, not below the account form.
  const account = await box('form-section/account-settings');
  const toggles = await box('toggle/basic');
  expect(toggles.x).toBeGreaterThan(account.x + account.width);
  expect(toggles.y).toBeLessThan(account.y + account.height);
});

// UX audit B9 (owner decision 2026-12-17, Google Fonts only): a family this device lacks loads
// from Google Fonts on request, in the builder and the preview, stays with the theme in this
// browser, and the exported CSS starts by loading it. Google's hosts are answered here, so the
// test never leaves the machine; the face is a font this machine already has: Georgia or Times on
// macOS and Windows, DejaVu or Liberation on Linux, whichever the image ships.
test('B9: Load from Google Fonts loads a missing family, keeps it, and exports its @import', async ({
  page,
}) => {
  const asked: string[] = [];
  // Off for one visit below, as when the device is offline or a blocker stops Google.
  let reachable = true;
  await page.route('https://fonts.googleapis.com/**', async (route) => {
    const url = route.request().url();
    asked.push(url);
    if (!reachable) {
      await route.abort('internetdisconnected');
      return;
    }
    if (!url.includes('family=Harbor+Serif')) {
      await route.fulfill({ status: 400, body: 'No such family' });
      return;
    }
    await route.fulfill({
      contentType: 'text/css',
      body: '@font-face { font-family: "Harbor Serif"; src: local("Georgia"), local("Times New Roman"), local("DejaVu Serif"), local("Liberation Serif"); font-weight: 100 900; }',
    });
  });
  await openBuilder(page, DESKTOP);
  // Nothing is asked of Google until someone chooses Load.
  expect(asked).toEqual([]);
  await selectToken(page, 'Foundations', 'font.sans');
  const families = page.getByLabel('Font families');
  await families.fill(`Harbor Serif, ${await families.inputValue()}`);
  await families.press('Enter');
  await expect(page.getByTestId('stack-font.sans')).toContainText('Harbor Serif');
  await waitForPreviewApplied(page);
  await expect(page.getByTestId('environment-dependent').first()).toContainText('Harbor Serif');
  // Only a family ahead of the first one this device has is offered: one after system-ui, such
  // as Segoe UI, would never be drawn.
  await expect(page.getByTestId('load-web-font')).toHaveCount(1);
  await page.getByTestId('load-web-font').first().click();
  await expect(page.getByTestId('web-font')).toContainText(
    'Harbor Serif loads from Google Fonts, here and in the exported CSS.',
  );
  expect(asked[0]).toBe(
    'https://fonts.googleapis.com/css2?family=Harbor+Serif:wght@400;500;600;700&display=swap',
  );

  // The preview loads it too, and draws its text in it.
  const frame = await previewFrame(page);
  await expect(frame.locator('link[data-web-font="Harbor Serif"]')).toHaveCount(1);
  await expect
    .poll(() => frame.evaluate(() => document.fonts.check('16px "Harbor Serif"')))
    .toBe(true);

  // It stays with the theme across a reload.
  await expect(page.getByTestId('save-state')).toHaveText('Saved locally');
  await page.reload();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await selectToken(page, 'Foundations', 'font.sans');
  await expect(page.getByTestId('web-font')).toContainText('Harbor Serif');
  const reloaded = await previewFrame(page);
  await expect(reloaded.locator('link[data-web-font="Harbor Serif"]')).toHaveCount(1);

  // The exported CSS starts by loading it, and Export says so.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export theme' });
  await expect(dialog.getByTestId('export-formats')).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByTestId('export-web-fonts')).toContainText(
    'The file starts by loading Harbor Serif from Google Fonts.',
  );
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /^Download CSS/ }).click();
  const file = await download;
  const path = await file.path();
  const css = await readFile(path, 'utf8');
  expect(
    css.startsWith('@import url("https://fonts.googleapis.com/css2?family=Harbor+Serif:'),
  ).toBe(true);
  await page.keyboard.press('Escape');

  // A visit that cannot reach Google keeps the family: it says it did not load, and the export
  // still loads it. The next visit that can reach Google draws it again.
  reachable = false;
  await page.reload();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await selectToken(page, 'Foundations', 'font.sans');
  await expect(page.getByTestId('web-font').filter({ hasText: 'Harbor Serif' })).toContainText(
    'didn’t load',
  );
  const offline = problems.filter((problem) => problem.includes('ERR_INTERNET_DISCONNECTED'));
  expect(offline.length).toBeGreaterThan(0);
  // In place: the console tracker keeps writing to this same array.
  problems.splice(0, problems.length, ...problems.filter((problem) => !offline.includes(problem)));
  reachable = true;
  await page.reload();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 30_000 });
  await selectToken(page, 'Foundations', 'font.sans');
  await expect(page.getByTestId('web-font').filter({ hasText: 'Harbor Serif' })).toContainText(
    'loads from Google Fonts',
  );

  // A family Google does not have says so; Stop loading forgets it.
  await families.fill(`Nope Sans, ${await families.inputValue()}`);
  await families.press('Enter');
  await page.getByTestId('load-web-font').first().click();
  await expect(page.getByTestId('web-font').filter({ hasText: 'Nope Sans' })).toContainText(
    'didn’t load',
  );
  // The browser reports Google's answer for that name, once, from the builder; the preview is
  // never asked for a family that did not load. Only that report is expected.
  const answered = problems.filter((problem) => problem.includes('status of 400'));
  expect(answered).toHaveLength(1);
  problems.splice(0, problems.length, ...problems.filter((problem) => !answered.includes(problem)));
  const frameNow = await previewFrame(page);
  await expect(frameNow.locator('link[data-web-font="Nope Sans"]')).toHaveCount(0);
  await page
    .getByTestId('web-font')
    .filter({ hasText: 'Harbor Serif' })
    .locator('xpath=..')
    .getByRole('button', { name: 'Stop loading' })
    .click();
  const back = await previewFrame(page);
  await expect(back.locator('link[data-web-font="Harbor Serif"]')).toHaveCount(0);
});

// On a phone, an editor sheet opens on what can be changed. The foundation editor led with the
// two read-only values, the sample and Apply to, so the field itself started below the fold
// (found in the state captures, 2026-12-18; the color editor's B4 order, applied to the rest).
// Export's stylesheet line broke inside its quote, leaving `';` alone on a line at 375px.
test('on a phone, a foundation sheet opens on its field, and Export breaks its path at a slash', async ({
  page,
}) => {
  const phone = { width: 375, height: 760 };
  await openBuilder(page, phone);
  await selectToken(page, 'Foundations', 'font.sans');
  const field = page.getByRole('textbox', { name: /font families/i });
  await expect(field).toBeVisible();
  // The sheet slides up as it opens: wait for the field to come to rest inside the screen.
  await expect
    .poll(async () => {
      const rect = (await field.boundingBox())!;
      return rect.y + rect.height <= phone.height;
    })
    .toBe(true);
  const box = (await field.boundingBox())!;
  const applyTo = page.getByRole('combobox', { name: 'Apply to' });
  expect(box.y).toBeLessThan((await applyTo.boundingBox())!.y);
  expect(box.y).toBeLessThan((await page.getByTestId('shipped-value').boundingBox())!.y);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const usage = page.getByTestId('export-css-usage-stylesheet');
  await expect(usage).toBeVisible({ timeout: 60_000 });
  // Copying still gives the plain line: the break points add no text.
  await expect(usage).toContainText("@import '@lostgradient/cinder/styles/index.css';");
  const fragments = await usage.evaluate((pre) => {
    const text = pre.querySelector('code')!;
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent!.indexOf("index.css';");
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + "index.css';".length);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    }
    return -1;
  });
  expect(fragments).toBe(1);
});
