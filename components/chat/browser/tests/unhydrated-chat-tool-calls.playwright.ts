/// <reference lib="dom" />
/**
 * COR-3685: a `Chat` draws its runs of tool calls, each call's details and a repeated call's list
 * with `<details>`, so a page that is never hydrated opens them.
 * `server-rendered/chat-tool-calls.svelte` is served with every script removed, once with
 * JavaScript off and once with it on, and then hydrated in place.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser, renderSvelteOnServer } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import {
  fetchHostPage,
  openServerRenderedPage,
  serverRenderedPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import { allComponentStyles } from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const SOURCE = new URL('./server-rendered/chat-tool-calls.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/chat-tool-calls';
const VIEWPORT = { width: 1280, height: 900 };

type Fold = 'run' | 'call' | 'list';

/** Each fold of the first run: what a person presses, and what it shows. */
function fold(page: Page, name: Fold): { trigger: Locator; region: Locator } {
  const run = page.locator('.chat-tool-call-timeline').first();
  const call = run.locator('[data-cinder-tool-call-id="lookup"]');
  const list = run.locator('[data-cinder-tool-call-repeat]');
  if (name === 'run') {
    return {
      trigger: run.locator('.chat-tool-call-toggle'),
      region: run.locator('.chat-tool-call-list'),
    };
  }
  const item = name === 'call' ? call : list;
  return {
    trigger: item.locator('.chat-tool-call-row'),
    region: item.locator('.chat-tool-call-details'),
  };
}

/** `toBeHidden` misreads content `::details-content` skips in some engines, so the browser is asked. */
async function expectDrawn(region: Locator, drawn: boolean, message = ''): Promise<void> {
  const visible = () => region.evaluate((element) => element.checkVisibility());
  await expect.poll(visible, { message }).toBe(drawn);
}

/**
 * A click, after the pointer is already over its target. WebKit drops a press sent in the same
 * step as the scroll Playwright makes for it inside a scroller, and `hover` makes that scroll and
 * the hit test a step of their own.
 */
async function press(trigger: Locator): Promise<void> {
  await trigger.hover();
  await trigger.click();
}

/** Tab from the top of the page until the focus is on the trigger. */
async function tabTo(page: Page, trigger: Locator): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.click(1, 1);
  for (let presses = 0; presses < 60; presses += 1) {
    await page.keyboard.press('Tab');
    if (await trigger.evaluate((element) => document.activeElement === element)) return;
  }
  throw new Error('Tab never reached the trigger');
}

async function focused(trigger: Locator): Promise<boolean> {
  return trigger.evaluate((element) => document.activeElement === element);
}

/** Lets a queued `toggle` event and the state it writes settle. */
async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(0))),
      ),
  );
}

let styles: string;
let rendered: ServerRenderedPage;
/** How many paragraphs stand between the two runs of each table transcript. */
const TABLES = { short: 0, 'nearly full': 2, long: 12 } as const;
/** A transcript of two closed runs, the second its last message, by its number of paragraphs. */
const tables = new Map<number, ServerRenderedPage>();
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

async function buildHydration() {
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-chat-tool-calls-'));
  try {
    const entry = new URL('./server-rendered/hydrate-chat-tool-calls.ts', import.meta.url).pathname;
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
  const [host, componentStyles, body] = await Promise.all([
    fetchHostPage(),
    allComponentStyles(),
    renderSvelteOnServer(SOURCE),
  ]);
  styles = componentStyles;
  rendered = serverRenderedPage(host, body, `<style>${styles}</style>`);
  for (const paragraphs of Object.values(TABLES)) {
    const markup = await renderSvelteOnServer(SOURCE, { table: paragraphs });
    tables.set(paragraphs, serverRenderedPage(host, markup, `<style>${styles}</style>`));
  }
  clientOutputs = await buildHydration();
});

