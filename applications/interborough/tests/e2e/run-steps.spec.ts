/**
 * COR-1860: a run's steps, logs, related runs and checkpoint replay.
 *
 * - Steps are a list with a waterfall bar each, and the open step beside it with its output above
 *   its input, and the log lines placed under it. The run's whole log, oldest first, is under
 *   Details.
 * - Related runs, in the Details rail, list the run that started this one, the runs it started and
 *   the runs started alongside it, with a topology that opens in a drawer.
 * - A checkpoint's replay has no colored edge, and says it is a replay in an Alert.
 *
 * The runs are the seeded `logged-steps` run (`fixtures/run-steps.ts`) and its two children, on the
 * real Weft server; nothing is mocked.
 */
import type { APIRequestContext, Page } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { RUN_STEPS_RUN_ID } from '~/fixtures/run-steps-ids.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { assertedWidths } from './asserted-widths.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import { openHowItRan } from './workflow-support.ts';

const WIDTHS = assertedWidths([375, 768, 1280] as const);

interface TimelineStep {
  readonly step: number;
  readonly operationLabel: string;
}

async function timelineOf(request: APIRequestContext, runId: string): Promise<TimelineStep[]> {
  const response = await request.get(`/v1/workflows/${encodeURIComponent(runId)}/timeline`);
  expect(response.status()).toBe(200);
  return (await response.json()) as TimelineStep[];
}

async function openStep(page: Page, step: number): Promise<void> {
  // The row's attributes are on its button.
  await page.locator(`[data-step-row="${String(step)}"]`).click();
}

test('each step has a waterfall bar placed by its start, and the open step shows its output above its input', async ({
  page,
  request,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  const timeline = await timelineOf(request, RUN_STEPS_RUN_ID);
  expect(timeline.length).toBeGreaterThanOrEqual(3);

  await page.goto(`/runs/${RUN_STEPS_RUN_ID}`);
  // The steps are in How it ran, closed for a run that is over (row 54a).
  await openHowItRan(page);
  await expect(page.getByRole('heading', { level: 3, name: /^\d+ steps? ran$/ })).toBeVisible();
  const rows = page.locator('[data-step-row]');
  await expect(rows).toHaveCount(timeline.length);

  // Every row has a bar on the same scale: inside the track, and starting no earlier than the
  // step before it.
  const bars = await page.locator('.ib-step-row__track').evaluateAll((tracks) =>
    tracks.map((track) => {
      const bar = track.querySelector<HTMLElement>('.ib-step-row__bar');
      const trackBox = track.getBoundingClientRect();
      const barBox = bar?.getBoundingClientRect();
      return {
        hasBar: bar !== null,
        offset: barBox === undefined ? -1 : barBox.left - trackBox.left,
        inside:
          barBox !== undefined &&
          barBox.left >= trackBox.left - 0.5 &&
          barBox.right <= trackBox.right + 0.5,
      };
    }),
  );
  expect(bars.every((bar) => bar.hasBar && bar.inside)).toBe(true);
  const offsets = bars.map((bar) => bar.offset);
  expect(offsets).toEqual(offsets.toSorted((a, b) => a - b));

  const first = timeline[0];
  if (first === undefined) throw new Error('The seeded run has no steps.');
  await openStep(page, first.step);
  const detail = page.locator('article[data-step]');
  await expect(detail).toBeVisible();
  await expect(detail.getByRole('heading', { level: 3 })).toBeVisible();
  await expect(detail.locator('.ib-step-detail__status')).toContainText('Succeeded');
  const input = await detail.getByRole('group', { name: 'Input', exact: true }).boundingBox();
  const output = await detail.getByRole('group', { name: 'Output', exact: true }).boundingBox();
  expect(input).not.toBeNull();
  expect(output).not.toBeNull();
  // A step that offers nothing to do leaves no empty row for it.
  await expect(detail.locator('.ib-step-detail__actions')).toBeHidden();
  // One column: the same left edge, the output above the input.
  expect(Math.abs((input?.x ?? 0) - (output?.x ?? 2))).toBeLessThanOrEqual(1);
  expect(input?.y ?? 0).toBeGreaterThanOrEqual((output?.y ?? 0) + (output?.height ?? 0));
  await checkA11y('run steps — a step open');
});

test('a failed run opens on the step that failed, beside the list and level with its heading', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  const address = `${E2E_SHOWCASE_URL}/runs/${encodeURIComponent(world.runs.failed)}`;
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(address);
  const section = await openHowItRan(page);
  const opened = section.locator('article[data-step]');
  await expect(opened.locator('.ib-step-detail__status')).toContainText('Failed');
  // Its row has the number the page says the run failed at.
  const opener = await page.getByRole('button', { name: /^Open step \d+$/ }).textContent();
  const failedAt = /\d+/.exec(opener ?? '')?.[0];
  expect(failedAt).toBeDefined();
  const chosen = section.locator('[data-step-row][aria-current]');
  await expect(chosen.locator('.ib-step-row__number')).toHaveText(failedAt!);
  await expect(chosen.locator('.cinder-selectable-row__arrow')).toBeHidden();
  // Nobody chose it, so the address does not name it.
  expect(new URL(page.url()).search).toBe('');
  const { list, step } = await readBoxes(page, {
    list: section.getByRole('heading', { level: 3, name: /^\d+ steps? ran$/ }),
    step: opened.getByRole('heading', { level: 3 }).first(),
  });
  expect(Math.abs(list.y - step.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(list.height - step.height)).toBeLessThanOrEqual(1);

  // On a phone the two take turns, so the list comes first and the way back to it has its name.
  await resizeAndSettle(page, { width: 375, height: 812 });
  await page.goto(address);
  const phone = await openHowItRan(page);
  const last = phone.locator('[data-step-row]').last();
  await expect(last.locator('.cinder-selectable-row__arrow')).toBeVisible();
  await last.click();
  await phone.getByRole('button', { name: 'All steps', exact: true }).click();
  await expect(phone.locator('[data-step-row]').first()).toBeVisible();
});

test('the waterfall stays visible below a wrapped operation name at double text size', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await resizeAndSettle(page, { width: 375, height: 900 });
  await page.goto(`${E2E_SHOWCASE_URL}/runs/${encodeURIComponent(world.runs.done)}`);
  const section = await openHowItRan(page);
  const tracks = section.locator('[data-step-row] [data-waterfall]');
  await expect(tracks.first()).toBeVisible();
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '200%';
    await document.fonts.ready;
  });
  const clipped = await tracks.evaluateAll(
    (elements) =>
      elements.filter((track) => {
        const box = track.getBoundingClientRect();
        const description = track.parentElement!.getBoundingClientRect();
        return !box.height || box.top < description.top - 1 || box.bottom > description.bottom + 1;
      }).length,
  );
  expect(clipped).toBe(0);
});

