/**
 * DotPlot and GanttChart in a browser: text size and label overlap at 320 pixels, unhydrated and
 * hydrated, what a Gantt bar draws at each width, the readouts, and captures of each state at 320
 * and 1280 pixels in light and dark for review.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';

import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

// Not `CINDER_VISUAL_CAPTURE_DIRECTORY`: the visual renderer points that elsewhere and refuses an
// image its inventory does not list. These are for people to look at and are compared with nothing.
const images = new URL(
  '../../../examples/browser/fixture-support/test-results/fixture-screenshots/dot-plot-gantt',
  import.meta.url,
).pathname;

const VIEWPORTS = [320, 1280] as const;
const THEMES = ['light', 'dark'] as const;

const CHARTS = [
  {
    component: 'dot-plot',
    source: new URL('../../src/components/dot-plot/dot-plot-states.fixture.svelte', import.meta.url)
      .pathname,
    mark: '.cinder-dot-plot__dot',
    // Every part that holds words, so none can be cut or shrunk unnoticed.
    labels: '.cinder-dot-plot__category',
    text: '.cinder-dot-plot__category, .cinder-dot-plot__value, .cinder-dot-plot__axis-title, .cinder-dot-plot__legend button',
    target: '.cinder-dot-plot__focus-target',
  },
  {
    component: 'gantt-chart',
    source: new URL(
      '../../src/components/gantt-chart/gantt-chart-states.fixture.svelte',
      import.meta.url,
    ).pathname,
    mark: '.cinder-gantt-chart__bar',
    labels: '.cinder-gantt-chart__row-label',
    text: '.cinder-gantt-chart__row-label, .cinder-gantt-chart__tick > span, .cinder-gantt-chart__legend li, .cinder-gantt-chart__axis-title',
    target: '.cinder-gantt-chart__bar',
  },
] as const;

type Chart = (typeof CHARTS)[number];

async function openHydrated(
  page: Page,
  chart: Chart,
  width: number,
  theme: (typeof THEMES)[number],
): Promise<void> {
  await resizeAndSettle(page, { width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  // The fixture host takes its theme from storage, not from the media query.
  await page.addInitScript((value) => localStorage.setItem('browser-fixture-theme', value), theme);
  await page.goto(fixtureRoute(chart.component, { fixtureName: 'states' }), { waitUntil: 'load' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.locator(chart.mark).first().waitFor();
  await page.evaluate('document.fonts.ready');
}

async function capture(
  target: Page | Locator,
  name: string,
  { fullPage = true } = {},
): Promise<void> {
  const path = join(images, `${name}.png`);
  if ('goto' in target) await target.screenshot({ path, fullPage, animations: 'disabled' });
  else await target.screenshot({ path, animations: 'disabled' });
}

/** Every label is whole, none shares screen with another, and no text is under 11 pixels. */
async function expectReadable(page: Page, chart: Chart): Promise<void> {
  const sizes = await page.locator(chart.text).evaluateAll((nodes) =>
    nodes.map((node) => ({
      text: node.textContent,
      size: Number.parseFloat(getComputedStyle(node).fontSize),
    })),
  );
  expect(sizes.length).toBeGreaterThan(0);
  for (const entry of sizes) expect(entry.size, JSON.stringify(entry)).toBeGreaterThanOrEqual(11);

  const labels = await page.locator(chart.labels).evaluateAll((nodes) =>
    nodes.map((node) => {
      // The text's own boxes, so a label that spills out of its element is seen.
      const range = document.createRange();
      range.selectNodeContents(node);
      const ink = range.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        text: node.textContent,
        left: ink.left,
        right: ink.right,
        top: ink.top,
        bottom: ink.bottom,
        spills: ink.left < box.left - 1 || ink.right > box.right + 1,
        clipped: style.textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth,
      };
    }),
  );
  for (const [index, label] of labels.entries()) {
    expect(label.spills || label.clipped, JSON.stringify(label)).toBe(false);
    for (const other of labels.slice(index + 1)) {
      const apart =
        label.right <= other.left + 0.5 ||
        other.right <= label.left + 0.5 ||
        label.bottom <= other.top + 0.5 ||
        other.bottom <= label.top + 0.5;
      expect(apart, JSON.stringify([label, other])).toBe(true);
    }
  }
}

/**
 * The drawing fills its plot, so a dot sits level with the value the axis names beside it. The
 * value labels are placed in HTML and the dots in SVG, and only equal heights keep them agreeing.
 */
async function expectDrawingFillsPlot(page: Page): Promise<void> {
  const heights = await page.locator('.cinder-dot-plot__plot').evaluateAll((plots) =>
    plots.map((plot) => ({
      plot: plot.getBoundingClientRect().height,
      drawing: plot.querySelector(':scope > svg')!.getBoundingClientRect().height,
    })),
  );
  expect(heights.length).toBeGreaterThan(0);
  for (const height of heights) expect(height.drawing).toBeCloseTo(height.plot, 0);
}

