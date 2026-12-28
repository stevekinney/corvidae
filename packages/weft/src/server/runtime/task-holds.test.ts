/**
 * A run started again under the same ID while this server still works on its predecessor's task
 * (COR-3676). Each case puts the new run's task under the ID in one gap of that work, and looks at
 * what the server then tracks. `restarted-run-tasks.test.ts` covers the same on real servers.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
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
import { cancelTask, dispatchTaskImpl } from './task-dispatch.ts';
import { currentTaskHold, holdTask, releaseTaskOfAnotherRun } from './task-holds.ts';
import { handleTaskHeartbeatRequest, markTaskClaimedByLongPollWorker } from './task-polling.ts';
import {
  reassignOrExpireTask,
  reconcileOrphanedRecords,
  scanExpiredTasks,
} from './task-reconciliation.ts';
import { handleTaskResultRequest } from './task-result-submission.ts';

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

function queued(run: 'old' | 'new') {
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

const contexts: ServerContext[] = [];
afterEach(() => {
  for (const context of contexts.splice(0)) context.taskQueue[Symbol.dispose]();
});

class Server {
  readonly storage = new MemoryStorage();
  readonly context = minimalServerContext();
  readonly options: ServeOptions = minimalServeOptions(this.storage);
  readonly sent: Array<{ input: unknown }> = [];

  constructor(transport: 'socket' | 'polling' = 'polling') {
    contexts.push(this.context);
    if (transport === 'polling') return;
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
    releaseTaskOfAnotherRun(this.context, record);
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
  const cancelling = {
    ...leased,
    state: 'cancelling',
    cancellationReason: 'stop',
    cancellationToken: 'cancellation',
    cancellationRequestedAt: 1_000,
    cancellationDeadline: 2_000,
  } as RemoteTaskRecord;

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
