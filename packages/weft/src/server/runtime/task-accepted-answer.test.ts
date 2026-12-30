/**
 * COR-3669: an answer the ledger accepted, whose second write never landed. Its Worker may never
 * send it again, because it left or its access was removed, so the server ends the task from the
 * answer it stored. The task is never given out a second time.
 */
import {
  MemoryStorage,
  type BatchOperation,
  type ConditionalBatchCondition,
} from '@lostgradient/storage';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import {
  decodeRemoteTaskRecord,
  encodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskLeased,
  type RemoteTaskRecord,
} from '../../core/task-ledger/task-ledger.ts';
import { decode } from '../../index.ts';
import { minimalServeOptions, minimalServerContext } from './server-context.test-support.ts';
import { commitTaskLedgerCompletion } from './task-ledger-completion.ts';
import { runTaskLedgerRecovery } from './task-ledger-recovery.ts';
import { reconcileOrphanedRecords, scanExpiredTasks } from './task-reconciliation.ts';

const OPERATION = 'async-act:v1:the-workflow:0:1';
const TOKEN = 'the-attempt';
const ANSWER = { text: 'the paid answer' };
const NOOP_CLEANUP = (): void => {};

/** Storage that loses each write which would end a task, while a test says so. */
class LosesEndingsStorage extends MemoryStorage {
  losing = true;
  /** Runs once, just before a write that would end a task. */
  before: (() => Promise<void>) | undefined;

  override async conditionalBatch(
    conditions: ConditionalBatchCondition[],
    operations: BatchOperation[],
  ): Promise<boolean> {
    const ends = operations.some(
      (operation) =>
        operation.type === 'put' &&
        operation.key === taskLedgerKey(OPERATION) &&
        ['terminal', 'deadLettered'].includes(
          String(decodeRemoteTaskRecord(operation.value)?.state),
        ),
    );
    if (ends) {
      const { before } = this;
      this.before = undefined;
      await before?.();
      if (this.losing) return false;
    }
    return super.conditionalBatch(conditions, operations);
  }
}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** What is stored of the task. */
async function stored(storage: MemoryStorage): Promise<RemoteTaskRecord | null> {
  return decodeRemoteTaskRecord(await storage.get(taskLedgerKey(OPERATION)));
}

/** Every stored row that holds the words of the answer. */
async function holding(storage: MemoryStorage): Promise<string[]> {
  const keys: string[] = [];
  for await (const [key, value] of storage.scan(''))
    if (new TextDecoder().decode(value).includes(ANSWER.text)) keys.push(key);
  return keys;
}

const answer = { operationId: OPERATION, attemptToken: TOKEN } as const;
const completedWith = { ...answer, status: 'completed', value: ANSWER } as const;

/** A task whose lease ends `remaining` milliseconds from now, and the answer accepted for it. */
async function accepted(
  remaining: number,
  result: Parameters<typeof commitTaskLedgerCompletion>[1] = completedWith,
) {
  const storage = new LosesEndingsStorage();
  const now = Date.now();
  const leased: RemoteTaskLeased = {
    recordVersion: 1,
    operationId: OPERATION,
    workflowId: 'the-workflow',
    workflowType: 'test',
    activityName: 'test.charge',
    queue: 'default',
    input: null,
    headers: {},
    visibilityTimeoutMilliseconds: 30_000,
    createdAt: now,
    generation: 1,
    state: 'leased',
    attemptToken: TOKEN,
    workerSessionId: 'worker-1',
    attempt: 1,
    leaseDeadline: now + remaining,
    firstQueuedAt: now,
    lastQueuedAt: now,
    startedAt: now,
    lastHeartbeatAt: now,
    retryCount: 0,
    requeueCount: 0,
  };
  await storage.put(taskLedgerKey(OPERATION), encodeRemoteTaskRecord(leased));
  expect(await commitTaskLedgerCompletion(storage, result)).toMatchObject({ ok: false });
  expect(await stored(storage)).toMatchObject({ state: 'completing' });
  storage.losing = false;
  const options = minimalServeOptions(storage);
  return { storage, options, context: minimalServerContext() };
}