test('each step shows the log lines placed under it, and the whole log is still under Details', async ({
  page,
  request,
}) => {
  const timeline = await timelineOf(request, RUN_STEPS_RUN_ID);
  expect(timeline.length).toBe(4);
  await page.goto(`/runs/${RUN_STEPS_RUN_ID}`);
  await openHowItRan(page);

  // A line goes under the entry with the greatest step index not past the line's own step, so the
  // run's four lines land under the first step, the first child, and the last step; the second
  // child has none.
  const expectedByStep: ReadonlyArray<readonly [number, readonly string[]]> = [
    [1, ['run started']],
    [2, ['prepared, about to settle']],
    [3, []],
    [4, ['children done', 'finished after the last step']],
  ];
  const stepLogs = page.locator('article[data-step] [data-section="step-logs"]');
  for (const [step, messages] of expectedByStep) {
    await openStep(page, step);
    await expect(page.locator(`article[data-step="${String(step)}"]`)).toBeVisible();
    if (messages.length === 0) {
      await expect(stepLogs).toHaveCount(0);
      continue;
    }
    const items = stepLogs.getByRole('listitem');
    await expect(items).toHaveCount(messages.length);
    for (const [position, message] of messages.entries()) {
      await expect(items.nth(position)).toContainText(message);
    }
  }

  // Every line is logged after a step has started, so none is kept apart before the first step.
  await expect(page.locator('[data-section="logs-before-first-step"]')).toHaveCount(0);

  // The whole log, in the rail: every line the run logged, including the one logged after the last step.
  const logs = page.locator('[data-section="logs"]');
  await logs
    .locator('summary')
    .filter({ hasText: /^\s*Logs/ })
    .click();
  const lines = logs.getByRole('list', { name: 'Log lines' }).getByRole('listitem');
  await expect(lines).toHaveCount(4);
  await expect(logs.getByText('finished after the last step')).toBeVisible();
  await expect(page.getByText("Logs aren't available over the API")).toHaveCount(0);
});

