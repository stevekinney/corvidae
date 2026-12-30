/**
 * Orders of events, on one server or on two that share a store, after which a server used to go on
 * tracking a task that was over (COR-3676): the new run's task, or the next attempt, then waited for
 * a slot nothing would free. The rules that hold for a single claim, hint or cancel are here too.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { waitUntil } from '@lostgradient/testing/wait-until';
import {
  RemoteActivityCancellationRequestedEvent,
  WorkflowCancelledEvent,
} from '../../core/events.ts';
import {
  nameEndedRun,
  tagWorkflowEventGeneration,
} from '../../core/events/workflow-event-generation.ts';
import { manifestForActivities } from '../../worker/registry-fixtures.test-support.ts';
import type { ServeOptions } from '../index.ts';
import { TaskQueue } from '../task-queue.ts';
import { installRemoteActivityEventBridges } from './remote-activity-event-bridges.ts';
import { minimalServerContext } from './server-context.test-support.ts';
import { taskDispatchFromLedgerRecord } from './task-dispatch-envelope.ts';
import { cancelTask, dispatchTaskImpl } from './task-dispatch.ts';
import { currentTaskHold, endTrackingOfDroppedHints, readTask, trackHint } from './task-holds.ts';
import { handleTaskHeartbeatRequest, markTaskClaimedByLongPollWorker } from './task-polling.ts';
import {
  reassignOrExpireTask,
  reconcileOrphanedRecords,
  scanExpiredTasks,
} from './task-reconciliation.ts';
import {
  cancelling,
  disposeServers,
  holdBack,
  leased,
  NEW_DEADLINE,
  newlyLeased,
  NOTHING_TRACKED,
  Pause,
  queued,
  Server,
  TASK,
  WORKER,
} from './task-tracking.test-support.ts';
import { handleWorkerWebSocketMessage } from './websocket-worker.ts';
import { handleWorkerSessionRequest } from './worker-sessions.ts';
import { cancelTasksOfCancelledRun } from './workflow-cancel-propagation.ts';

afterEach(disposeServers);

it('a read of the ledger ends what the stored task has replaced, claimed or waiting', async () => {
  const tracks = [
    (server: Server) => server.holdOldTask(),
    (server: Server) => server.queueHint('old'),
  ];
  for (const track of tracks) {
    const server = new Server('socket');
    await track(server);
    await server.store(queued('new'));

    const { hold } = await readTask(server.context, server.storage, TASK);

    expect(hold).toBeUndefined();
    expect(server.tracked()).toEqual(NOTHING_TRACKED);
  }
});

describe('a server whose Worker still holds a task that is over', () => {
  /** Two servers on one store. The first one's Worker has the old run's task, whose lease ran out. */
  async function holding() {
    const first = new Server('socket');
    const second = new Server('polling', first.storage);
    await first.holdOldTask();
    return { first, second };
  }

  const cases: Array<[string, (second: Server) => Promise<unknown>]> = [
    [
      'the task that another server gave back',
      ({ context, options }) => reassignOrExpireTask(context, options, TASK, leased),
    ],
    [
      'the task of a run that another server started again',
      async (second) => {
        await second.store(queued('middle'));
        await second.offer();
      },
    ],
  ];
  for (const [what, takeOver] of cases) {
    it(`lets go of all of it when it cancels ${what}, and offers the next run's task`, async () => {
      const { first, second } = await holding();
      await takeOver(second);

      expect(await cancelTask(first.context, first.options, TASK)).toBe(true);
      expect(first.tracked()).toEqual(NOTHING_TRACKED);

      await first.store(queued('new'));
      await first.offer();
      await first.expectNewTaskSentOnce();
    });
  }

  it('frees the slot at its sweep when another server gave the task back', async () => {
    const { first } = await holding();
    await first.store({ ...queued('old'), attempt: 2 });

    await reconcileOrphanedRecords(first.context, first.options, () => {});

    await waitUntil(() => first.sent.length > 0, { message: 'the next attempt to be sent' });
    expect(first.sent).toMatchObject([{ attempt: 2 }]);
  });
});

