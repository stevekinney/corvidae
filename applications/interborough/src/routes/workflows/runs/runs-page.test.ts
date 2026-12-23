/**
 * `/runs` and `/runs/:run` through the route outlet, over a Bureau that answers from a table
 * (`bureau-world.test-support.ts`): the list and a run's page are the Bureau's, so a caller without
 * the engine's scope still sees them; every page of the goals and of the runs is read, so the
 * status counts are of every run and a status or an agent narrows what was read; and a run the
 * Bureau cannot read is told apart from one it does not know, or has removed.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { queryDisclosure } from '../../../lib/disclosure.test-support.ts';

import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
import { TASK_COPY } from '~/src/application/copy/tasks.ts';
import { RETRY_LABEL } from '~/src/application/copy/views.ts';
import RouteOutletHarness from '~/src/application/shell/route-outlet.test-harness.svelte';
import type { ChatContext } from '~/src/lib/bureau-client.ts';
import {
  contextFixture,
  goalAttemptFixture,
  goalFixture,
  taskFixture,
  toolApprovalFixture,
} from '~/src/lib/bureau-fixtures.test-support.ts';
import type { Goal } from '~/src/lib/bureau-goals.ts';
import { StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  statusElement,
  type BureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { landAt } from '~/src/lib/route-component.test-support.ts';
import { AUTHORIZATION_SCOPES, type AuthorizationScope } from '~/src/lib/scopes.svelte.ts';

let stub: BureauWorldStub | undefined;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

/** The scopes of a caller who may read the engine, and of one who may not. */
const WITH_ENGINE: readonly AuthorizationScope[] = AUTHORIZATION_SCOPES;
const WITHOUT_ENGINE: readonly AuthorizationScope[] = [];

function open(
  path: string,
  options: {
    world?: Partial<BureauWorld>;
    goals?: readonly Goal[];
    /** How many goals the Bureau puts on one page, however many are asked for. */
    goalsPageSize?: number;
    scopes?: readonly AuthorizationScope[];
    /** Makes the Bureau fail to list goals for as long as this says so, given what the call asked. */
    goalsFail?: (params: Readonly<Record<string, unknown>>) => boolean;
    /** The sessions the Bureau holds, and how many it puts on one page. */
    contexts?: readonly ChatContext[];
    contextsPageSize?: number;
    contextsFail?: () => boolean;
  } = {},
) {
  stub = installBureauWorld(emptyBureauWorld(options.world));
  const goals = options.goals ?? [];
  const pageSize = options.goalsPageSize ?? 100;
  stub.on('bureau.goals.list', (params) => {
    if (options.goalsFail?.(params)) throw new StubFault('EngineFailure', 500, 'The Bureau broke.');
    const offset = typeof params['offset'] === 'number' ? params['offset'] : 0;
    return {
      goals: goals.slice(offset, offset + pageSize),
      nextOffset: offset + pageSize < goals.length ? offset + pageSize : null,
    };
  });
  const contexts = options.contexts ?? [];
  const contextsPageSize = options.contextsPageSize ?? 100;
  stub.on('bureau.contexts.list', (params) => {
    if (options.contextsFail?.()) throw new StubFault('EngineFailure', 500, 'The Bureau broke.');
    const offset = typeof params['offset'] === 'number' ? params['offset'] : 0;
    return {
      contexts: contexts.slice(offset, offset + contextsPageSize),
      nextOffset: offset + contextsPageSize < contexts.length ? offset + contextsPageSize : null,
    };
  });
  stub.on('bureau.agents.list', () => ({ agents: [] }));
  stub.on('bureau.schedules.list', () => ({ schedules: [], nextOffset: null }));
  landAt(path);
  return render(RouteOutletHarness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: options.scopes ?? WITH_ENGINE,
    },
  } as never);
}

const frameState = (container: HTMLElement) =>
  container.querySelector('[data-view="runs"]')?.getAttribute('data-state');
