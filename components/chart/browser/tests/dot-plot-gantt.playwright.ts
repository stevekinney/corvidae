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
// Pictured for review; the states above are checked at the narrowest and a wide width.
const OTHER_WIDTHS = [375, 768, 1920] as const;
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
        // A label hidden for want of room keeps its box.
        .filter((node) => getComputedStyle(node).visibility !== 'hidden')
        // The text's own boxes, so a label that spills out of its element is seen.
        .map((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect();
        })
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
        const others =
          chart.component === 'dot-plot' ? ['limits', 'crowded'] : ['repeated-hour', 'seconds'];
        for (const name of ['long', 'empty', 'loading', ...others]) {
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
        const focused =
          chart.component === 'dot-plot'
            ? page.getByRole('img', { name: 'Observed, Above, 38, above the axis' })
            : page.getByRole('img', { name: /^page, Alerts/ });
        await focused.focus();
        await expect(page.getByRole('tooltip')).toBeVisible();
        await capture(page, `${chart.component}-forced-colors-focused-${state}`, {
          fullPage: false,
        });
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

test('a Gantt bar holds its icon from 20 pixels, or has it alongside, clear of others', async ({
  page,
}) => {
  await openHydrated(page, CHARTS[1], 320, 'light');
  const bars = await page.locator('.cinder-gantt-chart__bar').evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      const icon = node.querySelector('svg')!.getBoundingClientRect();
      const track = node.parentElement!.getBoundingClientRect();
      // The other bars of this one's lane that the icon would cover.
      const covers = [...node.parentElement!.querySelectorAll('.cinder-gantt-chart__bar')].filter(
        (other) => {
          if (other === node) return false;
          const at = other.getBoundingClientRect();
          return at.top === box.top && icon.left < at.right && at.left < icon.right;
        },
      ).length;
      return {
        name: node.getAttribute('aria-label')!,
        width: box.width,
        icon: icon.width > 0,
        beside: node.hasAttribute('data-cinder-icon'),
        inside: icon.width === 0 || (icon.left >= track.left - 1 && icon.right <= track.right + 1),
        covers,
        // Beside its bar an icon is on the page, so it takes the page's text color.
        color: getComputedStyle(node.querySelector('svg')!).color,
        ink: getComputedStyle(node.closest('figure')!).color,
      };
    }),
  );
  for (const bar of bars) {
    expect(bar.width, bar.name).toBeGreaterThanOrEqual(2);
    expect(bar.icon, JSON.stringify(bar)).toBe(bar.width >= 20 || bar.beside);
    if (bar.beside) {
      expect(bar.width, bar.name).toBeLessThan(20);
      expect(bar.color, JSON.stringify(bar)).toBe(bar.ink);
    }
    expect(bar.covers, JSON.stringify(bar)).toBe(0);
    expect(bar.inside, JSON.stringify(bar)).toBe(true);
  }
  expect(bars.find((bar) => bar.name.startsWith('page,'))!.beside).toBe(true);
});

for (const width of [320, 375, 1280]) {
  test(`Gantt hides a tick label at ${width} only where it would collide`, async ({ page }) => {
    await openHydrated(page, CHARTS[1], width, 'light');
    await expectTicksApart(page);
    for (const axis of await page.locator('.cinder-gantt-chart__ticks').all()) {
      const spans = await axis.locator('.cinder-gantt-chart__tick > span').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { left, right } = node.getBoundingClientRect();
          return { left, right, hidden: getComputedStyle(node).visibility === 'hidden' };
        }),
      );
      const collide = spans.some((span, index) => {
        const next = spans[index + 1];
        return next !== undefined && span.right + 4 > next.left;
      });
      expect(spans.some((span) => span.hidden)).toBe(collide);
    }
  });
}

for (const chart of CHARTS) {
  for (const width of OTHER_WIDTHS) {
    test(`${chart.component} is readable at ${width}`, async ({ page }) => {
      await openHydrated(page, chart, width, 'light');
      await expectReadable(page, chart);
      if (chart.component === 'gantt-chart') await expectTicksApart(page);
      else await expectDrawingFillsPlot(page);
      await capture(page, `${chart.component}-default-${width}-light`);
    });
  }
}

for (const theme of THEMES) {
  for (const width of VIEWPORTS) {
    test(`DotPlot series, readouts and markers at ${width}-${theme}`, async ({ page }) => {
      await openHydrated(page, CHARTS[0], width, theme);
      const state = `${width}-${theme}`;
      const limits = page.getByTestId('limits');
      for (const edge of ['above', 'below']) {
        await expect(limits.locator(`[data-cinder-edge="${edge}"]`).first()).toBeVisible();
      }
      for (const [name, file] of [
        ['Observed, Above, 38, above the axis', 'marker-above'],
        ['Observed, Below, 1, below the axis', 'marker-below'],
        ['Estimated, Within, 18 (low 8, high 24)', 'estimate'],
      ] as const) {
        await limits.getByRole('img', { name }).focus();
        await expect(page.getByRole('tooltip')).toContainText(name.split(', ')[2]!);
        await capture(page, `dot-plot-${file}-readout-${state}`, { fullPage: false });
      }
      await page.locator(':focus').blur();
      const paired = page.getByTestId('paired');
      await paired.getByRole('button', { name: 'Render time' }).click();
      await capture(paired, `dot-plot-hidden-series-${state}`);
    });
  }
}