/** The served page in a context that can run the script that hydrates it, which `hydrate` runs. */
async function openHydratable(browser: Browser, viewport = VIEWPORT, table?: number) {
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
  const served = table === undefined ? rendered : tables.get(table)!;
  await openServerRenderedPage(page, served, { path: PATH });
  await page.addScriptTag({ url: '/hydrate-chat-tool-calls.js', type: 'module' });
  await expect(page.locator('body[data-ready]')).toBeAttached();
  async function hydrate(arrived = 0): Promise<void> {
    await page.evaluate(
      ([count, paragraphs]) =>
        (
          window as unknown as {
            hydrateToolCalls: (arrived: number, table?: number) => void;
          }
        ).hydrateToolCalls(count, paragraphs),
      [arrived, table] as const,
    );
    await nextFrames(page);
    expect(warnings).toEqual([]);
  }
  return { context, page, hydrate, warnings };
}

async function reports(page: Page): Promise<boolean[]> {
  return page.evaluate(() => (window as unknown as { expandedReports: boolean[] }).expandedReports);
}

type Calls = {
  add: (id: string, outcome: string, name?: string) => void;
  settle: (id: string, outcome: string) => void;
  say: () => void;
  toEnd: () => void;
};

async function change(page: Page, ...step: [keyof Calls, ...string[]]): Promise<void> {
  await page.evaluate(([method, ...args]) => {
    const calls = (window as unknown as { toolCalls: Record<string, (...a: string[]) => void> })
      .toolCalls;
    calls[method]!(...args);
  }, step);
  await nextFrames(page);
}

/** Where an element is drawn on the screen. */
async function place(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [box.x, box.y, box.width, box.height].map((value) => Math.round(value));
  });
}

async function places(page: Page) {
  return {
    run: await place(fold(page, 'run').trigger),
    call: await place(fold(page, 'call').trigger),
    list: await place(fold(page, 'list').trigger),
  };
}

/**
 * Scrolls the transcript with the wheel, as a person does, until the run's header is just inside
 * it, so what they read from there down is on the screen.
 */
async function readFromRun(page: Page): Promise<void> {
  const timeline = page.locator('.chat-timeline');
  const offset = async () => {
    const [header, box] = await Promise.all([
      fold(page, 'run').trigger.boundingBox(),
      timeline.boundingBox(),
    ]);
    return { distance: Math.round(header!.y - box!.y - 8), box: box! };
  };
  const { distance, box } = await offset();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, distance);
  const remaining = async () => {
    const after = await offset();
    return Math.abs(after.distance);
  };
  await expect.poll(remaining).toBeLessThanOrEqual(1);
  await nextFrames(page);
}

/** Scrolls the transcript, with the wheel, until the trigger is at the bottom of what shows. */
async function restAtBottomEdge(page: Page, trigger: Locator): Promise<void> {
  const timeline = page.locator('.chat-timeline');
  const short = async () => {
    const [control, box] = await Promise.all([trigger.boundingBox(), timeline.boundingBox()]);
    return { distance: Math.round(control!.y + control!.height - box!.y - box!.height + 24), box };
  };
  const { distance, box } = await short();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, distance);
  const remaining = async () => {
    const now = await short();
    return Math.abs(now.distance);
  };
  await expect.poll(remaining).toBeLessThanOrEqual(2);
  await nextFrames(page);
}

/** Whether the Input ends below the transcript, and whether the row left it at the top. */
async function beyondView(page: Page, trigger: Locator, input: Locator) {
  const [box, control, panel] = await Promise.all([
    page.locator('.chat-timeline').boundingBox(),
    trigger.boundingBox(),
    input.boundingBox(),
  ]);
  return {
    inputBelow: panel!.y + panel!.height > box!.y + box!.height + 1,
    rowAbove: control!.y < box!.y - 1,
  };
}

/**
 * What an engine says, now and then, of these presses in a long chat, by the engine that says it:
 * each was drawn the same with `main`'s chat source in place of this one, so neither is what these
 * tests are about.
 */
const ENGINE_NOTICES: ReadonlyMap<string, string> = new Map([
  ['webkit', 'ResizeObserver loop completed with undelivered notifications.'],
  ['firefox', 'scroll-linked positioning effect'],
]);

