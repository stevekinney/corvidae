/**
 * `/runs` and `/runs/:run` follow `bureau.events` instead of polling (COR-1725). Each read the pages
 * make (the tasks, the goals, the chats, one run's task) is asked on a timer only while the Bureau's
 * feed is not live, and once for each event that can change it. The feeds are the real sources over
 * stubbed streams, and TanStack Query's refetch interval is the timer, so the clock is faked and
 * moved by hand.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import { TASK_COPY } from '~/src/application/copy/tasks.ts';
import RouteOutletHarness from '~/src/application/shell/route-outlet.test-harness.svelte';
import {
  contextFixture,
  goalFixture,
  taskFixture,
} from '~/src/lib/bureau-fixtures.test-support.ts';
import type { BureauCall } from '~/src/lib/bureau-stub.test-support.ts';
import type { TaskView } from '~/src/lib/bureau-tasks.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  snapshotElement,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { until } from '~/src/lib/fake-timers.test-support.ts';
import { createLiveFeeds, type LiveFeeds } from '~/src/lib/live-source/live-feeds.test-support.ts';
import { landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import { WORKER_WAIT_READ_MILLISECONDS } from '~/src/lib/worker-wait.ts';
import { REVIEW_POLL_MILLISECONDS } from '~/src/routes/reviews/reviews-data.ts';

let stub: BureauWorldStub | undefined;
let feeds: LiveFeeds | undefined;

beforeEach(() => {
  sessionStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  cleanup();
  feeds?.close();
  feeds = undefined;
  stub?.restore();
  stub = undefined;
  jest.useRealTimers();
  sessionStorage.clear();
});

function open(path: string, tasks: TaskView[]): void {
  stub = installBureauWorld(emptyBureauWorld({ tasks }));
  stub.on('bureau.goals.list', () => ({ goals: [goalFixture('goal-1')], nextOffset: null }));
  stub.on('bureau.contexts.list', () => ({
    contexts: [contextFixture('chat-1', { title: 'Plan the week' })],
    nextOffset: null,
  }));
  stub.on('bureau.agents.list', () => ({ agents: [] }));
  stub.on('bureau.deployment.get', () => ({ id: 'bureau-1' }));
  stub.on('bureau.schedules.list', () => ({ schedules: [], nextOffset: null }));
  feeds = createLiveFeeds();
  landAt(path);
  render(RouteOutletHarness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
      bureauEvents: feeds.bureauEvents,
      fleetEvents: feeds.fleetEvents,
    },
  } as never);
}

function reads(operation: string, only: (call: BureauCall) => boolean = () => true): number {
  return stub?.callsTo(operation).filter(only).length ?? 0;
}

/** The runs list reads every page of runs a hundred at a time; the page's probe reads one. */
const hundredAtATime = (call: BureauCall): boolean => call.params['limit'] === 100;
/** The probe behind the view's states reads a single goal; the page reads them all. */
const moreThanOne = (call: BureauCall): boolean => call.params['limit'] !== 1;

const RUN_LIST_SITES = [
  {
    site: 'the runs',
    operation: 'bureau.tasks.list',
    counted: hundredAtATime,
    event: 'run.settled',
  },
  {
    site: 'the goals',
    operation: 'bureau.goals.list',
    counted: moreThanOne,
    event: 'goal.succeeded',
  },
  {
    site: 'the chats',
    operation: 'bureau.contexts.list',
    counted: () => true,
    event: 'session.saved',
  },
] as const;

describe.each(RUN_LIST_SITES)('/runs, reading $site', ({ operation, counted, event }) => {
  const count = () => reads(operation, counted);

  test('asks on a timer while the Bureau’s feed is not live', async () => {
    open('/runs', [taskFixture({ id: 'run-1', contextId: 'chat-1', status: 'completed' })]);
    await until(() => expect(count()).toBe(1));

    await feeds?.passPolls(3, REVIEW_POLL_MILLISECONDS);

    expect(count()).toBeGreaterThanOrEqual(4);
  });

  test('asks on no timer while it is live, and once for each event it reports', async () => {
    open('/runs', [taskFixture({ id: 'run-1', contextId: 'chat-1', status: 'completed' })]);
    await until(() => expect(count()).toBe(1));
    await feeds?.bureauGoesLive();
    const others = RUN_LIST_SITES.filter((other) => other.operation !== operation);
    const othersBefore = others.map((other) => reads(other.operation, other.counted));
    const before = count();

    await feeds?.passPolls(6, REVIEW_POLL_MILLISECONDS);
    expect(count()).toBe(before);

    await feeds?.bureauEvent(event);
    await until(() => expect(count()).toBe(before + 1));
    await feeds?.passPolls(2, REVIEW_POLL_MILLISECONDS);
    expect(count()).toBe(before + 1);
    // The event was this read’s alone: the other two are not asked for it.
    expect(others.map((other) => reads(other.operation, other.counted))).toEqual(othersBefore);
  });

  test('goes back to the timer when the feed is lost', async () => {
    open('/runs', [taskFixture({ id: 'run-1', contextId: 'chat-1', status: 'completed' })]);
    await until(() => expect(count()).toBe(1));
    await feeds?.bureauGoesLive();
    feeds?.hub.end('bureau');
    await until(() => expect(feeds?.bureauEvents.status).toBe('reconnecting'));
    const before = count();

    await feeds?.passPolls(3, REVIEW_POLL_MILLISECONDS);

    expect(count()).toBeGreaterThan(before);
  });
});