/** The contrast of each series color, and of the drawn link, against the page's surface. */
for (const theme of THEMES) {
  test(`DotPlot pair lines reach 3 to 1 in ${theme}`, async ({ page }) => {
    await openHydrated(page, CHARTS[0], 320, theme);
    const link = page.locator('.cinder-dot-plot__link').first();
    await expect(link).toHaveCSS('opacity', '1');
    const ratios = await page.evaluate(`(() => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const probe = document.body.appendChild(document.createElement('span'));
      const luminance = (name) => {
        probe.style.color = 'var(' + name + ')';
        context.fillStyle = getComputedStyle(probe).color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((channel) => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const surface = luminance('--cinder-surface-canvas');
      return Array.from({ length: 8 }, (_, index) => {
        const color = luminance('--cinder-chart-series-' + (index + 1));
        return (Math.max(color, surface) + 0.05) / (Math.min(color, surface) + 0.05);
      });
    })()`);
    for (const ratio of ratios as number[]) expect(ratio, String(ratios)).toBeGreaterThanOrEqual(3);
  });
}

test('DotPlot keeps words whole at 320, in equal columns, and shows that it scrolls', async ({
  page,
}) => {
  await openHydrated(page, CHARTS[0], 320, 'light');
  for (const name of ['paired', 'long', 'limits', 'crowded']) {
    const columns = await page
      .getByTestId(name)
      .locator('.cinder-dot-plot__category')
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const text = node.firstChild!;
          // The words of normal length that are drawn on more than one line.
          const split = [...node.textContent.matchAll(/\S+/g)]
            .filter(([word]) => word.length <= 20)
            .filter((match) => {
              const range = document.createRange();
              range.setStart(text, match.index);
              range.setEnd(text, match.index + match[0].length);
              return range.getClientRects().length > 1;
            })
            .map(([word]) => word);
          return { split, width: node.parentElement!.getBoundingClientRect().width };
        }),
      );
    expect(columns.flatMap((column) => column.split)).toEqual([]);
    for (const column of columns) expect(column.width).toBeCloseTo(columns[0]!.width, 0);
  }
  const scroller = page.getByTestId('crowded').locator('.cinder-dot-plot__scroller');
  await expect(scroller).toHaveAttribute('data-cinder-overflows-inline-end', '');
  await expect(scroller).not.toHaveCSS('mask-image', 'none');
  await scroller.scrollIntoViewIfNeeded();
  await capture(page, 'dot-plot-crowded-start-320-light', { fullPage: false });
  await scroller.evaluate((node) => (node.scrollLeft = node.scrollWidth / 2));
  await expect(scroller).toHaveAttribute('data-cinder-overflows-inline-start', '');
  await capture(page, 'dot-plot-crowded-scrolled-320-light', { fullPage: false });
});

for (const width of VIEWPORTS) {
  test(`a Gantt readout never covers its bar at ${width}`, async ({ page }) => {
    await openHydrated(page, CHARTS[1], width, 'light');
    const bars = page.getByTestId('pipeline').locator('.cinder-gantt-chart__bar');
    for (const bar of await bars.all()) {
      // At the top of the window there is no room above, so the card opens below.
      await bar.evaluate((node) => node.scrollIntoView({ block: 'start' }));
      await bar.focus();
      const tooltip = page.getByRole('tooltip');
      await expect(tooltip).toBeVisible();
      await expect
        .poll(async () => {
          const card = (await tooltip.boundingBox())!;
          const box = (await bar.boundingBox())!;
          return (
            card.y >= box.y + box.height ||
            card.y + card.height <= box.y ||
            card.x >= box.x + box.width ||
            card.x + card.width <= box.x
          );
        })
        .toBe(true);
    }
  });
}

test('Gantt draws a grid line only where it labels one, and an empty state like DotPlot', async ({
  page,
}) => {
  await openHydrated(page, CHARTS[1], 320, 'light');
  const pipeline = page.getByTestId('pipeline');
  const lines = pipeline.locator('.cinder-gantt-chart__track').first();
  await expect(lines.locator('.cinder-gantt-chart__grid-line:visible')).toHaveCount(
    // The tick is a box of no width, so what shows is the label inside it.
    await pipeline.locator('.cinder-gantt-chart__tick > span:visible').count(),
  );
  const color = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).color);
  const gantt = await color(page.getByTestId('empty').locator('.cinder-chart-state'));
  await openHydrated(page, CHARTS[0], 320, 'light');
  expect(await color(page.getByTestId('empty').locator('.cinder-chart-state'))).toBe(gantt);
});

test('forced colors draw every dot in one color and lighten Gantt grid lines', async ({ page }) => {
  await openHydrated(page, CHARTS[0], 320, 'light');
  await page.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
  const limits = page.getByTestId('limits');
  const fills = await limits
    .locator('.cinder-dot-plot__dot, .cinder-dot-plot__marker, .cinder-dot-plot__point')
    .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fill));
  // Two series draw these, so one color means the series colors gave way.
  expect(new Set(fills).size).toBe(1);
  await openHydrated(page, CHARTS[1], 320, 'light');
  await expect(page.locator('.cinder-gantt-chart__grid-line').first()).toHaveCSS('opacity', '0.35');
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