/** Ticks on screen do not run into each other. */
async function expectTicksApart(page: Page): Promise<void> {
  for (const axis of await page.locator('.cinder-gantt-chart__ticks').all()) {
    const boxes = await axis.locator('.cinder-gantt-chart__tick > span').evaluateAll((nodes) =>
      nodes
        .map((node) => node.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map(({ left, right }) => ({ left, right }))
        // Right to left the ticks run the other way, so take them in screen order.
        .toSorted((first, second) => first.left - second.left),
    );
    for (const [index, box] of boxes.entries()) {
      const next = boxes[index + 1];
      if (next) expect(box.right, JSON.stringify(boxes)).toBeLessThanOrEqual(next.left + 0.5);
    }
  }
}

const rendered = new Map<Chart['component'], ServerRenderedPage>();

test.beforeAll(async () => {
  for (const chart of CHARTS) rendered.set(chart.component, await renderServerPage(chart.source));
});

test.describe('unhydrated', () => {
  test.use({ javaScriptEnabled: false });
  for (const chart of CHARTS) {
    for (const width of VIEWPORTS) {
      test(`${chart.component} is readable at ${width}`, async ({ page }) => {
        await resizeAndSettle(page, { width, height: 900 });
        await openServerRenderedPage(page, rendered.get(chart.component)!, {
          path: `/server-rendered/${chart.component}`,
        });
        await expect(page.locator(chart.mark).first()).toBeVisible();
        await expectReadable(page, chart);
        if (chart.component === 'gantt-chart') await expectTicksApart(page);
        else await expectDrawingFillsPlot(page);
        await capture(page, `${chart.component}-unhydrated-${width}`);
      });
    }
  }
});

for (const chart of CHARTS) {
  for (const width of VIEWPORTS) {
    for (const theme of THEMES) {
      const state = `${width}-${theme}`;

      test(`${chart.component} states at ${state}`, async ({ page }) => {
        await openHydrated(page, chart, width, theme);
        await expectReadable(page, chart);
        if (chart.component === 'gantt-chart') await expectTicksApart(page);
        else await expectDrawingFillsPlot(page);
        const overflow = await page.evaluate(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        );
        expect(overflow).toBeLessThanOrEqual(0);
        await capture(page, `${chart.component}-default-${state}`);
        for (const name of ['long', 'empty']) {
          await capture(page.getByTestId(name), `${chart.component}-${name}-${state}`);
        }

        // Back to the top, so the focused capture shows the chart from its start.
        await page.evaluate('window.scrollTo(0, 0)');
        const target = page.locator(chart.target).first();
        await target.focus();
        await expect(page.getByRole('tooltip')).toBeVisible();
        await capture(page, `${chart.component}-focused-${state}`, { fullPage: false });
        await target.press('ArrowRight');
        await expect(page.locator(chart.target).nth(1)).toBeFocused();
        await target.press('Escape');

        await page.locator(':focus').blur();
        // The pointer goes to the middle of a mark. A full-page screenshot would move the page
        // under it and close the readout, so this takes the viewport.
        const mark = page.locator(chart.mark).nth(1);
        // The element captures above scrolled the page, and the pointer reaches only what shows.
        await mark.scrollIntoViewIfNeeded();
        const box = (await mark.boundingBox())!;
        // One move, then nothing: a card that opened over the pointer would have closed itself.
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.getByRole('tooltip')).toBeVisible();
        await capture(page, `${chart.component}-hovered-${state}`, { fullPage: false });
        await expect(page.getByRole('tooltip')).toBeVisible();

        await page.mouse.move(0, 0);
        await page.emulateMedia({ colorScheme: theme, forcedColors: 'active' });
        await capture(page, `${chart.component}-forced-colors-${state}`);
      });
    }
  }

  test(`${chart.component} is readable right to left at 320`, async ({ page }) => {
    await openHydrated(page, chart, 320, 'light');
    await page.evaluate("document.documentElement.setAttribute('dir', 'rtl')");
    await expectReadable(page, chart);
    if (chart.component === 'gantt-chart') await expectTicksApart(page);
    await capture(page, `${chart.component}-right-to-left-320-light`);
  });
}

test('a Gantt bar draws its icon from 20 pixels and never less than 2 pixels', async ({ page }) => {
  await openHydrated(page, CHARTS[1], 320, 'light');
  const bars = await page
    .getByTestId('pipeline')
    .locator('.cinder-gantt-chart__bar')
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        name: node.getAttribute('aria-label'),
        width: node.getBoundingClientRect().width,
        icon: (node.querySelector('svg')?.getBoundingClientRect().width ?? 0) > 0,
      })),
    );
  for (const bar of bars) {
    expect(bar.width, bar.name!).toBeGreaterThanOrEqual(2);
    expect(bar.icon, JSON.stringify(bar)).toBe(bar.width >= 20);
  }
  expect(bars.some((bar) => bar.icon)).toBe(true);
  expect(bars.some((bar) => !bar.icon)).toBe(true);
});

test('a DotPlot spreads ten equal values to ten places', async ({ page }) => {
  await openHydrated(page, CHARTS[0], 320, 'light');
  const centers = await page
    .getByTestId('paired')
    .locator('.cinder-dot-plot__dot[data-cinder-category="Before"]')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return `${box.left.toFixed(2)},${box.top.toFixed(2)}`;
      }),
    );
  expect(centers).toHaveLength(12);
  expect(new Set(centers).size).toBe(12);
});
