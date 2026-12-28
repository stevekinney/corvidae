/**
 * `<GoalListRow>`, one goal as a row of the Goals list (design rows 10t, 04m and 06a): the agent,
 * the attempts bar with its count and the check on line two, and on a phone the check on a third
 * line of its own, so line two holds the agent and the attempts alone.
 */
import { cleanup, render, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { COST_COPY } from '~/src/application/copy/cost.ts';
import { goalAttemptFixture, goalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import { formatAttemptsCost } from '~/src/lib/format/cost.ts';
import { NO_KEY_CASES } from '~/src/lib/format/no-key-cases.test-support.ts';
import GoalListRow from './goal-list-row.svelte';
import { goalRow } from './goal-rows.ts';

afterEach(cleanup);

const ROW = goalRow(
  goalFixture('goal-1', {
    identity: { name: 'Summarize open refunds', version: '1' },
    validator: { name: 'contains-phrase', version: '1' },
    validatorConfiguration: { phrase: 'waiting for approval' },
    agentName: 'tool-runner',
    status: 'canceled',
    createdAt: '2026-10-30T15:05:00.000Z',
    bounds: {
      maximumAttempts: 5,
      maximumTotalDurationMs: null,
      maximumTotalSteps: null,
      maximumTotalTokens: null,
      maximumTotalCostUsd: null,
    },
    usage: { attempts: 2, steps: 0, tokens: 0, costUsd: null, durationMs: 0 },
  }),
);

const CHECK = 'Check: Contains phrase “waiting for approval”';

function mount(phone: boolean) {
  return render(GoalListRow, {
    props: { row: ROW, agent: 'Tool runner', zone: 'America/Chicago', phone },
  } as never);
}

describe('a goal’s row', () => {
  test('says the agent, the attempts bar with its count and the check on line two', () => {
    const { container } = mount(false);
    const lineTwo = container.querySelector('.cinder-stacked-list-item__meta');
    expect(lineTwo?.querySelector('.ib-goal-row__line--desktop')).not.toBeNull();
    expect(lineTwo?.textContent).toContain('Tool runner');
    expect(lineTwo?.textContent).toContain('2 of 5');
    expect(lineTwo?.textContent).toContain(CHECK);
    expect(
      within(lineTwo as HTMLElement).getByRole('img', { name: '2 of 5 attempts' }),
    ).not.toBeNull();
    // Nothing is on a third line.
    expect(container.querySelector('.cinder-stacked-list-item__detail')).toBeNull();
  });

  test('is titled by the goal’s name, which links to its page, with the time it began', () => {
    const { container, getByRole } = mount(false);
    expect(getByRole('link', { name: 'Summarize open refunds' }).getAttribute('href')).toBe(
      '/goals/goal-1',
    );
    // 10:05 AM in Chicago on Oct 30, on a twelve-hour clock.
    expect(container.querySelector('time')?.textContent).toBe('10:05\u00a0AM');
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-10-30T15:05:00.000Z',
    );
  });

  test('keeps the goal’s id, status and status word for a spec to match', () => {
    const { container } = mount(false);
    const item = container.querySelector('[data-goal]');
    expect(item?.getAttribute('data-goal')).toBe('goal-1');
    expect(item?.getAttribute('data-status')).toBe('canceled');
    expect(item?.getAttribute('data-status-word')).toBe('Stopped');
  });

  test('moves the check to a third line of its own on a phone, so line two is the agent and the attempts', () => {
    const { container } = mount(true);
    const lineTwo = container.querySelector('.cinder-stacked-list-item__meta');
    expect(lineTwo?.querySelector('.ib-goal-row__line--desktop')).toBeNull();
    expect(lineTwo?.textContent).toContain('Tool runner');
    expect(lineTwo?.textContent).toContain('2 of 5');
    expect(lineTwo?.textContent).not.toContain('Check:');
    const third = container.querySelector('.cinder-stacked-list-item__detail');
    expect(third?.textContent).toContain(CHECK);
  });
});

describe('a goal’s cost on its row (COR-2525)', () => {
  const attempt = (index: number, costUsd: number | null) =>
    goalAttemptFixture(`goal-1-a${String(index)}`, {
      attemptIndex: index,
      usage: { steps: 1, tokens: 1, costUsd },
    });
  const costOf = (costs: readonly (number | null)[], phone = false) => {
    const row = goalRow(
      goalFixture('goal-1', {
        agentName: 'tool-runner',
        attempts: costs.map((cost, index) => attempt(index, cost)),
      }),
    );
    const { container } = render(GoalListRow, {
      props: { row, agent: 'Tool runner', zone: 'America/Chicago', phone },
    } as never);
    return container.querySelector('[data-testid="goal-cost"]');
  };

  test('AC3: says the sum of its attempts on line two, beside the attempts', () => {
    const cell = costOf([0.5, 0.25]);
    expect(cell?.textContent).toBe('$0.75');
    expect(cell?.classList.contains('ib-goal-row__cost')).toBe(true);
  });

  test('AC3: says it is at least the sum when an attempt has no cost, and why in its tooltip', () => {
    const cell = costOf([0.5, null]);
    expect(cell?.textContent).toBe(COST_COPY.atLeast('$0.50'));
    expect(cell?.getAttribute('title')).toBe(COST_COPY.partialNote);
  });

  test('AC16: marks the total from what each attempt’s task records (COR-3266)', () => {
    const goal = goalFixture('goal-1', { attempts: [attempt(0, 0.5), attempt(1, 0.25)] });
    const marked = goalRow(
      goal,
      new Map([['goal-1-a1', { costUsd: 0.25, costBasis: 'estimated' as const }]]),
    );
    const unpriced = goalRow(
      goalFixture('goal-2', { attempts: [attempt(0, null)] }),
      new Map([['goal-1-a0', { costUsd: null, costIncomplete: true }]]),
    );

    expect(formatAttemptsCost(marked.cost)).toBe('$0.75 (estimated)');
    expect(formatAttemptsCost(unpriced.cost)).toBe('Price unknown');
  });

  test('keeps the amount the goal holds when the task’s record states none (COR-3266)', () => {
    const row = goalRow(
      goalFixture('goal-1', { attempts: [attempt(0, 0.5)] }),
      new Map([['goal-1-a0', { costUsd: null, costIncomplete: true }]]),
    );

    expect(formatAttemptsCost(row.cost)).toBe('At least $0.50');
  });

  test('takes the task’s amount over the goal’s when they differ (COR-3266)', () => {
    const row = goalRow(
      goalFixture('goal-1', { attempts: [attempt(0, 0.5)] }),
      new Map([['goal-1-a0', { costUsd: 0.75 }]]),
    );

    expect(formatAttemptsCost(row.cost)).toBe('$0.75');
  });

  test('says no sum is partial when no part of it is known (COR-3266)', () => {
    const row = goalRow(
      goalFixture('goal-1', { attempts: [attempt(0, null)] }),
      new Map([['goal-1-a0', { costUsd: null, costIncomplete: true }]]),
    );
    const { container } = render(GoalListRow, {
      props: { row, agent: 'Tool runner', zone: 'America/Chicago', phone: false },
    } as never);
    const cell = container.querySelector('[data-testid="goal-cost"]');

    expect(cell?.textContent).toBe(COST_COPY.unpriced);
    expect(cell?.getAttribute('title')).toBe(COST_COPY.label);
  });

  test.each(NO_KEY_CASES)('says $record as every surface does (COR-3266)', ({ usage, cost }) => {
    const row = goalRow(
      goalFixture('goal-1', { attempts: [attempt(0, usage.costUsd)] }),
      new Map([['goal-1-a0', usage]]),
    );
    const { container } = render(GoalListRow, {
      props: { row, agent: 'Tool runner', zone: 'America/Chicago', phone: false },
    } as never);

    expect(container.querySelector('[data-testid="goal-cost"]')?.textContent).toBe(cost);
  });

  test('AC4: says nothing when no attempt has a cost, never `$0.00`', () => {
    expect(costOf([null, null])).toBeNull();
    expect(costOf([])).toBeNull();
  });

  test('puts the cost after the phone’s Check, outside status metadata', () => {
    const row = goalRow(
      goalFixture('goal-1', {
        agentName: 'tool-runner',
        attempts: [attempt(0, 4.5), attempt(1, null)],
      }),
    );
    const { container } = render(GoalListRow, {
      props: { row, agent: 'Tool runner', zone: 'America/Chicago', phone: true },
    } as never);
    const detail = container.querySelector('.cinder-stacked-list-item__detail');
    const lineTwo = container.querySelector('.cinder-stacked-list-item__meta');
    expect(detail?.querySelector('[data-testid="goal-cost"]')?.textContent).toBe(
      COST_COPY.atLeast('$4.50'),
    );
    expect(lineTwo?.querySelector('[data-testid="goal-cost"]')).toBeNull();
    expect(lineTwo?.getAttribute('title') ?? '').not.toContain('$4.50');
    expect(detail?.textContent?.indexOf('Check')).toBeLessThan(
      detail?.textContent?.indexOf('$4.50') ?? -1,
    );
  });
});
