/// <reference lib="dom" />
/**
 * The order each disclosure's controls are read, tabbed and drawn in is one order, closed and open
 * (COR-3656): a `StackedListItem` once drew line two between its summary and what it opened while
 * reading it after both.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser, renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  fetchHostPage,
  openServerRenderedPage,
  serverRenderedPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const SOURCE = new URL('./server-rendered/disclosure-order.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/disclosure-order';
const ROWS = ['time-row', 'group-row', 'band-row'];
const BLOCKS = [...ROWS, 'timeline', 'error-state', 'approval-card', 'trigger'];

let rendered: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-disclosure-order-'));
  try {
    const result = await buildBrowser({
      entrypoints: [
        new URL('./server-rendered/hydrate-disclosure-order.ts', import.meta.url).pathname,
      ],
      outdir: directory,
      development: true,
    });
    return await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test.beforeAll(async () => {
  const [host, styles, body] = await Promise.all([
    fetchHostPage(),
    allComponentStyles(),
    renderSvelteOnServer(SOURCE),
  ]);
  rendered = serverRenderedPage(host, body, `<style>${styles}</style>`);
  clientOutputs = await buildHydration();
});

type State = {
  javaScript: boolean;
  /** Leaves the served page unhydrated in a context that can hydrate it later. */
  hydratable?: boolean;
  direction: 'ltr' | 'rtl';
  width: number;
};

async function hydrate(page: Page): Promise<void> {
  await page.addScriptTag({ url: '/hydrate-disclosure-order.js', type: 'module' });
  await expect(page.locator('body[data-hydrated]')).toBeVisible();
}

/** The served page, hydrated when `javaScript`, at one width and in one direction. */
async function open(browser: Browser, { javaScript, hydratable, direction, width }: State) {
  const context = await browser.newContext({
    javaScriptEnabled: javaScript || hydratable === true,
    viewport: { width, height: 900 },
  });
  const page = await context.newPage();
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
  }
  await openServerRenderedPage(page, rendered, { path: PATH });
  await page.evaluate((value) => document.documentElement.setAttribute('dir', value), direction);
  if (javaScript) await hydrate(page);
  return { context, page };
}

/**
 * The block's controls three ways: the drawn ones in DOM order, the same sorted as the screen
 * reads them, and the order Tab reaches them in.
 */
async function orders(page: Page, block: string) {
  const { dom, screen } = await page.getByTestId(block).evaluate((root) => {
    // A line reads in the direction of the box that lays it out, not the document's: the decision
    // card's actions stay left to right while their words are.
    const name = (element: Element) =>
      (element.getAttribute('aria-label') ?? element.textContent ?? '')
        .replaceAll(/\s+/gu, ' ')
        .trim();
    const drawn = [...root.querySelectorAll('a[href], button, summary, input, textarea')]
      .filter((element) => element.checkVisibility() && !element.matches(':disabled'))
      .map((element) => {
        const box = element.getBoundingClientRect();
        return {
          name: name(element),
          middle: box.top + box.height / 2,
          left: box.left,
          rightToLeft: getComputedStyle(element.parentElement!).direction === 'rtl',
        };
      });
    // Two controls whose middles are within a line of each other are on one line.
    const sorted = drawn.toSorted((a, b) =>
      Math.abs(a.middle - b.middle) > 12
        ? a.middle - b.middle
        : (a.left - b.left) * (a.rightToLeft ? -1 : 1),
    );
    return { dom: drawn.map((item) => item.name), screen: sorted.map((item) => item.name) };
  });
  await page.getByTestId(block).evaluate((root) => {
    (document.activeElement as HTMLElement | null)?.blur();
    (root as HTMLElement).tabIndex = -1;
    (root as HTMLElement).focus();
  });
  const tab: string[] = [];
  for (let press = 0; press < dom.length; press += 1) {
    await page.keyboard.press('Tab');
    tab.push(
      await page.evaluate(() => {
        const focused = document.activeElement!;
        return (focused.getAttribute('aria-label') ?? focused.textContent ?? '')
          .replaceAll(/\s+/gu, ' ')
          .trim();
      }),
    );
  }
  return { dom, screen, tab };
}

/**
 * Opens every `<details>` in the block by its own summary, from the keyboard: the page scrolls
 * smoothly, and with script off Chromium can wait for ever for a click's target to hold still.
 */
async function openAll(page: Page, block: string): Promise<void> {
  const summaries = page.getByTestId(block).locator('summary');
  for (const summary of await summaries.all()) await summary.press('Enter');
}

