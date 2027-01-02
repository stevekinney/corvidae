/**
 * `cancelQueuedTask` ends a task only while no worker has it, decided in the write that ends it.
 * Every case runs on each store that Weft's shared storage suites cover. The barriers stand at the
 * store's own conditional write, so a case says which write came first and waits for nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import type { BatchOperation, Storage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { bunServerHost } from '../../bun-host.ts';
import { commitTaskLedgerTransition } from '../../core/task-ledger/task-ledger-runtime.ts';
import { retryDeadLetteredTask } from '../../core/task-ledger/task-ledger-transitions-retry.ts';
import {
  beginCompletion,
  claimQueued,
  commitCancellation,
  commitDeadLetter,
  commitTerminalResult,
  createQueued,
  recordCancellationIntent,
  requeueExpiredAttempt,
  type TaskLedgerTransitionResult,
} from '../../core/task-ledger/task-ledger-transitions.ts';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../../core/task-ledger/task-ledger.ts';
import { activity, Engine, workflow } from '../../index.ts';
import { storageBackends } from '../../testing/storage-backends.test-support.ts';
import { serve } from '../index.ts';
import { minimalServeOptions, minimalServerContext } from './server-context.test-support.ts';
import {
  cancelQueuedTask,
  type CancelQueuedTaskAnswer,
  type CancelQueuedTaskOptions,
} from './task-dispatch-conditional-cancel.ts';

const TASK = 'task-1';
const REASON = 'nobody-came';
const TOKEN = 'attempt-token';
const DIGEST = 'digest';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function record(storage: Storage): Promise<RemoteTaskRecord | null> {
  return decodeRemoteTaskRecord(await storage.get(taskLedgerKey(TASK)));
}

/** Put the task through one change, as a worker, a sweep or an operator would. */
async function change(
  storage: Storage,
  transition: (
    current: RemoteTaskRecord | null,
    now: number,
  ) => TaskLedgerTransitionResult<RemoteTaskRecord>,
) {
  const result = await commitTaskLedgerTransition(storage, TASK, transition);
  if (!result.ok) throw new Error(result.reason);
}

const queue = (storage: Storage, run = 'run-1') =>
  change(storage, (current, now) =>
    createQueued(
      current,
      {
        recordVersion: 1,
        operationId: TASK,
        workflowType: 'flow',
        workflowExecutionToken: run,
        activityName: 'work',
        queue: 'default',
        input: null,
        headers: {},
        visibilityTimeoutMilliseconds: 30_000,
        createdAt: now,
      },
      now,
    ),
  );
const claim = (storage: Storage) =>
  change(storage, (current, now) =>
    claimQueued(
      current,
      {
        expectedGeneration: current!.generation,
        attemptToken: TOKEN,
        workerSessionId: 'worker',
        leaseDurationMilliseconds: 30_000,
      },
      now,
    ),
  );
const giveBack = (storage: Storage) =>
  change(storage, (current, now) =>
    requeueExpiredAttempt(
      current,
      { attemptToken: TOKEN, requeueReason: 'worker-disconnect', skipDeadlineCheck: true },
      now,
    ),
  );
const answer = (storage: Storage) =>
  change(storage, (current) =>
    beginCompletion(current, {
      attemptToken: TOKEN,
      pendingStatus: 'completed',
      pendingResultDigest: DIGEST,
    }),
  );
const resolve = (storage: Storage) =>
  change(storage, (current, now) =>
    commitTerminalResult(current, { attemptToken: TOKEN, resultDigest: DIGEST }, now),
  );
const loseAnswer = (storage: Storage) =>
  change(storage, (current, now) =>
    commitDeadLetter(
      current,
      { attemptToken: TOKEN, resultDigest: DIGEST, persistenceFailureReason: 'full' },
      now,
    ),
  );
const retryLostAnswer = (storage: Storage) =>
  change(storage, (current, now) => retryDeadLetteredTask(current, {}, now));
const askToStop = (storage: Storage) =>
  change(storage, (current, now) =>
    recordCancellationIntent(
      current,
      {
        expectedGeneration: current!.generation,
        expectedAttempt: 1,
        cancellationReason: 'somebody else',
        cancellationToken: 'other',
        cancellationGracePeriodMilliseconds: 30_000,
      },
      now,
    ),
  );

const stop = (storage: Storage) =>
  change(storage, (current, now) => commitCancellation(current, { attemptToken: TOKEN }, now));

const isLedgerWrite = (operation: BatchOperation) =>
  operation.type === 'put' && operation.key === taskLedgerKey(TASK);

/** The store's own conditional write, which every store here has. */
const commitOf = (storage: Storage) => storage.conditionalBatch!.bind(storage);