describe('/runs, reading a queued workflow instance after a server filter changes', () => {
  test('keeps the fallback only after the queued instance is shown, then stops it once the instance starts', async () => {
    const queued = taskFixture({
      id: 'release-notes-queued',
      contextId: 'release-notes-queued',
      kind: 'catalog',
      agentName: null,
      status: 'submitted',
      workflow: {
        type: 'release-notes',
        scheduleId: null,
        scheduleName: null,
        tick: null,
        steps: null,
        awaitingSignal: null,
      },
    });
    const tasks = [
      taskFixture({
        id: 'charge-failed',
        status: 'failed',
        failure: {
          step: { index: 2, label: 'charge-card' },
          errorCode: null,
          errorKind: null,
          toolCall: null,
        },
      }),
      queued,
    ];
    const count = () =>
      reads(
        'bureau.tasks.list',
        (call) => hundredAtATime(call) && call.params['status'] === undefined,
      );

    open('/runs?failedStep=charge-card', tasks);
    await until(() => expect(count()).toBe(1));
    await feeds?.bureauGoesLive();
    const filtered = count();
    await feeds?.passPolls(2, REVIEW_POLL_MILLISECONDS);
    expect(count()).toBe(filtered);

    router.navigate('/runs', { replace: true, keep: true });
    await until(() => expect(count()).toBeGreaterThan(filtered));
    const shown = count();
    await feeds?.passPolls(1, REVIEW_POLL_MILLISECONDS);
    await until(() => expect(count()).toBeGreaterThan(shown));

    tasks[1] = { ...queued, status: 'working' };
    const queuedReads = count();
    await feeds?.passPolls(1, REVIEW_POLL_MILLISECONDS);
    await until(() => expect(count()).toBeGreaterThan(queuedReads));
    const started = count();
    await feeds?.passPolls(2, REVIEW_POLL_MILLISECONDS);
    expect(count()).toBe(started);
  });
});

describe('/runs/:run, reading the cleanup of a cancelled run', () => {
  const cancelling = () =>
    taskFixture({ id: 'run-1', status: 'working', cleanup: 'cancel-requested' });
  const gets = () => reads('bureau.tasks.get');

  test('asks on a timer while the Bureau’s feed is not live', async () => {
    open('/runs/run-1', [cancelling()]);
    await until(() => expect(gets()).toBe(1));

    await feeds?.passPolls(3, TASK_COPY.cleanupPollMilliseconds);

    expect(gets()).toBeGreaterThanOrEqual(4);
  });

  test('asks on no timer while it is live, and once when the cleanup is acknowledged', async () => {
    open('/runs/run-1', [cancelling()]);
    await until(() => expect(gets()).toBe(1));
    await feeds?.bureauGoesLive();
    const before = gets();

    await feeds?.passPolls(6, TASK_COPY.cleanupPollMilliseconds);
    expect(gets()).toBe(before);

    stub?.on('bureau.tasks.get', () =>
      taskFixture({ id: 'run-1', status: 'canceled', cleanup: null }),
    );
    await feeds?.bureauEvent('task.cleanup-acknowledged', {
      taskId: 'run-1',
      cleanup: 'cleanup-complete',
    });
    await until(() => expect(gets()).toBe(before + 1));
    await feeds?.passPolls(3, TASK_COPY.cleanupPollMilliseconds);
    expect(gets()).toBe(before + 1);
  });
});

