/**
 * The goal page (`/goals/:goal`) in the states the design review judges and the sample world does
 * not show on its own (COR-2425, rows 67n, 67p and 67x), captured on a desktop and a phone:
 *
 * - a working goal (67x): Summarize open refunds answers as a goal whose second attempt has run and
 *   whose result is being checked, by rewriting the Bureau's answer to `bureau.goals.get`, the way
 *   `run-page-live-states.spec.ts` builds its live run;
 * - Start again held (67p): Summarize open refunds runs Tool runner, a model agent, and the sample
 *   world connects no provider, so Start again is held with "Connect a provider" beneath it;
 * - Start again pressed (67n): Draft release notes runs the scripted Assistant, so Start again is
 *   live and opens New goal prefilled with the goal's prompt and check.
 *
 * Not run on this host (the browser suites run on GitHub, `main.yml`).
 */
import type { Page, Route } from '@playwright/test';

import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '../../fixtures/sample-now.ts';
import { SAMPLE_WORLD_DURATIONS } from '../../fixtures/sample-world-history.ts';
import { readSampleWorldRecords } from '../../fixtures/sample-world-records.ts';
import { isBureauCall } from './bureau-answer-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, goOffline, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'goal-page-states.spec.ts';
const WIDTHS = [1280, 375] as const;

type JsonRecord = Record<string, unknown>;

/** When the captioned working goal was created and made its first attempt: Mon, Nov 2, 10:41 AM (67x). */
const WORKING_GOAL_CREATED = Date.parse('2026-11-02T10:41:00-06:00');
/** How long the run of the attempt being checked took: the sample world's second attempt's run. */
const WORKING_ATTEMPT_RUN_MILLISECONDS =
  SAMPLE_WORLD_DURATIONS.summarizeRefundsSecondAttempt * 1000;

/** Opens `path` at `width` and waits until the goal's attempts are listed. */
async function openGoal(page: Page, path: string, width: number): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(path);
  // A goal with no attempt shows the empty state alone, without the heading (owner report, 2026-11-19).
  await expect(
    page.getByTestId('goal-attempts-heading').or(page.getByTestId('goal-attempts-empty')),
  ).toBeVisible();
}

