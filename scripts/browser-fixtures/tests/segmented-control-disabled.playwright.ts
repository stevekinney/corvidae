/// <reference lib="dom" />
/**
 * COR-2853: a disabled option of a `SegmentedControl` reads as disabled at a glance. An idle option
 * that is not chosen, native `disabled` or `aria-disabled="true"`, draws `--cinder-fill-disabled`
 * as a flat chip behind its disabled text, in the attached and the detached horizontal forms. A
 * tab list and a navigation keep a text-only disabled option, and the change moves nothing: the
 * face is a background, so no rect changes.
 *
 * Measured on the `segmented-control` assertion fixture with `?disabled=1`, which leaves the
 * default fixture's baselines alone: a 343px column of an attached `md` control with a disabled
 * option in the middle, a detached `md` control, an attached `sm` control with a disabled option
 * and a disabled selected option, a tab list and a navigation.
 *
 * The contrast of the disabled text on the fill is computed from the two rendered colours (a
 * canvas resolves `oklch()` and `light-dark()` results to sRGB), and the spec asserts the 3:1 floor
 * `tokens.md` states for disabled UI. It prints the ratios it measured, so a failure names them
 * instead of loosening the floor.
 */

import { THEME_STORAGE_KEY, themeContextOptions } from '@lostgradient/testing';
import { expect, test, type Page } from '@playwright/test';

import { fixtureRoute } from './layout-fixture.ts';

const TRANSPARENT = 'rgba(0, 0, 0, 0)';
/** The pixel tolerance for a rect the change must not move. */
const TOLERANCE = 0.5;

type OptionFace = { text: string; background: string; color: string; track: string };

