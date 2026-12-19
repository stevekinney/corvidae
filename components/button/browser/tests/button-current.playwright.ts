/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

const variants = ['secondary', 'soft', 'ghost', 'ghost-accent', 'soft-danger', 'ghost-danger'];

function currentButton(fixture: Locator, variant: string): Locator {
  return fixture.getByRole('button', { name: `Under review (${variant})`, exact: true });
}

async function resolvedBackground(button: Locator, token: string): Promise<string> {
  return button.evaluate((node, tokenName) => {
    const sample = document.createElement('span');
    sample.style.backgroundColor = `var(${tokenName})`;
    node.append(sample);
    const resolved = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return resolved;
  }, token);
}

async function textContrast(button: Locator): Promise<number> {
  return button.evaluate((node) => {
    // Canvas converts the resolved OKLCH colors to sRGB for the WCAG luminance calculation.
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Missing 2D canvas context');
    const paint = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const channels = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3), (value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    };
    const style = getComputedStyle(node);
    const surface = document.createElement('span');
    surface.style.backgroundColor = 'var(--cinder-surface)';
    node.append(surface);
    paint(getComputedStyle(surface).backgroundColor);
    surface.remove();
    const background = paint(style.backgroundColor);
    const foreground = paint(style.color);
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
}

test.describe('current Button', () => {
  for (const { width, hasTouch } of [
    { width: 1280, hasTouch: false },
    { width: 375, hasTouch: true },
  ]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test.describe(`${width}px ${colorScheme}`, () => {
        test.use({ viewport: { width, height: 812 }, hasTouch, colorScheme });

        test('keeps a legible current tint on hover', async ({ page }, testInfo) => {
          await page.addInitScript(
            (theme) => localStorage.setItem('browser-fixture-theme', theme),
            colorScheme,
          );
          await page.goto(`${fixtureRoute('button')}&current=1`, { waitUntil: 'load' });
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
          const fixture = page.getByTestId('button-current');
          await expect(fixture.locator('button[aria-current="true"]')).toHaveCount(6);
          for (const variant of variants) {
            const button = currentButton(fixture, variant);
            await expect(button).toBeInViewport({ ratio: 1 });
            const token = variant.endsWith('-danger')
              ? '--cinder-status-danger-background'
              : '--cinder-selected-background';
            const background = await resolvedBackground(button, token);
            expect(background).not.toBe('rgba(0, 0, 0, 0)');
            await expect(button).toHaveCSS('background-color', background);
            await expect(button).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
            await expect(button).toHaveCSS('cursor', 'default');
            expect(await textContrast(button), variant).toBeGreaterThanOrEqual(4.5);
          }
          await testInfo.attach('current button variants', {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
          for (const variant of variants) {
            const button = currentButton(fixture, variant);
            const background = await button.evaluate(
              (node) => getComputedStyle(node).backgroundColor,
            );
            await button.hover();
            expect(
              await button.evaluate(async (node) => {
                await Promise.all(node.getAnimations().map((animation) => animation.finished));
                return getComputedStyle(node).backgroundColor;
              }),
            ).toBe(background);
          }
        });
      });
    }
  }

  test('shows a keyboard focus ring and gives the pressed face precedence', async ({ page }) => {
    await page.goto(`${fixtureRoute('button')}&current=1`, { waitUntil: 'load' });
    const fixture = page.getByTestId('button-current');
    await expect(fixture).toBeVisible();
    for (const variant of variants) {
      const button = currentButton(fixture, variant);
      await page.keyboard.press('Tab');
      await expect(button).toBeFocused();
      await expect(button).not.toHaveCSS('box-shadow', 'none');
    }
    const button = currentButton(fixture, 'soft');
    await button.evaluate((node) => node.setAttribute('aria-pressed', 'true'));
    await expect(button).toHaveCSS(
      'background-color',
      await resolvedBackground(button, '--cinder-accent-solid'),
    );
    await expect(button).toHaveCSS('cursor', 'pointer');
  });

  test('keeps a visible edge under forced colors', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.goto(`${fixtureRoute('button')}&current=1`, { waitUntil: 'load' });
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    for (const variant of variants) {
      const button = currentButton(page.getByTestId('button-current'), variant);
      await expect(button).toBeVisible();
      await expect(button).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    }
  });
});
