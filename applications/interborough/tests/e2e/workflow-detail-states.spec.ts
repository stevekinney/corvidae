/** Captioned workflow detail, history, and run-list states from PageWorkflow (COR-2431). */
import type { Locator, Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { designReviewCaptureDirectory } from '~/scripts/environment-configuration.ts';
import { TASK_COPY } from '~/src/application/copy/tasks.ts';
import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
import { WORKFLOW_OVERVIEW_COPY } from '~/src/routes/workflow-definitions/workflow-overview-copy.ts';
import { assertedWidths } from './asserted-widths.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';
import {
  asOutsideSchedule,
  asRefundHistory,
  asRefundOutsideSchedule,
  asSignalStarted,
  listWithSignalStarted,
  REFUND_SIGNAL,
  REFUND_VERSIONS,
  waitingSignalRun,
  withNoRuns,
  withRunFirst,
} from './workflow-detail-states-stubs.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'workflow-detail-states.spec.ts';
const WIDTHS = assertedWidths([1280, 375] as const);

/**
 * Capture-only cases cover words and structure checked in-process by `workflow-detail.test.ts`,
 * `workflow-detail-tabs.test.ts` and `workflow-page-runs-menu.test.ts`. The nightly cases cover
 * browser behavior such as the breadcrumb trail, saved-version spacing, and editor navigation.
 */
const CAPTURING = designReviewCaptureDirectory() !== undefined;
const MENU = WORKFLOW_COPY.page.menu;

test('an unreadable workflow leaves space before its Steps heading on a phone', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await openWorkflow(page, `/workflows/${encodeURIComponent(world.workflows.orderRefund)}`, 375);
  const problem = detail(page).locator('.ib-workflow__overview-problem');
  const heading = detail(page).getByRole('heading', { name: /^Steps/ });
  await expect(problem).toBeVisible();
  await expect(heading).toBeVisible();
  const boxes = await readBoxes(page, { problem, heading });
  expect(boxes.heading.y - (boxes.problem.y + boxes.problem.height)).toBeGreaterThanOrEqual(8);
});

test('the saved versions start on the page’s own line on a phone, never indented under the header', async ({
  page,
}) => {
  await openWorkflow(page, '/workflows/release-notes', 375);
  await detail(page).getByRole('tab', { name: WORKFLOW_COPY.page.tabs.history }).click();
  await expect(detail(page).getByTestId('workflow-revisions-footnote')).toBeVisible();
  const { title, footnote } = await readBoxes(page, {
    title: detail(page).getByTestId('workflow-revision-title').first(),
    footnote: detail(page).getByTestId('workflow-revisions-footnote'),
  });
  expect(title.x).toBeCloseTo(footnote.x, 0);
});
const DELETE = WORKFLOW_COPY.deleteDialog;

type JsonRecord = Record<string, unknown>;

const detail = (page: Page) => page.locator('[data-page="workflow-detail"]');

/** Answers the Bureau operation `method` with its own answer rewritten by `rewrite`; others pass through. */
async function rewriteOperation(
  page: Page,
  method: string,
  rewrite: (result: JsonRecord, params: JsonRecord) => JsonRecord,
): Promise<void> {
  await page.route('**/jsonrpc', async (route: Route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      method?: string;
      params?: JsonRecord;
    };
    if (body.method !== method) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const answer = (await response.json()) as { result?: JsonRecord };
    if (answer.result === undefined) {
      await route.fulfill({ response });
      return;
    }
    await route.fulfill({
      response,
      json: { ...answer, result: rewrite(answer.result, body.params ?? {}) },
    });
  });
}

/** Gives the captioned run its example values while keeping the live run's origin and progress. */
async function rewriteWorkflowRuns(
  page: Page,
  workflow: string,
  rewrite: (run: JsonRecord) => JsonRecord,
): Promise<void> {
  await rewriteOperation(page, 'bureau.workflows.runs.list', (answer, params) => {
    const runs: unknown = answer['runs'];
    if (params['workflow'] !== workflow || !Array.isArray(runs)) return answer;
    return { ...answer, runs: (runs as JsonRecord[]).map(rewrite) };
  });
}