async function openDisabled(page: Page, width: number, theme?: 'light' | 'dark'): Promise<void> {
  if (theme !== undefined) {
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
      THEME_STORAGE_KEY,
      theme,
    ] as const);
  }
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixtureRoute('segmented-control')}&disabled=1`, { waitUntil: 'load' });
  await page.getByTestId('disabled-column').waitFor({ state: 'visible' });
}

/** The computed face of the option named `name` in the control `id`. */
function optionFace(page: Page, id: string, name: string): Promise<OptionFace> {
  return page.evaluate(
    ([controlId, optionName]) => {
      const strip = document.getElementById(controlId);
      const option = Array.from(
        strip?.querySelectorAll<HTMLElement>('.cinder-segmented-control-option') ?? [],
      ).find((candidate) => candidate.textContent?.trim() === optionName);
      if (!strip || !option) throw new Error(`${controlId} has no option ${optionName}.`);
      const style = getComputedStyle(option);
      return {
        text: optionName,
        background: style.backgroundColor,
        color: style.color,
        track: getComputedStyle(strip).backgroundColor,
      };
    },
    [id, name] as const,
  );
}

/** Relative luminance of each colour composited over the next, painted in order over white. */
function contrastRatio(page: Page, layers: string[], text: string): Promise<number> {
  return page.evaluate(
    ([paintedLayers, textColour]) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context === null) throw new Error('No 2D canvas.');
      const read = (colours: readonly string[]): [number, number, number] => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, 1, 1);
        for (const colour of colours) {
          context.fillStyle = colour;
          context.fillRect(0, 0, 1, 1);
        }
        const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
        return [red, green, blue];
      };
      const luminance = ([red, green, blue]: readonly [number, number, number]): number => {
        const linear = (channel: number): number => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
      };
      const background = luminance(read(paintedLayers));
      const foreground = luminance(read([...paintedLayers, textColour]));
      const [lighter, darker] = [
        Math.max(background, foreground),
        Math.min(background, foreground),
      ];
      return (lighter + 0.05) / (darker + 0.05);
    },
    [layers, text] as const,
  );
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme at 1280px`, () => {
    test.use(themeContextOptions(theme));

    test('a disabled option draws a fill an idle option does not', async ({ page }) => {
      await openDisabled(page, 1280, theme);
      const cases = [
        { id: 'segmented-disabled-attached-md', disabled: 'Paused', idle: 'Done' },
        { id: 'segmented-disabled-detached-md', disabled: 'Paused', idle: 'Done' },
        // In the attached `sm` control "Paused" is the disabled selected option; "Done" is the
        // disabled idle one and "Failed" the enabled idle one.
        { id: 'segmented-disabled-attached-sm', disabled: 'Done', idle: 'Failed' },
      ];
      for (const { id, disabled, idle } of cases) {
        const face = await optionFace(page, id, disabled);
        const idleFace = await optionFace(page, id, idle);
        expect(idleFace.background, `${id}: an idle option is transparent`).toBe(TRANSPARENT);
        expect(face.background, `${id}: the disabled option has a fill`).not.toBe(TRANSPARENT);
        expect(face.background, `${id}: the fill differs from idle`).not.toBe(idleFace.background);
      }
    });

    test('the disabled text on its fill clears 3:1', async ({ page }) => {
      await openDisabled(page, 1280, theme);
      const measured: string[] = [];
      for (const [id, name] of [
        ['segmented-disabled-attached-md', 'Paused'],
        ['segmented-disabled-detached-md', 'Paused'],
        ['segmented-disabled-attached-sm', 'Done'],
      ] as const) {
        const face = await optionFace(page, id, name);
        const ratio = await contrastRatio(page, [face.track, face.background], face.color);
        measured.push(`${id} ${theme} ${ratio.toFixed(2)}:1`);
        expect(ratio, measured.join('; ')).toBeGreaterThanOrEqual(3);
      }
    });

    test('a disabled selected option keeps its pill, and the tab and the link stay text-only', async ({
      page,
    }) => {
      await openDisabled(page, 1280, theme);
      const selected = await optionFace(page, 'segmented-disabled-attached-sm', 'Paused');
      await expect(
        page.locator('#segmented-disabled-attached-sm [data-cinder-selected]'),
      ).toHaveAttribute('aria-disabled', 'true');
      // The chosen-but-disabled option draws the selected pill (a raised surface), not the flat
      // chip an idle disabled option wears: the two differ.
      const idleDisabled = await optionFace(page, 'segmented-disabled-attached-sm', 'Done');
      expect(selected.text).toBe('Paused');
      expect(selected.background).not.toBe(TRANSPARENT);
      expect(selected.background).not.toBe(idleDisabled.background);

      const tab = await optionFace(page, 'segmented-disabled-tablist', 'Paused');
      expect(tab.background, 'a disabled tab stays transparent').toBe(TRANSPARENT);
      const link = await optionFace(page, 'segmented-disabled-navigation', 'Paused');
      expect(link.background, 'a disabled navigation option stays transparent').toBe(TRANSPARENT);
    });
  });
}

type Layout = {
  controlHeights: Record<string, number>;
  optionHeights: Record<string, number[]>;
  /** The distance from each control's bottom edge to the next control's top edge. */
  gaps: number[];
  scrollHeights: number[];
  clientHeights: number[];
};

const CONTROL_IDS = [
  'segmented-disabled-attached-md',
  'segmented-disabled-detached-md',
  'segmented-disabled-attached-sm',
  'segmented-disabled-tablist',
  'segmented-disabled-navigation',
] as const;

/**
 * The painted heights the control tiers hold (`foundation.css`), at every pointer: an attached
 * `md` control is 32px with 30px options, `sm` is 28px with 26px options, a detached option takes
 * the full step, and a tab list has no frame, so its options are the control.
 */
const EXPECTED_HEIGHTS = {
  'segmented-disabled-attached-md': { control: 32, option: 30 },
  'segmented-disabled-detached-md': { control: 32, option: 32 },
  'segmented-disabled-attached-sm': { control: 28, option: 26 },
  'segmented-disabled-tablist': { control: 30, option: 30 },
  'segmented-disabled-navigation': { control: 32, option: 30 },
} as const;
/**
 * The distance from one control's bottom edge to the next control's top edge, measured on the
 * unchanged base (CI run 46302274305): the fixture's 16px column gap plus the next control's
 * visible label row (a 19.5px line and the container's 8px gap), the container's own block
 * padding and negative margin cancelling.
 */