for (const javaScript of [false, true]) {
  for (const direction of ['ltr', 'rtl'] as const) {
    for (const width of [1280, 320]) {
      const state = { javaScript, direction, width };
      test(`one order, ${javaScript ? 'hydrated' : 'no script'}, ${direction}, ${width}px`, async ({
        browser,
      }, testInfo) => {
        const { context, page } = await open(browser, state);
        try {
          for (const block of BLOCKS) {
            for (const shown of ['closed', 'open']) {
              if (shown === 'open') await openAll(page, block);
              const { dom, screen, tab } = await orders(page, block);
              testInfo.annotations.push({
                type: 'order',
                description: `${block} ${shown}: ${tab.join(' | ')}`,
              });
              expect({ block, shown, order: screen }).toEqual({ block, shown, order: dom });
              expect({ block, shown, order: tab }).toEqual({ block, shown, order: dom });
              if (ROWS.includes(block)) {
                // A band draws no line two.
                const closed = block === 'band-row' ? 1 : 2;
                expect(dom.length).toBe(shown === 'open' ? closed + 1 : closed);
                if (shown === 'open') expect(dom.at(-1)).toBe('Details button');
                else if (block !== 'band-row') expect(dom.at(-1)).toBe('Line two link');
              }
            }
          }
        } finally {
          await context.close();
        }
      });
    }
  }
}

for (const javaScript of [false, true]) {
  for (const width of [1280, 320]) {
    test(`a band fills its row, ${javaScript ? 'hydrated' : 'no script'}, ${width}px`, async ({
      browser,
    }) => {
      const { context, page } = await open(browser, { javaScript, direction: 'ltr', width });
      try {
        for (const block of ['timeline', 'timeline-marked']) {
          const gaps = await page
            .getByTestId(block)
            .locator('.cinder-stacked-list-item__band-line')
            .evaluate((line) => {
              const box = line.getBoundingClientRect();
              const tint = line
                .querySelector('.cinder-stacked-list-item__band-surface')!
                .getBoundingClientRect();
              const dot = line
                .querySelector('.cinder-stacked-list-item__band-status')!
                .getBoundingClientRect();
              const gap = dot.width === 0 ? 0 : parseFloat(getComputedStyle(line).columnGap);
              return {
                dot: dot.width > 0,
                before: Math.round(tint.left - box.left - dot.width - gap),
                after: Math.round(box.right - tint.right),
              };
            });
          expect({ block, ...gaps }).toEqual({
            block,
            dot: block === 'timeline-marked',
            before: 0,
            after: 0,
          });
        }
      } finally {
        await context.close();
      }
    });
  }
}

test("a row's trigger is named by the one label it draws", async ({ browser }) => {
  for (const javaScript of [false, true]) {
    const { context, page } = await open(browser, { javaScript, direction: 'ltr', width: 800 });
    try {
      for (const block of [...ROWS, 'timeline']) {
        const summary = page.getByTestId(block).locator('summary');
        const show = block === 'timeline' ? 'Show each' : 'Show';
        await expect(summary).toHaveAccessibleName(new RegExp(show));
        await expect(summary).not.toHaveAccessibleName(/Hide/u);
        if (block === 'time-row') await expect(summary).toHaveAccessibleName(/Oct 30/u);
        await summary.press('Enter');
        await expect(summary).toHaveAccessibleName(/Hide/u);
        await expect(summary).not.toHaveAccessibleName(/Show/u);
      }
    } finally {
      await context.close();
    }
  }
});

test('focus inside a row opened before the script stays where it is', async ({ browser }) => {
  const { context, page } = await open(browser, {
    javaScript: false,
    hydratable: true,
    direction: 'ltr',
    width: 800,
  });
  try {
    for (const block of ROWS) {
      const row = page.getByTestId(block);
      await row.locator('summary').press('Enter');
      await row.getByRole('button', { name: 'Details button' }).focus();
      if (block !== ROWS.at(-1)) continue;
      await hydrate(page);
      await expect(row.getByRole('button', { name: 'Details button' })).toBeFocused();
    }
  } finally {
    await context.close();
  }
});

test('a row that closes around the focus hands it to its summary', async ({ browser }) => {
  const { context, page } = await open(browser, { javaScript: true, direction: 'ltr', width: 800 });
  try {
    for (const block of ROWS) {
      const summary = page.getByTestId(block).locator('summary');
      await summary.click();
      await page.getByTestId(block).getByRole('button', { name: 'Details button' }).focus();
      // Clicked from script, so nothing but the closing moves the focus.
      await summary.evaluate((element: HTMLElement) => element.click());
      await expect(summary).toBeFocused();
    }
  } finally {
    await context.close();
  }
});

test("a row's details stay hidden when the sibling rule cannot match them", async ({ browser }) => {
  const { context, page } = await open(browser, {
    javaScript: false,
    direction: 'ltr',
    width: 800,
  });
  try {
    for (const block of ROWS) {
      const region = page.getByTestId(block).locator('.cinder-stacked-list-item__details');
      // Extra markup around the details, as a wrapper added between them would be.
      await region.evaluate((element) => {
        const wrapper = document.createElement('div');
        element.replaceWith(wrapper);
        wrapper.append(element);
      });
      await openAll(page, block);
      await expect.poll(() => region.evaluate((element) => element.checkVisibility())).toBe(false);
    }
  } finally {
    await context.close();
  }
});
