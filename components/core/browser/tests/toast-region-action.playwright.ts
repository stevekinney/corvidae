/// <reference lib="dom" />
/**
 * COR-3578: a notification's action is a quiet filled button, not an underlined link: the same on
 * every tone, in light and dark, readable on its own tint at rest, hovered and pressed, and edged
 * where forced colours drop the tint. The tone is read by switching the toast's variant attribute,
 * which is all the stylesheet keys on.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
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
      edge: style.borderTopColor,
      shape: `${style.paddingInlineStart} ${style.paddingInlineEnd} ${style.borderTopLeftRadius}`,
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
    // Cinder's own button shape: a button's side padding, and corners of half the painted height,
    // which is a pill on one line.
    const { shape } = await readAction(action);
    expect(shape).toBe('12px 12px 16px');
    // The four tones really were four chips.
    expect(chips.size).toBe(tones.length);

    await page.emulateMedia({ colorScheme, forcedColors: 'active' });
    const forced = await readAction(action);
    expect(forced.border).toBe('1px solid');
    // Forced colours keep a hover and a press that read apart from rest.
    await action.hover();
    const forcedHover = await readAction(action);
    await page.mouse.down();
    const forcedPress = await readAction(action);
    await page.mouse.move(0, 0);
    await page.mouse.up();
    expect(forcedHover.edge).not.toBe(forced.edge);
    expect(forcedPress.fill).not.toBe(forced.fill);
  });
}

test.describe('on a touch phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a short action is drawn at its painted height and answers over 44px both ways', async ({
    page,
  }) => {
    await page.goto(fixtureRoute('toast-region'), { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Keep open after action' }).click();
    const toast = page.locator('.cinder-toast', { hasText: 'Syncing in the background' });
    await toast.evaluate((element) =>
      Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    const read = await toast.getByRole('button', { name: 'Pause' }).evaluate((element) => {
      // A two-letter label, so the drawn button is narrower than the target.
      element.textContent = 'OK';
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const answers = (left: number, top: number) =>
        document.elementFromPoint(left, top) === element;
      return {
        drawn: box.height,
        narrow: box.width < 44,
        answers: [answers(x, y - 21), answers(x, y + 21), answers(x - 21, y), answers(x + 21, y)],
      };
    });

    expect(read).toEqual({ drawn: 32, narrow: true, answers: [true, true, true, true] });
  });
});

test('at 320 a long label wraps and leaves the message a readable column', async ({ page }) => {
  await resizeAndSettle(page, { width: 320, height: 640 });
  await page.goto(fixtureRoute('toast-region'), { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Keep open after action' }).click();
  // The only toast, found without its words, which the readings below replace.
  const toast = page.locator('.cinder-toast');
  const read = await toast.evaluate((element) => {
    const message = element.querySelector<HTMLElement>('.cinder-toast__message')!;
    const action = element.querySelector<HTMLElement>('.cinder-toast__action')!;
    message.textContent =
      'The workflow could not save the draft you asked for, so nothing was changed.';
    action.textContent = 'Restore the previous version';
    return {
      message: message.getBoundingClientRect().width,
      action: action.getBoundingClientRect().height,
      overflow: element.scrollWidth - element.clientWidth,
    };
  });

  expect(read.message).toBeGreaterThanOrEqual(80);
  expect(read.action).toBeGreaterThan(32);
  expect(read.overflow).toBe(0);

  // Beside a pending toast's spinner, a one-word label stays on its line rather than breaking.
  const pending = await toast.evaluate((element) => {
    const spinner = document.createElement('span');
    spinner.className = 'cinder-toast__spinner';
    element.querySelector('.cinder-toast__message')!.before(spinner);
    const action = element.querySelector<HTMLElement>('.cinder-toast__action')!;
    action.textContent = 'Cancel';
    return {
      action: action.getBoundingClientRect().height,
      overflow: element.scrollWidth - element.clientWidth,
    };
  });

  expect(pending).toEqual({ action: 32, overflow: 0 });
});