const rowIds = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-run]')].map((row) => row.getAttribute('data-run'));

describe('the runs list', () => {
  test('is the Bureau’s, so a caller without the engine’s scope reads it, and the engine is never asked', async () => {
    const { container } = open('/runs', {
      scopes: WITHOUT_ENGINE,
      world: { tasks: [taskFixture({ id: 'run-1', status: 'completed' })] },
    });

    await waitFor(() => expect(rowIds(container)).toEqual(['run-1']));
    expect(frameState(container)).toBe('ready');
    // The view's probe asks for one task; the list asks for its page.
    expect(stub?.callsTo('bureau.tasks.list').map((call) => call.params)).toContainEqual({
      limit: 1,
    });
  });

  test('is not empty when the Bureau has a goal’s attempt and nothing else does', async () => {
    const { container } = open('/runs', {
      goals: [goalFixture('goal-1', { attempts: [goalAttemptFixture('goal-1-a0')] })],
    });

    await waitFor(() => expect(rowIds(container)).toEqual(['goal-1-a0']));
    expect(frameState(container)).toBe('ready');
  });

  test('is empty only when the Bureau has no task and no goal', async () => {
    const { container, findByRole } = open('/runs');

    // The list keeps its heading and says first use under it (`ownsStatesOnPatterns`), never the frame's.
    await findByRole('heading', { level: 2, name: TASK_COPY.empty.title });
    await findByRole('heading', { level: 1, name: TASK_COPY.listHeading });
    expect(frameState(container)).toBe('empty');
  });

  test('reads every page of the goals, so an attempt past the first page is a row', async () => {
    const goals = ['goal-1', 'goal-2', 'goal-3', 'goal-4', 'goal-5'].map((id) =>
      goalFixture(id, { attempts: [goalAttemptFixture(`${id}-a0`)] }),
    );
    const { container } = open('/runs', { goals, goalsPageSize: 2 });

    await waitFor(() => expect(rowIds(container)).toHaveLength(5));
    expect(rowIds(container)).toContain('goal-5-a0');
  });

  test('reads every run and narrows by the status and the agent here, keeping every agent to choose from', async () => {
    const { container, getByRole } = open('/runs?status=failed&agent=echo', {
      world: {
        tasks: [
          taskFixture({ id: 'run-1', agentName: 'echo', status: 'failed' }),
          taskFixture({ id: 'run-2', agentName: 'assistant', status: 'failed' }),
        ],
      },
    });
    stub?.on('bureau.agents.list', () => ({
      agents: ['assistant', 'echo'].map((name) => ({
        name,
        displayName: name,
        description: null,
        definitionRevision: 1,
        kind: 'code',
        a2a: false,
      })),
    }));

    await waitFor(() => expect(rowIds(container)).toEqual(['run-1']));
    // The segments count every status, so the Bureau is asked for every run, not for one status.
    const asked = stub?.callsTo('bureau.tasks.list').filter((call) => call.params['limit'] === 100);
    expect(asked?.[0]?.params).toEqual({ limit: 100 });
    // The list is narrowed to one agent, and the others are still there to choose.
    await fireEvent.click(
      getByRole('button', { name: `Remove filter: ${TASK_COPY.agentLabel}: Echo` }),
    );
    await waitFor(() => expect(rowIds(container)).toEqual(['run-1', 'run-2']));
  });

  test('is an error with a retry, and not a list of runs that lost their chats, when the sessions could not be read', async () => {
    let failing = true;
    const { container, findByRole } = open('/runs', {
      world: { tasks: [taskFixture({ id: 'run-1', contextId: 'chat-1', status: 'completed' })] },
      contexts: [contextFixture('chat-1', { title: 'Plan the week' })],
      contextsFail: () => failing,
    });

    await findByRole('heading', { level: 2, name: TASK_COPY.list.loadFailed.title });
    expect(rowIds(container)).toEqual([]);

    failing = false;
    await fireEvent.click(await findByRole('button', { name: RETRY_LABEL }));
    await waitFor(() => expect(rowIds(container)).toEqual(['run-1']));
    expect(container.textContent).toContain('Plan the week');
  });

  test('is an error with a retry when the goals could not be read, though the tasks were', async () => {
    const { container, findByRole } = open('/runs', {
      world: { tasks: [taskFixture({ id: 'run-1', status: 'completed' })] },
      // The view's own probe asks for one goal and is answered; the list's read of every goal fails.
      goalsFail: (params) => params['limit'] !== 1,
    });

    await findByRole('heading', { level: 2, name: TASK_COPY.list.loadFailed.title });
    expect(rowIds(container)).toEqual([]);
  });

  test('names the chat of a run whose chat is past the first page of sessions', async () => {
    const contexts = ['chat-0', 'chat-1', 'chat-2', 'chat-3', 'chat-4'].map((id) =>
      contextFixture(id, { title: `Title of ${id}` }),
    );
    const { container } = open('/runs', {
      world: { tasks: [taskFixture({ id: 'run-1', contextId: 'chat-4', status: 'completed' })] },
      contexts,
      contextsPageSize: 2,
    });

    await waitFor(() => expect(container.textContent).toContain('Title of chat-4'));
  });

  test('reads every page of the runs before it counts them, and shows ten of them', async () => {
    // 101 tasks: the Bureau answers a hundred at a time, so the second page holds the last one.
    const tasks = Array.from({ length: 101 }, (_, index) =>
      taskFixture({ id: `run-${String(index)}`, status: 'completed' }),
    );
    const { container, findByRole } = open('/runs', { world: { tasks } });

    await findByRole('button', { name: TASK_COPY.loadMore });
    expect(rowIds(container)).toHaveLength(10);
    expect(container.textContent).toContain('Showing 10 of 101');
    const reads = stub?.callsTo('bureau.tasks.list') ?? [];
    expect(reads.some((call) => typeof call.params['pageToken'] === 'string')).toBe(true);
  });
});

