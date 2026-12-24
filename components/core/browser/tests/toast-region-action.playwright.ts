/// <reference lib="dom" />
/**
 * COR-3578: a notification's action is a quiet filled button, not an underlined link: the same on
 * every tone, in light and dark, readable on its own tint at rest, hovered and pressed, and edged
 * where forced colours drop the tint. The tone is read by switching the toast's variant attribute,
 * which is all the stylesheet keys on.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator } from '@playwright/test';

const tones = ['info', 'success', 'warning', 'danger'] as const;

/** The action's computed style, and its text's contrast against the tint composited on the chip. */
function readAction(action: Locator) {
  return action.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (...colors: string[]): number[] => {
      context.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const luminance = (pixel: number[]): number => {
      const [red, green, blue] = pixel.slice(0, 3).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    };
    const style = getComputedStyle(element);
    const chip = getComputedStyle(element.closest('.cinder-toast')!).backgroundColor;
    const behind = paint(chip, style.backgroundColor);
    const text = luminance(paint(chip, style.backgroundColor, style.color));
    const ground = luminance(behind);
    return {
      decoration: style.textDecorationLine,
      tint: paint(style.backgroundColor)[3]! / 255,
      color: style.color,
      fill: style.backgroundColor,
      border: `${style.borderTopWidth} ${style.borderTopStyle}`,
      height: element.getBoundingClientRect().height,
      paintedHeight: Number.parseFloat(style.minHeight),
      chip,
      chipLuminance: luminance(paint(chip)),
      contrast: (Math.max(text, ground) + 0.05) / (Math.min(text, ground) + 0.05),
    };
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the action is one filled button on every tone, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    // The fixture host takes its theme from storage, not from the media query.
    await page.addInitScript((theme) => {
      localStorage.setItem('browser-fixture-theme', theme);
    }, colorScheme);
    await page.goto(fixtureRoute('toast-region'), { waitUntil: 'load' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await page.getByRole('button', { name: 'Keep open after action' }).click();
    const toast = page.locator('.cinder-toast', { hasText: 'Syncing in the background' });
    await expect(toast).toBeVisible();
    await toast.evaluate((element) =>
      Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    const action = toast.getByRole('button', { name: 'Pause' });

    const styles = new Set<string>();
    const chips = new Set<string>();
    for (const tone of tones) {
      await toast.evaluate((element, variant) => {
        element.setAttribute('data-cinder-variant', variant);
      }, tone);
      await page.mouse.move(0, 0);
      const rest = await readAction(action);
      await action.hover();
      const hovered = await readAction(action);
      await page.mouse.down();
      const pressed = await readAction(action);
      // Released off the button, so the action is never fired.
      await page.mouse.move(0, 0);
      await page.mouse.up();

      for (const [state, read] of Object.entries({ rest, hovered, pressed })) {
        console.log(`${colorScheme} ${tone} ${state}: ${read.contrast.toFixed(2)}:1`);
        expect(read.decoration, `${tone} ${state}`).toBe('none');
        expect(read.contrast, `${tone} ${state}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(rest.tint, tone).toBeGreaterThan(0.1);
      expect(hovered.tint, tone).toBeGreaterThan(rest.tint);
      expect(pressed.tint, tone).toBeGreaterThan(hovered.tint);
      expect(rest.height, tone).toBeCloseTo(rest.paintedHeight, 1);
      // The chip is inverse: dark on a light page, light on a dark one. Two themes, two sets of
      // numbers.
      expect(rest.chipLuminance < 0.3, `${tone} chip in ${colorScheme}`).toBe(
        colorScheme === 'light',
      );
      styles.add(`${rest.color} ${rest.fill} ${rest.border}`);
      chips.add(rest.chip);
    }
    expect([...styles]).toHaveLength(1);
    // The four tones really were four chips.
    expect(chips.size).toBe(tones.length);

    await page.emulateMedia({ colorScheme, forcedColors: 'active' });
    const forced = await readAction(action);
    expect(forced.border).toBe('1px solid');
  });
}

test.describe('on a touch phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the action is drawn at its painted height and answers over 44px', async ({ page }) => {
    await page.goto(fixtureRoute('toast-region'), { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Keep open after action' }).click();
    const toast = page.locator('.cinder-toast', { hasText: 'Syncing in the background' });
    await toast.evaluate((element) =>
      Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    const read = await toast.getByRole('button', { name: 'Pause' }).evaluate((element) => {
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const middle = box.top + box.height / 2;
      return {
        drawn: box.height,
        answersAbove: document.elementFromPoint(x, middle - 21) === element,
        answersBelow: document.elementFromPoint(x, middle + 21) === element,
      };
    });

    expect(read).toEqual({ drawn: 32, answersAbove: true, answersBelow: true });
  });
});
