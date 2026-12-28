/**
 * A run started again under the same ID while this server still works on its predecessor's task
 * (COR-3676). Each case puts the new run's task under the ID in one gap of that work, and looks at
 * what the server then tracks. `restarted-run-tasks.test.ts` covers the same on real servers.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { RemoteTaskRecord } from '../../core/task-ledger/task-ledger-types.ts';
import {
  decodeRemoteTaskRecord,
  encodeRemoteTaskRecord,
  taskLedgerKey,
} from '../../core/task-ledger/task-ledger.ts';
import {
  manifestForActivities,
  TEST_ACCEPTED_MANIFEST_DIGEST,
} from '../../worker/registry-fixtures.test-support.ts';
import type { ServeOptions } from '../index.ts';
import type { ServerContext } from './context.ts';
import { drainLongPollQueue } from './long-poll-drain.ts';
import { minimalServeOptions, minimalServerContext } from './server-context.test-support.ts';
import { taskDispatchFromLedgerRecord } from './task-dispatch-envelope.ts';
import { cancelTask, dispatchTaskImpl, offerQueuedTask } from './task-dispatch.ts';
import { currentTaskHold, holdTask } from './task-holds.ts';
import { runTaskLedgerRecovery } from './task-ledger-recovery.ts';
import { handleTaskHeartbeatRequest, markTaskClaimedByLongPollWorker } from './task-polling.ts';
import {
  reassignOrExpireTask,
  reconcileOrphanedRecords,
  scanExpiredTasks,
} from './task-reconciliation.ts';
import { handleTaskResultRequest } from './task-result-submission.ts';
import { runWorkerDisconnectRequeue } from './worker-disconnect-requeue.ts';

const TASK = 'the-task';
const ACTIVITY = 'test.echo';
const WORKER = 'the-worker';
const NEW_DEADLINE = Date.now() + 3_600_000;

const base = {
  recordVersion: 1,
  operationId: TASK,
  workflowType: 'test',
  activityName: ACTIVITY,
  queue: 'default',
  headers: {},
  visibilityTimeoutMilliseconds: 30_000,
  createdAt: 1_000,
  attempt: 1,
  retryCount: 0,
  requeueCount: 0,
  firstQueuedAt: 1_000,
  lastQueuedAt: 1_000,
} as const;

function queued(run: 'old' | 'middle' | 'new') {
  return {
    ...base,
    input: run,
    workflowExecutionToken: run,
    generation: 0,
    state: 'queued',
    availableAt: 0,
  } satisfies RemoteTaskRecord;
}

const leased = {
  ...base,
  input: 'old',
  workflowExecutionToken: 'old',
  generation: 1,
  state: 'leased',
  attemptToken: 'old-attempt',
  workerSessionId: WORKER,
  leaseDeadline: 2_000,
  startedAt: 1_000,
  lastHeartbeatAt: 1_000,
} satisfies RemoteTaskRecord;

const cancelling = {
  ...leased,
  state: 'cancelling',
  cancellationReason: 'stop',
  cancellationToken: 'cancellation',
  cancellationRequestedAt: 1_000,
  cancellationDeadline: 2_000,
} as Extract<RemoteTaskRecord, { state: 'cancelling' }>;

const contexts: ServerContext[] = [];
afterEach(() => {
  for (const context of contexts.splice(0)) context.taskQueue[Symbol.dispose]();
});

/** A point where one storage call stops until it is told to go on. */
class Pause {
  readonly #reached = Promise.withResolvers<void>();
  readonly #resumed = Promise.withResolvers<void>();
  readonly reached = this.#reached.promise;
  readonly resume = this.#resumed.resolve;

  wait(): Promise<void> {
    this.#reached.resolve();
    return this.#resumed.promise;
  }
}

class Server {
  readonly storage = new MemoryStorage();
  readonly context = minimalServerContext();
  readonly options: ServeOptions = minimalServeOptions(this.storage);
  readonly sent: Array<{ input: unknown }> = [];

  constructor(transport: 'socket' | 'polling' = 'polling') {
    contexts.push(this.context);
    if (transport === 'socket') this.connectWorker();
  }

  connectWorker(): void {
    this.context.registry.register({
      manifest: manifestForActivities([ACTIVITY]),
      acceptedManifestDigest: TEST_ACCEPTED_MANIFEST_DIGEST,
      id: WORKER,
      queue: 'default',
      activities: [ACTIVITY],
      concurrency: 1,
    });
    const send = (message: string) => this.sent.push(JSON.parse(message));
    this.context.workerSockets.set(WORKER, { send } as never);
  }

