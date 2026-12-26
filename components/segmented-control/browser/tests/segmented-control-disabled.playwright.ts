/// <reference lib="dom" />
import { THEME_STORAGE_KEY } from '@lostgradient/testing';
import { expect, test, type Locator, type Page } from '@playwright/test';

import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const CONTROL_IDS = [
  'disabled-attached',
  'disabled-detached',
  'disabled-small',
  'disabled-tablist',
  'disabled-navigation',
] as const;
const OPTION = '.cinder-segmented-control-option';
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

// Pinned Chromium measurements for the shipped compact controls on 901a990ec5.
// Each group has its rectangle followed by the rectangles of its three options.
// Historical measurements predating the compact controls remain in the delivery evidence.
const BASE_RECTS = {
  320: [
    // Attached
    [8, 35.5, 154.359375, 32],
    [9, 36.5, 46.59375, 30],
    [57.59375, 36.5, 46.078125, 30],
    [105.671875, 36.5, 55.6875, 30],
    // Detached
    [8, 111, 138.359375, 32],
    [8, 111, 40.59375, 32],
    [52.59375, 111, 40.078125, 32],
    [96.671875, 111, 49.6875, 32],
    // Small
    [8, 186.5, 144.5, 28],
    [9, 187.5, 44.859375, 26],
    [53.859375, 187.5, 44.390625, 26],
    [98.25, 187.5, 53.25, 26],
    // Tablist
    [8, 258, 148.359375, 30],
    [8, 258, 46.59375, 30],
    [54.59375, 258, 46.078125, 30],
    [100.671875, 258, 55.6875, 30],
    // Navigation
    [8, 331.5, 150.359375, 32],
    [9, 332.5, 46.59375, 30],
    [55.59375, 332.5, 46.078125, 30],
    [101.671875, 332.5, 55.6875, 30],
    // Following content
    [8, 379.5, 343, 21],
  ],
  375: [
    // Attached
    [9.375, 36.875, 154.359375, 32],
    [10.375, 37.875, 46.59375, 30],
    [58.96875, 37.875, 46.078125, 30],
    [107.046875, 37.875, 55.6875, 30],
    // Detached
    [9.375, 112.375, 138.359375, 32],
    [9.375, 112.375, 40.59375, 32],
    [53.96875, 112.375, 40.078125, 32],
    [98.046875, 112.375, 49.6875, 32],
    // Small
    [9.375, 187.875, 144.5, 28],
    [10.375, 188.875, 44.859375, 26],
    [55.234375, 188.875, 44.390625, 26],
    [99.625, 188.875, 53.25, 26],
    // Tablist
    [9.375, 259.375, 148.359375, 30],
    [9.375, 259.375, 46.59375, 30],
    [55.96875, 259.375, 46.078125, 30],
    [102.046875, 259.375, 55.6875, 30],
    // Navigation
    [9.375, 332.875, 150.359375, 32],
    [10.375, 333.875, 46.59375, 30],
    [56.96875, 333.875, 46.078125, 30],
    [103.046875, 333.875, 55.6875, 30],
    // Following content
    [9.375, 380.875, 343, 21],
  ],
  1280: [
    // Attached
    [24, 51.5, 154.359375, 32],
    [25, 52.5, 46.59375, 30],
    [73.59375, 52.5, 46.078125, 30],
    [121.671875, 52.5, 55.6875, 30],
    // Detached
    [24, 127, 138.359375, 32],
    [24, 127, 40.59375, 32],
    [68.59375, 127, 40.078125, 32],
    [112.671875, 127, 49.6875, 32],
    // Small
    [24, 202.5, 144.5, 28],
    [25, 203.5, 44.859375, 26],
    [69.859375, 203.5, 44.390625, 26],
    [114.25, 203.5, 53.25, 26],
    // Tablist
    [24, 274, 148.359375, 30],
    [24, 274, 46.59375, 30],
    [70.59375, 274, 46.078125, 30],
    [116.671875, 274, 55.6875, 30],
    // Navigation
    [24, 347.5, 150.359375, 32],
    [25, 348.5, 46.59375, 30],
    [71.59375, 348.5, 46.078125, 30],
    [117.671875, 348.5, 55.6875, 30],
    // Following content
    [24, 395.5, 343, 21],
  ],
} as const;