describe('a run’s page', () => {
  const TASK = taskFixture({ id: 'run-1', agentName: 'echo', status: 'completed' });

  test('is a whole page, with no tabs, for a caller who may read the engine and for one who may not', async () => {
    const withEngine = open('/runs/run-1', { world: { tasks: [TASK] } });
    await waitFor(() =>
      expect(withEngine.queryByRole('heading', { level: 1 })?.textContent).toContain('echo'),
    );
    expect(withEngine.queryAllByRole('tab').length).toBe(0);
    cleanup();
    stub?.restore();

    const without = open('/runs/run-1', { world: { tasks: [TASK] }, scopes: WITHOUT_ENGINE });
    await waitFor(() =>
      expect(without.queryByRole('heading', { level: 1 })?.textContent).toContain('echo'),
    );
    expect(without.queryAllByRole('tab').length).toBe(0);
    expect(queryDisclosure(without.container, RUN_DETAIL_COPY.howItRan.heading)).not.toBeNull();
    for (const name of ['Input and output', 'Run details']) {
      // The sections a finished run shows without opening How it ran.
      expect(without.queryByRole('heading', { level: 2, name })).not.toBeNull();
    }
  });

  test('is a run that was not found when the Bureau has no task or goal for it and the caller may not ask the engine', async () => {
    const { findByRole } = open('/runs/run-9', { scopes: WITHOUT_ENGINE });

    await findByRole('heading', { level: 1, name: TASK_COPY.notFound.title });
  });

  test('opens no stream for a run the Bureau does not know, which would answer it with a 404', async () => {
    const { findByRole } = open('/runs/run-9', { scopes: WITHOUT_ENGINE });
    await findByRole('heading', { level: 1, name: TASK_COPY.notFound.title });
    expect(stub?.streamRequests).toEqual([]);
  });

  test('follows a task the Bureau has, once it has read it', async () => {
    const { findByRole } = open('/runs/run-1', { world: { tasks: [TASK] } });
    await findByRole('heading', { level: 1, name: 'echo' });
    await waitFor(() => expect(stub?.streamRequests).toEqual(['run-1']));
  });

  test('is a goal’s attempt even when the goal is past the first page of goals', async () => {
    const goals = ['goal-1', 'goal-2', 'goal-3'].map((id) =>
      goalFixture(id, { attempts: [goalAttemptFixture(`${id}-a0`)] }),
    );
    const { findByRole, container } = open('/runs/goal-3-a0', {
      goals,
      goalsPageSize: 1,
      scopes: WITHOUT_ENGINE,
    });

    await findByRole('heading', { level: 1, name: 'Goal goal-3' });
    expect(container.textContent).toContain('goal-3');
  });

  test('is an error with a retry, and not a search for a goal, when the Bureau fails to read the task', async () => {
    let failing = true;
    const view = open('/runs/run-1', { world: { tasks: [TASK] } });
    stub?.on('bureau.tasks.get', () => {
      if (failing) throw new StubFault('EngineFailure', 500, 'The Bureau broke.');
      return TASK;
    });

    // The header the route draws at once stays over the error, which is a section under it (55u).
    await view.findByRole('heading', { level: 1, name: RUN_DETAIL_COPY.runHeading('run-1') });
    await view.findByRole('heading', { level: 2, name: TASK_COPY.loadFailed.title });
    expect(stub?.callsTo('bureau.goals.list')).toEqual([]);

    failing = false;
    await fireEvent.click(await view.findByRole('button', { name: RETRY_LABEL }));
    await view.findByRole('heading', { level: 1, name: 'echo' });
  });

  test('is an error with a retry, and not a missing run, when the goals could not be read for a run the Bureau lacks', async () => {
    const goals = [goalFixture('goal-1', { attempts: [goalAttemptFixture('goal-1-a0')] })];
    let failing = true;
    const { findByRole } = open('/runs/goal-1-a0', {
      goals,
      scopes: WITHOUT_ENGINE,
      goalsFail: () => failing,
    });

    await findByRole('heading', { level: 1, name: RUN_DETAIL_COPY.runHeading('goal-1-a0') });
    await findByRole('heading', { level: 2, name: TASK_COPY.loadFailed.title });

    failing = false;
    await fireEvent.click(await findByRole('button', { name: RETRY_LABEL }));
    await findByRole('heading', { level: 1, name: 'Goal goal-1' });
  });

  test('reads the waits again when the task’s stream reports something, because a superseded approval keeps its review id', async () => {
    const waiting = taskFixture({
      id: 'run-1',
      status: 'input-required',
      openWaits: [{ kind: 'tool-approval', reviewId: 'approval:run-1:call-1', callId: 'call-1' }],
    });
    const { findByRole } = open('/runs/run-1', {
      world: { tasks: [waiting], reviews: [toolApprovalFixture()] },
    });
    await findByRole('heading', { level: 1, name: 'assistant' });
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.get').length).toBeGreaterThan(0));
    await waitFor(() => expect(stub?.streams.length).toBeGreaterThan(0));
    const before = stub?.callsTo('bureau.reviews.get').length ?? 0;

    stub?.streams[0]?.push(statusElement('run-1', '5', 'input-required'));

    await waitFor(() => expect(stub?.callsTo('bureau.reviews.get').length).toBeGreaterThan(before));
  });

  test('is a run that was not found once the Bureau says the task was removed', async () => {
    const { findByRole } = open('/runs/run-1', { world: { tasks: [TASK] } });
    await findByRole('heading', { level: 1, name: 'echo' });
    await waitFor(() => expect(stub?.streams.length).toBeGreaterThan(0));

    stub?.streams[0]?.push({ taskId: 'run-1', cursor: '31', emittedAtMs: 1, kind: 'task.removed' });

    await findByRole('heading', { level: 1, name: TASK_COPY.notFound.title });
  });
});