  store(record: RemoteTaskRecord): Promise<void> {
    return this.storage.put(taskLedgerKey(TASK), encodeRemoteTaskRecord(record));
  }

  async stored(): Promise<RemoteTaskRecord | null> {
    return decodeRemoteTaskRecord(await this.storage.get(taskLedgerKey(TASK)));
  }

  /** Track the old run's task as claimed. */
  async holdOldTask(record: RemoteTaskRecord = leased): Promise<void> {
    await this.store(record);
    this.context.taskQueue.enqueue('default', this.hint('old'));
    this.context.taskQueue.withdrawPending('default', () => true);
    this.context.registry.assignTask(WORKER, TASK, 30_000, undefined, 'old-attempt');
    this.context.deadlineTracker.add({ operationId: TASK, deadline: 2_000 });
    holdTask(this.context, TASK, 'old');
  }

  hint(run: 'old' | 'new') {
    return {
      operationId: TASK,
      activityName: ACTIVITY,
      input: run,
      attempt: 1,
      workflowExecutionToken: run,
    };
  }

  /** Put the new run's task under the ID and track it, as its enqueue does. */
  readonly restart = async (): Promise<void> => {
    const record = queued('new');
    await this.store(record);
    this.context.taskQueue.release(TASK);
    this.context.registry.completeTask(TASK);
    this.context.deadlineTracker.remove(TASK);
    this.context.taskQueue.enqueue('default', this.hint('new'));
    this.context.registry.assignTask(WORKER, TASK, 30_000, undefined, 'new-attempt');
    this.context.deadlineTracker.add({ operationId: TASK, deadline: NEW_DEADLINE });
    holdTask(this.context, TASK, 'new');
  };

  /** Restart right after the next commit that leaves the task in `state`. */
  restartAfterCommit(state: RemoteTaskRecord['state']): void {
    const commit = this.storage.conditionalBatch.bind(this.storage);
    let restarted = false;
    this.storage.conditionalBatch = async (conditions, operations) => {
      const committed = await commit(conditions, operations);
      const stored = await this.stored();
      if (!restarted && committed && stored?.state === state) {
        restarted = true;
        await this.restart();
      }
      return committed;
    };
  }

  /** Hold back the next read of the task: the bytes it returns are the ones stored when it began. */
  holdNextRead(): Pause {
    const pause = new Pause();
    const read = this.storage.get.bind(this.storage);
    let held = false;
    this.storage.get = async (key) => {
      if (held || key !== taskLedgerKey(TASK)) return read(key);
      held = true;
      const value = await read(key);
      await pause.wait();
      return value;
    };
    return pause;
  }

  /** Hold back the next commit, before it is applied or once it was, with its caller still waiting. */
  holdNextCommit(when: 'before' | 'after'): Pause {
    const pause = new Pause();
    const commit = this.storage.conditionalBatch.bind(this.storage);
    let held = false;
    this.storage.conditionalBatch = async (conditions, operations) => {
      if (held) return commit(conditions, operations);
      held = true;
      if (when === 'before') await pause.wait();
      const committed = await commit(conditions, operations);
      if (when === 'after') await pause.wait();
      return committed;
    };
    return pause;
  }

  offer(): Promise<void> {
    return offerQueuedTask(this.context, this.options, TASK);
  }

  tracked() {
    return {
      run: currentTaskHold(this.context, TASK)?.workflowExecutionToken,
      queue: this.context.taskQueue.isTracked(TASK),
      attempt: this.context.registry.getTask(TASK)?.attemptToken,
      deadline: this.context.deadlineTracker.peekDeadline(),
    };
  }

  request(path: 'heartbeat' | 'result', body: object): [Request, URL] {
    const url = new URL(`http://localhost/v1/tasks/default/${path}`);
    const headers = { 'content-type': 'application/json' };
    const attempt = { operationId: TASK, workerId: WORKER, attemptToken: 'old-attempt', ...body };
    return [new Request(url, { method: 'POST', headers, body: JSON.stringify(attempt) }), url];
  }
}