function readContrast(option: Locator) {
  return option.evaluate((element) => {
    const { color, backgroundColor } = getComputedStyle(element);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Cannot sample rendered colors without a 2D canvas');

    // The canvas converts computed OKLCH colors to sRGB pixels.
    const sample = (paint: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = paint;
      context.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
      const linear = (channel: number) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return {
        alpha,
        luminance: 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue),
      };
    };
    // An unavailable idle choice paints no fill of its own (a filled chip beside the raised pill
    // read as a second chosen segment), so its text is judged against what shows behind it: the
    // nearest ancestor that paints.
    let behind = backgroundColor;
    for (
      let ancestor = element.parentElement;
      ancestor !== null && sample(behind).alpha === 0;
      ancestor = ancestor.parentElement
    ) {
      behind = getComputedStyle(ancestor).backgroundColor;
    }
    const fill = sample(behind);
    const text = sample(color);
    return {
      backgroundColor,
      color,
      fillAlpha: fill.alpha,
      textAlpha: text.alpha,
      ratio:
        (Math.max(fill.luminance, text.luminance) + 0.05) /
        (Math.min(fill.luminance, text.luminance) + 0.05),
    };
  });
}

/** A system color as this browser computes it. */
function systemColor(page: Page, name: string): Promise<string> {
  return page.evaluate((color) => {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = color;
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, name);
}

// COR-3624: in forced colors a disabled label was drawn in the ordinary text color.
for (const theme of ['light', 'dark'] as const) {
  test(`every disabled label is GrayText in ${theme} forced colors`, async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active', colorScheme: theme });
    await page.goto(`${fixtureRoute('segmented-control')}&forcedDisabled=1`, { waitUntil: 'load' });
    await expect(page.getByTestId('forced-divided')).toBeVisible();
    const gray = await systemColor(page, 'GrayText');
    const canvas = await systemColor(page, 'Canvas');
    const highlight = await systemColor(page, 'Highlight');
    const text = await systemColor(page, 'CanvasText');
    expect(gray).not.toBe(text);
    await expect(page.locator('#forced-divided-stacked-idle')).toHaveAttribute(
      'data-cinder-orientation',
      'vertical',
    );

    for (const divided of ['divided', 'undivided']) {
      const column = page.getByTestId(`forced-${divided}`);
      const disabled = column.locator(`${OPTION}:is(:disabled, [aria-disabled='true'])`);
      expect(await disabled.count()).toBeGreaterThan(14);
      for (const option of await disabled.all()) {
        await expect(option, await option.evaluate((e) => e.parentElement!.id)).toHaveCSS(
          'color',
          gray,
        );
      }
      // An enabled, idle label is untouched.
      await expect(column.locator(`#forced-${divided}-attached-idle ${OPTION}`).nth(2)).toHaveCSS(
        'color',
        text,
      );

      // The disabled option that is also the choice still reads as the choice.
      for (const shape of ['attached', 'detached', 'stacked', 'wholly', 'navigation']) {
        const chosen = column.locator(`#forced-${divided}-${shape}-chosen ${OPTION}`).nth(1);
        await expect(chosen, shape).toHaveCSS('background-color', canvas);
        await expect(chosen, shape).toHaveCSS('outline-style', 'solid');
        await expect(chosen, shape).toHaveCSS('outline-color', gray);
      }
      // A tablist marks its choice with its bar, enabled or disabled.
      for (const [id, index, color] of [
        ['idle', 0, highlight],
        ['chosen', 1, gray],
      ] as const) {
        expect(
          await column
            .locator(`#forced-${divided}-tablist-${id} ${OPTION}`)
            .nth(index)
            .evaluate((element) => getComputedStyle(element, '::after').backgroundColor),
          id,
        ).toBe(color);
      }

      // Focus still shows on a disabled choice.
      await page.keyboard.press('Tab');
      for (const shape of ['attached', 'detached', 'stacked', 'tablist']) {
        const chosen = column.locator(`#forced-${divided}-${shape}-chosen ${OPTION}`).nth(1);
        await chosen.focus();
        await expect(chosen, shape).toHaveCSS('outline-style', 'solid');
        await expect(chosen, shape).toHaveCSS('outline-color', highlight);
      }
    }
  });
}