/** Run `first` once, just before the store takes the next write of the task's record. */
function beforeNextWrite(storage: Storage, first: () => Promise<unknown>) {
  const commit = commitOf(storage);
  storage.conditionalBatch = async (conditions, operations) => {
    if (operations.some(isLedgerWrite)) {
      storage.conditionalBatch = commit;
      await first();
    }
    return commit(conditions, operations);
  };
}

type Step = (storage: Storage) => Promise<void>;
type OnlyIf = CancelQueuedTaskOptions['onlyIf'];

/** What the task went through, and what each `onlyIf` answers. */
const ANSWERS: Array<{
  task: string;
  steps: Step[];
  answers: Record<OnlyIf, CancelQueuedTaskAnswer>;
}> = [
  {
    task: 'queued and never taken',
    steps: [queue],
    answers: { 'never-taken': 'cancelled', 'not-held': 'cancelled' },
  },
  {
    task: 'queued again after a worker had it',
    steps: [queue, claim, giveBack],
    answers: { 'never-taken': 'taken-before', 'not-held': 'cancelled' },
  },
  {
    task: 'queued again by an operator after its answer was lost',
    steps: [queue, claim, answer, loseAnswer, retryLostAnswer],
    answers: { 'never-taken': 'taken-before', 'not-held': 'cancelled' },
  },
  {
    task: 'leased',
    steps: [queue, claim],
    answers: { 'never-taken': 'held', 'not-held': 'held' },
  },
  {
    task: 'completing',
    steps: [queue, claim, answer],
    answers: { 'never-taken': 'held', 'not-held': 'held' },
  },
  {
    task: 'cancelling',
    steps: [queue, claim, askToStop],
    answers: { 'never-taken': 'held', 'not-held': 'held' },
  },
  {
    task: 'canceled already',
    steps: [queue, askToStop],
    answers: { 'never-taken': 'cancelled', 'not-held': 'cancelled' },
  },
  {
    task: 'canceled already, out of a worker’s hands',
    steps: [queue, claim, askToStop, stop],
    answers: { 'never-taken': 'cancelled', 'not-held': 'cancelled' },
  },
  {
    task: 'answered',
    steps: [queue, claim, answer, resolve],
    answers: { 'never-taken': 'ended', 'not-held': 'ended' },
  },
  {
    task: 'a dead letter',
    steps: [queue, claim, answer, loseAnswer],
    answers: { 'never-taken': 'ended', 'not-held': 'ended' },
  },
  {
    task: 'not there',
    steps: [],
    answers: { 'never-taken': 'not-found', 'not-held': 'not-found' },
  },
];

