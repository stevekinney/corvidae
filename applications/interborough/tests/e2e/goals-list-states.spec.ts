/**
 * The Goals list (`/goals`) while the goals are read (COR-2425, row 68k), captured for the design
 * review on a desktop and a phone: the sample world's own list with `bureau.goals.list` held, so
 * the page's header is real, the filter bar shows the "Status: All" select and the Agent chip
 * without counts, and skeleton rows in the real layout follow, each with a placeholder for its
 * attempts bar. Nothing is drawn for the first 300 ms, so the capture waits for the skeleton, and
 * re-proves it after the capture's own resize to 320 pixels.
 *
 * Not run on this host (the browser suites run on GitHub, `main.yml`).
 */
import type { Page, Route } from '@playwright/test';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { COST_COPY } from '~/src/application/copy/cost.ts';
import { GOALS_COPY } from '~/src/application/copy/goals.ts';
import { assertedWidths } from './asserted-widths.ts';
import { isBureauCall, rewriteBureauAnswer } from './bureau-answer-support.ts';
import { captureForDesignReview } from './design-review-capture.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ baseURL: E2E_SHOWCASE_URL, timezoneId: SAMPLE_TIME_ZONE });

const SOURCE = 'goals-list-states.spec.ts';
test('Cinder choice facet control on Goals /goals', async ({ page }) => {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto('/goals');
  await expect(page.locator('main [data-goal]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Agent' })).toBeVisible();
  await captureForDesignReview(page, {
    route: '/goals',
    state: 'choice facet open',
    source: SOURCE,
  });
});
const WIDTHS = assertedWidths([1280, 375] as const);
const PHONE_GOAL_WIDTHS = [320, 375] as const;
const LONG_CHECK =
  'waiting for approval from the accounting team before the refund can be issued to the customer and the case can be closed in the ledger';
const LONG_TITLE =
  'Summarize every outstanding refund awaiting review across the accounting and customer-support queues before the quarterly close, reconcile each disputed amount with its original order, identify the approver holding the decision, and prepare a complete ledger-ready explanation for the support team';
const PHONE_COST = 7.2;

type Json = Record<string, unknown>;

/** Gives a real list goal the long structured check used by the phone and desktop overflow witnesses. */
function longCheckGoal(goal: Json): Json {
  return {
    ...goal,
    validator: { name: 'contains-phrase', version: '1' },
    validatorConfiguration: { phrase: LONG_CHECK },
  };
}

/** Makes one real list goal active, long-checked, and partially priced for the phone row witness. */
function phoneGoal(goal: Json, knownCost: number): Json {
  const attempts = (goal['attempts'] as Json[] | undefined) ?? [];
  return {
    ...longCheckGoal(goal),
    status: 'running',
    cancellation: null,
    attempts: attempts.map((attempt, index) => ({
      ...attempt,
      usage: {
        ...(attempt['usage'] as Json | undefined),
        costUsd: index === 0 ? knownCost : null,
      },
    })),
  };
}

/** Keeps the stopped sample goal's status and time while making both desktop line-one and line-two long. */
function longDesktopGoal(goal: Json): Json {
  const attempts = (goal['attempts'] as Json[] | undefined) ?? [];
  return {
    ...longCheckGoal(goal),
    identity: { ...(goal['identity'] as Json), name: LONG_TITLE },
    attempts: attempts.map((attempt, index) => ({
      ...attempt,
      usage: {
        ...(attempt['usage'] as Json | undefined),
        costUsd: index === 0 ? PHONE_COST : null,
      },
    })),
  };
}

/** Holds every `bureau.goals.list` call until the returned function is called. */
async function holdGoalsList(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(isBureauCall, async (route: Route) => {
    if ((route.request().postData() ?? '').includes('"bureau.goals.list"')) await held;
    await route.fallback();
  });
  return release;
}

/** The placeholders are drawn: three skeleton rows, each with its attempts bar (row 68k). */
async function skeletonDrawn(page: Page): Promise<void> {
  const main = page.locator('main');
  await expect(main.getByTestId('goal-loading-row')).toHaveCount(3);
  await expect(main.getByTestId('goal-loading-attempts').first()).toBeVisible();
}

