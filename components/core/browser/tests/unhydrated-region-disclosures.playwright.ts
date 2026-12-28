/// <reference lib="dom" />
/**
 * COR-3656: ErrorState, ApprovalCard, StackedListItem and DisclosureTrigger draw their disclosures
 * with `<details>`, so a page that is never hydrated opens them.
 * `server-rendered/region-disclosures.svelte` is served with every script removed, once with
 * JavaScript off and once with it on, and then hydrated in place.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser, renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import {
  fetchHostPage,
  openServerRenderedPage,
  serverRenderedPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const SOURCE = new URL('./server-rendered/region-disclosures.svelte', import.meta.url).pathname;
const BAND_SOURCE = new URL(
  '../../../examples/src/components/stacked-list-item/examples/band-group-row.example.svelte',
  import.meta.url,
).pathname;
const PATH = '/server-rendered/region-disclosures';
const VIEWPORT = { width: 1280, height: 900 };

type Disclosure = {
  name: string;
  block: string;
  trigger: string;
  region: string;
};

const DISCLOSURES: readonly Disclosure[] = [
  ...['default', 'flat', 'compact', 'row'].map((variant) => ({
    name: `ErrorState ${variant}`,
    block: `error-${variant}`,
    trigger: '.cinder-error-state-details-summary',
    region: '.cinder-error-state-detail',
  })),
  {
    name: 'ApprovalCard arguments',
    block: 'card',
    trigger: '.cinder-approval-card__input-toggle >> nth=0',
    region: '.cinder-approval-card__row-input >> nth=0',
  },
  {
    name: 'ApprovalCard Details',
    block: 'card',
    trigger: '.cinder-approval-card__input-toggle >> nth=1',
    region: '.cinder-approval-card__row-input >> nth=1',
  },
  {
    name: 'ApprovalCard row input',
    block: 'row',
    trigger: '.cinder-approval-card__input-toggle',
    region: '.cinder-approval-card__input-list',
  },
  {
    name: 'ApprovalCard decision why',
    block: 'decision',
    trigger: '.cinder-approval-card__why .cinder-approval-card__input-toggle',
    region: '.cinder-approval-card__why-body',
  },
  {
    name: 'ApprovalCard decision input',
    block: 'decision',
    trigger:
      '.cinder-approval-card__input:not(.cinder-approval-card__why) .cinder-approval-card__input-toggle',
    region: '.cinder-approval-card__input-list',
  },
  {
    name: 'ApprovalCard receipt details',
    block: 'receipt',
    trigger: '.cinder-approval-card__input-toggle',
    region: '.cinder-approval-card__receipt-details',
  },
  {
    name: 'StackedListItem group row',
    block: 'group-row',
    trigger: '.cinder-stacked-list-item__disclosure',
    region: '.cinder-stacked-list-item__details',
  },
  {
    name: 'StackedListItem row with a time',
    block: 'time-row',
    trigger: '.cinder-stacked-list-item__disclosure',
    region: '.cinder-stacked-list-item__details',
  },
  {
    name: 'StackedListItem band',
    block: 'band-row',
    trigger: '.cinder-stacked-list-item__band-toggle',
    region: '.cinder-stacked-list-item__details',
  },
  {
    name: 'StackedListItem viewport row',
    block: 'viewport-row',
    trigger: '.cinder-stacked-list-item__disclosure',
    region: '.cinder-stacked-list-item__details',
  },
  {
    name: 'DisclosureTrigger',
    block: 'trigger',
    trigger: '.cinder-disclosure-trigger',
    region: 'p',
  },
];

/**
 * Each closed trigger, open trigger and open region, as `main` drew this fixture at `7f062042f6`,
 * hydrated, when these disclosures were buttons (COR-3656 AC5). Keys are the viewport width and
 * the text size.
 */
const MAIN_BOXES: Record<string, Record<string, string>> = {};

function parts(page: Page, disclosure: Disclosure): { trigger: Locator; region: Locator } {
  const block = page.getByTestId(disclosure.block);
  return { trigger: block.locator(disclosure.trigger), region: block.locator(disclosure.region) };
}

