#!/usr/bin/env bun
// COR-3209: measures the theme builder workbench's input-to-render time. A measurement, never a
// gate (AGENTS.md: a wall-clock target is a `*.bench.ts`): the target is a p95 of at most 200 ms,
// and a miss is printed, never failed. It used to be a Playwright test that failed `test:browser`
// whenever the host was slower than the target.
//
//   bun run --filter=@lostgradient/playground bench
//
// Each case takes three unmeasured warm-ups and then 20 samples, and reports the p95 by nearest
// rank (the 19th sample of 20 in ascending order). A sample runs inside the page: it starts the
// clock, dispatches the input, and stops it after the frame that shows the result has painted (two
// animation frames, so the new DOM has been laid out and drawn). For the light/dark switch the
// result lives in the preview iframe, so the clock also waits for the frame's document to take the
// new context. What a sample checks about the result (the catalogue shows the chosen category's
// rows, the frame took the property) still throws: a measurement of a broken page is no
// measurement.

import { preparePlaygroundMetadata } from '@lostgradient/testing/browser/playground-metadata';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { chromium, type Browser, type Page } from '@playwright/test';
import { resolve as resolvePath } from 'node:path';

const WARMUPS = 3;
const SAMPLES = 20;
const TARGET_MILLISECONDS = 200;

function nearestRankP95(samples: readonly number[]): number {
  const sorted = samples.toSorted((left, right) => left - right);
  return sorted[Math.ceil(0.95 * sorted.length) - 1]!;
}

async function collect(sample: (index: number) => Promise<number>): Promise<number[]> {
  for (let index = 0; index < WARMUPS; index += 1) await sample(index);
  const measured: number[] = [];
  for (let index = 0; index < SAMPLES; index += 1) measured.push(await sample(WARMUPS + index));
  return measured;
}

function report(name: string, samples: number[]): void {
  const p95 = nearestRankP95(samples);
  const verdict = p95 <= TARGET_MILLISECONDS ? 'within' : 'over';
  process.stdout.write(
    `  p95 ${name}: ${p95.toFixed(1)}ms (${verdict} the ${TARGET_MILLISECONDS}ms target)\n`,
  );
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  return port;
}

export async function startPlayground(
  playgroundRoot: string,
): Promise<{ origin: string; stop: () => Promise<void> }> {
  await preparePlaygroundMetadata(resolvePath(playgroundRoot, '../..'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const server = Bun.spawn(['bun', 'src/playground-server.ts'], {
    cwd: playgroundRoot,
    env: { ...process.env, PORT: String(port) },
    stdout: 'ignore',
    stderr: 'inherit',
  });
  // The server warms every documentation bundle before it answers /ready, which takes minutes on
  // a cold start.
  for (let attempt = 0; attempt < 720; attempt += 1) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(
        `The playground exited before /ready (${server.signalCode ?? server.exitCode}).`,
      );
    }
    const ready = await fetch(`${origin}/ready`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) {
      return {
        origin,
        stop: async () => {
          server.kill();
          await server.exited;
        },
      };
    }
    await Bun.sleep(500);
  }
  server.kill();
  throw new Error('The playground never answered /ready.');
}

