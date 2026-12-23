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

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { SAMPLE_WORLD_DURATIONS } from '~/fixtures/sample-world-history.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { assertedWidths } from './asserted-widths.ts';
import { isBureauCall } from './bureau-answer-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, goOffline, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'goal-page-states.spec.ts';
const WIDTHS = assertedWidths([1280, 1920, 375] as const, { phone: true });

type JsonRecord = Record<string, unknown>;

/** When the captioned working goal was created and made its first attempt: Mon, Nov 2, 10:41 AM (67x). */
const WORKING_GOAL_CREATED = Date.parse('2026-11-02T10:41:00-06:00');
/** The two attempts the captioned state shows, in its viewer's Central time. */
const WORKING_ATTEMPT_TIMES = {
  first: Date.parse('2026-11-02T10:41:00-06:00'),
  newest: Date.parse('2026-11-02T10:44:00-06:00'),
} as const;
const WORKING_FIRST_ATTEMPT_FEEDBACK = 'Summary listed 3 of 4 refunds waiting for approval';
/** How long the run of the attempt being checked took: the sample world's second attempt's run. */
const WORKING_ATTEMPT_RUN_MILLISECONDS =
  SAMPLE_WORLD_DURATIONS.summarizeRefundsSecondAttempt * 1000;

/** Opens `path` at `width` and waits until the goal's attempts are listed. */
async function openGoal(page: Page, path: string, width: number): Promise<void> {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width, height: 900 });
  await page.goto(path);
  // A goal with no attempt shows the empty state alone, without the heading (owner report, 2026-11-19).
  await expect(
    page.getByTestId('goal-attempts-heading').or(page.getByTestId('goal-attempts-empty')),
  ).toBeVisible();
}

