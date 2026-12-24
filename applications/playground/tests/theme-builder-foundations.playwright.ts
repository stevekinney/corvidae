import { expect, test, type Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import {
  chooseCategory,
  openBuilder,
  selectContext,
  trackConsoleProblems,
} from './support/theme-builder.ts';

/**
 * The foundation editors in a real browser: dimension, font family, font weight, number,
 * duration and cubic-bezier tokens, the spacing and radius scales and type specimen, the
 * Compact, Standard and Comfortable presets, motion contexts, and keyboard-only operation.
 */

let problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems = trackConsoleProblems(page);
  await openBuilder(page, { width: 1440, height: 900 });
  await expect(page.getByTestId('save-state')).toHaveText('Saved locally');
  // The builder opens on the accent color; every test here works in Foundations.
  await chooseCategory(page, 'Foundations');
});
test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

/** The radius rows in the token list: the four steps, `radius.control` and `radius.surface`. */
const RADIUS_STEP_COUNT = 6;

const id = (path: string) => path.replaceAll('.', '-');
const field = (page: Page, path: string, part = 'amount') =>
  page.locator(`#theme-builder-foundation-${id(path)}-${part}`);
const apply = (page: Page) => page.getByRole('button', { name: 'Apply', exact: true });
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });

async function select(page: Page, path: string): Promise<void> {
  await page.locator(`[data-token-path="${path}"]`).click();
  await expect(page.getByTestId('selected-token-path')).toHaveText(path);
  await expect(page.getByTestId('foundation-token-editor')).toBeVisible();
}

const frameVar = (page: Page, name: string) =>
  page.evaluate(
    (property) =>
      (
        document.querySelector('iframe') as HTMLIFrameElement
      ).contentDocument!.documentElement.style.getPropertyValue(property),
    name,
  );

test.describe('dimension tokens', () => {
  test('a numeric field with a px/rem unit edits the token and previews the scale', async ({
    page,
  }) => {
    await select(page, 'space.2');
    await expect(page.getByTestId('scale-preview').last()).toBeVisible();
    await expect(page.locator('[data-testid="token-preview"] [aria-current="true"]')).toContainText(
      'Space 2',
    );
    await field(page, 'space.2', 'amount-unit').selectOption('px');
    await field(page, 'space.2').fill('12');
    await apply(page).click();
    await expect(page.getByTestId('draft-value')).toHaveText('12px');
    await expect.poll(() => frameVar(page, '--cinder-space-2')).toBe('12px');
    // The scale keeps its Cinder names.
    const scale = page.getByTestId('scale-preview').last();
    await expect(scale).toContainText('Space one');
    await expect(scale).not.toContainText('p-1');
  });

  test('partial and invalid input stays visible and flagged, and the preview keeps the last valid value', async ({
    page,
  }) => {
    await select(page, 'space.2');
    const before = await frameVar(page, '--cinder-space-2');
    for (const text of ['-', '1.2.3', '-4']) {
      await field(page, 'space.2').fill(text);
      await expect(field(page, 'space.2')).toHaveValue(text);
      await expect(field(page, 'space.2')).toHaveAttribute('aria-invalid', 'true');
    }
    await expect(apply(page)).toBeDisabled();
    await expect(field(page, 'space.2')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('stale-preview')).toBeVisible();
    expect(await frameVar(page, '--cinder-space-2')).toBe(before);
    await expect(page.getByTestId('preview-value')).toHaveText('0.5rem');
  });
});

