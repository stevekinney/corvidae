/**
 * One server's side of a task that a restarted run's task may replace, for the suites that hold back
 * single storage calls (COR-3676). The runs are named `old`, `middle` and `new`, as are their inputs.
 */
import { expect } from 'bun:test';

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
import type { PendingTask } from '../task-queue-types.ts';
import type { ServerContext } from './context.ts';
import { minimalServeOptions, minimalServerContext } from './server-context.test-support.ts';
import { offerQueuedTask } from './task-dispatch.ts';
import { currentTaskHold, endTracking, trackAttempt, trackHint } from './task-holds.ts';

export const TASK = 'the-task';
export const WORKER = 'the-worker';
const ACTIVITY = 'test.echo';
export const NEW_DEADLINE = Date.now() + 3_600_000;

type Run = 'old' | 'middle' | 'new';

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

export function queued(run: Run) {
  return {
    ...base,
    input: run,
    workflowExecutionToken: run,
    generation: 0,
    state: 'queued',
    availableAt: 0,
  } satisfies RemoteTaskRecord;
}

export const leased = {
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

/** The new run's task once a Worker has it. */
export const newlyLeased = {
  ...leased,
  input: 'new',
  workflowExecutionToken: 'new',
  attemptToken: 'new-attempt',
  leaseDeadline: NEW_DEADLINE,
} satisfies RemoteTaskRecord;

const slot = { workerId: WORKER, visibilityTimeout: 30_000 };

export const cancelling = {
  ...leased,
  state: 'cancelling',
  cancellationReason: 'stop',
  cancellationToken: 'cancellation',
  cancellationRequestedAt: 1_000,
  cancellationDeadline: 2_000,
} as Extract<RemoteTaskRecord, { state: 'cancelling' }>;

/** What {@link Server.tracked} says of a server that tracks nothing. */
export const NOTHING_TRACKED = {
  run: undefined,
  queue: false,
  attempt: undefined,
  deadline: undefined,
};

const contexts: ServerContext[] = [];

/** Release every server's queue and timers, after each test. */
export function disposeServers(): void {
  for (const context of contexts.splice(0)) {
    context.taskQueue[Symbol.dispose]();
    for (const timer of context.pendingTimers) clearTimeout(timer);
  }
}

/** Give way for `count` microtasks. */
export async function holdBack(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn++) await Promise.resolve();
}

/** A point where one storage call stops until it is told to go on. */
export class Pause {
  readonly #reached = Promise.withResolvers<void>();
  readonly #resumed = Promise.withResolvers<void>();
  readonly reached = this.#reached.promise;
  readonly resume = this.#resumed.resolve;

  wait(): Promise<void> {
    this.#reached.resolve();
    return this.#resumed.promise;
  }
}

export class Server {
  readonly context = minimalServerContext();
  readonly options: ServeOptions;
  readonly sent: Array<{ input: unknown }> = [];

  constructor(
    transport: 'socket' | 'polling' = 'polling',
    readonly storage = new MemoryStorage(),
  ) {
    this.options = minimalServeOptions(storage);
    contexts.push(this.context);
    if (transport === 'socket') this.connectWorker();
  }

  connectWorker(id = WORKER): void {
    this.context.registry.register({
      manifest: manifestForActivities([ACTIVITY]),
      acceptedManifestDigest: TEST_ACCEPTED_MANIFEST_DIGEST,
      id,
      queue: 'default',
      activities: [ACTIVITY],
      concurrency: 1,
    });
    const send = (message: string) => this.sent.push(JSON.parse(message));
    this.context.workerSockets.set(id, { send } as never);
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
    trackAttempt(this.context, leased, { slot, deadline: leased.leaseDeadline });
  }

  /** Put a run's hint in the long-poll queue and track it. */
  queueHint(run: Run) {
    const hint = this.hint(run);
    trackHint(this.context, hint, () => this.context.taskQueue.enqueue('default', hint));
    return hint;
  }

  /** Let the new run's task take the ID, with its hint polled and its attempt claimed. */
  readonly restart = async (): Promise<void> => {
    await this.store(newlyLeased);
    endTracking(this.context, TASK, currentTaskHold(this.context, TASK));
    this.queueHint('new');
    await this.pollHint();
    trackAttempt(this.context, newlyLeased, { slot, deadline: NEW_DEADLINE });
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

  /** Take the waiting hint off the queue, as a long-poll Worker does. */
  pollHint(): Promise<PendingTask | null> {
    return this.context.taskQueue.poll('default', [ACTIVITY], 0);
  }

  async untilTaskIs(state: RemoteTaskRecord['state']): Promise<void> {
    const isInState = async () => {
      const record = await this.stored();
      return record?.state === state;
    };
    await waitUntil(isInState, { message: `the task to be ${state}` });
  }

  hint(run: Run): PendingTask {
    return {
      operationId: TASK,
      activityName: ACTIVITY,
      input: run,
      attempt: 1,
      workflowExecutionToken: run,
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

  /** The new run's task went to the Worker once, and the server still tracks all of it. */
  async expectNewTaskSentOnce(): Promise<void> {
    await waitUntil(() => this.sent.length > 0, { message: 'the new task to be sent' });
    expect(this.sent).toMatchObject([{ operationId: TASK, input: 'new' }]);
    const stored = await this.stored();
    if (stored?.state !== 'leased') throw new Error(`the new task is ${stored?.state}, not leased`);
    expect(this.tracked()).toEqual({
      run: 'new',
      queue: false,
      attempt: stored.attemptToken,
      deadline: stored.leaseDeadline,
    });
  }
}