for (const [name, sweep] of [
  ['reconciliation sweep', reconcileOrphanedRecords],
  ['scan for expired tasks', scanExpiredTasks],
] as const) {
  it(`gives the next attempt to a free Worker when the ${name} meets a claim that still waits`, async () => {
    const server = new Server('socket');
    const { context, options } = server;
    server.connectWorker('another-worker');
    await server.store(queued('new'));
    const commit = server.holdNextCommit('after');
    const claimed = server.offer();
    await commit.reached;

    // The lease runs out before the claim hears that it was stored.
    const first = await server.stored();
    if (first?.state !== 'leased') throw new Error(`the task is ${first?.state}, not leased`);
    await server.store({ ...first, leaseDeadline: 2_000 });
    context.deadlineTracker.add({ operationId: TASK, deadline: 2_000 });
    await sweep(context, options, () => {});
    await waitUntil(() => server.sent.length > 0, { message: 'the next attempt to be sent' });
    commit.resume();
    await claimed;

    expect(server.sent).toMatchObject([{ operationId: TASK, attempt: 2 }]);
    const next = await server.stored();
    if (next?.state !== 'leased') throw new Error(`the task is ${next?.state}, not leased`);
    expect(server.tracked()).toMatchObject({
      attempt: next.attemptToken,
      deadline: next.leaseDeadline,
    });
    expect(context.registry.getAll().reduce((sum, worker) => sum + worker.inFlight, 0)).toBe(1);
  });
}

it('leaves a task waiting for a poll once the claim of its only Worker has failed', async () => {
  const server = new Server('socket');
  const { context, storage } = server;
  await server.store(queued('new'));
  const commit = storage.conditionalBatch.bind(storage);
  let refusals = 0;
  storage.conditionalBatch = (...batch) =>
    refusals++ === 0 ? Promise.resolve(false) : commit(...batch);

  await server.offer();

  expect(server.sent).toEqual([]);
  expect(context.taskQueue.pendingCount('default')).toBe(1);
});

it('gives a waiting task to an idle socket Worker at the next sweep', async () => {
  const server = new Server('socket');
  await server.store(queued('new'));
  // The Worker lost a race for this task to another server, which has given it back since.
  server.queueHint('new');

  await reconcileOrphanedRecords(server.context, server.options, () => {});

  await server.expectNewTaskSentOnce();
});

it('gives a task to the Worker that connected while the task was on its way to the queue', async () => {
  const server = new Server();
  await server.store(queued('new'));
  const task = taskDispatchFromLedgerRecord(queued('new'));
  const read = server.holdNextRead();
  const dispatched = dispatchTaskImpl(server.context, server.options, task, { redispatch: true });
  await read.reached;
  server.connectWorker();
  read.resume();

  expect(await dispatched).toBe(true);
  await server.expectNewTaskSentOnce();
});

it('offers the new task to an idle socket Worker wherever the old hint gets into the queue', async () => {
  for (let turns = -20; turns < 20; turns++) {
    const server = new Server();
    const { context, options } = server;
    await server.store(queued('old'));
    // The old task is on its way to the queue, because no Worker was there to take it.
    const read = server.holdNextRead();
    const old = dispatchTaskImpl(context, options, taskDispatchFromLedgerRecord(queued('old')), {
      redispatch: true,
    });
    await read.reached;
    await server.store(queued('new'));
    server.connectWorker();

    const offered = holdBack(turns).then(() => server.offer());
    await holdBack(-turns);
    read.resume();
    await Promise.all([old, offered]);

    await server.expectNewTaskSentOnce();
  }
});