const COLUMN_GAP = 43.5;

function readLayout(page: Page): Promise<Layout> {
  return page.evaluate((ids) => {
    const controls = ids.map((id) => {
      const element = document.getElementById(id);
      if (element === null) throw new Error(`${id} is missing.`);
      return element;
    });
    const rects = controls.map((control) => control.getBoundingClientRect());
    const containers = controls.map((control) => {
      const container = control.closest('.cinder-segmented-control-container');
      if (!(container instanceof HTMLElement)) throw new Error('No container.');
      return container;
    });
    return {
      controlHeights: Object.fromEntries(ids.map((id, index) => [id, rects[index]!.height])),
      optionHeights: Object.fromEntries(
        ids.map((id, index) => [
          id,
          Array.from(
            controls[index]!.querySelectorAll<HTMLElement>('.cinder-segmented-control-option'),
          ).map((option) => option.getBoundingClientRect().height),
        ]),
      ),
      gaps: rects.slice(1).map((rect, index) => rect.top - rects[index]!.bottom),
      scrollHeights: containers.map((container) => container.scrollHeight),
      clientHeights: containers.map((container) => container.clientHeight),
    };
  }, CONTROL_IDS);
}

/**
 * The face is a background, so nothing may move. The pinned values are the heights the control
 * tiers hold and the column's gap: the same values as at the base, because the change adds no
 * size, border or spacing. Each control also keeps its container's box (no vertical scroll range).
 */
function expectLayoutUnchanged(layout: Layout, where: string): void {
  for (const id of CONTROL_IDS) {
    const expected = EXPECTED_HEIGHTS[id];
    expect(
      Math.abs((layout.controlHeights[id] ?? 0) - expected.control),
      `${where} ${id} control height ${layout.controlHeights[id]}`,
    ).toBeLessThanOrEqual(TOLERANCE);
    for (const height of layout.optionHeights[id] ?? []) {
      expect(
        Math.abs(height - expected.option),
        `${where} ${id} option height ${height}`,
      ).toBeLessThanOrEqual(TOLERANCE);
    }
  }
  for (const gap of layout.gaps) {
    expect(Math.abs(gap - COLUMN_GAP), `${where} gap ${gap}`).toBeLessThanOrEqual(TOLERANCE);
  }
  layout.scrollHeights.forEach((scrollHeight, index) => {
    expect(scrollHeight, `${where} container ${index} scrolls vertically`).toBeLessThanOrEqual(
      (layout.clientHeights[index] ?? 0) + 1,
    );
  });
}

test.describe('layout is unchanged', () => {
  test('at 320px', async ({ page }) => {
    await openDisabled(page, 320);
    expectLayoutUnchanged(await readLayout(page), '320px');
  });

  test('at 1280px with a fine pointer', async ({ page }) => {
    await openDisabled(page, 1280);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    expectLayoutUnchanged(await readLayout(page), '1280px');
  });

  test.describe('at 375px with touch', () => {
    test.use({ hasTouch: true, isMobile: true });

    test('painted heights hold under a coarse pointer', async ({ page }) => {
      await openDisabled(page, 375);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      expectLayoutUnchanged(await readLayout(page), '375px touch');
    });
  });
});

test('a native disabled option is not focusable and the selected aria-disabled one keeps its ring', async ({
  page,
}) => {
  await openDisabled(page, 1280);
  const native = page.locator('#segmented-disabled-attached-md').getByRole('radio', {
    name: 'Paused',
  });
  await expect(native).toBeDisabled();
  await expect(native).not.toBeFocused();
  const selected = page
    .locator('#segmented-disabled-attached-sm')
    .getByRole('radio', { name: 'Paused' });
  await expect(selected).toHaveAttribute('aria-disabled', 'true');
  // A key press first, so the programmatic focus below matches `:focus-visible` as a keyboard
  // user's would.
  await page.keyboard.press('Tab');
  await selected.focus();
  await expect(selected).toBeFocused();
  const shadow = await selected.evaluate((element) => getComputedStyle(element).boxShadow);
  expect(shadow, 'the focus ring is drawn').not.toBe('none');
});
