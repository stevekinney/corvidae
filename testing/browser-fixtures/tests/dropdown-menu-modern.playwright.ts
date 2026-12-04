/// <reference lib="dom" />
/**
 * COR-2681: a Dropdown reads as a modern menu. On the `dropdown` fixture with `?checkable=1`, in
 * both themes, anchored at 1280px and docked as a bottom sheet at 375px: a hovered item stands
 * clearly off the menu, no item draws a hairline, a checkable group's label starts where its items'
 * text starts, and a row is 32px on a fine pointer.
 */

import { THEME_STORAGE_KEY, themeContextOptions } from '@lostgradient/testing';
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

/** WCAG contrast between two CSS colours, both painted opaque over white first. */
function contrastOf([first, second]: [string, string]): number {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const luminance = (color: string): number => {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    const channel = (value: number) => {
      const s = value / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
  };
  const [lighter, darker] = [luminance(first), luminance(second)].toSorted((a, b) => b - a);
  return (lighter! + 0.05) / (darker! + 0.05);
}

/** The left edge of an element's first non-empty text. */
function firstTextLeft(element: Element): number {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  });
  const range = document.createRange();
  range.selectNodeContents(walker.nextNode()!);
  return range.getClientRects()[0]!.left;
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme`, () => {
    test.use(themeContextOptions(theme));

    for (const { width, docked } of [
      { width: 1280, docked: false },
      { width: 375, docked: true },
    ]) {
      test(`at ${width}px the menu has compact rows, no dividers, a visible hover and one text edge`, async ({
        page,
      }) => {
        await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
          THEME_STORAGE_KEY,
          theme,
        ] as const);
        await resizeAndSettle(page, { width, height: 800 });
        await page.goto(`${fixtureRoute('dropdown')}&checkable=1`, { waitUntil: 'load' });
        await page.getByRole('button', { name: 'Namespace' }).click();
        const menu = page.getByRole('menu');
        const payments = menu.getByRole('menuitemradio', { name: 'payments' });
        await expect(payments).toBeVisible();
        if (docked) await expect(menu).toHaveAttribute('data-cinder-sheet', 'docked');
        else await expect(menu).not.toHaveAttribute('data-cinder-sheet', 'docked');

        // No item draws a hairline; only a Dropdown.Separator divides.
        const dividers = await menu
          .locator('.cinder-dropdown-item')
          .evaluateAll((rows) => rows.map((row) => getComputedStyle(row, '::after').content));
        for (const content of dividers) expect(content).toBe('none');

        // The group label's text starts where the first radio item's text starts.
        const labelLeft = await menu
          .locator('.cinder-dropdown-label')
          .first()
          .evaluate(firstTextLeft);
        const itemLeft = await menu
          .getByRole('menuitemradio', { name: 'default' })
          .evaluate(firstTextLeft);
        expect(Math.abs(labelLeft - itemLeft)).toBeLessThan(1);

        // In a group whose checkable items carry a leading icon, the label's text starts where the
        // items' text starts, past the icon (owner decision, 2026-11-28), not at the icon's edge.
        const columnsLabelLeft = await menu
          .locator('.cinder-dropdown-label', { hasText: 'Columns' })
          .evaluate(firstTextLeft);
        const branchLeft = await menu
          .getByRole('menuitemcheckbox', { name: 'Branch' })
          .evaluate(firstTextLeft);
        expect(Math.abs(columnsLabelLeft - branchLeft)).toBeLessThan(1);

        // A row is 32px on a fine pointer.
        if (!docked) {
          const height = await payments.evaluate((row) => row.getBoundingClientRect().height);
          expect(Math.abs(height - 32)).toBeLessThan(1);
        }

        // A hovered item stands clearly off the menu behind it. The fill transitions in, so the
        // reading waits for it to settle at or above the floor.
        await payments.hover();
        const hoverContrast = async () => {
          const colors = await payments.evaluate((row) => {
            const surface = row.closest('[role="menu"]')!;
            return [
              getComputedStyle(row).backgroundColor,
              getComputedStyle(surface).backgroundColor,
            ];
          });
          const hoverOverMenu = await page.evaluate(
            ([fill, surface]) => {
              // The fill may be translucent: paint it over the menu's own colour first.
              const canvas = document.createElement('canvas');
              canvas.width = 1;
              canvas.height = 1;
              const context = canvas.getContext('2d')!;
              context.fillStyle = surface;
              context.fillRect(0, 0, 1, 1);
              context.fillStyle = fill;
              context.fillRect(0, 0, 1, 1);
              const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
              return `rgb(${r}, ${g}, ${b})`;
            },
            colors as [string, string],
          );
          return page.evaluate(contrastOf, [hoverOverMenu, colors[1]!] as [string, string]);
        };
        await expect.poll(hoverContrast).toBeGreaterThanOrEqual(1.15);
      });
    }
  });
}