describe('a long-poll session that ended while it had a task', () => {
  async function request(
    { context, options }: Server,
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: object,
  ): Promise<Response> {
    const url = new URL(`http://localhost/v1/worker-sessions${path}`);
    const sent = new Request(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const response = await handleWorkerSessionRequest(context, options, sent, url);
    if (response === null) throw new Error(`nothing handles ${method} ${path}`);
    return response;
  }

  /** A session claims the old task, and then the Worker ends it or lets it expire. */
  async function endedSession(how: 'ended' | 'expired') {
    const server = new Server();
    const { context } = server;
    await server.store(queued('old'));
    server.queueHint('old');
    const manifest = manifestForActivities(['test.echo']);
    const registered = await request(server, 'POST', '', {}, { manifest });
    const session = (await registered.json()) as { sessionId: string; sessionToken: string };
    const path = `/${encodeURIComponent(session.sessionId)}`;
    const headers = { 'Weft-Worker-Session-Token': session.sessionToken };
    const polled = await request(server, 'GET', `${path}/tasks?timeout=0`, headers);
    expect(polled.status).toBe(200);
    expect(server.tracked().attempt).toBeDefined();

    if (how === 'ended') {
      const ended = await request(server, 'DELETE', path, headers);
      expect(ended.status).toBe(200);
    } else {
      const current = context.longPollWorkerSessions.get(session.sessionId)!;
      context.longPollWorkerSessions.set(session.sessionId, { ...current, lastHeartbeatAt: 0 });
      const refused = await request(server, 'GET', `${path}/tasks?timeout=0`, headers);
      expect(refused.status).toBe(410);
    }
    expect(server.tracked().attempt).toBeUndefined();
    return server;
  }

  for (const how of ['ended', 'expired'] as const) {
    it(`does not keep the new run's task waiting, when it ${how}`, async () => {
      const server = await endedSession(how);
      server.connectWorker();
      await server.store(queued('new'));

      await server.offer();

      await server.expectNewTaskSentOnce();
    });

    it(`has its lease given back at the deadline, when it ${how}`, async () => {
      const server = await endedSession(how);
      const record = await server.stored();
      if (record?.state !== 'leased') throw new Error(`the task is ${record?.state}, not leased`);
      expect(server.tracked().deadline).toBe(record.leaseDeadline);
      await server.store({ ...record, leaseDeadline: 2_000 });

      await scanExpiredTasks(server.context, server.options, () => {}, record.leaseDeadline);

      expect(await server.stored()).toMatchObject({ state: 'queued', attempt: 2 });
      expect(server.tracked()).toEqual(NOTHING_TRACKED);
    });
  }
});

describe('a claim', () => {
  it('sends nothing to a socket Worker once its attempt is over, though its events waited', async () => {
    const server = new Server('socket');
    await server.store({ ...queued('old'), attempt: 2 });
    // The event of a later attempt's claim reads the earlier attempts first.
    const events = new Pause();
    const scan = server.storage.scan.bind(server.storage);
    server.storage.scan = async function* (prefix) {
      await events.wait();
      yield* scan(prefix);
    };
    const offered = server.offer();
    await events.reached;
    await server.restart();
    events.resume();
    await offered;

    expect(server.sent).toEqual([]);
    expect(server.tracked()).toMatchObject({ run: 'new', attempt: 'new-attempt' });
  });

  it('sends the input that the ledger has, whatever the dispatch brought', async () => {
    const server = new Server('socket');
    const { context, options } = server;
    await server.store(queued('new'));

    const dispatch = { ...taskDispatchFromLedgerRecord(queued('new')), input: 'outdated' };
    expect(await dispatchTaskImpl(context, options, dispatch, { redispatch: true })).toBe(true);

    await server.expectNewTaskSentOnce();
  });

  it('of a polled hint leaves alone a task that a Worker got meanwhile', async () => {
    const server = new Server('socket');
    await server.restart();
    const before = server.tracked();

    const { context, options } = server;
    expect(await markTaskClaimedByLongPollWorker(context, options, server.hint('old'))).toBeNull();

    expect(server.tracked()).toEqual(before);
    expect(await server.stored()).toEqual(newlyLeased);
  });

  it('of a polled hint gives the Worker nothing when an offer has met the new task meanwhile', async () => {
    const server = new Server();
    const { context, options } = server;
    await server.store(queued('old'));
    const hint = server.queueHint('old');
    await server.pollHint();
    const commit = server.holdNextCommit('after');
    const claimed = markTaskClaimedByLongPollWorker(context, options, hint);
    await commit.reached;
    await server.store(queued('new'));
    await server.offer();
    commit.resume();

    expect(await claimed).toBeNull();
    await waitUntil(() => context.taskQueue.pendingCount('default') === 1, {
      message: 'the new task to be offered',
    });
    expect(server.tracked()).toEqual({ ...NOTHING_TRACKED, run: 'new', queue: true });
  });

  it('of a polled hint is not ended by a sweep that sees the task still waiting', async () => {
    const server = new Server();
    const { context, options } = server;
    await server.store(queued('new'));
    const hint = server.queueHint('new');
    await server.pollHint();
    const commit = server.holdNextCommit('before');
    const claimed = markTaskClaimedByLongPollWorker(context, options, hint);
    await commit.reached;
    await reconcileOrphanedRecords(context, options, () => {});
    commit.resume();

    const claim = await claimed;
    if (claim === null || typeof claim === 'string') throw new Error('the claim was lost');
    expect(server.tracked()).toMatchObject({ run: 'new', attempt: claim.attemptToken });
  });

  it('of a polled hint that fails tracks nothing, and offers the task there is', async () => {
    const server = new Server();
    const { context, options } = server;
    const claim = async () => {
      server.queueHint('old');
      await server.pollHint();
      return markTaskClaimedByLongPollWorker(context, options, server.hint('old'));
    };
    expect(await claim()).toBeNull();
    expect(server.tracked()).toEqual(NOTHING_TRACKED);

    await server.store(queued('new'));
    expect(await claim()).toBeNull();
    await waitUntil(() => context.taskQueue.pendingCount('default') === 1, {
      message: 'the new task to be offered',
    });
    expect(context.taskQueue.peekPending('default')).toMatchObject([{ input: 'new' }]);
  });
});

it('a hint that its queue drops takes its hold with it', async () => {
  const context = {
    ...minimalServerContext(),
    taskQueue: new TaskQueue({ pendingTaskTimeToLive: 1 }),
  };
  endTrackingOfDroppedHints(context);
  const hint = { ...new Server().hint('old'), enqueuedAt: 1 };
  const queueIt = () =>
    trackHint(context, hint, () => context.taskQueue.enqueue('default', { ...hint }));

  expect(queueIt()).toBe(true);
  expect(context.taskQueue.removeStale(0)).toHaveLength(1);
  expect(currentTaskHold(context, TASK)).toBeUndefined();

  expect(queueIt()).toBe(true);
  await waitUntil(() => currentTaskHold(context, TASK) === undefined, {
    message: 'the hint to wait out its time limit',
  });
  expect(context.taskQueue.isTracked(TASK)).toBe(false);
});

describe('an attempt past its deadline', () => {
  for (const [state, record] of [
    ['lease', leased],
    ['cancellation', cancelling],
  ] as const) {
    it(`is tried again when the write that ends its ${state} fails`, async () => {
      const server = new Server('socket');
      const { context, options, storage } = server;
      await server.holdOldTask(record);
      const commit = storage.conditionalBatch.bind(storage);
      storage.conditionalBatch = async () => false;

      await scanExpiredTasks(context, options, () => {});
      expect(server.tracked()).toMatchObject({ attempt: 'old-attempt', deadline: 2_000 });

      storage.conditionalBatch = commit;
      await scanExpiredTasks(context, options, () => {});
      expect(server.tracked()).toEqual(NOTHING_TRACKED);
    });
  }

  it('is looked at again when the ledger cannot be read, or a sweep is at work on it', async () => {
    const server = new Server('socket');
    const { context, options, storage } = server;
    await server.holdOldTask();
    const read = storage.get.bind(storage);
    storage.get = () => Promise.reject(new Error('storage down'));
    await scanExpiredTasks(context, options, () => {});
    expect(server.tracked()).toMatchObject({ attempt: 'old-attempt', deadline: 2_000 });

    storage.get = read;
    context.processingOperations.add(TASK);
    await scanExpiredTasks(context, options, () => {});
    expect(server.tracked()).toMatchObject({ attempt: 'old-attempt', deadline: 2_000 });
  });

  it("does not take the place of the new task's deadline when its read fails", async () => {
    const server = new Server('socket');
    const { context, options, storage } = server;
    await server.holdOldTask();
    const read = storage.get.bind(storage);
    storage.get = async () => {
      storage.get = read;
      await server.restart();
      throw new Error('storage down');
    };

    await scanExpiredTasks(context, options, () => {});

    expect(server.tracked()).toMatchObject({ attempt: 'new-attempt', deadline: NEW_DEADLINE });
  });
});

it("an old lease that runs out leaves the new task's entry in the workflow index", async () => {
  for (const isRestarted of [false, true]) {
    const server = new Server('socket');
    await server.holdOldTask();
    if (isRestarted) server.restartAfterCommit('queued');
    const cleaned: string[] = [];

    await scanExpiredTasks(server.context, server.options, (id) => cleaned.push(id));

    expect(cleaned).toEqual(isRestarted ? [] : [TASK]);
  }
});

it('a cancel of the old run sends nothing to the Worker that has the new task by then', async () => {
  const server = new Server('socket');
  const { context, options } = server;
  await server.holdOldTask({ ...leased, leaseDeadline: NEW_DEADLINE });
  server.restartAfterCommit('cancelling');

  expect(await cancelTask(context, options, TASK)).toBe(true);

  expect(server.sent).toEqual([]);
});

it("a socket Worker's heartbeat moves its attempt's deadline", async () => {
  const server = new Server('socket');
  const { context, options } = server;
  await server.holdOldTask();
  const attempt = { operationId: TASK, attemptToken: leased.attemptToken };
  const message = JSON.stringify({ type: 'activityHeartbeat', workerId: WORKER, ...attempt });
  const data = { pathname: '/v1/tasks/default/stream', workerId: WORKER, workerRegistered: true };

  handleWorkerWebSocketMessage(context, options, { data, send() {} } as never, message, () => {});

  expect(server.tracked().deadline).toBeGreaterThan(leased.leaseDeadline);
});

describe('an offer', () => {
  it('gives out nothing from a server that stops', async () => {
    const server = new Server('socket');
    await server.store(queued('new'));
    server.context.stopping = true;

    await server.offer();

    expect(await server.stored()).toEqual(queued('new'));
  });

  it('leaves a retry that is still backing off to its timer', async () => {
    const server = new Server();
    await server.store({ ...queued('new'), availableAt: NEW_DEADLINE });

    await server.offer();

    expect(server.tracked()).toEqual(NOTHING_TRACKED);
  });

  it('puts the new hint in the queue, also when the old one got there first', async () => {
    for (let turns = -20; turns < 20; turns++) {
      const server = new Server();
      const { context, options } = server;
      await server.store(queued('old'));
      const read = server.holdNextRead();
      const old = dispatchTaskImpl(context, options, taskDispatchFromLedgerRecord(queued('old')), {
        redispatch: true,
      });
      await read.reached;
      await server.store(queued('new'));

      const offered = holdBack(turns).then(() => server.offer());
      await holdBack(-turns);
      read.resume();
      await Promise.all([old, offered]);

      await waitUntil(() => context.taskQueue.peekPending('default')[0]?.input === 'new', {
        message: 'the new hint to be in the queue',
      });
    }
  });
});

it('a heartbeat for an attempt that nothing tracks puts it under watch until its deadline', async () => {
  const server = new Server();
  const { context, options } = server;
  await server.store({ ...leased, leaseDeadline: NEW_DEADLINE });

  await handleTaskHeartbeatRequest(context, options, ...server.request('heartbeat', {}));

  const stored = await server.stored();
  if (stored?.state !== 'leased') throw new Error(`the task is ${stored?.state}, not leased`);
  expect(server.tracked()).toEqual({
    ...NOTHING_TRACKED,
    run: 'old',
    deadline: stored.leaseDeadline,
  });
});

describe('the end of a run', () => {
  const WORKFLOW = 'asked';

  function cancelledEvent(run: string) {
    const event = new WorkflowCancelledEvent(WORKFLOW);
    nameEndedRun(event, run);
    return event;
  }

  function index({ context }: Server) {
    context.workflowOperations.set(WORKFLOW, new Set([TASK]));
    context.operationToWorkflow.set(TASK, WORKFLOW);
  }

  it("cancels nothing of the run started since, whose index entry stays for that run's own end", async () => {
    const server = new Server('socket');
    const { context, options } = server;
    await server.restart();
    index(server);

    cancelTasksOfCancelledRun(context, options, cancelledEvent('old'));
    await holdBack(40);

    expect(await server.stored()).toEqual(newlyLeased);
    expect(context.operationToWorkflow.get(TASK)).toBe(WORKFLOW);
    cancelTasksOfCancelledRun(context, options, cancelledEvent('new'));
    await server.untilTaskIs('cancelling');
    expect(context.operationToWorkflow.has(TASK)).toBe(false);
  });

  it("cancels a task that a host dispatched for the workflow without the run's name", async () => {
    const server = new Server('socket');
    const { workflowExecutionToken: _run, ...record } = queued('old');
    await server.store(record);
    await server.offer();
    index(server);

    cancelTasksOfCancelledRun(server.context, server.options, cancelledEvent('old'));

    await server.untilTaskIs('cancelling');
  });

  describe('that asks for the cancellation of a pending Activity', () => {
    async function ask(server: Server, run: string | undefined) {
      const engine = Object.assign(new EventTarget(), { storage: server.storage });
      const options = { engine, port: 0 } as unknown as ServeOptions;
      const dispose = installRemoteActivityEventBridges(server.context, options);
      const event = new RemoteActivityCancellationRequestedEvent(TASK, WORKFLOW);
      engine.dispatchEvent(tagWorkflowEventGeneration(event, run));
      await holdBack(40);
      dispose();
    }

    it('cancels nothing of a run started since, when nothing is tracked for the old one', async () => {
      const server = new Server();
      await server.store(queued('new'));

      await ask(server, 'old');

      expect(await server.stored()).toEqual(queued('new'));
    });

    it('goes by what is tracked when the run has no name', async () => {
      const server = new Server();
      const { workflowExecutionToken: _run, ...hint } = server.hint('old');
      trackHint(server.context, hint, () => true);
      await server.store(queued('new'));

      await ask(server, undefined);

      expect(await server.stored()).toEqual(queued('new'));
    });
  });
});