test.describe('number, weight and bezier tokens', () => {
  test('opacity is bounded at 0 to 1 and its slider has a numeric twin and one undo per gesture', async ({
    page,
  }) => {
    await select(page, 'opacity.disabled');
    await field(page, 'opacity.disabled').fill('1.5');
    await expect(field(page, 'opacity.disabled')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('Out of range', { exact: false }).first()).toBeVisible();
    await field(page, 'opacity.disabled').fill('0.55');
    const slider = page.getByRole('slider', { name: 'Value slider' });
    await slider.focus();
    await page.keyboard.down('ArrowLeft');
    await page.keyboard.down('ArrowLeft');
    await page.keyboard.up('ArrowLeft');
    await expect(field(page, 'opacity.disabled')).toHaveValue('0.53');
    await expect(page.getByTestId('draft-value')).toHaveText('0.53');
    await undo(page).click();
    await expect(page.getByTestId('draft-value')).not.toHaveText('0.53');
  });

  test('z-index takes a signed 32-bit integer and refuses a fraction', async ({ page }) => {
    await select(page, 'z.modal');
    await field(page, 'z.modal').fill('1.5');
    await expect(field(page, 'z.modal')).toHaveAttribute('aria-invalid', 'true');
    await field(page, 'z.modal').fill('-2147483648');
    await expect(field(page, 'z.modal')).not.toHaveAttribute('aria-invalid', 'true');
    await apply(page).click();
    await expect.poll(() => frameVar(page, '--cinder-z-modal')).toBe('-2147483648');
  });

  test('font weight accepts a DTCG name as well as 1 to 1000', async ({ page }) => {
    await select(page, 'font.bold');
    await field(page, 'font.bold').fill('1001');
    await expect(field(page, 'font.bold')).toHaveAttribute('aria-invalid', 'true');
    await field(page, 'font.bold').fill('extra-bold');
    await apply(page).click();
    await expect(field(page, 'font.bold')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('draft-value')).not.toHaveText('700');
  });

  test('a cubic-bezier keeps x in 0 to 1 and draws the committed curve', async ({ page }) => {
    await select(page, 'ease.standard');
    const curve = page.locator('[data-testid="bezier-curve"] path');
    const before = await curve.getAttribute('d');
    await field(page, 'ease.standard', 'x1').fill('2');
    await expect(field(page, 'ease.standard', 'x1')).toHaveAttribute('aria-invalid', 'true');
    await expect(curve).toHaveAttribute('d', before!);
    await field(page, 'ease.standard', 'x1').fill('0.5');
    await field(page, 'ease.standard', 'y1').fill('-0.25');
    await apply(page).click();
    await expect.poll(() => curve.getAttribute('d')).not.toBe(before);
    await expect.poll(() => frameVar(page, '--cinder-ease-standard')).toContain('0.5');
  });
});

test.describe('font stacks', () => {
  // UX audit B9: one field, first choice first; Enter applies it.
  test('puts a family first by typing it there, and flags fonts this browser lacks', async ({
    page,
  }) => {
    await select(page, 'font.mono');
    await expect(page.getByTestId('environment-dependent').first()).toContainText(
      'Environment-dependent',
    );
    const families = page.getByLabel('Font families');
    const typed = await families.inputValue();
    const first = typed.split(', ');
    await families.fill([first[1], first[0], ...first.slice(2)].join(', '));
    await families.press('Enter');
    await expect(page.getByTestId('stack-font.mono')).toContainText(first[1]!);
    const stack = page.getByRole('list', { name: 'Monospace family fallback order' });
    await expect(stack.locator('li').first()).toHaveText(first[1]!);
  });
});

test.describe('motion contexts', () => {
  test('a reduced-motion edit stays in that context; a mode-independent edit reaches both modes', async ({
    page,
  }) => {
    await select(page, 'motion.moderate');
    await field(page, 'motion.moderate').fill('333');
    await apply(page).click();
    await expect.poll(() => frameVar(page, '--cinder-duration-moderate')).toBe('333ms');
    await selectContext(page, { colorMode: 'dark', motion: 'default' });
    await expect.poll(() => frameVar(page, '--cinder-duration-moderate')).toBe('333ms');

    await selectContext(page, { colorMode: 'light', motion: 'reduced' });
    await page.getByLabel('Apply to', { exact: true }).selectOption('motion-mode');
    await field(page, 'motion.moderate').fill('5');
    await apply(page).click();
    await expect.poll(() => frameVar(page, '--cinder-duration-moderate')).toBe('5ms');
    await selectContext(page, { colorMode: 'light', motion: 'default' });
    await expect.poll(() => frameVar(page, '--cinder-duration-moderate')).toBe('333ms');
  });
});