/** Opens `path` at `width` on the sample clock and waits until the workflow's page is drawn. */
async function openWorkflow(page: Page, path: string, width: number): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(path);
  await expect(page.locator('[data-view="workflows"]')).toHaveAttribute('data-state', 'ready');
  await expect(
    detail(page)
      .locator('[data-testid="workflow-overview"], [data-testid="workflow-recent-runs"]')
      .first(),
  ).toBeAttached();
}

/** Presses just inside the top edge of DisclosureTrigger's pointer target, 24px tall or 44px on touch. */
async function pressSchemaDisclosureEdge(page: Page, trigger: Locator): Promise<void> {
  await trigger.scrollIntoViewIfNeeded();
  const point = await trigger.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const coarse = matchMedia('(any-pointer: coarse)').matches;
    return {
      coarse,
      x: box.right - 1,
      y: box.top + box.height / 2 - Math.max(box.height, coarse ? 44 : 24) / 2 + 1,
    };
  });
  if (point.coarse) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
}

/** Triage inbox as the board draws it: started by a signal, and run by an outside, paused schedule. */
async function triageAsDrawn(page: Page, id: string): Promise<void> {
  await rewriteOperation(page, 'bureau.workflows.get', (file, params) =>
    params['id'] === id ? asSignalStarted(file) : file,
  );
  await rewriteOperation(page, 'bureau.workflows.list', (answer) =>
    listWithSignalStarted(answer, id),
  );
  await rewriteOperation(page, 'weft.schedules.list', (answer, params) =>
    params['workflowType'] === id ? asOutsideSchedule(answer) : answer,
  );
}

for (const width of [768, 1280]) {
  test(`COR-2890 /workflows/:workflow Release notes schema field inset at ${String(width)}px`, async ({
    page,
  }, testInfo) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await openWorkflow(
      page,
      `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}`,
      width,
    );
    const overview = detail(page).getByTestId('workflow-overview');
    const selectors = {
      steps: '[data-testid="workflow-step-title"]',
      input:
        '[data-testid="workflow-input-schema"] [data-cinder-depth="0"] .cinder-schema-view__label',
      output:
        '[data-testid="workflow-output-schema"] [data-cinder-depth="0"] .cinder-schema-view__label',
    };
    for (const selector of Object.values(selectors)) {
      await expect(overview.locator(selector).first()).toBeVisible();
    }

    const measurements = await overview.evaluate((root, selectors) => {
      const read = (selector: string) => {
        const label = root.querySelector(selector);
        const section = label?.closest('.ib-workflow__section');
        if (!label || !section) throw new Error(`Missing label or section for ${selector}`);
        return {
          name: label.textContent,
          inset: label.getBoundingClientRect().left - section.getBoundingClientRect().left,
        };
      };
      return {
        steps: read(selectors.steps),
        input: read(selectors.input),
        output: read(selectors.output),
      };
    }, selectors);
    await testInfo.attach('schema-insets', {
      body: JSON.stringify({ width, ...measurements }),
      contentType: 'application/json',
    });
    await captureForDesignReview(page, {
      route: '/workflows/:workflow',
      state: 'release notes overview, schema field insets',
      source: SOURCE,
    });
    expect(measurements.input.name).toBe('Branch');
    expect(measurements.output.name).toBe('Notes');
    for (const side of ['input', 'output'] as const) {
      expect
        .soft(Math.abs(measurements[side].inset - measurements.steps.inset), side)
        .toBeLessThanOrEqual(0.5);

      const label =
        side === 'input'
          ? WORKFLOW_COPY.page.overview.inputLabel
          : WORKFLOW_COPY.page.overview.outputLabel;
      const section = overview.getByRole('region', { name: label });
      const disclosure = section.getByRole('button', {
        name: WORKFLOW_OVERVIEW_COPY.viewSchemaLabel(label),
      });
      const raw = section.getByTestId(`workflow-${side}-schema-raw`);
      await expect(raw).toBeHidden();
      await disclosure.click();
      await expect(raw).toBeVisible();
      await expect(raw.locator('pre code')).toContainText(
        side === 'input' ? '"branch"' : '"notes"',
      );
      await disclosure.click();
      await expect(raw).toBeHidden();
    }
  });
}