describe("a new run's task keeps its tracking", () => {
  const cases: Array<{
    name: string;
    from?: RemoteTaskRecord;
    after: RemoteTaskRecord['state'];
    work: (server: Server) => Promise<unknown>;
  }> = [
    {
      name: 'a heartbeat of the old attempt',
      after: 'leased',
      work: ({ context, options, request }) =>
        handleTaskHeartbeatRequest(context, options, ...request('heartbeat', {})),
    },
    {
      name: 'an answer to the old task',
      after: 'terminal',
      work: ({ context, options, request }) =>
        handleTaskResultRequest(
          context,
          options,
          ...request('result', { status: 'completed', value: 1 }),
        ),
    },
    {
      name: 'the expiry of the old lease',
      after: 'queued',
      work: ({ context, options }) => reassignOrExpireTask(context, options, TASK, leased),
    },
    {
      name: 'a cancel of the claimed old task',
      after: 'cancelling',
      work: ({ context, options }) => cancelTask(context, options, TASK),
    },
    {
      name: 'a cancel of the waiting old task',
      from: queued('old'),
      after: 'terminal',
      work: ({ context, options }) => cancelTask(context, options, TASK),
    },
    {
      name: 'the old cancellation deadline',
      from: cancelling,
      after: 'terminal',
      work: ({ context, options }) => scanExpiredTasks(context, options, () => {}),
    },
    {
      name: 'the old cancellation deadline, met by the reconciliation sweep',
      from: cancelling,
      after: 'terminal',
      work: ({ context, options }) => reconcileOrphanedRecords(context, options, () => {}),
    },
  ];
  for (const { name, from, after, work } of cases) {
    it(`when it arrives during the write for ${name}`, async () => {
      const server = new Server();
      await server.holdOldTask(from);
      server.restartAfterCommit(after);

      await work(server);

      expect(await server.stored()).toEqual(queued('new'));
      expect(server.tracked()).toEqual({
        run: 'new',
        queue: true,
        attempt: 'new-attempt',
        deadline: NEW_DEADLINE,
      });
    });
  }
});

describe("the old run's task is not given out", () => {
  it('to a socket Worker when the new run starts right after the claim', async () => {
    const server = new Server('socket');
    await server.store(queued('old'));
    server.restartAfterCommit('leased');

    const dispatch = taskDispatchFromLedgerRecord(queued('old'));
    expect(
      await dispatchTaskImpl(server.context, server.options, dispatch, { redispatch: true }),
    ).toBe(false);

    expect(server.sent).toEqual([]);
    expect(server.tracked()).toMatchObject({ run: 'new', attempt: 'new-attempt' });
  });

  it('to a polling Worker when the new run starts right after the claim', async () => {
    const server = new Server();
    await server.store(queued('old'));
    holdTask(server.context, TASK, 'old');
    server.restartAfterCommit('leased');

    const { context, options } = server;
    expect(await markTaskClaimedByLongPollWorker(context, options, server.hint('old'))).toBeNull();
    expect(server.tracked()).toMatchObject({ run: 'new', attempt: 'new-attempt' });
  });

  for (const transport of ['polling', 'socket'] as const) {
    it(`by a delayed redispatch, which offers the new one to a ${transport} Worker`, async () => {
      const server = new Server(transport);
      await server.store(queued('new'));

      const dispatch = taskDispatchFromLedgerRecord(queued('old'));
      expect(
        await dispatchTaskImpl(server.context, server.options, dispatch, { redispatch: true }),
      ).toBe(false);

      const offered = () =>
        transport === 'socket' ? server.sent : server.context.taskQueue.peekPending('default');
      await waitUntil(() => offered().length > 0, { message: 'the new task to be offered' });
      expect(offered()).toMatchObject([{ operationId: TASK, input: 'new' }]);
    });
  }

  it('by a drain, which sends the new one and does not put the old hint back', async () => {
    const server = new Server('socket');
    await server.store(queued('new'));
    server.context.taskQueue.enqueue('default', server.hint('old'));
    holdTask(server.context, TASK, 'old');

    await drainLongPollQueue(server.context, server.options, 'default');

    expect(server.sent).toMatchObject([{ operationId: TASK, input: 'new' }]);
    expect(server.context.taskQueue.isTracked(TASK)).toBe(false);
  });

  it('by a drain whose claim loses to the restart', async () => {
    const server = new Server('socket');
    await server.store(queued('old'));
    server.context.taskQueue.enqueue('default', server.hint('old'));
    holdTask(server.context, TASK, 'old');
    const commit = server.storage.conditionalBatch.bind(server.storage);
    let restarted = false;
    server.storage.conditionalBatch = async (conditions, operations) => {
      if (!restarted) {
        restarted = true;
        await server.restart();
      }
      return commit(conditions, operations);
    };

    await drainLongPollQueue(server.context, server.options, 'default');

    expect(server.sent).toEqual([]);
    expect(server.tracked()).toMatchObject({ run: 'new', attempt: 'new-attempt' });
    expect(server.context.taskQueue.peekPending('default')).toMatchObject([{ input: 'new' }]);
  });
});