function expectOnlyEngineNotices(browser: Browser, warnings: string[]): void {
  const notice = ENGINE_NOTICES.get(browser.browserType().name());
  const others = warnings.filter((warning) => notice === undefined || !warning.includes(notice));
  expect(others).toEqual([]);
}

type Steps = {
  chat: keyof typeof TABLES;
  from: 'top' | number;
  presses: 'none' | 'one' | 'two' | 'run and call' | 'closed again';
  then: 'nothing' | 'wheel' | 'shift+tab';
};

/**
 * Puts a reader `from` there, presses, and hands the chat two replies; the presses come before the
 * script or after it. Says how far takeover moved them, and where the replies left them.
 */
async function pressAndListen(
  browser: Browser,
  { chat, from, presses, then }: Steps,
  when: 'before the script' | 'after takeover',
): Promise<{ takeover: number; outcome: string; landed: number; warnings: string[] }> {
  const server = await openHydratable(browser, VIEWPORT, TABLES[chat]);
  try {
    const { page } = server;
    const timeline = page.locator('.chat-timeline');
    const top = () => timeline.evaluate((element) => Math.round(element.scrollTop));
    const distanceFromEnd = () =>
      timeline.evaluate((element) =>
        Math.round(element.scrollHeight - element.clientHeight - element.scrollTop),
      );
    /** Where the transcript is once it has stopped moving. */
    const rested = async () => {
      let last = Number.NaN;
      await expect
        .poll(async () => {
          await nextFrames(page);
          await nextFrames(page);
          const now = await top();
          const still = now === last;
          last = now;
          return still;
        })
        .toBe(true);
      return last;
    };
    if (when === 'after takeover') {
      await server.hydrate();
      await rested();
    }
    await timeline.evaluate((element, place) => {
      element.scrollTop = place === 'top' ? 0 : element.scrollHeight - element.clientHeight - place;
    }, from);
    await rested();

    const runs = page.locator('.chat-tool-call-timeline');
    const first = runs.first().locator('.chat-tool-call-toggle');
    const lastRun = runs.last();
    const near = from === 'top' ? first : lastRun.locator('.chat-tool-call-toggle');
    if (presses === 'none') {
      // The reader a press taken back is compared with: the same place, nothing pressed.
    } else if (presses === 'two') {
      await press(first);
      await press(lastRun.locator('.chat-tool-call-toggle'));
    } else {
      await press(near);
      if (presses === 'closed again') await press(near);
      if (presses === 'run and call') {
        await press(lastRun.locator('.chat-tool-call-row').first());
      }
    }

    let takeover = 0;
    if (when === 'before the script') {
      const before = await rested();
      await server.hydrate();
      takeover = (await rested()) - before;
    }
    const landed = await distanceFromEnd();

    if (then === 'wheel') {
      const before = await rested();
      await timeline.hover();
      await page.mouse.wheel(0, -200);
      if (before > 0) await expect.poll(top).toBeLessThan(before);
    }
    if (then === 'shift+tab') {
      await lastRun.locator('.chat-tool-call-toggle').focus();
      await expect(async () => {
        await page.keyboard.press('Shift+Tab');
        expect(await focused(first)).toBe(true);
      }).toPass({ intervals: [0] });
    }

    const before = await rested();
    for (let reply = 0; reply < 2; reply += 1) {
      await change(page, 'say');
      await rested();
    }
    const now = await top();
    const outcome =
      (await distanceFromEnd()) <= 40
        ? 'followed'
        : Math.abs(now - before) <= 1
          ? 'stayed'
          : `moved ${now - before}px`;
    return { takeover, outcome, landed, warnings: server.warnings };
  } finally {
    await server.context.close();
  }
}

/**
 * The open run is still where it was read. The header's own height follows its words, which change
 * while a step runs (two lines can become one), as when it was a button. That height is all that
 * may move: the rows stay put on screen where the engine anchors the scroll below the header, and
 * otherwise rise or fall with it under a header that stays put.
 */