for (const width of [1280, 375] as const) {
  test(`/goals/:goal and /goals/:goal/edit show their missing goal states (68u) at ${String(width)}px`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/goals/goal-that-does-not-exist-68u');

    const state = page.getByRole('group', { name: 'Goal not found', exact: true });
    await expect(state).toHaveAttribute('data-cinder-kind', 'not-found');
    await expect(state.getByRole('heading', { level: 1 })).toHaveText('Goal not found');
    await expect(state).toContainText(
      'This goal doesn’t exist, or it was removed. Check the link, or go back to the list.',
    );
    await expect(state.locator('.cinder-empty-state-icon svg.lucide-target')).toBeVisible();
    const back = state.getByRole('link', { name: 'Back to goals', exact: true });
    await expect(back).toHaveAttribute('href', '/goals');
    await expect(state.getByRole('link')).toHaveCount(1);
    await expect(state.getByRole('button', { name: 'Search everything', exact: true })).toHaveCount(
      0,
    );

    const breadcrumb = page.getByRole('navigation', { name: /breadcrumb/i });
    await expect(breadcrumb.getByRole('link', { name: /^(Back to )?Goals$/ })).toHaveAttribute(
      'href',
      '/goals',
    );
    await expect(breadcrumb).not.toContainText('goal-that-does-not-exist-68u');
    await captureForDesignReview(page, {
      route: '/goals/:goal',
      state: 'goal does not exist',
      source: SOURCE,
    });

    await back.click();
    await expect(page).toHaveURL(/\/goals$/);

    await page.goto('/goals/goal-that-does-not-exist-68u/edit');
    await expect(page.locator('[data-view="goals"]')).toHaveAttribute('data-state', 'not-found');
    await expect(
      page.getByRole('heading', { level: 1, name: 'This goal doesn’t exist' }),
    ).toBeVisible();
    await captureForDesignReview(page, {
      route: '/goals/:goal/edit',
      state: 'cannot edit missing goal',
      source: SOURCE,
    });

    await page.goto(`/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`);
    await expect(breadcrumb).toContainText('Goals');
    await expect(breadcrumb).toContainText('Summarize open refunds');
  });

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
    const edit = { name: 'Edit', exact: true };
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
      for (const action of [goal.getByRole('button', edit), stop]) {
        await expect(action).toHaveAttribute('disabled', '');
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
    await expect(goal.getByRole('link', edit)).toBeEnabled();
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
          createdAt: new Date(WORKING_GOAL_CREATED).toISOString(),
          // The move to checking is the goal's last write, made as the newest attempt's run ended.
          updatedAt: new Date(
            WORKING_ATTEMPT_TIMES.newest + WORKING_ATTEMPT_RUN_MILLISECONDS,
          ).toISOString(),
          attempts: attempts.map((attempt) =>
            Number(attempt['attemptIndex']) === newest
              ? {
                  ...attempt,
                  startedAt: new Date(WORKING_ATTEMPT_TIMES.newest).toISOString(),
                  status: 'evaluating',
                  completedAt: null,
                  finishReason: null,
                }
              : {
                  ...attempt,
                  startedAt: new Date(WORKING_ATTEMPT_TIMES.first).toISOString(),
                  completedAt: new Date(
                    WORKING_ATTEMPT_TIMES.first +
                      SAMPLE_WORLD_DURATIONS.summarizeRefundsFirstAttempt * 1000,
                  ).toISOString(),
                  feedback: WORKING_FIRST_ATTEMPT_FEEDBACK,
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
      const attempts = page.locator('[data-attempt]');
      const checking = attempts.first();
      const previous = attempts.nth(1);
      await expect(checking).toHaveAttribute('data-status-word', 'Running, checking the result');
      // What its run took, never the time since it started (67x), with the recorded first
      // attempt and check feedback beside it. The visible copy has commas, not middle dots.
      await expect(checking).toContainText('10:44\u00a0AM');
      await expect(checking).toContainText('Tool runner, Agent took 1 min 12 s');
      await expect(previous).toHaveAttribute('data-status-word', 'Check not met');
      await expect(previous).toContainText('10:41\u00a0AM');
      await expect(previous).toContainText(
        'Tool runner, took 2 min 5 s, summary listed 3 of 4 refunds waiting for approval',
      );
      await expect(page.getByTestId('goal-facts')).toContainText(
        'Mon, Nov 2, 10:41\u00a0AM by you',
      );

      const status = checking.locator(
        width >= 640
          ? '.cinder-stacked-list-item__status'
          : '.cinder-stacked-list-item__status-inline',
      );
      await expect(status).toHaveText('Running, checking the result');
      expect(await status.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      const {
        status: statusBox,
        title,
        time,
      } = await readBoxes(page, {
        status,
        title: checking.getByRole('link', { name: 'Attempt 2', exact: true }),
        time: checking.locator('time'),
      });
      if (width >= 640) {
        expect(title.x).toBeGreaterThanOrEqual(statusBox.x + statusBox.width - 1);
        expect(time.x).toBeGreaterThanOrEqual(title.x + title.width - 1);
      } else {
        expect(statusBox.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
      }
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
      // Beneath the button and on the title's own edge, never on an edge of its own.
      const { button, below, title } = await readBoxes(page, {
        button: again,
        below: reason,
        title: page.getByRole('heading', { level: 1 }),
      });
      expect(Math.abs(below.x - title.x)).toBeLessThanOrEqual(1);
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

for (const width of [1280, 768, 375]) {
  test(`/goals/:goal Summarize open refunds stop confirmation while checking at ${String(width)}px`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await answerAsWorkingGoal(page);
    await openGoal(page, `/goals/${encodeURIComponent(world.goals.summarizeRefunds)}`, width);
    await page.getByRole('button', { name: 'Stop goal', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop Summarize open refunds?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Attempt 2/);
    await expect(dialog).toContainText(/No more attempts start/);
    const cancel = dialog.getByRole('button', { name: 'Keep running', exact: true });
    await expect(cancel).toBeVisible();
    const stop = dialog.getByRole('button', { name: 'Stop goal', exact: true });
    await expect(stop).toBeEnabled();
    await expect(stop.locator('svg')).toHaveCount(1);
    await captureForDesignReview(page, {
      route: '/goals/:goal',
      state: 'stop goal confirmation while checking',
      source: SOURCE,
    });
    await cancel.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Stop goal', exact: true })).toBeEnabled();
  });
}