test('Related runs list the runs a run started and, from a child, its parent and its sibling', async ({
  page,
  checkA11y,
}) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(`/runs/${RUN_STEPS_RUN_ID}`);
  const related = page.locator('[data-section="related"]');
  await expect(related.getByRole('heading', { level: 2, name: 'Related runs' })).toBeVisible();
  const started = related.locator('[data-group="Started"]');
  await expect(started.locator('[data-related-run]')).toHaveCount(2);
  await expect(started).toContainText('logged-step-child');
  await expect(related.locator('[data-group="Started by"]')).toHaveCount(0);
  // It sits in the Details rail, under the facts.
  const rail = page.getByRole('complementary', { name: 'Details' });
  await expect(rail.locator('[data-section="related"]')).toBeVisible();

  // The children are read from the page, by the identifier each related run carries.
  const child = await started
    .locator('[data-related-run]')
    .first()
    .getAttribute('data-related-run');
  if (child === null) throw new Error('The seeded run started no children.');
  await page.goto(`/runs/${child}`);
  const fromChild = page.locator('[data-section="related"]');
  await expect(fromChild.locator('[data-group="Started by"]')).toContainText('logged-steps');
  const siblings = fromChild.locator('[data-group="Started alongside"]');
  await expect(siblings.locator('[data-related-run]')).toHaveCount(1);
  await expect(siblings.locator(`[data-related-run="${child}"]`)).toHaveCount(0);

  await fromChild.getByRole('button', { name: 'Topology' }).click();
  const tree = page.getByTestId('run-topology');
  await expect(tree).toBeVisible();
  await expect(tree.locator('li')).toHaveCount(3);
  await expect(tree.locator('[data-current]')).toContainText('This run');
  await checkA11y('run — topology drawer open');
});

test('a checkpoint opens as a replay with an Alert and no colored edge', async ({
  page,
  request,
  checkA11y,
}) => {
  // Earlier specs start order-processing runs that keep no checkpoints (a schedule's run with no
  // input fails at once), so the run opened is the oldest one that keeps them: the seeded run.
  const listed = await request.get('/v1/workflows?type=order-processing&limit=1000');
  expect(listed.status()).toBe(200);
  const { items } = (await listed.json()) as { items: { id: string; createdAt: number }[] };
  let withCheckpoints: string | undefined;
  for (const run of items.toSorted((left, right) => left.createdAt - right.createdAt)) {
    const response = await request.get(`/v1/workflows/${encodeURIComponent(run.id)}/checkpoints`);
    expect(response.status()).toBe(200);
    if (((await response.json()) as unknown[]).length > 0) {
      withCheckpoints = run.id;
      break;
    }
  }
  if (withCheckpoints === undefined) throw new Error('No order-processing run keeps checkpoints.');

  await page.goto(`/runs/${encodeURIComponent(withCheckpoints)}`);
  // Checkpoints are in How it ran's Events and logs tab (COR-2424).
  await openHowItRan(page);
  await page.getByRole('tab', { name: 'Events and logs' }).click();
  await page.locator('summary').filter({ hasText: 'Checkpoints' }).click();
  const list = page.locator('.weft-checkpoints-tab__list');
  await expect(list).toBeVisible();
  await list.locator('.weft-checkpoints-tab__row').first().click();

  const frame = page.locator('.weft-replay-view');
  await expect(frame.getByRole('alert')).toContainText('This is a replay of step');
  await expect(frame).not.toContainText(/eager|loaded code/i);
  // One segmented control for Replay and Fork.
  await expect(page.getByRole('radio', { name: 'Replay' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Fork' })).not.toBeChecked();
  // No stripe: the four borders of the frame are the same width.
  const widths = await frame.evaluate((element) => {
    const style = getComputedStyle(element);
    return [
      style.borderInlineStartWidth,
      style.borderInlineEndWidth,
      style.borderBlockStartWidth,
      style.borderBlockEndWidth,
    ];
  });
  expect(new Set(widths).size).toBe(1);
  await checkA11y('run — checkpoint replay');
});

test('the steps, logs and related runs do not scroll sideways at 375, 768 and 1280 pixels', async ({
  page,
  request,
}) => {
  const timeline = await timelineOf(request, RUN_STEPS_RUN_ID);
  const [firstStep] = timeline;
  if (firstStep === undefined) throw new Error('The seeded run has no steps.');
  for (const width of WIDTHS) {
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto(`/runs/${RUN_STEPS_RUN_ID}?step=${String(firstStep.step)}`);
    await openHowItRan(page);
    await expect(page.locator('article[data-step]')).toBeVisible();
    await page
      .locator('[data-section="logs"]')
      .locator('summary')
      .filter({ hasText: /^\s*Logs/ })
      .click();
    await expect(
      page.locator('[data-section="logs"]').getByText('finished after the last step'),
    ).toBeVisible();
    const sideways = await page.evaluate(() => {
      const root = document.documentElement;
      const outlet = document.querySelector('main');
      return (
        root.scrollWidth > root.clientWidth ||
        (outlet !== null && outlet.scrollWidth > outlet.clientWidth)
      );
    });
    expect(sideways, `at ${String(width)}px`).toBe(false);
  }
});