async function expectUnmoved(
  page: Page,
  before: Awaited<ReturnType<typeof places>>,
  step: string,
): Promise<void> {
  const now = await places(page);
  const grown = now.run[3]! - before.run[3]!;
  const moved = now.call[1]! - before.call[1]!;
  expect([0, grown], `${step}: rows moved ${moved}px, header grew ${grown}px`).toContain(moved);
  const shifted = (box: number[], by: number) => [box[0], box[1]! + by, box[2], box[3]];
  expect(now.call, `${step}: the call`).toEqual(shifted(before.call, moved));
  expect(now.list, `${step}: the list`).toEqual(shifted(before.list, moved));
  expect(now.run.slice(0, 3), `${step}: the header`).toEqual(
    shifted(before.run, moved - grown).slice(0, 3),
  );
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled, viewport: VIEWPORT });

    test.beforeEach(async ({ page }) => {
      await openServerRenderedPage(page, rendered, { path: PATH });
    });

    for (const [name, shows] of [
      ['run', 'lookup order'],
      ['call', 'answer of lookup'],
      ['list', 'answer of read-3'],
    ] as const) {
      test(`opens and closes the ${name} by pointer, Enter and Space`, async ({ page }) => {
        const run = fold(page, 'run');
        if (name !== 'run') await press(run.trigger);
        const { trigger, region } = fold(page, name);
        await expectDrawn(region, false);
        await press(trigger);
        await expectDrawn(region, true);
        await expect(region).toContainText(shows);
        await press(trigger);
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

    test('tabs through an open run in the order it is drawn', async ({ page }) => {
      const run = fold(page, 'run');
      await press(run.trigger);
      await tabTo(page, run.trigger);
      const order: string[] = [];
      for (let presses = 0; presses < 3; presses += 1) {
        await page.keyboard.press('Tab');
        order.push(
          await page.evaluate(() => {
            const item = document.activeElement?.closest('.chat-tool-call-item');
            return (
              item?.getAttribute('data-cinder-tool-call-id') ??
              item?.getAttribute('data-cinder-tool-call-repeat') ??
              'elsewhere'
            );
          }),
        );
      }
      expect(order).toEqual(['lookup', 'inspect', '3']);
    });

    test('draws its triggers in the color of a button under forced colors', async ({
      browserName,
      page,
    }) => {
      // Chromium paints a `<summary>`, and each part of it with a color of its own, as a link.
      test.skip(browserName !== 'chromium', 'only Chromium paints a summary as a link');
      await page.emulateMedia({ forcedColors: 'active' });
      const unlike = await page
        .locator('summary.chat-tool-call-toggle, summary.chat-tool-call-row')
        .evaluateAll((summaries) => {
          const button = document.body.appendChild(document.createElement('button'));
          const expected = getComputedStyle(button).color;
          button.remove();
          return (
            summaries
              .flatMap((summary) => [summary, ...summary.querySelectorAll('*')])
              // Forced colors leave an icon its own color, in a button as here.
              .filter((element) => element.closest('svg') === null)
              .filter((element) => getComputedStyle(element).color !== expected)
              .map((element) => element.getAttribute('class') ?? element.tagName)
          );
        });
      expect(unlike).toEqual([]);
    });

    test('keeps a call that opens an inspector a button', async ({ page }) => {
      const row = page.locator('[data-cinder-tool-call-row="inspect"]');
      expect(await row.evaluate((element) => element.tagName)).toBe('BUTTON');
      await expect(row).toHaveAttribute('aria-pressed', 'false');
    });
  });
}