test.describe('the Foundations category', () => {
  test('lists the spacing and radius scales and draws the typography specimen', async ({
    page,
  }) => {
    await expect(page.locator('[data-token-path^="space."]')).toHaveCount(19);
    await expect(page.locator('[data-token-path^="radius."]')).toHaveCount(RADIUS_STEP_COUNT);
    // The specimen is a family tool of a type token.
    await select(page, 'font.sans');
    const specimen = page.getByTestId('family-tools').getByTestId('typography-specimen');
    await expect(specimen.getByTestId('stack-font.sans')).toContainText('sans-serif');
    await expect(specimen.getByTestId('stack-font.mono')).toContainText('monospace');
    await expect(
      specimen.getByText('Cinder has no separate heading font', { exact: false }),
    ).toBeVisible();
    await expect(specimen.getByTestId('sample-heading-1')).toContainText('size');
    await expect(specimen.getByTestId('sample-body')).toContainText('letter spacing');
    await expect(specimen.getByTestId('sample-body')).toContainText('line height');
  });

  test('category reset removes every override of a foundation family in one step', async ({
    page,
  }) => {
    await select(page, 'motion.fast');
    const resetFamily = page.getByRole('button', { name: 'Reset all motion tokens', exact: true });
    await expect(resetFamily).toBeDisabled();
    await field(page, 'motion.fast').fill('50');
    await apply(page).click();
    await expect(page.getByTestId('draft-value')).toHaveText('50ms');
    await resetFamily.click();
    await expect(page.getByTestId('draft-value')).toHaveText('120ms');
    await expect(resetFamily).toBeDisabled();
    await undo(page).click();
    await expect(page.getByTestId('draft-value')).toHaveText('50ms');
  });
});