describe('an accepted answer nobody sends again', () => {
  it('ends the task at the sweep once its lease is over, and is what the workflow is told', async () => {
    const { storage, options, context } = await accepted(-1);
    await reconcileOrphanedRecords(context, options, NOOP_CLEANUP);
    const ended = await stored(storage);
    expect(ended).toMatchObject({ state: 'terminal', status: 'completed', attemptToken: TOKEN });
    // The answer is where a workflow reads it, and the record keeps only its digest, as ever.
    const keys = await holding(storage);
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toBe(taskLedgerKey(OPERATION));
    const resolution = decode((await storage.get(keys[0]!))!);
    expect(JSON.stringify(resolution)).toContain(JSON.stringify(ANSWER));
  });

  it('is left to its Worker while the lease lasts, and is looked at when it ends', async () => {
    const { storage, options, context } = await accepted(30_000);
    await reconcileOrphanedRecords(context, options, NOOP_CLEANUP);
    expect(await stored(storage)).toMatchObject({ state: 'completing' });
    await scanExpiredTasks(context, options, NOOP_CLEANUP, Date.now() + 31_000);
    expect(await stored(storage)).toMatchObject({ state: 'terminal', status: 'completed' });
  });

  it('ends the task when a server starts after its lease', async () => {
    const { storage, options, context } = await accepted(-1);
    await runTaskLedgerRecovery(context, options);
    expect(await stored(storage)).toMatchObject({ state: 'terminal', status: 'completed' });
  });

  it('is watched by a server that starts before its lease is over', async () => {
    const { storage, options, context } = await accepted(30_000);
    await runTaskLedgerRecovery(context, options);
    expect(await stored(storage)).toMatchObject({ state: 'completing' });
    await scanExpiredTasks(context, options, NOOP_CLEANUP, Date.now() + 31_000);
    expect(await stored(storage)).toMatchObject({ state: 'terminal', status: 'completed' });
  });

  it('may be a failure, whose words the workflow is told', async () => {
    const { storage, options, context } = await accepted(-1, {
      ...answer,
      status: 'failed',
      error: 'It went wrong.',
    });
    await reconcileOrphanedRecords(context, options, NOOP_CLEANUP);
    expect(await stored(storage)).toMatchObject({
      state: 'terminal',
      status: 'failed',
      error: 'It went wrong.',
    });
  });

  it('is a duplicate when its Worker sends it after all, and other content is refused', async () => {
    const { storage, options, context } = await accepted(-1);
    await reconcileOrphanedRecords(context, options, NOOP_CLEANUP);
    expect(await commitTaskLedgerCompletion(storage, completedWith)).toMatchObject({
      ok: true,
      disposition: 'duplicate',
    });
    expect(
      await commitTaskLedgerCompletion(storage, { ...completedWith, value: 'something else' }),
    ).toMatchObject({ ok: false, reasonCode: 'conflicting-content' });
  });

  it('is a duplicate, and no dead letter, for a write the sweep overtook', async () => {
    const { storage, options, context } = await accepted(-1);
    storage.before = async () => reconcileOrphanedRecords(context, options, NOOP_CLEANUP);
    expect(await commitTaskLedgerCompletion(storage, completedWith)).toMatchObject({
      ok: true,
      disposition: 'duplicate',
    });
    expect(await stored(storage)).toMatchObject({ state: 'terminal', status: 'completed' });
  });

  it('that an older server accepted without storing it still waits for its Worker', async () => {
    const { storage, options, context } = await accepted(-1);
    const { pendingAnswer: _answer, ...older } = (await stored(storage)) as RemoteTaskRecord & {
      pendingAnswer?: unknown;
    };
    await storage.put(taskLedgerKey(OPERATION), encodeRemoteTaskRecord(older));
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    spies.push(failed);
    await reconcileOrphanedRecords(context, options, NOOP_CLEANUP);
    await runTaskLedgerRecovery(minimalServerContext(), options);
    expect(await stored(storage)).toMatchObject({ state: 'completing' });
    expect(await commitTaskLedgerCompletion(storage, completedWith)).toMatchObject({
      ok: true,
      disposition: 'applied',
    });
    expect(failed).not.toHaveBeenCalled();
  });
});