for (const backend of storageBackends) {
  describe(`cancelQueuedTask [${backend.name}]`, () => {
    function open() {
      const { storage, cleanup } = backend.factory();
      cleanups.push(cleanup);
      const context = minimalServerContext();
      cleanups.push(() => context.taskQueue[Symbol.dispose]());
      const options = minimalServeOptions(storage);
      return {
        storage,
        cancel: (onlyIf: OnlyIf) =>
          cancelQueuedTask(context, options, TASK, { onlyIf, reason: REASON }),
      };
    }

    for (const { task, steps, answers } of ANSWERS) {
      for (const onlyIf of ['never-taken', 'not-held'] as const) {
        it(`answers ${answers[onlyIf]} for a task that is ${task}, asked for ${onlyIf}`, async () => {
          const { storage, cancel } = open();
          for (const step of steps) await step(storage);
          const before = await record(storage);

          expect(await cancel(onlyIf)).toBe(answers[onlyIf]);

          const after = await record(storage);
          if (answers[onlyIf] === 'cancelled' && before?.state === 'queued') {
            expect(after).toMatchObject({
              state: 'terminal',
              disposition: 'cancelled',
              cancellationReason: REASON,
            });
          } else {
            expect(after).toEqual(before);
          }
        });
      }
    }

    it('leaves a task alone that a worker takes just before the write', async () => {
      const { storage, cancel } = open();
      await queue(storage);
      beforeNextWrite(storage, () => claim(storage));

      expect(await cancel('never-taken')).toBe('held');
      expect(await record(storage)).toMatchObject({ state: 'leased', attemptToken: TOKEN });
    });

    it('gives the task to no worker that asks just after the write', async () => {
      const { storage, cancel } = open();
      await queue(storage);
      // The worker has read the queued task, and its claim is on the way to the store.
      let answered: CancelQueuedTaskAnswer | undefined;
      beforeNextWrite(storage, async () => {
        answered = await cancel('never-taken');
      });

      expect(await rejectionOf(claim(storage))).toBeInstanceOf(Error);
      expect(answered).toBe('cancelled');
      expect(await record(storage)).toMatchObject({ state: 'terminal', disposition: 'cancelled' });
    });

    for (const [onlyIf, expected] of [
      ['never-taken', 'taken-before'],
      ['not-held', 'cancelled'],
    ] as const) {
      it(`answers ${expected} when a worker takes the task and gives it back before the write, asked for ${onlyIf}`, async () => {
        const { storage, cancel } = open();
        await queue(storage);
        beforeNextWrite(storage, async () => {
          await claim(storage);
          await giveBack(storage);
        });

        expect(await cancel(onlyIf)).toBe(expected);
      });
    }

    it("leaves the task of a later run alone that took the asked one's place", async () => {
      const { storage, cancel } = open();
      await queue(storage);
      beforeNextWrite(storage, async () => {
        await storage.delete(taskLedgerKey(TASK));
        await queue(storage, 'run-2');
      });

      expect(await cancel('not-held')).toBe('not-found');
      expect(await record(storage)).toMatchObject({
        state: 'queued',
        workflowExecutionToken: 'run-2',
      });
    });

    it('rejects and decides nothing while the store refuses every write', async () => {
      const { storage, cancel } = open();
      await queue(storage);
      storage.conditionalBatch = async () => false;

      expect(await rejectionOf(cancel('never-taken'))).toBeInstanceOf(Error);
      expect(await record(storage)).toMatchObject({ state: 'queued' });
    });

    it("ends the workflow's wait with the reason and never tries the task again", async () => {
      const { storage, cleanup } = backend.factory();
      cleanups.push(cleanup);
      const { engine, server } = await openServer(storage);
      const handle = await engine.start('flow', null, { id: 'run' });
      const { operationId } = await onlyTask(storage);

      expect(
        await server.cancelQueuedTask(operationId, { onlyIf: 'never-taken', reason: REASON }),
      ).toBe('cancelled');

      expect(await handle.result()).toBe(REASON);
      expect(await tasks(storage)).toMatchObject([{ state: 'terminal', disposition: 'cancelled' }]);
    });

    it('tells the workflow on the next call when the answer to the write was lost', async () => {
      const { storage, cleanup } = backend.factory();
      cleanups.push(cleanup);
      const { engine, server } = await openServer(storage);
      const handle = await engine.start('flow', null, { id: 'run' });
      const { operationId } = await onlyTask(storage);
      const ask = () =>
        server.cancelQueuedTask(operationId, { onlyIf: 'never-taken', reason: REASON });
      const commit = commitOf(storage);
      storage.conditionalBatch = async (conditions, operations) => {
        const ends = operations.some(
          (operation) => operation.type === 'put' && operation.key === taskLedgerKey(operationId),
        );
        const landed = await commit(conditions, operations);
        if (!ends) return landed;
        storage.conditionalBatch = commit;
        throw new Error('The connection was lost.');
      };

      expect(await rejectionOf(ask())).toMatchObject({ message: 'The connection was lost.' });
      expect(await ask()).toBe('cancelled');
      expect(await handle.result()).toBe(REASON);
    });
  });
}

/** Every task in the store. */
async function tasks(storage: Storage): Promise<RemoteTaskRecord[]> {
  const found: RemoteTaskRecord[] = [];
  for await (const [, value] of storage.scan(taskLedgerKey(''))) {
    const task = decodeRemoteTaskRecord(value);
    if (task !== null) found.push(task);
  }
  return found;
}

/** The store's one task, once it is there. */
async function onlyTask(storage: Storage): Promise<RemoteTaskRecord> {
  let found: RemoteTaskRecord | undefined;
  await waitUntil(
    async () => {
      [found] = await tasks(storage);
      return found !== undefined;
    },
    { message: 'the task' },
  );
  return found!;
}

/** A server whose one workflow runs a remote activity with retries, and completes with its failure. */
async function openServer(storage: Storage) {
  const engine = new Engine({
    storage,
    activityExecution: {
      mode: 'remote',
      retryPolicy: { maxAttempts: 3, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
    },
  });
  const work = activity({ name: 'work', execute: async () => 'done' });
  engine.register(
    workflow({ name: 'flow' })
      .activities({ work })
      .execute(async function* (context) {
        try {
          return yield* context.run(work, undefined);
        } catch (error) {
          return error instanceof Error ? error.message : 'unknown';
        }
      }),
  );
  const server = serve({ host: bunServerHost, engine, port: 0, unauthenticatedAccess: 'allow' });
  cleanups.push(async () => {
    await server.stop();
    engine[Symbol.dispose]();
  });
  await server.ready;
  return { engine, server };
}
