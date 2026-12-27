/**
 * A workflow run's page says what its row in the Runs list says (COR-3266, boards 54p and 55d): the
 * run has no usage of its own, so both sum its steps that have a record, by the same functions.
 */
import { QueryClient } from '@tanstack/svelte-query';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { COST_COPY, USAGE_COPY } from '~/src/application/copy/cost.ts';
import { RUN_PAGE_COPY } from '~/src/application/copy/runs.ts';
import { taskFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { TaskState, TaskView } from '~/src/lib/bureau-tasks.ts';
import { NO_KEY_CASES } from '~/src/lib/format/no-key-cases.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { realClient, ScriptedFetch } from '../list/workflow-test-support.test-support.ts';
import RunDetailHarness from './run-detail.test-harness.svelte';
import RunListRow from './run-list-row.svelte';
import { buildRunRows, runListRows } from './run-rows.ts';

let fetchScript: ScriptedFetch;

beforeEach(() => {
  fetchScript = new ScriptedFetch();
  fetchScript.routeSseStream('/v1/events/sse');
  // The Bureau holds no task for a run it built from the engine at list time.
  fetchScript.routeJsonRpcMethodNotFound('bureau.tasks.get', 'No such task');
});

afterEach(() => {
  cleanup();
  fetchScript.restore();
  if (window instanceof Window) window.happyDOM.setURL('http://localhost/');
  router.navigate('/', { replace: true });
});

const RECORD = {
  promptTokens: 700,
  completionTokens: 300,
  totalTokens: 1000,
  costUsd: 0.12,
  costBasis: 'estimated' as const,
  billing: ['api-key' as const],
};

function step(name: string, status: TaskState, usage: TaskView['usage']): TaskView {
  return taskFixture({
    id: `instance-1:${name}`,
    contextId: `instance-1:${name}`,
    agentName: 'echo',
    status,
    origin: { kind: 'parent', parentRunId: 'instance-1' },
    usage,
  });
}

/** What the Runs list shows in the run's Cost column, made from the same tasks. */
function costOnRow(tasks: readonly TaskView[]): string | undefined {
  const rows = runListRows(buildRunRows({ tasks, goals: [], chats: [] }));
  // A child agent has a row of its own, so the workflow run's is found by its id.
  const row = rows.find((candidate) => candidate.id === 'instance-1');
  const { container, unmount } = render(RunListRow, {
    props: {
      row: row!,
      now: Date.parse('2026-11-02T10:50:00-06:00'),
      zone: 'America/Chicago',
      agentLabel: (name: string) => name,
    },
  });
  const words = container.querySelector('[data-testid="run-cost"]')?.textContent?.trim();
  unmount();
  return words;
}

/** The page of the workflow run, with one page of `tasks`, or with the pages a test routed. */
async function pageOf(status: string, tasks: readonly TaskView[] | undefined) {
  fetchScript.routeJsonRpcMethod('bureau.goals.list', { goals: [], nextOffset: null });
  if (tasks !== undefined) {
    fetchScript.routeJsonRpcMethod('bureau.tasks.list', { tasks, nextPageToken: null });
  }
  fetchScript.routeJsonRpcMethod('weft.workflows.timeline.get', []);
  fetchScript.routeJsonRpcMethod('weft.workflows.activities.pending.list', { items: [] });
  fetchScript.routeJsonRpcMethod('weft.workflows.get', {
    id: 'instance-1',
    type: 'release-notes',
    status,
    input: {},
    versionTuple: { workflowVersion: '1.2.0' },
    createdAt: 1_000,
    updatedAt: 4_000,
  });
  router.navigate('/runs/instance-1', { replace: true });
  const view = render(RunDetailHarness, {
    props: {
      client: realClient(),
      principal: { scopes: ['workflows:read'], unauthenticatedAccess: null },
      queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      runId: 'instance-1',
    },
  });
  return view.findByRole('complementary', { name: RUN_PAGE_COPY.detailsHeading });
}

const fact = (rail: HTMLElement, wanted: string): string[] | undefined => {
  const term = [...rail.querySelectorAll('dt')].find((dt) => dt.textContent.trim() === wanted);
  const value = term?.nextElementSibling;
  if (value == null) return undefined;
  const lines = [...value.querySelectorAll('.ib-run-value')];
  return (lines.length === 0 ? [value] : lines).map((line) => line.textContent.trim());
};

describe('a workflow run’s figures on its page', () => {
  test.each([
    ['finished', 'completed', 'completed'],
    ['live (54p)', 'running', 'working'],
    ['failed (55d)', 'failed', 'failed'],
  ] as const)('are the sums its row shows, for a %s run', async (_name, engine, last) => {
    const tasks = [
      step('gather', 'completed', RECORD),
      step('write', last, { ...RECORD, billing: ['platform'] }),
    ];

    const rail = await pageOf(engine, tasks);

    await waitFor(() => expect(fact(rail, COST_COPY.label)).toEqual(['$0.24 (estimated)']));
    expect(costOnRow(tasks)).toBe('$0.24 (estimated)');
    expect(fact(rail, RUN_PAGE_COPY.facts.tokens)).toEqual(['2,000']);
    expect(fact(rail, USAGE_COPY.billingSource)).toEqual(['Your API key', 'Platform billing']);
  });

  test('are a floor when a step has no record, as its row’s are', async () => {
    const tasks = [step('gather', 'completed', RECORD), step('write', 'completed', null)];

    const rail = await pageOf('completed', tasks);

    await waitFor(() =>
      expect(fact(rail, COST_COPY.label)).toEqual(['At least $0.12 (estimated)']),
    );
    expect(costOnRow(tasks)).toBe('At least $0.12 (estimated)');
    expect(fact(rail, RUN_PAGE_COPY.facts.tokens)).toEqual(['1,000']);
  });

  test.each(NO_KEY_CASES)('say $record as the row does', async ({ usage, cost, sources }) => {
    const tasks = [step('gather', 'completed', usage)];

    const rail = await pageOf('completed', tasks);

    await waitFor(() => expect(fact(rail, COST_COPY.label)).toEqual([cost]));
    expect(costOnRow(tasks)).toBe(cost);
    expect(fact(rail, USAGE_COPY.billingSource)).toEqual([...sources]);
  });

  // The page asks for this run's steps as the caller, so it holds what the caller is served: one of
  // the two steps here. A child agent's run and a goal's attempt are left out, as the list leaves them.
  test('sum only the steps the caller is served, and no child agent', async () => {
    const child = taskFixture({
      id: 'child-1',
      status: 'completed',
      origin: { kind: 'agent', agentName: 'echo', parentRunId: 'instance-1', toolCallId: 'c-1' },
      usage: { ...RECORD, costUsd: 9 },
    });
    const tasks = [step('gather', 'completed', RECORD), child];

    const rail = await pageOf('completed', tasks);

    await waitFor(() => expect(fact(rail, COST_COPY.label)).toEqual(['$0.12 (estimated)']));
    expect(fact(rail, RUN_PAGE_COPY.facts.tokens)).toEqual(['1,000']);
    expect(costOnRow(tasks)).toBe('$0.12 (estimated)');
  });

  test('sum every page of the steps', async () => {
    const pageRead = (token: string | undefined, name: string) =>
      fetchScript.routeJsonRpcMethod(
        'bureau.tasks.list',
        {
          tasks: [step(name, 'completed', RECORD)],
          nextPageToken: token === undefined ? 'page-2' : null,
        },
        (params) => (params as { pageToken?: string } | undefined)?.pageToken === token,
      );
    pageRead(undefined, 'gather');
    pageRead('page-2', 'write');

    const rail = await pageOf('completed', undefined);

    await waitFor(() => expect(fact(rail, COST_COPY.label)).toEqual(['$0.24 (estimated)']));
    expect(fact(rail, RUN_PAGE_COPY.facts.tokens)).toEqual(['2,000']);
  });

  // The Bureau serves `plan` as `unknown` to a caller it refuses models, and the sum is made of
  // what it served.
  test('name no source a reader was not served', async () => {
    const hidden = { ...RECORD, billing: ['unknown' as const] };

    const rail = await pageOf('completed', [step('gather', 'completed', hidden)]);

    await waitFor(() => expect(fact(rail, COST_COPY.label)).toEqual(['$0.12 (estimated)']));
    expect(fact(rail, USAGE_COPY.billingSource)).toBeUndefined();
  });
});