async function matchingNarrowControlGeometry(page: Page): Promise<void> {
  const geometry = await page
    .getByRole('search', { name: GOALS_COPY.filtersLabel })
    .evaluate((bar) => {
      const status = bar.querySelector<HTMLElement>('.cinder-filter-bar__segments-select button');
      const filter = bar.querySelector<HTMLElement>('.cinder-filter-bar__menu-button');
      if (status === null || filter === null)
        throw new Error('The narrow filter controls are missing.');
      return [status.getBoundingClientRect().height, filter.getBoundingClientRect().height];
    });
  expect(geometry[0]).toBe(geometry[1]);
}

for (const width of WIDTHS) {
  // The route leads the title, so a design review's route filter (`--grep '/goals'`) runs these.
  test.describe(`/goals at ${String(width)} pixels`, () => {
    test('while the goals are read, the header is real and skeleton rows hold the real layout (68k)', async ({
      page,
    }) => {
      await page.clock.setFixedTime(SAMPLE_NOW);
      await resizeAndSettle(page, { width, height: 900 });
      const release = await holdGoalsList(page);
      await page.goto('/goals');
      const main = page.locator('main');

      await expect(main.getByRole('heading', { level: 1, name: 'Goals' })).toBeVisible();
      await expect(main).toContainText(GOALS_COPY.subtitle);
      // Nothing is drawn for the first 300 ms: the capture waits for the skeleton itself.
      await skeletonDrawn(page);
      await expect(main.locator('[data-goal]')).toHaveCount(0);

      await captureForDesignReview(page, {
        route: '/goals',
        state: 'loading',
        source: SOURCE,
        ready: skeletonDrawn,
      });

      release();
      await expect(main.getByTestId('goal-loading-row')).toHaveCount(0);
    });
  });
}

for (const width of PHONE_GOAL_WIDTHS) {
  test(`/goals keeps an active cost-bearing Check before cost at ${String(width)} pixels (COR-2425 AC1)`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await rewriteBureauAnswer(page, 'bureau.goals.list', (result) => ({
      ...result,
      goals: ((result['goals'] as Json[] | undefined) ?? []).map((goal) =>
        String(goal['goalRunId']) === world.goals.summarizeRefunds
          ? phoneGoal(goal, PHONE_COST)
          : goal,
      ),
    }));
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/goals');

    const row = page.locator(`main [data-goal="${world.goals.summarizeRefunds}"]`);
    const meta = row.locator('.cinder-stacked-list-item__meta');
    const check = row.getByTestId('goal-check');
    const cost = row.getByTestId('goal-cost');
    await expect(row).toHaveAttribute('data-status', 'running');
    await expect(meta).toContainText('Tool runner');
    await expect(meta).toContainText('2 of 5');
    await expect(meta).not.toContainText(COST_COPY.atLeast('$7.20'));
    await expect(cost).toHaveText(COST_COPY.atLeast('$7.20'));
    await expect(check).toContainText(LONG_CHECK);

    const boxes = await readBoxes(page, { meta, check, cost });
    expect(boxes.meta.y).toBeLessThan(boxes.check.y);
    expect(boxes.check.y).toBeLessThan(boxes.cost.y);
    const truncation = await check.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        overflow: style.overflow,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        clipped: element.scrollWidth > element.clientWidth,
      };
    });
    expect(truncation).toEqual({
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      clipped: true,
    });
    await captureForDesignReview(page, {
      route: '/goals',
      state: 'active cost-bearing goal check before cost',
      source: SOURCE,
    });
  });
}