/** Everything that reads the task to see whether another run has it, as each caller does. */
const readers: Array<{ name: string; look: (server: Server) => Promise<unknown> }> = [
  { name: 'an offer', look: (server) => server.offer() },
  {
    name: 'the scan for expired tasks',
    look: ({ context, options }) => scanExpiredTasks(context, options, () => {}),
  },
  {
    name: 'the reconciliation sweep',
    look: ({ context, options }) => reconcileOrphanedRecords(context, options, () => {}),
  },
];

/** The new run's task went to the Worker once, and the server still tracks all of it. */
async function expectNewTaskSentOnce(server: Server): Promise<void> {
  await waitUntil(() => server.sent.length > 0, { message: 'the new task to be sent' });
  expect(server.sent).toMatchObject([{ operationId: TASK, input: 'new' }]);
  const stored = await server.stored();
  if (stored?.state !== 'leased') throw new Error(`the new task is ${stored?.state}, not leased`);
  expect(server.tracked()).toEqual({
    run: 'new',
    queue: false,
    attempt: stored.attemptToken,
    deadline: stored.leaseDeadline,
  });
}

describe('a read that returns an older task than the one this server tracks by then', () => {
  for (const { name, look } of readers) {
    it(`leaves the new task to its Worker, when ${name} began before its claim`, async () => {
      const server = new Server('socket');
      await server.holdOldTask();
      await server.store(queued('middle'));
      const read = server.holdNextRead();
      const looked = look(server);
      await read.reached;

      await server.store(queued('new'));
      const commit = server.holdNextCommit('after');
      const offered = server.offer();
      await commit.reached;
      read.resume();
      // Only the claim can tell which task is stored, so the reader has nothing left to wait for.
      await looked;
      commit.resume();
      await offered;

      await expectNewTaskSentOnce(server);
    });

    it(`leaves the new task in the long-poll queue, when ${name} began before it got there`, async () => {
      const server = new Server();
      await server.holdOldTask();
      await server.store(queued('middle'));
      const read = server.holdNextRead();
      const looked = look(server);
      await read.reached;

      await server.store(queued('new'));
      await server.offer();
      expect(server.context.taskQueue.isTracked(TASK)).toBe(true);
      read.resume();
      await looked;

      expect(server.context.taskQueue.peekPending('default')).toMatchObject([{ input: 'new' }]);
      const { context, options } = server;
      const claim = await markTaskClaimedByLongPollWorker(context, options, server.hint('new'));
      expect(claim).not.toBeNull();
      const stored = await server.stored();
      if (stored?.state !== 'leased') throw new Error(`the new task is ${stored?.state}`);
      expect(server.tracked()).toEqual({
        run: 'new',
        queue: true,
        attempt: claim!.attemptToken,
        deadline: stored.leaseDeadline,
      });
    });

    for (const when of ['before', 'after'] as const) {
      it(`leaves the new task to its Worker, when ${name} began after its reservation and ends ${when} its claim commits`, async () => {
        const server = new Server('socket');
        const { context, options } = server;
        await server.store(queued('old'));
        // A host dispatches the new run's task. Its reservation comes first, then the claim's read.
        const read = server.storage.get.bind(server.storage);
        const claimRead = new Pause();
        let first = true;
        server.storage.get = async (key) => {
          if (first && key === taskLedgerKey(TASK)) {
            first = false;
            await claimRead.wait();
          }
          return read(key);
        };
        const dispatch = taskDispatchFromLedgerRecord(queued('new'));
        const dispatched = dispatchTaskImpl(context, options, dispatch);
        await claimRead.reached;
        expect(server.tracked().run).toBe('new');

        context.deadlineTracker.add({ operationId: TASK, deadline: 2_000 });
        const oldRead = server.holdNextRead();
        const looked = look(server);
        await oldRead.reached;
        await server.storage.delete(taskLedgerKey(TASK));
        const commit = server.holdNextCommit(when);
        claimRead.resume();
        await commit.reached;
        oldRead.resume();
        await looked;
        commit.resume();

        expect(await dispatched).toBe(true);
        await expectNewTaskSentOnce(server);
      });
    }
  }
});