describe('/runs/:run, reading what a run waits for its paired Worker for (COR-3671)', () => {
  const WAITING = 'Waiting for its Worker to start. Nothing has been sent.';
  const waits = (message = WAITING) =>
    taskFixture({
      id: 'run-1',
      agentName: 'hers',
      status: 'working',
      waiting: { reason: 'worker-offline', message },
    });
  const goesOn = () => taskFixture({ id: 'run-1', agentName: 'hers', status: 'working' });
  const gets = () => reads('bureau.tasks.get');
  const said = () => document.querySelector('[data-run-waiting]')?.textContent ?? '';

  /** Opens the run of an agent that is on a Worker, or not. */
  async function openRun(task: TaskView, worker: boolean): Promise<void> {
    open('/runs/run-1', [task]);
    stub?.on('bureau.agents.list', () => ({
      agents: [
        {
          name: 'hers',
          displayName: 'Hers',
          description: '',
          definitionRevision: 1,
          kind: 'file',
          a2a: false,
          media: null,
          ...(worker ? { worker: true } : {}),
        },
      ],
    }));
    await until(() => expect(gets()).toBeGreaterThanOrEqual(1));
    await feeds?.passPolls(1, 0);
  }

  test('asks on no timer while the Bureau’s feed is live, and once for each change it reports', async () => {
    await openRun(goesOn(), true);
    await feeds?.bureauGoesLive();
    const before = gets();
    await feeds?.passPolls(6, WORKER_WAIT_READ_MILLISECONDS);
    expect(gets()).toBe(before);
    expect(said()).toBe('');

    const changes = [waits(), waits('Waiting for its Worker to finish other work.'), goesOn()];
    for (const [index, task] of changes.entries()) {
      stub?.on('bureau.tasks.get', () => task);
      await feeds?.bureauEvent('run.wait-changed', { runId: 'run-1' });
      await until(() => expect(said()).toBe(task.waiting?.message ?? ''));
      await feeds?.passPolls(3, WORKER_WAIT_READ_MILLISECONDS);
      expect(gets()).toBe(before + index + 1);
    }
  });

  test('a page opened during the wait says it from its first read, and goes back to the timer when the feed is lost', async () => {
    await openRun(waits(), true);
    await until(() => expect(said()).toBe(WAITING));
    await feeds?.bureauGoesLive();
    const live = gets();
    await feeds?.passPolls(3, WORKER_WAIT_READ_MILLISECONDS);
    expect(gets()).toBe(live);

    feeds?.hub.end('bureau');
    await until(() => expect(feeds?.bureauEvents.status).toBe('reconnecting'));
    stub?.on('bureau.tasks.get', goesOn);
    await feeds?.passPolls(1, WORKER_WAIT_READ_MILLISECONDS);
    await until(() => expect(said()).toBe(''));
    const lost = gets();
    await feeds?.passPolls(3, WORKER_WAIT_READ_MILLISECONDS);
    expect(gets()).toBe(lost + 3);
  });

  test('a run that began no wait yet is asked on the timer too, without the feed, if its agent is on a Worker', async () => {
    await openRun(goesOn(), true);
    const before = gets();
    await feeds?.passPolls(3, WORKER_WAIT_READ_MILLISECONDS);
    expect(gets()).toBe(before + 3);
  });

  test('a run of any other agent is asked on no timer, without the feed either', async () => {
    await openRun(goesOn(), false);
    const before = gets();
    await feeds?.passPolls(6, WORKER_WAIT_READ_MILLISECONDS);
    expect(gets()).toBe(before);
  });
});

describe('/runs/:run, reading a run whose stream ended before it did', () => {
  const going = () => taskFixture({ id: 'run-1', status: 'working' });
  const gets = () => reads('bureau.tasks.get');

  /** The stream carries one snapshot and ends, as a catalog run’s does while it is going. */
  async function endTheStream(): Promise<void> {
    await until(() => expect(stub?.streams.length).toBeGreaterThan(0));
    stub?.streams[0]?.push(snapshotElement('run-1', 'working'));
    stub?.streams[0]?.end();
    await feeds?.passPolls(1, 0);
  }

  test('asks on a timer while the Bureau’s feed is not live', async () => {
    open('/runs/run-1', [going()]);
    await until(() => expect(gets()).toBeGreaterThanOrEqual(1));
    await endTheStream();
    const before = gets();

    await feeds?.passPolls(3, TASK_COPY.endedPollMilliseconds);

    expect(gets()).toBeGreaterThanOrEqual(before + 3);
  });

  test('asks on no timer while it is live, and once when the run is removed', async () => {
    open('/runs/run-1', [going()]);
    await until(() => expect(gets()).toBeGreaterThanOrEqual(1));
    await feeds?.bureauGoesLive();
    await endTheStream();
    await feeds?.passPolls(1, TASK_COPY.endedPollMilliseconds);
    const before = gets();

    await feeds?.passPolls(6, TASK_COPY.endedPollMilliseconds);
    expect(gets()).toBe(before);

    await feeds?.bureauEvent('run.removed', { runId: 'run-1' });
    await until(() => expect(gets()).toBe(before + 1));
    await feeds?.passPolls(3, TASK_COPY.endedPollMilliseconds);
    expect(gets()).toBe(before + 1);
  });
});