test('/goals identifies a partial sub-cent subtotal in the goal row (COR-2888)', async ({
  page,
}) => {
  const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
  await rewriteBureauAnswer(page, 'bureau.goals.list', (result) => ({
    ...result,
    goals: ((result['goals'] as Json[] | undefined) ?? []).map((goal) =>
      String(goal['goalRunId']) === world.goals.summarizeRefunds ? phoneGoal(goal, 0.001) : goal,
    ),
  }));
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width: 375, height: 900 });
  await page.goto('/goals');

  const cost = page
    .locator(`main [data-goal="${world.goals.summarizeRefunds}"]`)
    .getByTestId('goal-cost');
  await expect(cost).toBeVisible();
  await expect(cost).toHaveText('Known costs total less than $0.01');
  await captureForDesignReview(page, {
    route: '/goals',
    state: 'partial sub-cent goal cost',
    source: SOURCE,
  });

  await resizeAndSettle(page, { width: 768, height: 900 });
  await expect(cost).toHaveText('Known costs total less than $0.01');
  await expect
    .poll(() => cost.evaluate((element) => element.scrollWidth <= element.clientWidth))
    .toBe(true);
  await captureForDesignReview(page, {
    route: '/goals',
    state: 'partial sub-cent goal cost',
    source: SOURCE,
  });
});

for (const width of [768, 1280] as const) {
  test(`/goals keeps long desktop goal metadata on one line and ellipsizes its Check at ${String(width)} pixels (68z)`, async ({
    page,
  }) => {
    const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
    await rewriteBureauAnswer(page, 'bureau.goals.list', (result) => ({
      ...result,
      goals: ((result['goals'] as Json[] | undefined) ?? []).map((goal) =>
        String(goal['goalRunId']) === world.goals.summarizeRefunds ? longDesktopGoal(goal) : goal,
      ),
    }));
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/goals');

    const row = page.locator(`main [data-goal="${world.goals.summarizeRefunds}"]`);
    const title = row.locator('.cinder-stacked-list-item__title');
    const time = row.locator('time');
    const agent = row.locator('.ib-goal-row__agent');
    const attempts = row.locator('.ib-goal-row__attempts');
    const check = row.getByTestId('goal-check');
    const cost = row.getByTestId('goal-cost');
    await expect(row).toHaveAttribute('data-status-word', 'Stopped');
    await expect(row).toHaveAttribute('title', expect.stringContaining(LONG_TITLE));
    await expect(time).toHaveText('10:05\u00a0AM');
    await expect(title).toHaveText(LONG_TITLE);
    await expect(check).toContainText(LONG_CHECK);
    await expect(cost).toHaveText(COST_COPY.atLeast('$7.20'));

    const boxes = await readBoxes(page, { agent, attempts, check });
    expect(Math.abs(boxes.agent.y - boxes.attempts.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes.agent.y - boxes.check.y)).toBeLessThanOrEqual(1);
    const fixedDetails = await row.evaluate((element) => {
      const agent = element.querySelector<HTMLElement>('.ib-goal-row__agent');
      const cost = element.querySelector<HTMLElement>('[data-testid="goal-cost"]');
      if (agent === null || cost === null)
        throw new Error('The desktop goal metadata is incomplete.');
      return {
        agentClipped: agent.scrollWidth > agent.clientWidth,
        costClipped: cost.scrollWidth > cost.clientWidth,
      };
    });
    expect(fixedDetails).toEqual({ agentClipped: false, costClipped: false });
    const titleClamp = await title.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        webkitLineClamp: style.getPropertyValue('-webkit-line-clamp'),
        clipped: element.scrollHeight > element.clientHeight,
      };
    });
    expect(titleClamp).toEqual({ webkitLineClamp: '2', clipped: true });
    const truncation = await check.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        overflow: style.overflow,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        clipped: element.scrollWidth > element.clientWidth,
      };
    });
    expect(truncation).toEqual({
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      clipped: true,
    });
    await captureForDesignReview(page, {
      route: '/goals',
      state: 'long desktop goal check ellipsis',
      source: SOURCE,
    });
  });
}

