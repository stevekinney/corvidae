/// <reference lib="dom" />
/**
 * COR-3630: `Navigation` and `Footer` can bound their contents to a page's column while their
 * surfaces still span the window.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/content-width.svelte', import.meta.url).pathname;
const DIRECTIONS = ['ltr', 'rtl'] as const;
const rendered = new Map<string, ServerRenderedPage>();

test.use({ javaScriptEnabled: false });

test.beforeAll(async () => {
  for (const direction of DIRECTIONS) {
    rendered.set(direction, await renderServerPage(SOURCE, { direction }));
  }
});

async function open(page: Page, direction: string, width: number): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await openServerRenderedPage(page, rendered.get(direction)!, {
    path: `/server-rendered/content-width-${direction}`,
  });
}

/** Distances from the window's inline start and end to each part's edges. */
function read(page: Page, testId: string, direction: string) {
  return page.getByTestId(testId).evaluate((box, rightToLeft) => {
    const edges = (selector: string) => {
      const part = box.querySelector(selector)!.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      return rightToLeft
        ? { start: width - part.right, end: part.left }
        : { start: part.left, end: width - part.right };
    };
    return {
      bar: edges('.cinder-navigation'),
      brand: edges('.cinder-navigation__brand'),
      last: edges('.cinder-navigation__actions > :last-child'),
      footer: edges('.cinder-footer'),
      footerBrand: edges('.cinder-footer__brand'),
      legal: edges('.cinder-footer__legal'),
    };
  }, direction === 'rtl');
}

for (const direction of DIRECTIONS) {
  for (const width of [1280, 1600]) {
    test(`contents line up with a 72.5rem column at ${width}px (${direction})`, async ({
      page,
    }) => {
      await open(page, direction, width);
      const column = await page.getByTestId('column-text').boundingBox();
      const edge = direction === 'rtl' ? width - column!.x - column!.width : column!.x;
      expect(edge).toBeCloseTo((width - 1160) / 2 + 16, 0);

      const bounded = await read(page, 'bounded', direction);
      expect(bounded.bar.start).toBeCloseTo(0, 0);
      expect(bounded.bar.end).toBeCloseTo(0, 0);
      expect(bounded.brand.start).toBeCloseTo(edge, 0);
      expect(bounded.last.end).toBeCloseTo(edge, 0);
      expect(bounded.footer.start).toBeCloseTo(0, 0);
      expect(bounded.footer.end).toBeCloseTo(0, 0);
      expect(bounded.footerBrand.start).toBeCloseTo(edge, 0);
      expect(bounded.legal.start).toBeCloseTo(edge, 0);
      expect(bounded.legal.end).toBeCloseTo(edge, 0);

      const unbounded = await read(page, 'default', direction);
      expect(unbounded.brand.start).toBeCloseTo(16, 0);
      expect(unbounded.last.end).toBeCloseTo(16, 0);
      expect(unbounded.footerBrand.start).toBeCloseTo(16, 0);
    });
  }

  // The bar collapses on the room its contents have, so a narrow column keeps the menu at any width.
  test(`a column under 48rem collapses the bar in a wide window (${direction})`, async ({
    page,
  }) => {
    await open(page, direction, 1280);
    const bar = page.getByRole('navigation', { name: 'Narrow column' });
    await expect(bar.getByRole('button', { name: 'Menu' })).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Product' })).toBeHidden();
    await expect(
      page.getByRole('navigation', { name: 'Bounded' }).getByRole('link', { name: 'Product' }),
    ).toBeVisible();
  });

  test(`a narrow column's menu lines its links up with the column (${direction})`, async ({
    page,
  }) => {
    await open(page, direction, 1280);
    const bar = page.getByRole('navigation', { name: 'Narrow column' });
    await bar.getByRole('button', { name: 'Menu' }).click();
    const start = (box: { x: number; width: number }) =>
      direction === 'rtl' ? 1280 - box.x - box.width : box.x;
    const brand = start((await bar.locator('.cinder-navigation__brand').boundingBox())!);
    const link = start((await bar.getByRole('link', { name: 'Product' }).boundingBox())!);
    // The link's row begins within the bar's own padding of the brand, inside the column.
    expect(link).toBeLessThanOrEqual(brand);
    expect(link).toBeGreaterThanOrEqual(brand - 16);
  });

  // As the script places it too: `match-anchor` makes the panel the bar's width, not the window's.
  test(`a bar narrower than the window keeps its menu's links in the column (${direction})`, async ({
    page,
  }) => {
    await open(page, direction, 1600);
    const bar = page.getByRole('navigation', { name: 'Constrained' });
    await bar.getByRole('button', { name: 'Menu' }).click();
    const read = async () => {
      const brand = (await bar.locator('.cinder-navigation__brand').boundingBox())!;
      const link = (await bar.getByRole('link', { name: 'Product' }).boundingBox())!;
      const inset =
        direction === 'rtl' ? brand.x + brand.width - (link.x + link.width) : link.x - brand.x;
      return { inset, width: link.width };
    };
    for (const placement of ['the stylesheet', 'the script']) {
      if (placement === 'the script') {
        await bar.locator('.cinder-navigation__items').evaluate((panel) => {
          const box = panel.closest('nav')!.getBoundingClientRect();
          panel.setAttribute('data-cinder-position-ready', 'true');
          (panel as HTMLElement).style.cssText +=
            `;left:${box.left}px;top:${box.bottom}px;width:${box.width}px`;
        });
      }
      const { inset, width } = await read();
      expect(inset, placement).toBeLessThanOrEqual(0);
      expect(inset, placement).toBeGreaterThanOrEqual(-16);
      // The column is 40rem, less the bar's padding.
      expect(width, placement).toBeGreaterThan(600);
    }
  });

  test(`a bounded bar's compact menu still opens across the bar (${direction})`, async ({
    page,
  }) => {
    await open(page, direction, 390);
    const bar = page.getByRole('navigation', { name: 'Bounded' });
    await bar.getByRole('button', { name: 'Menu' }).click();
    const panel = bar.locator('.cinder-navigation__items');
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeCloseTo(0, 0);
    expect(box.width).toBeCloseTo(390, 0);
  });
}