/** The old run's record in every state a scan acts on, as it was before the restart. */
const outdated: Record<string, RemoteTaskRecord> = {
  'an expired lease': leased,
  'a lease that still runs': { ...leased, leaseDeadline: NEW_DEADLINE },
  'a cancellation past its deadline': cancelling,
  'a cancellation still under way': { ...cancelling, cancellationDeadline: NEW_DEADLINE },
  'a waiting task': queued('old'),
};

/** Give way for `count` microtasks. */
async function holdBack(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn++) await Promise.resolve();
}

describe('a scan that got its bytes before the restart', () => {
  for (const [state, record] of Object.entries(outdated)) {
    for (const scan of ['the reconciliation sweep', 'the scan for expired tasks'] as const) {
      it(`leaves the new task alone wherever its claim falls, when ${scan} got ${state}`, async () => {
        // Either the claim or the scan is held back by a number of microtasks, so that the claim
        // takes its hold in every gap of the scan. The scan alone is too short for a claim to reach
        // its reservation within it.
        for (let turns = -40; turns < 40; turns++) {
          const server = new Server('socket');
          const { context, options, storage } = server;
          await server.holdOldTask(record);
          const bytes = encodeRemoteTaskRecord(record);
          let offered: Promise<void> | undefined;
          const restart = async () => {
            await server.store(queued('new'));
            offered = (async () => {
              await holdBack(turns);
              await server.offer();
            })();
            await holdBack(-turns);
          };

          if (scan === 'the reconciliation sweep') {
            storage.scan = async function* () {
              await restart();
              yield [taskLedgerKey(TASK), bytes];
            };
            await reconcileOrphanedRecords(context, options, () => {});
          } else {
            const read = storage.get.bind(storage);
            let first = true;
            storage.get = async (key) => {
              if (!first || key !== taskLedgerKey(TASK)) return read(key);
              first = false;
              await restart();
              return bytes;
            };
            await scanExpiredTasks(context, options, () => {});
          }
          await offered;
          await waitUntil(() => context.pendingTimers.size === 0, { message: 'every timer' });

          await expectNewTaskSentOnce(server);
          const { attempt } = server.tracked();
          const answer = { attemptToken: attempt, status: 'completed', value: 'done' };
          const response = await handleTaskResultRequest(
            context,
            options,
            ...server.request('result', answer),
          );
          expect(response?.status).toBe(200);
        }
      });
    }
  }
});

it('a new task offered while startup recovery still reads the old one is sent once it ends', async () => {
  const server = new Server('socket');
  const { context, options, storage } = server;
  const bytes = encodeRemoteTaskRecord({ ...leased, leaseDeadline: NEW_DEADLINE });
  const scan = new Pause();
  storage.scan = async function* () {
    await scan.wait();
    yield [taskLedgerKey(TASK), bytes];
  };
  const ready = runTaskLedgerRecovery(context, options);
  Object.assign(context, { taskLedgerRecovery: { ready } });
  await scan.reached;
  await server.store(queued('new'));
  const offered = server.offer();
  // The offer has done all it can before recovery ends.
  await holdBack(40);
  scan.resume();
  await offered;

  await expectNewTaskSentOnce(server);
});

it('a cancel that wins over a claim leaves the claim to free its slot', async () => {
  const server = new Server('socket');
  const { context, options } = server;
  await server.store(queued('new'));
  const commit = server.holdNextCommit('before');
  const offered = server.offer();
  await commit.reached;
  expect(await cancelTask(context, options, TASK)).toBe(true);
  commit.resume();
  await offered;

  expect(server.sent).toEqual([]);
  expect(server.tracked()).toEqual({
    run: undefined,
    queue: false,
    attempt: undefined,
    deadline: undefined,
  });
});

it('a lease whose Worker left during the claim is still given back at its deadline', async () => {
  const server = new Server('socket');
  const { context, options } = server;
  await server.store(queued('new'));
  const commit = server.holdNextCommit('before');
  const offered = server.offer();
  await commit.reached;
  await runWorkerDisconnectRequeue(context, options, WORKER, () => {});
  commit.resume();
  await offered;

  const stored = await server.stored();
  if (stored?.state !== 'leased') throw new Error(`the task is ${stored?.state}, not leased`);
  expect(server.sent).toEqual([]);
  expect(server.tracked()).toEqual({
    run: undefined,
    queue: false,
    attempt: undefined,
    deadline: stored.leaseDeadline,
  });
});