async function waitForPaintedPreview(page: Page): Promise<void> {
  // A theme acknowledgement can arrive while the example components are still loading.
  const preview = page.getByTestId('theme-preview-frame').contentFrame();
  const revealed = preview.locator('#theme-preview-root[aria-busy="false"]');
  await revealed.waitFor({ state: 'visible' });
  await revealed.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function openBuilder(page: Page, origin: string): Promise<void> {
  await resizeAndSettle(page, { width: 1440, height: 900 });
  await page.goto(`${origin}/theme-builder`);
  await page.getByTestId('theme-workbench').waitFor();
  // The first evaluation of the draft runs the whole validation once, which takes seconds.
  await page.getByTestId('draft-ready').waitFor({ state: 'attached', timeout: 30_000 });
  await page
    .locator('[data-testid="preview-pane"][data-preview-applied="true"]')
    .waitFor({ state: 'attached' });
  await waitForPaintedPreview(page);
}

async function chooseCategory(page: Page, category: string): Promise<void> {
  await page
    .locator('#theme-builder-token-categories')
    .getByRole('radio', { name: category, exact: true })
    .click();
}

async function selectToken(page: Page, group: string, path: string): Promise<void> {
  await chooseCategory(page, group);
  await page.locator(`[data-token-path="${path}"]`).click();
  await page.locator(`[data-testid="selected-token-path"]:text-is("${path}")`).waitFor();
}

async function openCategory(page: Page, label: string): Promise<number> {
  return page.evaluate(async (wanted) => {
    const option = [
      ...document.querySelectorAll<HTMLElement>('#theme-builder-token-categories [role="radio"]'),
    ].find((candidate) => candidate.textContent?.trim() === wanted);
    if (option === undefined) throw new Error(`no category ${wanted}`);
    const start = performance.now();
    option.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const elapsed = performance.now() - start;
    // The list must show the chosen category's rows, as many as its count says.
    const count = document.querySelector('[data-testid="catalogue-count"]')?.textContent ?? '';
    const rows = document.querySelectorAll('[data-token-row-button]').length;
    if (option.getAttribute('aria-checked') !== 'true' || count !== `${rows} tokens`) {
      throw new Error(`catalogue still shows: ${count} with ${rows} rows, not ${wanted}`);
    }
    return elapsed;
  }, label);
}

async function setFilter(page: Page, value: string, measure: boolean): Promise<number> {
  return page.evaluate(
    async ({ value: next, measure: timed }) => {
      const input = document.querySelector('#theme-builder-token-filter') as HTMLInputElement;
      const start = performance.now();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const elapsed = performance.now() - start;
      const count = document.querySelector('[data-testid="catalogue-count"]')?.textContent ?? '';
      if (timed && !/^\d+ tokens?$/.test(count)) throw new Error(`catalogue count: ${count}`);
      return elapsed;
    },
    { value, measure },
  );
}

async function switchColorMode(page: Page, target: 'light' | 'dark'): Promise<number> {
  return page.evaluate(async (mode) => {
    const option = [
      ...document.querySelectorAll<HTMLElement>('#theme-builder-color-mode [role="radio"]'),
    ].find((candidate) => candidate.textContent?.trim().toLowerCase() === mode);
    if (option === undefined) throw new Error(`no color mode ${mode}`);
    const frameDocument = (document.querySelector('iframe') as HTMLIFrameElement).contentDocument!;
    const start = performance.now();
    option.click();
    const deadline = start + 5000;
    while (frameDocument.documentElement.dataset['theme'] !== mode) {
      if (performance.now() > deadline) throw new Error(`the frame never took ${mode}`);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now() - start;
  }, target);
}

/**
 * Measure input through Apply and the first painted result in one browser task. The live
 * preview can already show the new color by the time a second Playwright call arrives.
 * A palette fit can then adjust that color. Wait for the committed row and frame to agree
 * before the next input, even when Apply kept the exact color the preview already showed.
 */
async function commitEdit(
  page: Page,
  edit: { field: string; text: string; unit?: string; property: string; expected: string | null },
): Promise<number> {
  return page.evaluate(async ({ field, text, unit, property, expected }) => {
    const pane = document.querySelector<HTMLElement>('[data-testid="preview-pane"]')!;
    const root = pane.querySelector('iframe')!.contentDocument!.documentElement;
    const read = () => root.style.getPropertyValue(property).trim();
    const before = read();
    const revision = pane.dataset['previewRevision'];
    const draft = document.querySelector<HTMLElement>('[data-testid="draft-ready"]')!;
    const committed = Number(draft.dataset['draftRevision']);
    const path = document.querySelector('[data-testid="selected-token-path"]')!.textContent.trim();
    const row = document.querySelector(`[data-token-path="${path}"] [data-testid="row-value"]`)!;
    const input = document.querySelector<HTMLInputElement>(field)!;
    const apply = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Apply',
    )!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    const start = performance.now();
    descriptor.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (unit !== undefined) {
      const select = document.querySelector<HTMLSelectElement>(field.replace(/-amount$/, '-unit'))!;
      select.value = unit;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await Promise.resolve();
    if (apply.disabled) throw new Error(`Cannot apply ${path} = ${text}`);
    apply.click();
    const deadline = start + 5000;
    while (expected === null ? read() === before : read() !== expected) {
      if (performance.now() > deadline) throw new Error(`the frame never took ${property}`);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const elapsed = performance.now() - start;
    // A fitted palette can repeat the preceding solid. Completion is a committed draft,
    // not another change to that one CSS property.
    while (
      !apply.disabled ||
      document.querySelector('[data-testid="palette-drawing"]') ||
      pane.dataset['previewRevision'] === revision ||
      pane.dataset['previewApplied'] !== 'true' ||
      document.querySelector('[data-testid="live-preview"]') ||
      Number(draft.dataset['draftRevision']) !== committed + 1 ||
      row.textContent?.trim() !== read()
    ) {
      if (performance.now() > deadline) {
        throw new Error(
          `Did not commit ${path} = ${text}: draft ${committed} → ${draft.dataset['draftRevision']}, row ${row.textContent}, preview ${read()}`,
        );
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return elapsed;
  }, edit);
}

const COLD_START_TARGETS_MILLISECONDS = { unthrottled: 200, slowed: 600 };
const COLD_START_SLOWDOWN = 4;

/**
 * The longest main-thread task of a cold start (COR-254), recorded from before any script runs
 * until the draft, the preview and the checks panel are all ready.
 */
async function longestColdStartTask(
  browser: Browser,
  origin: string,
  slowdown: number,
): Promise<number> {
  const page = await browser.newPage();
  if (slowdown !== 1) {
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
  }
  await page.addInitScript(() => {
    const longTasks: number[] = [];
    (window as unknown as { recordedLongTasks: number[] }).recordedLongTasks = longTasks;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration);
    }).observe({ type: 'longtask', buffered: true });
  });
  await page.goto(`${origin}/theme-builder`);
  await page.getByTestId('theme-workbench').waitFor();
  await page.getByTestId('draft-ready').waitFor({ state: 'attached', timeout: 90_000 });
  await page
    .locator('[data-testid="preview-pane"][data-preview-applied="true"]')
    .waitFor({ state: 'attached', timeout: 90_000 });
  // The checks run for the page with the drawer closed; the app bar carries their verdict.
  await page
    .locator('[data-testid="export-readiness"][data-readiness="ready"]')
    .waitFor({ state: 'attached', timeout: 120_000 });
  await waitForPaintedPreview(page);
  // addInitScript registers the observer in both documents. Keep the longest task
  // from either, including work done before the preview's first visible frame.
  const longTasks = await page
    .getByTestId('theme-preview-frame')
    .evaluate((frame: HTMLIFrameElement) => {
      const read = (source: Window) =>
        (source as unknown as { recordedLongTasks: number[] }).recordedLongTasks;
      return [...read(window), ...read(frame.contentWindow!)];
    });
  await page.close();
  return Math.max(0, ...longTasks);
}

if (import.meta.main) {
  const playground = await startPlayground(resolvePath(import.meta.dirname, '..', '..'));
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    for (const [name, slowdown, target] of [
      ['unthrottled', 1, COLD_START_TARGETS_MILLISECONDS.unthrottled],
      [
        `${COLD_START_SLOWDOWN}x slowdown`,
        COLD_START_SLOWDOWN,
        COLD_START_TARGETS_MILLISECONDS.slowed,
      ],
    ] as const) {
      const longest = await longestColdStartTask(browser, playground.origin, slowdown);
      const verdict = longest <= target ? 'within' : 'over';
      process.stdout.write(
        `  longest main-thread task during cold start (${name}): ${longest.toFixed(0)}ms (${verdict} the ${target}ms target)\n`,
      );
    }
    const cases: [string, (page: Page) => Promise<number[]>][] = [
      [
        'open category',
        (page) => {
          const categories = ['Components', 'Foundations', 'Colors'] as const;
          return collect((index) => openCategory(page, categories[index % categories.length]!));
        },
      ],
      [
        'filter radius',
        async (page) => {
          await openCategory(page, 'Foundations');
          return collect(async () => {
            const elapsed = await setFilter(page, 'radius', true);
            await setFilter(page, '', false);
            return elapsed;
          });
        },
      ],
      [
        'switch light/dark',
        (page) => collect((index) => switchColorMode(page, index % 2 === 0 ? 'dark' : 'light')),
      ],
      [
        'commit radius edit',
        async (page) => {
          await selectToken(page, 'Foundations', 'radius.medium');
          return collect((index) =>
            commitEdit(page, {
              field: '#theme-builder-foundation-radius-medium-amount',
              text: `${2 + (index % 9)}`,
              unit: 'px',
              property: '--cinder-radius-md',
              expected: `${2 + (index % 9)}px`,
            }),
          );
        },
      ],
      [
        'commit accent edit',
        async (page) => {
          await selectToken(page, 'Colors', 'accent.solid');
          return collect((index) =>
            commitEdit(page, {
              field: '#theme-builder-color-accent-solid-text',
              text: `oklch(${(0.4 + (index % 8) * 0.05).toFixed(2)} 0.1 250)`,
              property: '--cinder-accent-solid',
              expected: null,
            }),
          );
        },
      ],
    ];
    for (const [name, run] of cases) {
      // A fresh page per case, as each Playwright test had one.
      const page = await browser.newPage();
      await openBuilder(page, playground.origin);
      report(name, await run(page));
      await page.close();
    }
  } finally {
    await browser?.close();
    await playground.stop();
  }
}