test('Triage inbox shows the undeclared input and output schema sentences', async ({ page }) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await openWorkflow(page, `/workflows/${encodeURIComponent(world.workflows.triageInbox)}`, 1280);
  const overview = detail(page).getByTestId('workflow-overview');
  for (const side of ['input', 'output']) {
    const schema = overview.getByTestId(`workflow-${side}-schema`);
    await expect(schema).toBeVisible();
    await expect(schema).toHaveText('Declares no schema.');
  }
  await expect(
    overview.getByRole('button', { name: WORKFLOW_COPY.page.schemaRawLabel }),
  ).toHaveCount(0);
});

for (const width of WIDTHS) {
  test.describe(`workflow detail design states on /workflows/:workflow at ${String(width)} pixels`, () => {
    if (width === 375) test.use({ hasTouch: true, isMobile: true });

    test('Release notes overview and the current file (62b, 62c, 62k)', async ({ page }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      const path = `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}`;
      await openWorkflow(page, path, width);
      const root = detail(page);
      await expect(page).toHaveURL('/workflows/release-notes');
      await expect(root.getByRole('heading', { level: 1 })).toHaveText('Release notes');
      const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
      await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText('Release notes');
      if (CAPTURING) {
        await expect(root.getByTestId('workflow-state')).toHaveCount(0);
        const starts = root.getByTestId('workflow-line-starts');
        await expect(starts).toContainText('Starts every Friday at 11:00\u00a0AM');
        await expect(starts).toContainText(WORKFLOW_COPY.page.header.runsAs('Assistant'));
        await expect(root.getByTestId('workflow-line-last-run')).toContainText(
          /failed\s+at step 2/i,
        );
        await expect(root.getByTestId('workflow-line-schedule')).toContainText(
          'Release notes digest',
        );
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'release notes overview',
          source: SOURCE,
        });

        await page.goto(`${path}?tab=code`);
        const code = root.getByTestId('workflow-file-source');
        await expect(code).toContainText('0 11 * * 5');
        await expect(code).toContainText('America/Chicago');
        await expect(code).toContainText('notes-approved');
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          tab: 'code',
          state: 'release notes file',
          source: SOURCE,
        });
      }
    });

    if (CAPTURING) {
      test('Release notes expands each JSON Schema from its heading (62h)', async ({ page }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const path = `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}`;
        await openWorkflow(page, path, width);
        const root = detail(page);

        for (const [label, property] of [
          [WORKFLOW_COPY.page.overview.inputLabel, 'branch'],
          [WORKFLOW_COPY.page.overview.outputLabel, 'notes'],
        ] as const) {
          const trigger = root.getByRole('button', {
            name: WORKFLOW_OVERVIEW_COPY.viewSchemaLabel(label),
          });
          const raw = root.getByTestId(`workflow-${label.toLowerCase()}-schema-raw`);
          await expect(trigger).toHaveAttribute('aria-expanded', 'false');
          await expect(raw).toBeHidden();
          await pressSchemaDisclosureEdge(page, trigger);
          await expect(trigger).toHaveAttribute('aria-expanded', 'true');
          await expect(raw).toBeVisible();
          await expect(raw).toContainText(`"${property}"`);
          await captureForDesignReview(page, {
            route: '/workflows/:workflow',
            state: `release notes ${label.toLowerCase()} JSON Schema open`,
            source: SOURCE,
          });
          await trigger.click();
          await expect(trigger).toHaveAttribute('aria-expanded', 'false');
          await expect(raw).toBeHidden();
        }
      });
    }

    test('/workflows/:workflow/runs/:run Release notes failed run and the saved version history (62n, 62o, 62p)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await rewriteWorkflowRuns(page, world.workflows.releaseNotes, (run) =>
        run['status'] === 'failed' ? { ...run, failure: 'GitHub didn’t answer' } : run,
      );
      const path = `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}`;
      await openWorkflow(page, `${path}?tab=runs`, width);
      const runs = detail(page).getByTestId('workflow-recent-runs');
      await expect(runs).toContainText(/failed at step 2 of 4/i);
      await expect(runs).toContainText(/GitHub didn.t answer/i);
      await expect(runs).toContainText('Release notes digest');
      await captureForDesignReview(page, {
        route: '/workflows/:workflow',
        tab: 'runs',
        state: 'release notes failed run',
        source: SOURCE,
      });

      await page.goto(`${path}?tab=history`);
      const versions = detail(page).getByTestId('workflow-revision-title');
      const expected = ['1.3.0', '1.2.0', '1.1.0'];
      for (const version of expected) {
        await expect(versions.filter({ hasText: version })).toBeVisible();
      }
      const current = versions.filter({ hasText: '1.3.0' });
      await expect(current).toHaveText('Version 1.3.0');
      // Only the version new runs start on is marked.
      const rows = detail(page).locator('[data-version]');
      await expect(rows.locator('.cinder-badge')).toHaveText([WORKFLOW_COPY.revisions.current]);
      await expect(rows.first().locator('.cinder-badge')).toBeVisible();
      const { tabs, list, first } = await readBoxes(page, {
        tabs: detail(page).getByRole('tablist', { name: WORKFLOW_COPY.page.tabsLabel }),
        list: detail(page).getByTestId('workflow-revisions'),
        first: rows.first(),
      });
      expect(list.y - (tabs.y + tabs.height)).toBeCloseTo(24, 0);
      // A version is two lines, so the versions before it are in view with it.
      expect(first.height).toBeLessThanOrEqual(width === 375 ? 112 : 80);
      await expect(detail(page).getByTestId('workflow-revisions-footnote')).toContainText(
        'Scheduled and chat runs always start on the current version.',
      );
      await captureForDesignReview(page, {
        route: '/workflows/:workflow',
        tab: 'history',
        state: 'release notes saved versions',
        source: SOURCE,
      });

      await page.goto(`${path}/runs/${encodeURIComponent(world.runs.failed)}`);
      const runHeading = page.locator('[data-run-header]').getByRole('heading', { level: 1 });
      await expect(runHeading).toHaveText('Release notes');
      // The phone trail shows only the immediate parent, Runs.
      if (width === 1280) {
        const ancestor = page
          .getByRole('navigation', { name: 'Breadcrumb' })
          .getByRole('link', { name: 'Release notes', exact: true });
        await expect(ancestor).toBeVisible();
        await expect(ancestor).toHaveAttribute('href', '/workflows/release-notes');
      }
      await captureForDesignReview(page, {
        route: '/workflows/:workflow/runs/:run',
        state: 'release notes saved run',
        source: SOURCE,
      });
    });

    if (CAPTURING) {
      test('Release notes with a run waiting on a signal: Runs 2, the header names the signal, the row reads Waiting (63n, 63o)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const id = world.workflows.releaseNotes;
        await rewriteOperation(page, 'bureau.workflows.runs.list', (answer, params) => {
          if (params['workflow'] !== id) return answer;
          const runs = Array.isArray(answer['runs']) ? (answer['runs'] as JsonRecord[]) : [];
          const recorded = runs[0]?.['workflowVersion'];
          const version = typeof recorded === 'string' ? recorded : 'sha256:sample';
          return withRunFirst(answer, waitingSignalRun(id, version));
        });
        await openWorkflow(page, `/workflows/${encodeURIComponent(id)}?tab=runs`, width);

        const line = detail(page).getByTestId('workflow-line-last-run');
        await expect(line).toContainText('today, 10:05\u00a0AM');
        await expect(line).toContainText('Waiting for the signal');
        await expect(line.locator('code', { hasText: 'notes-approved' })).toBeVisible();
        const runs = detail(page).getByTestId('workflow-recent-runs');
        await expect(runs).toContainText('Workflow You Waiting for the signal notes-approved');
        await expect(runs).toContainText('Step 4 of 4');
        await expect(runs).toContainText('Waiting');
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          tab: 'runs',
          state: 'a run waiting on a signal',
          source: SOURCE,
        });

        // The segment a parked run counts under, shown only while one is (row 63o): a bar that
        // folds its segments into one select is opened, so the capture shows it either way.
        const signalSegment = new RegExp(
          `^${WORKFLOW_COPY.page.runs.waitingSignalLabel}(?:\\s*,?\\s*1)?$`,
        );
        const folded = runs.getByRole('combobox', { name: TASK_COPY.statusLabel });
        if (await folded.isVisible()) {
          await folded.click();
          await expect(page.getByRole('option', { name: signalSegment })).toBeVisible();
        } else {
          await expect(runs.getByRole('radio', { name: signalSegment })).toBeVisible();
        }
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          tab: 'runs',
          state: 'a run waiting on a signal, its segment',
          source: SOURCE,
        });
      });

      test('Release notes that has never run: the shared first-use empty state (13b, 63c)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await rewriteOperation(page, 'bureau.workflows.runs.list', (answer, params) =>
          params['workflow'] === world.workflows.releaseNotes ? withNoRuns(answer) : answer,
        );
        await openWorkflow(
          page,
          `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}?tab=runs`,
          width,
        );
        const empty = detail(page).getByRole('group', { name: WORKFLOW_COPY.page.runs.emptyTitle });
        await expect(empty).toBeVisible();
        await expect(empty).toHaveAttribute('data-cinder-kind', 'first-use');
        await expect(
          detail(page).getByLabel(WORKFLOW_COPY.page.runs.filtersLabel, { exact: true }),
        ).toHaveCount(0);
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          tab: 'runs',
          state: 'no runs yet',
          source: SOURCE,
        });
      });

      test('Release notes’ menu, open: Pause with what pausing does under it (63m)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await openWorkflow(
          page,
          `/workflows/${encodeURIComponent(world.workflows.releaseNotes)}`,
          width,
        );
        await detail(page).getByRole('button', { name: MENU.label }).click();
        await expect(page.getByRole('menuitem', { name: MENU.pause })).toHaveAccessibleDescription(
          MENU.pauseDescription,
        );
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'more menu, active',
          source: SOURCE,
        });
      });

      test('Triage inbox as drawn: Paused, Resume, the signal and the outside schedule, and its menu (62q, 62r)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const id = world.workflows.triageInbox;
        await triageAsDrawn(page, id);
        await openWorkflow(page, `/workflows/${encodeURIComponent(id)}`, width);

        await expect(detail(page).getByTestId('workflow-state')).toContainText('Paused');
        await expect(
          detail(page).getByRole('button', { name: WORKFLOW_COPY.resumeAction }),
        ).toBeVisible();
        await expect(detail(page).getByTestId('workflow-line-schedule')).toContainText('paused');
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'paused, started by a signal and a schedule',
          source: SOURCE,
        });
        await detail(page).getByRole('button', { name: MENU.label }).click();
        await expect(page.getByRole('menuitem')).toHaveCount(2);
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'more menu, paused',
          source: SOURCE,
        });
      });

      test('Triage inbox’s delete dialog, unchecked and then with the schedule checked (62s, 63l)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const id = world.workflows.triageInbox;
        await triageAsDrawn(page, id);
        await openWorkflow(page, `/workflows/${encodeURIComponent(id)}`, width);
        await detail(page).getByRole('button', { name: MENU.label }).click();
        await page.getByRole('menuitem', { name: MENU.delete }).click();

        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText(DELETE.alsoDeleteSchedule('Inbox triage'));
        await expect(
          dialog.getByRole('button', { name: DELETE.confirm, exact: true }),
        ).toBeVisible();
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'delete dialog',
          source: SOURCE,
        });
        await dialog.getByRole('checkbox').check();
        await expect(
          dialog.getByRole('button', { name: DELETE.confirmWithSchedule }),
        ).toBeVisible();
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'delete dialog, schedule checked',
          source: SOURCE,
        });
      });

      test('Triage inbox’s paused Runs tab and its recorded schedule rows (63p)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        await rewriteWorkflowRuns(page, world.workflows.triageInbox, (run) => {
          const started = run['createdAt'];
          if (typeof started !== 'string' || !started.startsWith('2026-10-23')) return run;
          return { ...run, updatedAt: new Date(Date.parse(started) + 39_000).toISOString() };
        });
        await openWorkflow(
          page,
          `/workflows/${encodeURIComponent(world.workflows.triageInbox)}?tab=runs`,
          width,
        );
        const runs = detail(page).getByTestId('workflow-recent-runs');
        await expect(runs).toContainText('41 s');
        await expect(runs).toContainText('39 s');
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          tab: 'runs',
          state: 'paused, with history',
          source: SOURCE,
        });
      });
    }

    test('Order refund’s Code tab: the banner of a file that can’t load, with Edit as JSON (63g)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      // The Code tab mounts neither the Overview nor the Runs list that `openWorkflow` waits for.
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      await page.goto(`/workflows/${encodeURIComponent(world.workflows.orderRefund)}?tab=code`);
      await expect(detail(page).getByTestId('workflow-code')).toBeVisible();
      const editAsJson = detail(page).getByRole('button', {
        name: WORKFLOW_COPY.page.problem.editAsJson,
      });
      await expect(editAsJson).toBeVisible();
      await captureForDesignReview(page, {
        route: '/workflows/:workflow',
        tab: 'code',
        state: 'a file that can’t load, Edit as JSON',
        source: SOURCE,
      });
      await editAsJson.click();
      await expect(page).toHaveURL(/\/edit\?tab=json$/);
      await page.goBack();
      await detail(page).getByRole('link', { name: WORKFLOW_COPY.editAction }).click();
      await expect(page).toHaveURL(/\/edit\?tab=json$/);
    });

    if (CAPTURING) {
      test('Order refund as row 62v draws it: started by a signal, also by the Weekly refund audit schedule, History 4 (62v)', async ({
        page,
      }) => {
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const id = world.workflows.orderRefund;
        await rewriteOperation(page, 'bureau.workflows.history', (answer, params) =>
          params['id'] === id ? asRefundHistory(answer) : answer,
        );
        await rewriteOperation(page, 'bureau.workflows.revisions', (answer, params) =>
          params['id'] === id ? { ...answer, savedVersionCount: REFUND_VERSIONS } : answer,
        );
        await rewriteOperation(page, 'weft.schedules.list', (answer, params) =>
          params['workflowType'] === id ? asRefundOutsideSchedule(answer) : answer,
        );
        await openWorkflow(page, `/workflows/${encodeURIComponent(id)}`, width);
        await expect(detail(page).getByTestId('workflow-state')).toHaveText('Can’t load');
        await expect(
          detail(page).getByRole('button', { name: WORKFLOW_COPY.page.startAction }),
        ).toBeDisabled();
        const starts = detail(page).getByTestId('workflow-line-starts');
        await expect(starts).toContainText('Starts when a signal arrives');
        await expect(starts.locator('code', { hasText: REFUND_SIGNAL })).toBeVisible();
        await expect(detail(page).getByTestId('workflow-line-schedule')).toContainText(
          'Also started by the Weekly refund audit schedule',
        );
        // A phone folds the tabs into one select, so the count is read where they are tabs.
        if (width === 1280) {
          await expect(
            detail(page).getByRole('tab', {
              name: new RegExp(`History\\s*${String(REFUND_VERSIONS)}`),
            }),
          ).toBeVisible();
        }
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'a file that can’t load, as row 62v draws it',
          source: SOURCE,
        });
      });

      test('a workflow that does not exist: neutral, Back to workflows, breadcrumb Workflows (63h)', async ({
        page,
      }) => {
        await page.clock.setFixedTime(SAMPLE_NOW);
        await resizeAndSettle(page, { width, height: 900 });
        await page.goto('/workflows/does-not-exist');
        await expect(
          page.getByRole('heading', { level: 1, name: WORKFLOW_COPY.page.notFound.title }),
        ).toBeVisible();
        await expect(page.locator('.cinder-error-state[data-cinder-tone="neutral"]')).toBeVisible();
        await expect(
          page
            .getByRole('group', { name: WORKFLOW_COPY.page.notFound.title, exact: true })
            .getByRole('link', { name: 'Back to workflows', exact: true }),
        ).toBeVisible();
        await captureForDesignReview(page, {
          route: '/workflows/:workflow',
          state: 'workflow not found, neutral',
          source: SOURCE,
        });
      });
    }
  });
}