test.describe('through hydration', () => {
  for (const width of [VIEWPORT.width, 390, 320]) {
    test(`keeps what a person opened or closed, moving nothing, at ${width}px`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser, { ...VIEWPORT, width });
      try {
        const { page } = server;
        const failed = page.locator('.chat-tool-call-timeline').nth(1);
        const failedToggle = failed.locator('.chat-tool-call-toggle');
        const failedList = failed.locator('.chat-tool-call-list');
        await expectDrawn(failedList, true);
        await press(failedToggle);
        for (const name of ['run', 'call', 'list'] as const) await press(fold(page, name).trigger);
        await page.mouse.move(0, 0);
        // Each press took before the script starts, so a difference afterwards is hydration's.
        await expectDrawn(failedList, false, 'closed before the script');
        for (const name of ['run', 'call', 'list'] as const) {
          await expectDrawn(fold(page, name).region, true, `${name} opened before the script`);
        }
        const before = await places(page);
        await server.hydrate();
        for (const name of ['run', 'call', 'list'] as const) {
          await expectDrawn(fold(page, name).region, true);
        }
        await expectDrawn(failedList, false);
        expect(await places(page)).toEqual(before);
        const reported = await reports(page);
        expect(reported.toSorted((a, b) => Number(a) - Number(b))).toEqual([false, true]);
        expect(await focused(fold(page, 'list').trigger)).toBe(true);
      } finally {
        await server.context.close();
      }
    });
  }

  test('neither loses nor reports twice a press as the script starts', async ({ browser }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      // The press and the hydration in one task, so the `toggle` event is still queued.
      await fold(page, 'run').trigger.evaluate((element) => {
        (element as HTMLElement).focus();
        (element as HTMLElement).click();
        (window as unknown as { hydrateToolCalls: () => void }).hydrateToolCalls();
      });
      await nextFrames(page);
      await expectDrawn(fold(page, 'run').region, true);
      expect(await reports(page)).toEqual([true]);
      expect(await focused(fold(page, 'run').trigger)).toBe(true);
      expect(server.warnings).toEqual([]);
    } finally {
      await server.context.close();
    }
  });

  test('hydrated, opens and closes with focus kept, reported once each', async ({ browser }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      await server.hydrate();
      for (const name of ['run', 'call', 'list'] as const) {
        const { trigger, region } = fold(page, name);
        await press(trigger);
        await expectDrawn(region, true);
        await press(trigger);
        await expectDrawn(region, false);
        await trigger.focus();
        await page.keyboard.press('Enter');
        await expectDrawn(region, true);
        await page.keyboard.press('Escape');
        await expectDrawn(region, true);
        await page.keyboard.press('Space');
        await expectDrawn(region, false);
        expect(await focused(trigger)).toBe(true);
        await press(trigger);
      }
      // The run's presses alone are reported: open, close, open, close, open.
      expect(await reports(page)).toEqual([true, false, true, false, true]);
    } finally {
      await server.context.close();
    }
  });

  for (const hydratedFirst of [false, true]) {
    test(`keeps an open run where it is as calls arrive, opened ${hydratedFirst ? 'after' : 'before'} the script`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser);
      try {
        const { page } = server;
        if (hydratedFirst) await server.hydrate();
        for (const name of ['run', 'call', 'list'] as const) await press(fold(page, name).trigger);
        await page.mouse.move(0, 0);
        if (!hydratedFirst) {
          const opened = await places(page);
          // Calls that reached the page before the script did.
          await server.hydrate(2);
          expect(await places(page)).toEqual(opened);
        }
        await readFromRun(page);
        let before = await places(page);
        const steps: [keyof Calls, ...string[]][] = [
          // The list's own tool again, which grows the open list.
          ['add', 'read-4', 'success', 'read_file'],
          ['add', 'later-1', 'pending'],
          ['settle', 'later-1', 'success'],
          ['add', 'later-2', 'pending'],
          ['settle', 'later-2', 'error'],
        ];
        for (const step of steps) {
          await change(page, ...step);
          for (const name of ['run', 'call', 'list'] as const) {
            await expectDrawn(fold(page, name).region, true, `${name} after ${step.join(' ')}`);
          }
          await expectUnmoved(page, before, step.join(' '));
          before = await places(page);
        }
        if (hydratedFirst) {
          await expect(page.locator('.chat-tool-call-repeated-call')).toHaveCount(4);
        }

        // A call a person opened does not fold into the same call arriving after it.
        await change(page, 'add', 'note-1', 'success', 'send_note');
        const note = page.locator('[data-cinder-tool-call-id="note-1"]');
        await press(note.locator('.chat-tool-call-row'));
        await expectDrawn(note.locator('.chat-tool-call-details'), true);
        await change(page, 'add', 'note-2', 'success', 'send_note');
        // Where the reader is now is the chat's resting end, so it follows the new call: what
        // must hold is that the opened call keeps its own row, open.
        await expectDrawn(note.locator('.chat-tool-call-details'), true);
        await expect(page.locator('[data-cinder-tool-call-id="note-2"]')).toBeVisible();
        expect(server.warnings).toEqual([]);
      } finally {
        await server.context.close();
      }
    });
  }

  test('brings a call’s Input into view as it opens, keeping its row on screen', async ({
    browser,
  }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      await server.hydrate();
      await press(fold(page, 'run').trigger);
      for (const name of ['call', 'list'] as const) {
        const { trigger, region } = fold(page, name);
        for (const how of ['pointer', 'Enter', 'opened again'] as const) {
          await restAtBottomEdge(page, trigger);
          if (how === 'pointer') await press(trigger);
          else {
            await trigger.focus();
            await page.keyboard.press('Enter');
          }
          await expectDrawn(region, true, `${name} by ${how}`);
          const input = region.locator('.cinder-code-block').first();
          await expect(input.locator('.cinder-code-block__highlighted')).toBeAttached();
          await expect
            .poll(() => beyondView(page, trigger, input), { message: `${name} by ${how}` })
            .toEqual({ inputBelow: false, rowAbove: false });
          await press(trigger);
          await expectDrawn(region, false);
        }
      }
      expect(server.warnings).toEqual([]);
    } finally {
      await server.context.close();
    }
  });

  test('brings a call’s Input into view for a reader far up', async ({ browser }) => {
    const server = await openHydratable(browser, VIEWPORT, TABLES.long);
    try {
      const { page } = server;
      await server.hydrate();
      const run = page.locator('.chat-tool-call-timeline').last();
      await press(run.locator('.chat-tool-call-toggle'));
      // Scrolled back up from where the chat last rested, until the row is at the bottom edge.
      const row = run.locator('.chat-tool-call-row').first();
      await restAtBottomEdge(page, row);
      await press(row);
      const input = run.locator('.cinder-code-block').first();
      await expect(input.locator('.cinder-code-block__highlighted')).toBeAttached();
      await expect
        .poll(() => beyondView(page, row, input))
        .toEqual({ inputBelow: false, rowAbove: false });
      expectOnlyEngineNotices(browser, server.warnings);
    } finally {
      await server.context.close();
    }
  });

  for (const from of ['where the Input was brought into view', 'where it was pressed'] as const) {
    test(`keeps Jump to latest, and the reader, as they move up a little from ${from}`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser);
      try {
        const { page } = server;
        const timeline = page.locator('.chat-timeline');
        const jump = page.locator('.chat-jump-button');
        const top = () => timeline.evaluate((element) => Math.round(element.scrollTop));
        await server.hydrate();
        let pressedAt: number;
        if (from === 'where it was pressed') {
          // The failed run of one call near the end, drawn open. With its call shut, shutting and
          // opening the run hides less than the distance Jump to latest is offered at without the
          // press.
          const run = page.locator('.chat-tool-call-timeline').last();
          const toggle = run.locator('.chat-tool-call-toggle');
          const list = run.locator('.chat-tool-call-list');
          await press(run.locator('.chat-tool-call-row'));
          await press(toggle);
          await expectDrawn(list, false);
          await nextFrames(page);
          await nextFrames(page);
          pressedAt = await top();
          await press(toggle);
          await expectDrawn(list, true);
        } else {
          await press(fold(page, 'run').trigger);
          const { trigger, region } = fold(page, 'call');
          await restAtBottomEdge(page, trigger);
          pressedAt = await top();
          await press(trigger);
          await expectDrawn(region, true);
          const input = region.locator('.cinder-code-block').first();
          await expect
            .poll(() => beyondView(page, trigger, input))
            .toEqual({ inputBelow: false, rowAbove: false });
        }
        await expect(jump).toBeVisible();
        await nextFrames(page);
        // Neither a wheel nor a key: a scrollbar, or the browser bringing something into view.
        if (from === 'where it was pressed') {
          // Back above the press, further from the end than a message follows from (150px) and
          // nearer than Jump to latest is offered at for the distance alone (200px).
          // Placed again until it holds: a row drawn for the first time can change the height.
          await expect(async () => {
            await timeline.evaluate((element) => {
              element.scrollTop = element.scrollHeight - element.clientHeight - 175;
            });
            await nextFrames(page);
            await nextFrames(page);
            const distance = await timeline.evaluate((element) =>
              Math.round(element.scrollHeight - element.clientHeight - element.scrollTop),
            );
            expect(distance).toBe(175);
          }).toPass();
          expect(await top()).toBeLessThan(pressedAt - 2);
        } else {
          await timeline.evaluate((element) => {
            element.scrollTop -= 20;
          });
        }
        await nextFrames(page);
        await nextFrames(page);
        await expect(jump).toBeVisible();
        const before = await top();
        await change(page, 'say');
        await nextFrames(page);
        await nextFrames(page);
        await expect(jump).toBeVisible();
        expect(await top()).toBe(before);
        expectOnlyEngineNotices(browser, server.warnings);
      } finally {
        await server.context.close();
      }
    });
  }

  test('keeps focus on a running call’s row as it fails into an inspector', async ({ browser }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      await server.hydrate();
      await press(fold(page, 'run').trigger);
      await change(page, 'add', 'doomed-1', 'pending');
      const row = page.locator('[data-cinder-tool-call-row="doomed-1"]');
      await press(row);
      await row.focus();
      await change(page, 'settle', 'doomed-1', 'error');
      await expect.poll(() => row.evaluate((element) => element.tagName)).toBe('BUTTON');
      await expect.poll(() => focused(row)).toBe(true);
      expect(server.warnings).toEqual([]);
    } finally {
      await server.context.close();
    }
  });

  test('leaves focus where the page put it as a focused row is redrawn', async ({ browser }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      await server.hydrate();
      await press(fold(page, 'run').trigger);
      await change(page, 'add', 'doomed-2', 'pending');
      const row = page.locator('[data-cinder-tool-call-row="doomed-2"]');
      await press(row);
      await row.focus();
      // The page moves focus itself as the row is taken out.
      const composer = page.getByRole('textbox').last();
      await row.evaluate(
        (summary, target) => {
          new MutationObserver((_, observer) => {
            if (summary.isConnected) return;
            observer.disconnect();
            (target as HTMLElement).focus();
          }).observe(document.body, { childList: true, subtree: true });
        },
        await composer.elementHandle(),
      );
      await change(page, 'settle', 'doomed-2', 'error');
      await expect.poll(() => row.evaluate((element) => element.tagName)).toBe('BUTTON');
      await nextFrames(page);
      expect(await focused(composer)).toBe(true);
      expect(server.warnings).toEqual([]);
    } finally {
      await server.context.close();
    }
  });

  for (const reader of ['scrolled', 'sent by scrollToBottom'] as const) {
    test(`follows a reader who opened a run before the script and was then ${reader} to the end`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser);
      try {
        const { page } = server;
        const timeline = page.locator('.chat-timeline');
        const distanceFromEnd = () =>
          timeline.evaluate((element) =>
            Math.round(element.scrollHeight - element.clientHeight - element.scrollTop),
          );
        await press(fold(page, 'run').trigger);
        await expectDrawn(fold(page, 'run').region, true);
        if (reader === 'scrolled') {
          await timeline.hover();
          // Firefox drops, or cuts short, a wheel sent before a new page has drawn.
          await expect(async () => {
            await page.mouse.wheel(0, 100_000);
            expect(await distanceFromEnd()).toBeLessThanOrEqual(1);
          }).toPass();
        }
        await server.hydrate();
        if (reader !== 'scrolled') {
          await change(page, 'toEnd');
          await expect.poll(distanceFromEnd).toBeLessThanOrEqual(40);
        }
        const top = () => timeline.evaluate((element) => element.scrollTop);
        const startingTop = await top();
        await change(page, 'say');
        await expect.poll(top).toBeGreaterThan(startingTop);
        // At the end still: the true end, or where the chat rests its last row, a few pixels short.
        await expect.poll(distanceFromEnd).toBeLessThanOrEqual(40);
        expect(server.warnings).toEqual([]);
      } finally {
        await server.context.close();
      }
    });
  }

  // A press before the script does what the same press does after takeover: the same steps, taken
  // both ways, end the same way, and takeover itself moves nothing.
  for (const [chat, from, presses, then] of [
    ['short', 'top', 'one', 'nothing'],
    ['short', 'top', 'two', 'nothing'],
    ['nearly full', 'top', 'one', 'nothing'],
    ['nearly full', 'top', 'two', 'nothing'],
    ['nearly full', 0, 'one', 'nothing'],
    ['nearly full', 0, 'two', 'nothing'],
    ['long', 1000, 'run and call', 'nothing'],
    ['long', 1000, 'one', 'shift+tab'],
    ['nearly full', 3, 'one', 'wheel'],
    ['nearly full', 140, 'two', 'nothing'],
    ['long', 'top', 'one', 'nothing'],
    ['long', 'top', 'two', 'nothing'],
    ['long', 0, 'one', 'nothing'],
    ['long', 0, 'two', 'nothing'],
    ['long', 0, 'two', 'wheel'],
    ['long', 0, 'one', 'wheel'],
    ['long', 0, 'one', 'shift+tab'],
    ['long', 0, 'run and call', 'nothing'],
    ['long', 0, 'run and call', 'shift+tab'],
    ['long', 0, 'closed again', 'nothing'],
    ['long', 3, 'one', 'nothing'],
    ['long', 3, 'run and call', 'nothing'],
    ['long', 140, 'one', 'nothing'],
    ['long', 140, 'closed again', 'nothing'],
  ] as const) {
    test(`early as late: ${chat}, from ${from}, ${presses}, then ${then}`, async ({ browser }) => {
      const steps = { chat, from, presses, then };
      const late = await pressAndListen(browser, steps, 'after takeover');
      const early = await pressAndListen(browser, steps, 'before the script');
      expect(early.outcome).toBe(late.outcome);
      // A press taken back leaves no trace in the page, so the chat rests that reader, who is at
      // or near the end, where it rests one at the end who pressed nothing.
      if (presses !== 'closed again') expect(early.takeover, 'moved at takeover').toBe(0);
      else {
        const unpressed = await pressAndListen(
          browser,
          { ...steps, from: 0, presses: 'none' },
          'before the script',
        );
        expect(early.landed, 'where takeover left them').toBe(unpressed.landed);
      }
      expectOnlyEngineNotices(browser, late.warnings);
      expectOnlyEngineNotices(browser, early.warnings);
    });
  }

  test('still follows the newest message', async ({ browser }) => {
    const server = await openHydratable(browser);
    try {
      const { page } = server;
      await server.hydrate();
      const distanceFromEnd = () =>
        page
          .locator('.chat-timeline')
          .evaluate((element) =>
            Math.round(element.scrollHeight - element.clientHeight - element.scrollTop),
          );
      const rested = await distanceFromEnd();
      const top = () => page.locator('.chat-timeline').evaluate((element) => element.scrollTop);
      const startingTop = await top();
      await change(page, 'say');
      await expect.poll(top).toBeGreaterThan(startingTop);
      // A pixel of rounding in WebKit.
      await expect.poll(distanceFromEnd).toBeLessThanOrEqual(rested + 1);
    } finally {
      await server.context.close();
    }
  });

  for (const hydrated of [false, true]) {
    test(`a double press selects no text, ${hydrated ? 'hydrated' : 'before the script'}`, async ({
      browser,
    }) => {
      const server = await openHydratable(browser);
      try {
        const { page } = server;
        if (hydrated) await server.hydrate();
        for (const name of ['run', 'call', 'list'] as const) {
          const { trigger } = fold(page, name);
          await trigger.scrollIntoViewIfNeeded();
          await trigger.dblclick();
          expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
          // Open it again for the folds inside.
          if (name === 'run') await press(trigger);
        }
      } finally {
        await server.context.close();
      }
    });
  }
});