test.describe('scale presets', () => {
  const spacing = (page: Page) => page.getByTestId('presets-spacing');
  const proposal = (page: Page) => page.getByTestId('proposal-spacing');
  /** Turn on Review each value, so a preset lists its values before applying (UX audit B7). */
  const review = (section: ReturnType<Page['getByTestId']>) =>
    section.getByRole('button', { name: 'Review each value' }).click();

  test('Compact, Standard and Comfortable are reviewed, applied once, and undone as one step', async ({
    page,
  }) => {
    await select(page, 'space.2');
    const space = (tab: Page) =>
      tab.locator('[data-token-path="space.4"]').getByTestId('row-value');
    await expect(space(page)).toHaveText('1rem');
    await review(spacing(page));
    await spacing(page).getByRole('button', { name: 'Compact (0.75)' }).click();
    await expect(proposal(page)).toContainText('Shared (all modes)');
    await expect(proposal(page).locator('tbody tr')).toHaveCount(19);
    await expect(proposal(page)).toContainText('0.1875rem');
    // The count comes first; the names fold away under it.
    await proposal(page).getByText('Which values follow').click();
    await expect(page.getByTestId('proposal-spacing-dependents')).toContainText(
      'stacked-sections.gap',
    );
    // Previewing Compact changes the frame alone. A fresh tab reads the saved draft.
    await expect.poll(() => frameVar(page, '--cinder-space-4')).toBe('0.75rem');
    await expect(page.getByTestId('proposal-preview-note')).toBeVisible();
    await expect(space(page)).toHaveText('1rem');
    await expect(undo(page)).toBeDisabled();
    const saved = await page.context().newPage();
    await openBuilder(saved);
    await chooseCategory(saved, 'Foundations');
    await expect(space(saved)).toHaveText('1rem');
    await expect(undo(saved)).toBeDisabled();
    await spacing(page)
      .getByRole('button', { name: /^Apply( to \d+ tokens?)?$/ })
      .click();
    await expect.poll(() => frameVar(page, '--cinder-space-4')).toBe('0.75rem');
    await expect(page.getByTestId('presets-spacing-active')).toContainText('Compact');
    await expect(page.getByTestId('proposal-preview-note')).toHaveCount(0);
    await expect(space(page)).toHaveText('0.75rem');
    await expect(undo(page)).toBeEnabled();
    await expect(space(saved)).toHaveText('0.75rem');
    await saved.close();

    // Applying it again is a no-op and adds no history entry.
    await spacing(page).getByRole('button', { name: 'Compact (0.75)' }).click();
    await spacing(page)
      .getByRole('button', { name: /^Apply( to \d+ tokens?)?$/ })
      .click();
    await expect(page.getByTestId('presets-spacing-result')).toContainText('No change');

    // Compact wrote its values as overrides, but a preset's values are not ones the person typed:
    // the next preset replaces them without a choice per row (UX audit B7, PR #1774's review).
    await spacing(page).getByRole('button', { name: 'Comfortable (1.25)' }).click();
    await expect(proposal(page).locator('tr[data-status="preset"]')).toHaveCount(18);
    await expect(proposal(page).locator('tr[data-status="overridden"]')).toHaveCount(0);
    await spacing(page)
      .getByRole('button', { name: /^Apply( to \d+ tokens?)?$/ })
      .click();
    await expect(space(page)).toHaveText('1.25rem');
    await expect.poll(() => frameVar(page, '--cinder-space-4')).toBe('1.25rem');

    await undo(page).click();
    await expect(space(page)).toHaveText('0.75rem');
    await expect.poll(() => frameVar(page, '--cinder-space-4')).toBe('0.75rem');
    await undo(page).click();
    await expect.poll(() => frameVar(page, '--cinder-space-4')).toBe('1rem');
    await expect(space(page)).toHaveText('1rem');
    await expect(undo(page)).toBeDisabled();
  });

  test('Standard writes base-equivalent values; Cancel changes nothing; radius has its own presets', async ({
    page,
  }) => {
    await select(page, 'space.2');
    await review(spacing(page));
    await spacing(page).getByRole('button', { name: 'Comfortable (1.25)' }).click();
    await spacing(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(proposal(page)).toHaveCount(0);
    await expect(undo(page)).toBeDisabled();

    // The radius presets are a family tool of a radius token.
    await select(page, 'radius.medium');
    const radius = page.getByTestId('presets-radius');
    // Review each value stays on from spacing to radius.
    await expect(radius.getByRole('button', { name: 'Review each value' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await radius.getByRole('button', { name: 'Standard (1)' }).click();
    await radius.getByRole('button', { name: /^Apply( to \d+ tokens?)?$/ }).click();
    await expect(page.getByTestId('presets-radius-active')).toContainText('Standard');
    await expect(undo(page)).toBeEnabled();
    await radius.getByRole('button', { name: 'Rounder (1.25)' }).click();
    await radius.getByRole('button', { name: 'Select all rows' }).click();
    // The chosen preset shows in the preview before Apply, and Cancel puts it back.
    await expect.poll(() => frameVar(page, '--cinder-radius-md')).toBe('0.625rem');
    await expect(page.getByTestId('proposal-preview-note')).toBeVisible();
    // Beside the preview, a hairline sets the proposal off in the editor column, not a box.
    await expect(page.getByTestId('proposal-radius')).toHaveCSS('border-top-width', '1px');
    await expect(page.getByTestId('proposal-radius')).toHaveCSS('border-left-width', '0px');
    // The proposal's hidden table heads stay inside the editor column: the page itself never
    // grows taller than the screen and scrolls the app bar away.
    expect(
      await page.evaluate(() => document.scrollingElement!.scrollHeight - window.innerHeight),
    ).toBeLessThanOrEqual(0);
    await radius.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => frameVar(page, '--cinder-radius-md')).not.toBe('0.625rem');
    await expect(page.getByTestId('proposal-preview-note')).toHaveCount(0);
    await radius.getByRole('button', { name: 'Rounder (1.25)' }).click();
    await radius.getByRole('button', { name: 'Select all rows' }).click();
    await radius.getByRole('button', { name: /^Apply to \d+ tokens$/ }).click();
    await expect.poll(() => frameVar(page, '--cinder-radius-md')).toBe('0.625rem');
    await expect(page.getByTestId('proposal-preview-note')).toHaveCount(0);
  });

  test('a radius token leads to the presets that change every radius step at once', async ({
    page,
  }) => {
    // From 768px the columns scroll and the page never does: visually hidden text in a column
    // once sat against the page, made it taller than the screen, and a scroll into view then
    // carried the app bar off the top.
    const pageOverflow = () =>
      page.evaluate(() => document.scrollingElement!.scrollHeight - window.innerHeight);
    expect(await pageOverflow()).toBe(0);
    await select(page, 'radius.medium');
    const radius = page.getByTestId('presets-radius');
    await page.getByRole('button', { name: 'Change every radius step at once' }).click();
    await expect(radius.getByRole('button', { name: 'Sharper (0.75)' })).toBeFocused();
    await expect(radius.getByRole('heading', { name: 'Radius presets' })).toBeInViewport();
    expect(await pageOverflow()).toBe(0);
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeInViewport();
  });

  test('a large radius multiplier keeps a checkbox square, not the circle of a radio', async ({
    page,
  }) => {
    await select(page, 'radius.medium');
    const radius = page.getByTestId('presets-radius');
    await radius.getByLabel('Radius custom multiplier').fill('3');
    await radius.getByRole('button', { name: 'Apply multiplier' }).click();
    await expect.poll(() => frameVar(page, '--cinder-radius-sm')).toBe('1.125rem');
    const checkbox = page.frameLocator('iframe').locator('input.cinder-checkbox').first();
    const shape = await checkbox.evaluate((node) => ({
      radius: Number.parseFloat(getComputedStyle(node).borderTopLeftRadius),
      width: node.getBoundingClientRect().width,
    }));
    expect(shape.radius).toBeLessThanOrEqual(shape.width / 3 + 0.5);
  });

  test('a row scrolled to the top of the list is not hidden under its family heading', async ({
    page,
  }) => {
    await select(page, 'space.0');
    const row = page.locator('[data-token-path="space.0"]');
    const heading = row.locator('xpath=ancestor::section[1]').getByRole('heading').first();
    await row.evaluate((node) => node.scrollIntoView({ block: 'start' }));
    const rowTop = await row.evaluate((node) => node.getBoundingClientRect().top);
    const headingBottom = await heading.evaluate((node) => node.getBoundingClientRect().bottom);
    expect(rowTop).toBeGreaterThanOrEqual(headingBottom - 1);
  });

  test('a locked token cannot be selected, an override needs its row selected, and a stale proposal cannot apply', async ({
    page,
  }) => {
    await select(page, 'space.4');
    await page.getByLabel('Protect this value').check();
    // The lock is a commit the runtime evaluates first; the proposal is made once it has landed.
    await expect(undo(page)).toBeEnabled();
    await review(spacing(page));
    await spacing(page).getByRole('button', { name: 'Compact (0.75)' }).click();
    const locked = proposal(page).locator('tr[data-path="space.4"] input[type="checkbox"]');
    await expect(locked).toBeDisabled();
    await expect(locked).not.toBeChecked();
    // Changing the theme after the proposal was made makes it stale.
    await page.getByLabel('Protect this value').uncheck();
    await expect(page.getByTestId('proposal-spacing-stale')).toBeVisible();
    await expect(
      spacing(page).getByRole('button', { name: /^Apply( to \d+ tokens?)?$/ }),
    ).toBeDisabled();
  });

  test('the whole preset flow works from the keyboard', async ({ page }) => {
    await select(page, 'space.2');
    const toggle = spacing(page).getByRole('button', { name: 'Review each value' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const compact = spacing(page).getByRole('button', { name: 'Compact (0.75)' });
    await compact.focus();
    await page.keyboard.press('Enter');
    const box = proposal(page).locator('tr[data-path="space.2"] input[type="checkbox"]');
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).not.toBeChecked();
    await spacing(page)
      .getByRole('button', { name: /^Apply( to \d+ tokens?)?$/ })
      .focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => frameVar(page, '--cinder-space-4')).toBe('0.75rem');
    expect(await frameVar(page, '--cinder-space-2')).toBe('0.5rem');
    await expect(page.getByTestId('presets-spacing-active')).toContainText('Your own values');
  });
});

test.describe('labels and layout', () => {
  // UX audit C2: each control names its part; the editor's heading names the token.
  test('every editor control has a programmatic label of its own, without the token’s address', async ({
    page,
  }) => {
    for (const path of [
      'space.2',
      'font.mono',
      'ease.standard',
      'motion.fast',
      'opacity.disabled',
    ]) {
      await select(page, path);
      const names = await page.evaluate(() => {
        const editor = document.querySelector('[data-testid="foundation-token-editor"]')!;
        return [...editor.querySelectorAll('input, select, textarea, [role="slider"]')]
          .filter((control) => !/-(scope|locked)$/.test(control.id))
          .map((control) => {
            const element = control as HTMLInputElement;
            const fromLabels = [...(element.labels ?? [])].map((label) => label.textContent ?? '');
            return {
              id: control.id,
              name: [...fromLabels, element.getAttribute('aria-label') ?? ''].join(' ').trim(),
            };
          });
      });
      expect(names.length, path).toBeGreaterThan(0);
      for (const { id: controlId, name } of names) {
        expect(name, `${path}: ${controlId}`).not.toBe('');
        expect(name, `${path}: ${controlId}`).not.toContain(path);
      }
    }
  });

  test('390px: the token list and an editor sheet fit without horizontal scrolling', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 390, height: 800 });
    await select(page, 'font.sans');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('390px: a scale proposal in the editor sheet is not boxed inside the sheet', async ({
    page,
  }) => {
    await resizeAndSettle(page, { width: 390, height: 800 });
    await select(page, 'radius.medium');
    const radius = page.getByTestId('presets-radius');
    await radius.getByRole('button', { name: 'Review each value' }).click();
    await radius.getByRole('button', { name: 'Rounder (1.25)' }).click();
    const radiusProposal = page.getByTestId('proposal-radius');
    await expect(radiusProposal).toBeVisible();
    await expect(radiusProposal).toHaveCSS('border-top-width', '0px');
  });
});