test.describe('workflow delete dialog action fitting', () => {
  test('restores an inline compact Cancel row when the checked label shortens or the sheet grows', async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    const id = world.workflows.triageInbox;
    await triageAsDrawn(page, id);
    await openWorkflow(page, `/workflows/${encodeURIComponent(id)}`, 320);
    await detail(page).getByRole('button', { name: MENU.label }).click();
    await page.getByRole('menuitem', { name: MENU.delete }).click();

    const dialog = page.getByRole('dialog');
    const actions = dialog.locator('.cinder-confirm-dialog__actions');
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    const assertRow = async (confirmName: string) => {
      const confirm = dialog.getByRole('button', { name: confirmName, exact: true });
      const { cancelBox, confirmBox } = await readBoxes(page, {
        cancelBox: cancel,
        confirmBox: confirm,
      });
      expect(Math.abs(confirmBox.y - cancelBox.y)).toBeLessThanOrEqual(1);
      expect(cancelBox.width).toBeLessThan(confirmBox.width);
    };

    // The longer confirmation does not fit one row with Cancel at 320: the row wraps with the
    // confirmation above, Cancel stays compact, and neither button leaves the sheet.
    await dialog.getByRole('checkbox').check();
    const stackedConfirm = dialog.getByRole('button', {
      name: DELETE.confirmWithSchedule,
      exact: true,
    });
    const { sheetBox, stackedCancelBox, stackedConfirmBox } = await readBoxes(page, {
      sheetBox: actions,
      stackedCancelBox: cancel,
      stackedConfirmBox: stackedConfirm,
    });
    expect(stackedConfirmBox.y).toBeLessThan(stackedCancelBox.y);
    expect(stackedCancelBox.width).toBeLessThan(stackedConfirmBox.width);
    for (const box of [stackedCancelBox, stackedConfirmBox]) {
      expect(box.x).toBeGreaterThanOrEqual(sheetBox.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(sheetBox.x + sheetBox.width + 1);
    }
    await dialog.getByRole('checkbox').uncheck();
    await assertRow(DELETE.confirm);

    await dialog.getByRole('checkbox').check();
    await resizeAndSettle(page, { width: 375, height: 900 });
    await assertRow(DELETE.confirmWithSchedule);
  });
});