for (const width of [1280, 375] as const) {
  test(`/goals/:goal retains its loaded state offline at ${String(width)}px (68v, 68w)`, async ({
    page,
    context,
    pageErrors,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await answerAsWorkingGoal(page);
    await openGoal(page, `/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`, width);
    const goal = page.locator('[data-page="goal"]');
    const heading = goal.getByRole('heading', { name: 'Summarize open refunds', exact: true });
    const edit = goal.getByRole('link', { name: 'Edit', exact: true });
    const stop = goal.getByRole('button', { name: 'Stop goal', exact: true });
    await expect(goal.locator('[data-attempt]')).toHaveCount(2);
    await goOffline(context, pageErrors);
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      const banner = goal.getByRole('region', { name: 'Connection problem' });
      const reason = goal.getByTestId('goal-offline-reason');
      await expect(banner).toContainText('You’re offline.');
      await expect(banner.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
      await expect(reason).toHaveText('Edit and Stop goal are off until Interborough answers.');
      await expect(goal.locator('[data-attempt]')).toHaveCount(2);
      for (const action of [edit, stop]) {
        await expect(action).toHaveAttribute('aria-disabled', 'true');
        await expect(action).toHaveAttribute(
          'aria-describedby',
          (await reason.getAttribute('id')) ?? '',
        );
      }
      const { title, notice, asked } = await readBoxes(page, {
        title: heading,
        notice: banner,
        asked: goal.getByText('Asked', { exact: true }),
      });
      expect(notice.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
      expect(asked.y).toBeGreaterThanOrEqual(notice.y + notice.height - 1);
      await captureForDesignReview(page, {
        route: '/goals/:goal',
        state: 'working goal offline with data',
        source: SOURCE,
      });
    } finally {
      await context.setOffline(false);
    }
    await expect(edit).toBeEnabled();
    await expect(stop).toBeEnabled();
  });
}

/**
 * Makes the goal answer as one at work: its newest attempt's agent has finished and the check is
 * reading the result, so the goal and that attempt are `evaluating`, nothing is closed, and nothing
 * canceled it.
 */
async function answerAsWorkingGoal(page: Page): Promise<void> {
  await page.route(isBureauCall, async (route: Route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { method?: string };
    if (body.method !== 'bureau.goals.get') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const answer = (await response.json()) as { result?: JsonRecord };
    const goal = answer.result ?? {};
    const attempts = (goal['attempts'] as JsonRecord[] | undefined) ?? [];
    const newest = Math.max(...attempts.map((attempt) => Number(attempt['attemptIndex'])));
    // The captioned goal is today's (67x: created Mon, Nov 2, 10:41 AM, its first attempt then):
    // every time the goal records moves by the same amount, so each attempt keeps its own span, and
    // what each attempt's run took is still read from the run.
    const first = attempts.find((attempt) => Number(attempt['attemptIndex']) === 0);
    const shift =
      WORKING_GOAL_CREATED - Date.parse(String(first?.['startedAt'] ?? goal['createdAt']));
    const moved = (value: unknown): unknown =>
      typeof value === 'string' && Number.isFinite(Date.parse(value))
        ? new Date(Date.parse(value) + shift).toISOString()
        : value;
    const newestStarted = attempts.find((attempt) => Number(attempt['attemptIndex']) === newest)?.[
      'startedAt'
    ];
    await route.fulfill({
      response,
      json: {
        ...answer,
        result: {
          ...goal,
          status: 'evaluating',
          terminalReason: null,
          closedAt: null,
          cancellation: null,
          createdAt: moved(goal['createdAt']),
          // The move to checking is the goal's last write, made as the newest attempt's run ended.
          updatedAt: new Date(
            Date.parse(String(moved(newestStarted))) + WORKING_ATTEMPT_RUN_MILLISECONDS,
          ).toISOString(),
          attempts: attempts.map((attempt) =>
            Number(attempt['attemptIndex']) === newest
              ? {
                  ...attempt,
                  startedAt: moved(attempt['startedAt']),
                  status: 'evaluating',
                  completedAt: null,
                  finishReason: null,
                }
              : {
                  ...attempt,
                  startedAt: moved(attempt['startedAt']),
                  completedAt: moved(attempt['completedAt']),
                },
          ),
        },
      },
    });
  });
}

for (const width of WIDTHS) {
  // The routes lead the title, so a design review's route filter (`--grep '/goals'`) runs these.
  test.describe(`/goals/:goal and /goals/new at ${String(width)} pixels`, () => {
    test('a working goal says its newest attempt is checking the result (67x)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await answerAsWorkingGoal(page);
      await openGoal(page, `/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`, width);
      await expect(page.locator('[data-attempt]').first()).toHaveAttribute(
        'data-status-word',
        /Running/,
      );
      // What its run took, never the time since it started (67x).
      await expect(page.locator('[data-attempt]').first()).toContainText('Agent took 1 min 12 s');
      await captureForDesignReview(page, {
        route: '/goals/:goal',
        state: 'working',
        source: SOURCE,
      });
    });

    test('with no provider, Start again on a model agent’s goal is held with Connect a provider beneath it (67p)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openGoal(page, `/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`, width);
      const reason = page.getByTestId('goal-provider-reason');
      await expect(reason).toBeVisible();
      const again = page.getByRole('link', { name: 'Start again' });
      await expect(again).toHaveAttribute('aria-disabled', 'true');
      await expect(again).toHaveAttribute(
        'aria-describedby',
        (await reason.getAttribute('id')) ?? '',
      );
      // Beneath the button, never beside the status word.
      const { button, below } = await readBoxes(page, { button: again, below: reason });
      expect(below.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
      await captureForDesignReview(page, {
        route: '/goals/:goal',
        state: 'start again held',
        source: SOURCE,
      });
    });

    test('Start again on a scripted agent’s goal opens New goal prefilled with its prompt and check (67n)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openGoal(page, `/goals/${encodeURIComponent(world.goals.draftReleaseNotes)}`, width);
      const again = page.getByRole('link', { name: 'Start again' });
      await expect(again).not.toHaveAttribute('aria-disabled', 'true');
      await again.click();
      await expect(page).toHaveURL(/\/goals\/new/);
      await expect(page.getByLabel('What should the agent do?')).not.toHaveValue('');
      await captureForDesignReview(page, {
        route: '/goals/new',
        state: 'start again prefilled',
        source: SOURCE,
      });
    });

    test('a gave-up goal explains its next steps and opens its fifth attempt (67k)', async ({
      page,
    }) => {
      const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
      await openGoal(page, `/goals/${encodeURIComponent(world.goals.draftReleaseNotes)}`, width);

      const note = page.getByTestId('goal-note');
      await expect(note).toHaveAttribute('data-tone', 'neutral');
      await expect(note).toContainText('The check was never met.');
      await expect(note).toContainText(
        'Open the last attempt to see what the agent produced, or start again with the same prompt and check.',
      );
      const attempt = note.getByRole('link', { name: 'Open attempt 5' });
      await expect(attempt).toBeVisible();
      await expect(page.locator('[data-attempt]')).toHaveCount(5);
      const fifthAttempt = page
        .locator('[data-attempt]')
        .filter({ has: page.getByText('Attempt 5', { exact: true }) });
      await expect(fifthAttempt).toHaveCount(1);
      const runId = await fifthAttempt.getAttribute('data-run');
      if (runId === null) {
        throw new Error('Attempt 5 is missing its durable run ID.');
      }
      const expectedPath = `/runs/${encodeURIComponent(runId)}`;
      await expect(attempt).toHaveAttribute('href', expectedPath);
      await captureForDesignReview(page, {
        route: '/goals/:goal',
        state: 'gave up next steps',
        source: SOURCE,
      });
      await attempt.click();
      await expect(page).toHaveURL((url) => url.pathname === expectedPath);
    });
  });
}
