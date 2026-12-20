/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';

import {
  fixtureRoute,
  setFixtureWidth,
} from '../../../../testing/testing/src/playwright/layout-fixture.ts';

function background(row: Locator, pseudo?: '::after'): Promise<string> {
  return row.evaluate(
    (node, pseudoElement) => getComputedStyle(node, pseudoElement).backgroundColor,
    pseudo,
  );
}

function firstCellLuminance(cell: Locator) {
  return cell.evaluate((node) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Expected a 2D canvas context');

    // Paint the resolved CSS colors back to front so the translucent tint is measured
    // over the table fill, or over the page fill when a stacked card has no fill.
    const layers: string[] = [];
    for (let element: Element | null = node; element; element = element.parentElement) {
      if (element.matches('[data-cinder-stack-card] .cinder-table__row')) {
        layers.push(getComputedStyle(element, '::after').backgroundColor);
      }
      layers.push(getComputedStyle(element).backgroundColor);
    }

    const paint = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };

    const luminance = () => {
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
      const linear = (channel: number) => {
        const srgb = channel / 255;
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(red!) + 0.7152 * linear(green!) + 0.0722 * linear(blue!);
    };

    paint('#fff');
    for (const layer of layers.toReversed()) paint(layer);
    const fill = luminance();
    paint(getComputedStyle(node).color);
    return { fill, text: luminance() };
  });
}

function contrast(first: number, second: number): number {
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

for (const width of [1280, 320, 375]) {
  test.describe(`current rows at ${width}px`, () => {
    const hasTouch = width < 1280;
    test.use({ viewport: { width, height: 900 }, hasTouch });

    for (const colorScheme of ['light', 'dark'] as const) {
      test(`current Table rows match open DataTable rows and stay readable in ${colorScheme}`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme });
        await page.goto(`${fixtureRoute('table')}&current=1`, { waitUntil: 'load' });
        await page
          .locator('html')
          .evaluate((node, theme) => node.setAttribute('data-theme', theme), colorScheme);
        const plainTable = page.getByTestId('plain-current');
        const current = plainTable.locator('[data-cinder-current]');
        const open = page.getByTestId('data-open').locator('[data-cinder-open]');
        await expect(current).toHaveAttribute('aria-current', 'true');
        const tint = await background(open);
        expect(tint).not.toBe('rgba(0, 0, 0, 0)');
        expect(await background(current)).toBe(tint);

        const stackedTable = page.getByTestId('stacked-current');
        await setFixtureWidth(stackedTable, 'min(100%, 300px)');
        const stacked = stackedTable.locator('[data-cinder-stack-card] [data-cinder-current]');
        await expect(stacked).toBeVisible();
        expect(await background(stacked, '::after')).toBe(tint);
        expect(await background(stacked)).toBe('rgba(0, 0, 0, 0)');

        for (const [layout, row] of [
          ['table', current],
          ['stacked card', stacked],
        ] as const) {
          const plain = row.locator('+ .cinder-table__row');
          const tintedCell = await firstCellLuminance(row.locator('td').first());
          const plainCell = await firstCellLuminance(plain.locator('td').first());
          expect(
            contrast(tintedCell.fill, plainCell.fill),
            `${layout} row tint`,
          ).toBeGreaterThanOrEqual(1.15);
          expect(
            contrast(tintedCell.text, tintedCell.fill),
            `${layout} first cell text`,
          ).toBeGreaterThanOrEqual(4.5);
        }

        if (!hasTouch) {
          await current.hover();
          expect(await background(current)).toBe(tint);
          await stacked.hover();
          expect(await background(stacked, '::after')).toBe(tint);
        }
        await open.focus();
        await expect(open).toBeFocused();
        expect(await background(open)).toBe(tint);
      });
    }
  });
}