it('a drain leaves a task to the dispatch that claims it meanwhile', async () => {
  const server = new Server('socket');
  const { context, options } = server;
  await server.store(queued('new'));
  context.taskQueue.enqueue('default', server.hint('new'));
  holdTask(context, TASK, 'new');
  const read = server.holdNextRead();
  const drained = drainLongPollQueue(context, options, 'default');
  await read.reached;

  // The drain took the hint off the queue, so nothing keeps a sweep from dispatching the task.
  const commit = server.holdNextCommit('after');
  const dispatched = dispatchTaskImpl(
    context,
    options,
    taskDispatchFromLedgerRecord(queued('new')),
    { redispatch: true },
  );
  await commit.reached;
  read.resume();
  await drained;
  commit.resume();

  expect(await dispatched).toBe(true);
  await expectNewTaskSentOnce(server);
});

describe("the new run's task, met while this server still claims the old one", () => {
  for (const when of ['before', 'after'] as const) {
    for (const route of ['a dispatch', 'a drain'] as const) {
      it(`is sent alone, when it comes ${when} the claim of ${route} commits`, async () => {
        const server = new Server('socket');
        const { context, options } = server;
        await server.store(queued('old'));
        const commit = server.holdNextCommit(when);
        if (route === 'a drain') {
          context.taskQueue.enqueue('default', server.hint('old'));
          holdTask(context, TASK, 'old');
        }
        const claimed =
          route === 'a drain'
            ? drainLongPollQueue(context, options, 'default')
            : dispatchTaskImpl(context, options, taskDispatchFromLedgerRecord(queued('old')), {
                redispatch: true,
              });
        await commit.reached;

        // The offer cannot tell the claim's own task from one that replaced it, and leaves both.
        await server.store(queued('new'));
        await server.offer();
        commit.resume();
        await claimed;

        await expectNewTaskSentOnce(server);
      });
    }
  }

  it('keeps its Worker when the old one was on its way to the long-poll queue', async () => {
    const server = new Server();
    const { context, options } = server;
    await server.store(queued('old'));
    const read = server.holdNextRead();
    const dispatch = taskDispatchFromLedgerRecord(queued('old'));
    const queuedOld = dispatchTaskImpl(context, options, dispatch, { redispatch: true });
    await read.reached;

    await server.store(queued('new'));
    server.connectWorker();
    const commit = server.holdNextCommit('after');
    const offered = server.offer();
    await commit.reached;
    read.resume();
    expect(await queuedOld).toBe(false);
    commit.resume();
    await offered;

    await expectNewTaskSentOnce(server);
  });

  it('is sent when the claim of the old one fails', async () => {
    const server = new Server('socket');
    const { context, options, storage } = server;
    await server.store(queued('old'));
    const commit = storage.conditionalBatch.bind(storage);
    let failed = false;
    storage.conditionalBatch = async (conditions, operations) => {
      if (failed) return commit(conditions, operations);
      failed = true;
      await server.store(queued('new'));
      await server.offer();
      throw new Error('the store is away');
    };

    const dispatch = taskDispatchFromLedgerRecord(queued('old'));
    const claimed = dispatchTaskImpl(context, options, dispatch, { redispatch: true });
    expect(await rejectionOf(claimed)).toMatchObject({ message: 'the store is away' });

    await expectNewTaskSentOnce(server);
  });

  it('is sent at once when nothing is under way for the old one', async () => {
    const server = new Server('socket');
    await server.holdOldTask();
    await server.store(queued('new'));

    await server.offer();

    await expectNewTaskSentOnce(server);
  });
});

describe('a server that still tracks the old task of a run started again on another server', () => {
  it('offers the new task at its reconciliation sweep, and frees the old slot', async () => {
    const server = new Server();
    await server.holdOldTask();
    await server.store(queued('new'));

    await reconcileOrphanedRecords(server.context, server.options, () => {});
    await waitUntil(() => server.context.taskQueue.isTracked(TASK), {
      message: 'the new task to be offered',
    });

    expect(server.context.taskQueue.peekPending('default')).toMatchObject([{ input: 'new' }]);
    expect(server.tracked()).toMatchObject({ run: 'new', attempt: undefined });
  });

  it('frees the old slot at the old deadline', async () => {
    const server = new Server();
    await server.holdOldTask();
    await server.store(queued('new'));

    await scanExpiredTasks(server.context, server.options, () => {});

    expect(server.tracked()).toEqual({
      run: undefined,
      queue: false,
      attempt: undefined,
      deadline: undefined,
    });
  });
});