/** `toBeHidden` misreads content `::details-content` skips in some engines, so the browser is asked. */
async function expectDrawn(region: Locator, drawn: boolean): Promise<void> {
  await expect.poll(() => region.evaluate((element) => element.checkVisibility())).toBe(drawn);
}

/** Tab from the top of the page until the focus is on the trigger, or on the summary that holds it. */
async function tabTo(page: Page, trigger: Locator): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.click(1, 1);
  for (let presses = 0; presses < 80; presses += 1) {
    await page.keyboard.press('Tab');
    const there = await trigger.evaluate((element) => {
      const focused = document.activeElement;
      return focused === element || focused === element.closest('summary');
    });
    if (there) return;
  }
  throw new Error('Tab never reached the trigger');
}

/** The accessible name Chromium computes for the element the focus lands on. */
async function accessibleName(page: Page, trigger: Locator): Promise<string> {
  const marker = 'data-name-probe';
  await trigger.evaluate((element, attribute) => {
    (element.closest('summary') ?? element).setAttribute(attribute, '');
  }, marker);
  const session = await page.context().newCDPSession(page);
  const { root } = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: `[${marker}]`,
  });
  const { nodes } = await session.send('Accessibility.getPartialAXTree', {
    nodeId,
    fetchRelatives: false,
  });
  await session.detach();
  await trigger.evaluate((element, attribute) => {
    (element.closest('summary') ?? element).removeAttribute(attribute);
  }, marker);
  return String(nodes[0]?.name?.value ?? '');
}

let hostPage: string;
let styles: string;
let rendered: ServerRenderedPage;
let bandExample: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-region-disclosures-'));
  try {
    const entry = new URL('./server-rendered/hydrate-region-disclosures.ts', import.meta.url)
      .pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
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
  const [host, componentStyles, body, band] = await Promise.all([
    fetchHostPage(),
    allComponentStyles(),
    renderSvelteOnServer(SOURCE),
    renderSvelteOnServer(BAND_SOURCE),
  ]);
  hostPage = host;
  styles = componentStyles;
  rendered = serverRenderedPage(hostPage, body, `<style>${styles}</style>`);
  // The large text is served with the page: a page with script off never settles an added style tag.
  bandExample = serverRenderedPage(
    hostPage,
    band,
    `<style>${styles}</style><style>html { font-size: 200%; }</style>`,
  );
  clientOutputs = await buildHydration();
});

/** The served page in a context that can run the script that hydrates it, which `hydrate` adds. */
async function openHydratable(browser: Browser, viewport = VIEWPORT) {
  const context = await browser.newContext({ javaScriptEnabled: true, viewport });
  const page = await context.newPage();
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text());
  });
  page.on('pageerror', (error) => warnings.push(error.message));
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
  }
  await openServerRenderedPage(page, rendered, { path: PATH });
  async function hydrate(): Promise<void> {
    await page.addScriptTag({ url: '/hydrate-region-disclosures.js', type: 'module' });
    await expect(page.locator('body[data-hydrated]')).toBeVisible();
    expect(warnings).toEqual([]);
  }
  return { context, page, hydrate };
}

async function changes(page: Page): Promise<[string, boolean][]> {
  return page.evaluate(
    () => (window as unknown as { openChanges: [string, boolean][] }).openChanges,
  );
}

