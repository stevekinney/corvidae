/**
 * Who a run billed, how exact its cost is and where it ran, in the Details rail of `/runs/:run`
 * (COR-3266): the same facts in each state the boards draw (54j, 54p, 54x, 55d, 55h, 55m and 55t).
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { COST_COPY, USAGE_COPY } from '~/src/application/copy/cost.ts';
import { RUN_DETAIL_COPY, RUN_PAGE_COPY } from '~/src/application/copy/runs.ts';
import RouteOutletHarness from '~/src/application/shell/route-outlet.test-harness.svelte';
import { taskFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import { SCHEDULER_ACTOR, type TaskView } from '~/src/lib/bureau-tasks.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { NO_KEY_CASES } from '~/src/lib/format/no-key-cases.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import { landAt } from '~/src/lib/route-component.test-support.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import RunDetails from './run-details.svelte';

let stub: BureauWorldStub | undefined;

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
  sessionStorage.clear();
});

const DAILY_SUMMARY = {
  id: 'daily-summary',
  owner: 'anonymous:local',
  agentName: 'assistant',
  target: { kind: 'agent', agentName: 'assistant' },
  inputPreview: 'Summarize what happened yesterday.',
  continuesChat: false,
  workflowType: 'agentRun',
  description: 'Daily summary',
  cronExpression: '0 9 * * *',
  intervalMs: null,
  status: 'active',
  overlap: 'skip',
  revision: 1,
  timeZone: 'UTC',
  nextFireAt: '2026-11-03T09:00:00.000Z',
  skippedOccurrences: [],
  lastFireAt: '2026-10-29T09:00:00.000Z',
  missedFireCount: 0,
  skippedCount: 0,
  createdAt: '2026-10-19T08:00:00.000Z',
  updatedAt: '2026-10-19T08:00:00.000Z',
  blocker: null,
};

function stubbed(task: TaskView): BureauWorldStub {
  const world = installBureauWorld(emptyBureauWorld({ tasks: [task] }));
  world.on('bureau.goals.list', () => ({ goals: [], nextOffset: null }));
  world.on('bureau.contexts.list', () => ({ contexts: [], nextOffset: null }));
  world.on('bureau.agents.list', () => ({ agents: [] }));
  world.on('bureau.schedules.list', () => ({ schedules: [DAILY_SUMMARY], nextOffset: null }));
  return world;
}

function open(task: TaskView) {
  stub = stubbed(task);
  landAt(`/runs/${task.id}`);
  return render(RouteOutletHarness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
    },
  } as never);
}

/** The rail's facts in the order it lists them, each term with the words of its value. */
function facts(rail: HTMLElement): (readonly [string, string])[] {
  return [...rail.querySelectorAll('dt')].map((term) => [
    term.textContent.trim(),
    (term.nextElementSibling?.textContent ?? '').replaceAll(/\s+/g, ' ').trim(),
  ]);
}
const terms = (rail: HTMLElement): string[] => facts(rail).map(([term]) => term);
const fact = (rail: HTMLElement, wanted: string): string | undefined =>
  facts(rail).find(([term]) => term === wanted)?.[1];

const usage = (extra: Partial<NonNullable<TaskView['usage']>> = {}) => ({
  promptTokens: 700,
  completionTokens: 800,
  totalTokens: 1500,
  costUsd: 0.12,
  costBasis: 'estimated' as const,
  billing: ['api-key' as const],
  runtime: 'local' as const,
  ...extra,
});

const run = (extra: Partial<TaskView>): TaskView =>
  taskFixture({
    id: 'run-1',
    contextId: 'session-1',
    agentName: 'echo',
    usage: usage(),
    ...extra,
  });

const FACTS: string[] = [
  RUN_PAGE_COPY.facts.startedBy,
  RUN_PAGE_COPY.facts.agent,
  RUN_PAGE_COPY.facts.runId,
  RUN_PAGE_COPY.facts.tokens,
  COST_COPY.label,
  USAGE_COPY.billingSource,
];