for (const width of [320, 375, 1280] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`${width}px in ${theme}`, () => {
      test.use({
        viewport: { width, height: 800 },
        hasTouch: width !== 1280,
        isMobile: width !== 1280,
        colorScheme: theme,
      });

      test('preserves layout and shows which choices are unavailable', async ({
        page,
      }, testInfo) => {
        await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
          THEME_STORAGE_KEY,
          theme,
        ] as const);
        await page.goto(`${fixtureRoute('segmented-control')}&disabled=1`, { waitUntil: 'load' });
        await expect(page.getByTestId('disabled-column')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-cinder-theme', theme);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const pointer = width === 1280 ? 'fine' : 'coarse';
        expect(
          await page.evaluate((kind) => matchMedia(`(pointer: ${kind})`).matches, pointer),
        ).toBe(true);

        const geometry = await page.evaluate(
          ({ ids, optionSelector }) => {
            const rect = (element: Element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return [x, y, width, height];
            };
            const controls = ids.flatMap((id) => {
              const control = document.getElementById(id);
              if (!control) throw new Error(`Missing control ${id}`);
              const options = Array.from(control.querySelectorAll(optionSelector));
              if (options.length !== 3) throw new Error(`Expected three options in ${id}`);
              return [control, ...options].map(rect);
            });
            const following = document.querySelector('[data-testid="disabled-following"]');
            if (!following) throw new Error('Missing following content');
            return [...controls, rect(following)];
          },
          { ids: CONTROL_IDS, optionSelector: OPTION },
        );
        await testInfo.attach('geometry', {
          body: JSON.stringify({ width, theme, geometry }),
          contentType: 'application/json',
        });
        expect(geometry).toHaveLength(BASE_RECTS[width].length);
        geometry.forEach((rect, index) => {
          rect.forEach((coordinate, axis) => {
            expect
              .soft(
                Math.abs(coordinate - BASE_RECTS[width][index]![axis]!),
                `Rectangle ${index}, ${['x', 'y', 'width', 'height'][axis]} is ${coordinate}`,
              )
              .toBeLessThanOrEqual(0.5);
          });
        });

        if (width === 375 || width === 1280) {
          const name = `segmented-control-disabled-${width}-${theme}`;
          const path = testInfo.outputPath(`${name}.png`);
          await page.screenshot({ path, animations: 'disabled' });
          await testInfo.attach(name, { path, contentType: 'image/png' });
        }

        const contrasts = [];
        for (const id of ['disabled-attached', 'disabled-detached', 'disabled-small']) {
          const options = page.locator(`#${id} ${OPTION}`);
          const disabled = options.nth(1);
          const idle = options.nth(2);
          await expect(disabled).toBeDisabled();
          await expect(idle).toBeEnabled();
          await expect(idle).toHaveCSS('background-color', TRANSPARENT);
          const contrast = await readContrast(disabled);
          contrasts.push({ id, ...contrast });

          // The neighboring enabled action still owns the top, middle and bottom of its hit area.
          expect(
            await idle.evaluate((element) => {
              const { left, top, width, height } = element.getBoundingClientRect();
              return [top + 1, top + height / 2, top + height - 1].every((y) =>
                element.contains(document.elementFromPoint(left + width / 2, y)),
              );
            }),
            `${id} enabled idle hit area`,
          ).toBe(true);
        }
        await testInfo.attach('disabled-text-contrast', {
          body: JSON.stringify({ width, theme, contrasts }),
          contentType: 'application/json',
        });
        for (const { id, fillAlpha, textAlpha, ratio } of contrasts) {
          expect(fillAlpha, id).toBe(255);
          expect(textAlpha, id).toBe(255);
          expect(
            ratio,
            `${id} ${theme} rendered contrast: ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(3);
        }

        for (const id of ['disabled-tablist', 'disabled-navigation']) {
          const excluded = page.locator(`#${id} ${OPTION}`).nth(1);
          await expect(excluded).toHaveAttribute('aria-disabled', 'true');
          await expect(excluded).toHaveCSS('background-color', TRANSPARENT);
        }

        const selected = page.locator(`#disabled-small ${OPTION}`).first();
        const enabledSelected = page.locator(`#disabled-attached ${OPTION}`).first();
        await expect(selected).toHaveAttribute('aria-disabled', 'true');
        await expect(selected).toBeChecked();
        const selectedBackground = await enabledSelected.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        );
        // A disabled chosen segment keeps its place but not its lift: it takes the flat disabled
        // fill, never the raised pill an enabled chosen segment wears.
        const disabledSelectedBackground = await selected.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        );
        expect(disabledSelectedBackground).not.toBe(TRANSPARENT);
        expect(disabledSelectedBackground).not.toBe(selectedBackground);

        if (width === 1280) {
          const attached = page.locator(`#disabled-attached ${OPTION}`);
          const native = attached.nth(1);
          await page.keyboard.press('Tab');
          await enabledSelected.focus();
          await expect(enabledSelected).toBeFocused();
          await page.keyboard.press('Tab');
          await expect(attached.nth(2)).toBeFocused();
          await expect(native).toHaveAttribute('disabled', '');
          await native.focus();
          await expect(native).not.toBeFocused();

          const restingShadow = await selected.evaluate(
            (element) => getComputedStyle(element).boxShadow,
          );
          await selected.focus();
          await expect(selected).toBeFocused();
          await expect(selected).toHaveCSS('background-color', disabledSelectedBackground);
          await expect(selected).not.toHaveCSS('box-shadow', restingShadow);
          await expect(selected).not.toHaveCSS('box-shadow', 'none');
        }
      });
    });
  }
}