/** Each trigger's and each drawn region's box, so two states of one page can be compared. */
async function boxes(page: Page) {
  return Promise.all(
    DISCLOSURES.map(async (disclosure) => {
      const { trigger, region } = parts(page, disclosure);
      return {
        name: disclosure.name,
        trigger: await trigger.boundingBox(),
        region: (await region.evaluate((element) => element.checkVisibility()))
          ? await region.boundingBox()
          : null,
      };
    }),
  );
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled, viewport: VIEWPORT });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    for (const disclosure of DISCLOSURES) {
      test(`opens and closes ${disclosure.name} by pointer, Enter and Space`, async ({ page }) => {
        const { trigger, region } = parts(page, disclosure);
        await expectDrawn(region, false);
        await trigger.click();
        await expectDrawn(region, true);
        await trigger.click();
        await expectDrawn(region, false);
        for (const key of ['Enter', 'Space']) {
          await tabTo(page, trigger);
          await page.keyboard.press(key);
          await expectDrawn(region, true);
          await page.keyboard.press(key);
          await expectDrawn(region, false);
        }
      });
    }

    test("serves the card's Details with where the request runs", async ({ page }) => {
      const details = page.getByTestId('card').locator('details').nth(1);
      await expect(details.locator('summary')).toHaveText('Details');
      await details.locator('summary').press('Enter');
      for (const fact of ['Local', 'support', '/work', 'policy-2026-06', 'card-1']) {
        await expect(details.getByText(fact, { exact: true })).toBeVisible();
      }
    });

    test('opens what the source said, uncut', async ({ page }) => {
      const block = page.getByTestId('said');
      const trigger = block.locator('.cinder-approval-card__said-toggle');
      const text = block.locator('.cinder-approval-card__said-text');
      const lines = () =>
        text.evaluate((element) => ({
          cut: element.scrollWidth > element.clientWidth,
          wraps: getComputedStyle(element).whiteSpace !== 'nowrap',
        }));
      await resizeAndSettle(page, { width: 390, height: 900 });
      expect(await lines()).toEqual({ cut: true, wraps: false });
      await trigger.click();
      expect(await lines()).toEqual({ cut: false, wraps: true });
      await trigger.click();
      expect(await lines()).toEqual({ cut: true, wraps: false });
      for (const key of ['Enter', 'Space']) {
        await tabTo(page, trigger);
        await page.keyboard.press(key);
        expect(await lines()).toEqual({ cut: false, wraps: true });
        await page.keyboard.press(key);
        expect(await lines()).toEqual({ cut: true, wraps: false });
      }
    });

    for (const [block, expand] of [
      ['group-row', 'Show'],
      ['time-row', 'Show'],
      ['band-row', 'Show each'],
    ] as const) {
      test(`names ${block} by the one label on screen`, async ({ page }) => {
        const disclosure = DISCLOSURES.find((entry) => entry.block === block)!;
        const { trigger } = parts(page, disclosure);
        const item = page.getByTestId(block);
        const up = item.locator('.lucide-chevron-up, .lucide-chevron-down:visible');

        await expect(item.getByText(expand, { exact: true })).toBeVisible();
        await expect(item.getByText('Hide', { exact: true })).toBeHidden();
        let name = await accessibleName(page, trigger);
        expect(name).toContain(expand);
        expect(name).not.toContain('Hide');

        await trigger.click();
        await expect(item.getByText('Hide', { exact: true })).toBeVisible();
        await expect(item.getByText(expand, { exact: true })).toBeHidden();
        name = await accessibleName(page, trigger);
        expect(name).toContain('Hide');
        expect(name).not.toContain(expand);
        if (block !== 'band-row') {
          await expect(item.locator('.lucide-chevron-up')).toBeVisible();
          await expect(item.locator('.lucide-chevron-down')).toBeHidden();
        }
        await expect(up.first()).toBeVisible();
      });
    }

    test('shows every input row once the input is open, with no Show all', async ({ page }) => {
      for (const block of ['row', 'decision']) {
        const card = page.getByTestId(block);
        await card
          .locator(
            '.cinder-approval-card__input:not(.cinder-approval-card__why) .cinder-approval-card__input-toggle',
          )
          .click();
        await expect(card.getByText('Photo attached')).toBeVisible();
        await expect(card.locator('.cinder-approval-card__show-all')).toHaveCount(0);
      }
    });
  });
}

