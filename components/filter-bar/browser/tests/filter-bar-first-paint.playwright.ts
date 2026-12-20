/// <reference lib="dom" />
/**
 * COR-2772: FilterBar's server HTML is the wide form, wrapped until the client has measured the row
 * (`data-cinder-measured`), so with no script a bar never overflows at any width. Once hydrated the
 * bar takes the form its viewport asks for, as before.
 *
 * `src/fixtures/filter-bar-first-paint.svelte` reads no browser global, so the same file is
 * rendered on the server (served with JavaScript off by `scripts/server-rendered-page.ts`, which
 * takes the fixture host's own stylesheets) and mounted by the fixture host.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('../fixtures/filter-bar-first-paint.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/filter-bar-first-paint';
const WIDTHS = [375, 768, 1280] as const;
const HYDRATED_LAYOUTS = { 375: 'narrow', 768: 'medium', 1280: 'wide' } as const;

let rendered: ServerRenderedPage;

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
});

test.describe('the server markup, with no script', () => {
  test.use({ javaScriptEnabled: false });

  for (const width of WIDTHS) {
    test(`never overflows at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await openServerRenderedPage(page, rendered, { path: PATH });

      const bar = page.locator('.cinder-filter-bar');
      // A missing stylesheet fails here, instead of passing every measurement below unstyled.
      await expect(bar).toHaveCSS('display', 'flex');
      await expect(bar).not.toHaveAttribute('data-cinder-measured', /.*/u);
      await expect(page.locator('.cinder-filter-bar__search input')).toBeVisible();

      const measured = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('.cinder-filter-bar');
        const row = root?.querySelector<HTMLElement>('.cinder-filter-bar__row');
        const search = root?.querySelector<HTMLElement>('.cinder-filter-bar__search');
        const input = search?.querySelector('input');
        if (!root || !row || !search || !input)
          throw new Error('The server drew no bar, row and search');
        // Every control of the row, looking through the wrappers that draw no box of their own.
        const controls: HTMLElement[] = [];
        const collect = (parent: Element): void => {
          for (const child of parent.children) {
            if (!(child instanceof HTMLElement)) continue;
            if (getComputedStyle(child).display === 'contents') collect(child);
            else controls.push(child);
          }
        };
        collect(row);
        const edge = root.getBoundingClientRect().right;
        const rowBox = row.getBoundingClientRect();
        const searchBox = search.getBoundingClientRect();
        return {
          searchStartInset: searchBox.left - rowBox.left,
          searchEndInset: rowBox.right - searchBox.right,
          documentOverflow:
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          controlCount: controls.length,
          pastTheEdge: controls
            .map((control) => ({
              name: control.className,
              over: control.getBoundingClientRect().right - edge,
            }))
            .filter((control) => control.over > 1),
          searchWidth: input.getBoundingClientRect().width,
        };
      });

      expect(measured.controlCount).toBeGreaterThan(3);
      expect(measured.documentOverflow).toBeLessThanOrEqual(0);
      expect(measured.pastTheEdge).toEqual([]);
      expect(measured.searchWidth).toBeGreaterThanOrEqual(120);
      if (width === 375) {
        expect(Math.abs(measured.searchStartInset), 'search start edge').toBeLessThanOrEqual(1);
        expect(Math.abs(measured.searchEndInset), 'search end edge').toBeLessThanOrEqual(1);
      }

      const statusGeometry = await bar
        .locator('.cinder-segmented-control-container')
        .evaluate((strip) => {
          const edges = strip.getBoundingClientRect();
          const options = [...strip.querySelectorAll('[role="radio"]')];
          return options.map((option) => {
            const box = option.getBoundingClientRect();
            return { before: edges.left - box.left, after: box.right - edges.right };
          });
        });
      expect(statusGeometry).toHaveLength(6);
      for (const { before, after } of statusGeometry) {
        expect(before).toBeLessThanOrEqual(1);
        expect(after).toBeLessThanOrEqual(1);
      }
    });
  }
});

async function formOf(page: Page): Promise<string | null> {
  return page.locator('.cinder-filter-bar').getAttribute('data-cinder-layout');
}

test.describe('the hydrated bar', () => {
  for (const width of WIDTHS) {
    test(`is the ${HYDRATED_LAYOUTS[width]} form at ${width}px, measured, and never overflows`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        javaScriptEnabled: true,
        viewport: { width, height: 900 },
      });
      try {
        const page = await context.newPage();
        await page.goto(fixtureRoute('filter-bar-first-paint'), { waitUntil: 'load' });
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        // The client's layout effect has run.
        await expect(page.locator('.cinder-filter-bar[data-cinder-measured]')).toBeVisible();
        expect(await formOf(page)).toBe(HYDRATED_LAYOUTS[width]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    });
  }
});
