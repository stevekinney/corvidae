import { expect, test, type Page } from '@playwright/test';

import {
  chooseCategory,
  openBuilder,
  previewFrame,
  trackConsoleProblems,
  waitForScene,
} from './support/theme-builder.ts';

/**
 * Input-to-render budget for the workbench: p95 of 20 samples, nearest rank (the 19th
 * sample of 20 in ascending order), after three unmeasured warm-ups, at most 200ms.
 *
 * A sample runs inside the page: it starts the clock, dispatches the input, and stops it
 * after the frame that shows the result has painted (two animation frames, so the new DOM
 * has been laid out and drawn). For the light/dark switch the result lives in the preview
 * iframe, so the clock also waits for the frame's document to take the new context.
 */
const WARMUPS = 3;
const SAMPLES = 20;
const BUDGET_MS = 200;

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

function expectWithinBudget(name: string, samples: number[]): void {
  expect(samples).toHaveLength(SAMPLES);
  const p95 = nearestRankP95(samples);
  test.info().annotations.push({ type: 'p95', description: `${name}: ${p95.toFixed(1)}ms` });
  process.stdout.write(`  p95 ${name}: ${p95.toFixed(1)}ms (limit ${BUDGET_MS}ms)\n`);
  expect(p95, `${name} p95 (nearest rank, 19th of 20)`).toBeLessThanOrEqual(BUDGET_MS);
}

let problems: string[] = [];

test.beforeEach(async ({ page }) => {
  problems = trackConsoleProblems(page);
  await openBuilder(page, { width: 1440, height: 900 });
  await waitForScene(await previewFrame(page));
});

test.afterEach(() => {
  expect(problems, 'console errors and warnings are defects').toEqual([]);
});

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
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, next);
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

test.describe('input to render', () => {
  test('opening a category', async ({ page }) => {
    const categories = ['Components', 'Foundations', 'Colors'] as const;
    const samples = await collect((index) =>
      openCategory(page, categories[index % categories.length]!),
    );
    expectWithinBudget('open category', samples);
  });

  test('filtering radius', async ({ page }) => {
    await openCategory(page, 'Foundations');
    const samples = await collect(async () => {
      const elapsed = await setFilter(page, 'radius', true);
      await setFilter(page, '', false);
      return elapsed;
    });
    expectWithinBudget('filter radius', samples);
  });

  test('switching light and dark', async ({ page }) => {
    const samples = await collect((index) =>
      switchColorMode(page, index % 2 === 0 ? 'dark' : 'light'),
    );
    expectWithinBudget('switch light/dark', samples);
  });

  test('committing a radius edit', async ({ page }) => {
    await selectToken(page, 'Foundations', 'radius.medium');
    const samples = await collect((index) =>
      commitEdit(page, {
        field: '#theme-builder-foundation-radius-medium-amount',
        text: `${2 + (index % 9)}`,
        unit: 'px',
        property: '--cinder-radius-md',
        expected: `${2 + (index % 9)}px`,
      }),
    );
    expectWithinBudget('commit radius edit', samples);
  });

  test('committing an accent edit', async ({ page }) => {
    await selectToken(page, 'Colors', 'accent.solid');
    const samples = await collect((index) =>
      commitEdit(page, {
        field: '#theme-builder-color-accent-solid-text',
        text: `oklch(${(0.4 + (index % 8) * 0.05).toFixed(2)} 0.1 250)`,
        property: '--cinder-accent-solid',
        expected: null,
      }),
    );
    expectWithinBudget('commit accent edit', samples);
  });
});

async function selectToken(
  page: Page,
  group: 'Foundations' | 'Colors' | 'Components',
  path: string,
): Promise<void> {
  await chooseCategory(page, group);
  await page.locator(`[data-token-path="${path}"]`).click();
  await expect(page.getByTestId('selected-token-path')).toHaveText(path);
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
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const start = performance.now();
    setter.call(input, text);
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