test('/goals removes the folded Agent filter and retains Gave up (68j)', async ({ page }) => {
  await page.clock.setFixedTime(SAMPLE_NOW);
  await resizeAndSettle(page, { width: 375, height: 900 });
  await page.goto('/goals?status=gave-up&agent=tool-runner');
  const filters = page.getByRole('search', { name: GOALS_COPY.filtersLabel });
  const menuButton = filters.locator('.cinder-filter-bar__menu-button');

  await expect(menuButton).toHaveAttribute('aria-label', 'Filter, 1 applied');
  await matchingNarrowControlGeometry(page);
  const clearAll = page.getByRole('button', { name: 'Clear filters' });
  await expect(clearAll).toBeVisible();
  await expect(clearAll.locator('xpath=ancestor::*[@data-cinder-placement][1]')).toHaveAttribute(
    'data-cinder-placement',
    'page',
  );
  const clearOffset = await clearAll.evaluate((button) => {
    const state = button.closest<HTMLElement>('.cinder-empty-state');
    if (state === null) throw new Error('The filtered empty state is incomplete.');
    const buttonBox = button.getBoundingClientRect();
    const stateBox = state.getBoundingClientRect();
    return Math.abs(buttonBox.left + buttonBox.width / 2 - (stateBox.left + stateBox.width / 2));
  });
  expect(clearOffset).toBeLessThanOrEqual(1);
  await captureForDesignReview(page, {
    route: '/goals',
    state: 'owner filtered goals',
    source: SOURCE,
  });
  await menuButton.click();
  const agent = page
    .locator('.cinder-filter-bar__menu-row')
    .filter({ has: page.locator('.cinder-filter-bar__menu-label', { hasText: 'Agent' }) });
  await expect(agent).toContainText('Tool runner');
  await agent.click();
  const clear = page.getByRole('button', { name: 'Clear Agent filter' });
  await expect(clear).toBeVisible();
  await clear.click();
  await expect(page).toHaveURL(/\/goals\?status=gave-up$/);
  await expect(menuButton).toHaveAttribute('aria-label', 'Filter');
  await expect(agent).toBeFocused();
});

for (const width of [1280, 1920] as const) {
  test(`/goals keeps its applied Agent filter visible while no goals match at ${String(width)} pixels (68j)`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(SAMPLE_NOW);
    await resizeAndSettle(page, { width, height: 900 });
    await page.goto('/goals?status=gave-up&agent=tool-runner');

    const main = page.locator('main');
    const filters = page.getByRole('search', { name: GOALS_COPY.filtersLabel });
    const gaveUp = filters.getByRole('radio', { name: /^Gave up\s*,\s*0$/ });
    const agent = filters.getByRole('button', { name: 'Agent: Tool runner', exact: true });
    const removeAgent = filters.getByRole('button', {
      name: 'Remove filter: Agent: Tool runner',
      exact: true,
    });
    const empty = main.locator('[data-cinder-kind="filtered"]');
    const clearAll = empty.getByRole('button', { name: GOALS_COPY.clearAction });

    await expect(gaveUp).toBeVisible();
    await expect(gaveUp).toBeChecked();
    await expect(agent).toBeVisible();
    await expect(removeAgent).toBeVisible();
    await expect(
      empty.getByRole('heading', { level: 2, name: GOALS_COPY.noMatch.title }),
    ).toBeVisible();
    await expect(empty).toContainText(
      'Tool runner hasn’t given up on any goal. Try another status or agent.',
    );
    await expect(clearAll).toContainClass('button-variant-secondary');
    const clearOffset = await clearAll.evaluate((button) => {
      const state = button.closest<HTMLElement>('.cinder-empty-state');
      if (state === null) throw new Error('The filtered empty state is incomplete.');
      const buttonBox = button.getBoundingClientRect();
      const stateBox = state.getBoundingClientRect();
      return Math.abs(buttonBox.left + buttonBox.width / 2 - (stateBox.left + stateBox.width / 2));
    });
    expect(clearOffset).toBeLessThanOrEqual(1);

    await captureForDesignReview(page, {
      route: '/goals',
      state: `filtered empty desktop ${String(width)} pixels`,
      source: SOURCE,
    });

    await removeAgent.click();
    await expect(page).toHaveURL(/\/goals\?status=gave-up$/);
    await expect(filters.locator('[data-cinder-segment-value="gave-up"]')).toBeChecked();
    await expect(agent).toHaveCount(0);
  });
}