test.describe('through hydration', () => {
  // A phone too: `ErrorState`'s phone padding once arrived with hydration.
  for (const width of [VIEWPORT.width, 390, 320]) {
    test(`moves no closed or open disclosure at ${width}px`, async ({ browser }) => {
      for (const open of [false, true]) {
        const server = await openHydratable(browser, { ...VIEWPORT, width });
        try {
          if (open) {
            for (const disclosure of DISCLOSURES)
              await parts(server.page, disclosure).trigger.click();
            // Focus and hover do not move a box, but a pressed control paints over one.
            await server.page.mouse.move(0, 0);
            // At the end of the page, anything that collapses for a moment pulls the scroll up.
            await server.page.evaluate(() =>
              window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }),
            );
          }
          const before = await boxes(server.page);
          const scrolled = await server.page.evaluate(() => window.scrollY);
          await server.hydrate();
          // Hydrated, the input's rows stay unfolded until it closes, so nothing moves.
          expect(await server.page.evaluate(() => window.scrollY)).toBe(scrolled);
          expect(await boxes(server.page)).toEqual(before);
        } finally {
          await server.context.close();
        }
      }
    });
  }

  for (const { width, text } of [
    { width: 1280, text: 100 },
    { width: 390, text: 100 },
    { width: 320, text: 100 },
    { width: 320, text: 200 },
  ]) {
    test(`hydrated, each trigger and region is the size main drew at ${width}px with ${text}% text`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser, { ...VIEWPORT, width });
      try {
        const { page } = server;
        await page.addStyleTag({ content: `html { font-size: ${text}%; }` });
        await server.hydrate();
        // Two recorded differences at 320px with 200% text: the band's label moves under its
        // title (COR-3656 AC10), and the card is 80px shorter (COR-3639).
        const compared = DISCLOSURES.filter(
          ({ block }) => !(width === 320 && text === 200 && ['band-row', 'card'].includes(block)),
        );
        const size = async (locator: Locator) => {
          const box = await locator.boundingBox();
          return box === null ? 'none' : `${Math.round(box.width)}x${Math.round(box.height)}`;
        };
        const closed: string[] = [];
        for (const disclosure of compared) {
          closed.push(await size(parts(page, disclosure).trigger));
        }
        for (const disclosure of DISCLOSURES) await parts(page, disclosure).trigger.click();
        await page.mouse.move(0, 0);
        const measured: Record<string, string> = {};
        for (const [index, disclosure] of compared.entries()) {
          const { trigger, region } = parts(page, disclosure);
          measured[disclosure.name] =
            `${closed[index]} ${await size(trigger)} ${await size(region)}`;
        }
        expect(measured).toEqual(MAIN_BOXES[`${width} ${text}`]);
      } finally {
        await server.context.close();
      }
    });
  }

  for (const hydrated of [false, true]) {
    test(`a double press selects no text, ${hydrated ? 'hydrated' : 'before the script'}`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser);
      try {
        const { page } = server;
        if (hydrated) await server.hydrate();
        const said = {
          name: 'ApprovalCard said',
          block: 'said',
          trigger: '.cinder-approval-card__said-toggle',
          region: '.cinder-approval-card__said-text',
        };
        for (const disclosure of [...DISCLOSURES, said]) {
          const { trigger } = parts(page, disclosure);
          // The mouse, not `dblclick()`, which waits for the box to hold still.
          await trigger.scrollIntoViewIfNeeded();
          const word = await trigger.evaluate((element) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
              if (node.textContent?.trim() === '') continue;
              if (!node.parentElement!.checkVisibility()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const box = range.getClientRects()[0]!;
              return { x: box.left + Math.min(8, box.width / 2), y: box.top + box.height / 2 };
            }
            throw new Error('The trigger draws no word');
          });
          await page.mouse.click(word.x, word.y, { clickCount: 1 });
          await page.mouse.down({ clickCount: 2 });
          await page.mouse.up({ clickCount: 2 });
          expect({
            trigger: disclosure.name,
            selected: await page.evaluate(() => window.getSelection()?.toString() ?? ''),
          }).toEqual({ trigger: disclosure.name, selected: '' });
        }
      } finally {
        await server.context.close();
      }
    });
  }

  test('keeps one opened before hydration open, and reports it once', async ({ browser }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      for (const disclosure of DISCLOSURES) await parts(page, disclosure).trigger.click();
      await server.hydrate();
      for (const disclosure of DISCLOSURES) {
        await expectDrawn(parts(page, disclosure).region, true);
      }
      const reported = await changes(page);
      expect(reported.toSorted(([a], [b]) => a.localeCompare(b))).toEqual([
        ['band-row', true],
        ['group-row', true],
        ['time-row', true],
        ['trigger', true],
        ['viewport-row', true],
      ]);

      // Opened before mount, the input stays unfolded; closed and opened again, it folds.
      const row = page.getByTestId('row');
      await expect(row.getByText('Photo attached')).toBeVisible();
      await expect(row.locator('.cinder-approval-card__show-all')).toHaveCount(0);
      const toggle = row.locator('.cinder-approval-card__input-toggle');
      await toggle.click();
      await toggle.click();
      await expect(row.getByText('Photo attached')).toBeHidden();
      await expect(row.locator('.cinder-approval-card__show-all')).toHaveText('Show all 7');
    } finally {
      await server.context.close();
    }
  });

  test('opens and closes with focus kept, and loses no draft or re-announces', async ({
    browser,
  }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      await server.hydrate();

      const decision = page.getByTestId('decision');
      await decision.getByRole('button', { name: 'Add note' }).click();
      await decision.getByRole('textbox', { name: 'Note' }).fill('Checked the photo');

      await page.evaluate(() => {
        const added: string[] = [];
        Object.assign(window, { added });
        for (const alert of document.querySelectorAll('[role="alert"]')) {
          new MutationObserver((records) => {
            for (const record of records)
              for (const node of record.addedNodes) added.push(node.nodeName);
          }).observe(alert, { childList: true, subtree: true, characterData: true });
        }
      });

      for (const disclosure of DISCLOSURES) {
        const { trigger, region } = parts(page, disclosure);
        await trigger.click();
        await expectDrawn(region, true);
        await trigger.click();
        await expectDrawn(region, false);
        await tabTo(page, trigger);
        await page.keyboard.press('Enter');
        await expectDrawn(region, true);
        expect(
          await trigger.evaluate(
            (element) =>
              document.activeElement === element ||
              document.activeElement === element.closest('summary'),
          ),
        ).toBe(true);
        await page.keyboard.press('Enter');
        await expectDrawn(region, false);
      }

      await expect(decision.getByRole('textbox', { name: 'Note' })).toHaveValue(
        'Checked the photo',
      );
      expect(await page.evaluate(() => (window as unknown as { added: string[] }).added)).toEqual(
        [],
      );
      const row = page.getByTestId('row');
      await row.locator('.cinder-approval-card__input-toggle').click();
      await expect(row.locator('.cinder-approval-card__show-all')).toHaveText('Show all 7');
    } finally {
      await server.context.close();
    }
  });
});

test.describe('the band with large text', () => {
  test.use({ javaScriptEnabled: false });

  for (const width of [320, 390]) {
    test(`gives its title at least half of the surface at ${width}px`, async ({ page }) => {
      await resizeAndSettle(page, { width, height: 900 });
      await openServerRenderedPage(page, bandExample, {
        path: '/server-rendered/band-group-row',
      });
      const surface = await page.locator('.cinder-stacked-list-item__band-surface').boundingBox();
      const title = await page.locator('.cinder-stacked-list-item__band-title').boundingBox();
      expect(title!.width).toBeGreaterThanOrEqual(surface!.width / 2);
      const cut = await page.locator('.cinder-stacked-list-item--band').evaluate((row) =>
        [...row.querySelectorAll<HTMLElement>('*')]
          .filter((element) => element.checkVisibility())
          .filter(
            (element) =>
              getComputedStyle(element).overflowX !== 'visible' &&
              element.scrollWidth > element.clientWidth,
          )
          .map((element) => element.className),
      );
      expect(cut).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
    });
  }
});
