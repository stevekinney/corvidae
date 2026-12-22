import { expect, test, type Page } from '@playwright/test';

import { trackConsoleProblems } from './support/theme-builder.ts';

/**
 * Cold-start responsiveness (COR-254): the first runtime evaluation after page load happens in
 * module workers, not on the main thread. How long the main thread is held is a measurement, not
 * an assertion (COR-3209): `scripts/benchmarks/theme-builder-input-to-render.bench.ts` reports
 * the longest long task of a cold start, unthrottled and at a 4x CPU slowdown. Measured on the
 * in-thread evaluator before the worker (Chromium): 234-277ms unthrottled, 996ms at 4x and
 * 1513ms at 6x. With the worker: 90ms, 365ms and 570ms; what remains is the page's own script
 * start-up.
 */

async function coldStart(page: Page): Promise<void> {
  await page.goto('/theme-builder');
  await expect(page.getByTestId('theme-workbench')).toBeVisible();
  await expect(page.getByTestId('draft-ready')).toBeAttached({ timeout: 90_000 });
  await expect(page.getByTestId('preview-pane')).toHaveAttribute('data-preview-applied', 'true', {
    timeout: 90_000,
  });
  // The checks run for the page with the drawer closed; the app bar carries their verdict.
  await expect(page.getByTestId('export-readiness')).toHaveAttribute('data-readiness', 'ready', {
    timeout: 120_000,
  });
}

test('the runtime evaluates in a pair of workers, not on the main thread', async ({ page }) => {
  const problems = trackConsoleProblems(page);
  await coldStart(page);
  // One worker evaluates the draft; a second serves the checks, export and proposals.
  const workerUrl = expect.stringMatching(/\/theme-builder-bundle\/theme-runtime-worker\.js$/);
  expect(
    page.workers().map((worker) => worker.url()),
    'the evaluation workers',
  ).toEqual([workerUrl, workerUrl]);
  expect(problems).toEqual([]);
});

test('a cold start at a 4x CPU slowdown still reaches ready and logs no console problem', async ({
  page,
}) => {
  const problems = trackConsoleProblems(page);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await coldStart(page);
  expect(problems).toEqual([]);
});