describe('the rail’s cost and billing source in each state of a run', () => {
  test.each([
    ['AC4: finished (54j)', run({ status: 'completed' })],
    ['AC5: live (54p)', run({ status: 'working' })],
    ['AC6: waiting (54x)', run({ status: 'input-required' })],
    ['AC7: failed (55d)', run({ status: 'failed' })],
    ['AC8: canceled (55h)', run({ status: 'canceled' })],
    [
      'AC10: approval (55t)',
      run({
        status: 'input-required',
        openWaits: [{ kind: 'tool-approval', reviewId: 'review-1', callId: 'call-1' }],
      }),
    ],
  ])('%s says the cost text, then the billing source', async (_state, task) => {
    const view = open(task);

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, COST_COPY.label)).toBe('$0.12 (estimated)'));
    expect(fact(rail, USAGE_COPY.billingSource)).toBe('Your API key');
    expect(terms(rail).filter((term) => term !== RUN_PAGE_COPY.facts.message)).toEqual(FACTS);
  });

  test('AC9: a schedule’s run (55m) keeps its Schedule fact before them', async () => {
    const view = open(
      run({
        status: 'completed',
        kind: 'schedule-fire',
        actor: SCHEDULER_ACTOR,
        origin: { kind: 'schedule', scheduleId: 'daily-summary', fireId: 'run-1' },
      }),
    );

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(rail.textContent).toContain(RUN_DETAIL_COPY.schedule));
    await waitFor(() => expect(fact(rail, COST_COPY.label)).toBe('$0.12 (estimated)'));
    // A schedule's session is opened from the rail's own Session fact (row 55j).
    expect(terms(rail)).toEqual(
      FACTS.toSpliced(3, 0, RUN_DETAIL_COPY.schedule).toSpliced(1, 0, RUN_PAGE_COPY.facts.session),
    );
  });

  test('says one source on each line, and none when only unknown is recorded', async () => {
    const view = open(run({ usage: usage({ billing: ['api-key', 'plan'] }) }));

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, USAGE_COPY.billingSource)).toBeDefined());
    const value = [...rail.querySelectorAll('dt')].find(
      (term) => term.textContent.trim() === USAGE_COPY.billingSource,
    )?.nextElementSibling;
    expect([...(value?.querySelectorAll('span') ?? [])].map((span) => span.textContent)).toEqual([
      'Your API key',
      'Subscription plan',
    ]);
    cleanup();
    stub?.restore();

    const unknown = open(run({ usage: usage({ billing: ['unknown'] }) }));
    const second = await unknown.findByRole('complementary');
    await waitFor(() => expect(fact(second, COST_COPY.label)).toBeDefined());
    expect(fact(second, USAGE_COPY.billingSource)).toBeUndefined();
  });

  test.each(NO_KEY_CASES)(
    'says $record in the rail',
    async ({ usage: recorded, cost, sources }) => {
      const view = open(run({ usage: recorded }));

      const rail = await view.findByRole('complementary');
      await waitFor(() => expect(fact(rail, COST_COPY.label)).toBe(cost));
      const value = [...rail.querySelectorAll('dt')].find(
        (term) => term.textContent.trim() === USAGE_COPY.billingSource,
      )?.nextElementSibling;
      const spans = [...(value?.querySelectorAll('span.ib-run-value') ?? [])];
      expect(
        (spans.length === 0 ? [value] : spans).map((line) => line?.textContent?.trim()),
      ).toEqual([...sources]);
    },
  );

  test('AC15: says a count that was not stated as unknown', async () => {
    const view = open(
      run({
        usage: usage({
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          costUsd: null,
          costIncomplete: true,
          billing: ['plan'],
          tokensUnstated: true,
        }),
      }),
    );

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, RUN_PAGE_COPY.facts.tokens)).toBe('Unknown'));
    expect(fact(rail, COST_COPY.label)).toBe('Price unknown');
    expect(rail.textContent).not.toContain('$');
  });

  test.each([
    ['customer-managed', 'Customer-managed Worker'],
    ['hosted', 'Hosted service'],
  ] as const)('AC13: a %s run says where it was reported to run', async (runtime, words) => {
    const view = open(run({ usage: usage({ runtime }) }));

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, USAGE_COPY.reportedLocation)).toBe(words));
  });

  test('AC13: a run in this host’s own process says no location', async () => {
    const view = open(run({}));

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, COST_COPY.label)).toBeDefined());
    expect(fact(rail, USAGE_COPY.reportedLocation)).toBeUndefined();
  });

  test('AC14: says no connection or account a usage happens to carry', async () => {
    const view = open(
      run({
        usage: {
          ...usage(),
          connectionId: 'connection-sentinel-4471',
          account: 'account-sentinel@example.test',
        } as TaskView['usage'],
      }),
    );

    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, COST_COPY.label)).toBeDefined());
    expect(view.container.textContent).not.toContain('sentinel');
  });
});

describe('a live run’s rail (54p)', () => {
  test('AC5: updates both facts when a second record arrives', async () => {
    const first = run({ status: 'working' });
    stub = stubbed(first);
    const client = createQueryClient();
    const props = (task: TaskView) => ({
      page: RunDetails,
      pageProps: { runId: task.id, task },
      client,
      principal: { scopes: [], unauthenticatedAccess: null },
    });
    const view = render(QueryPage, { props: props(first) } as never);
    const rail = await view.findByRole('complementary');
    await waitFor(() => expect(fact(rail, COST_COPY.label)).toBe('$0.12 (estimated)'));

    await view.rerender(
      props(
        run({
          status: 'working',
          usage: usage({ costUsd: 0.5, costIncomplete: true, billing: ['api-key', 'plan'] }),
        }),
      ) as never,
    );

    await waitFor(() => expect(fact(rail, COST_COPY.label)).toBe('At least $0.50 (estimated)'));
    expect(fact(rail, USAGE_COPY.billingSource)).toContain('Subscription plan');
  });
});
