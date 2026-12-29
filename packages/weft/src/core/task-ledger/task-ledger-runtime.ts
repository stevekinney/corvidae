/**
 * Shared commit loop for the durable remote task ledger's live dispatch path
 * (WFT-22) — claim, heartbeat, completion, and requeue all attempt a single
 * pure transition against the current ledger record through
 * `storage.conditionalBatch`, retrying only when the compare-and-swap itself
 * is lost (a concurrent writer changed the record between read and write),
 * never when the transition's own precondition rejects the freshly re-read
 * record. A precondition rejection means the requested transition genuinely
 * does not apply — for example the task is already terminal — and retrying
 * the same rejected transition would just reject again.
 *
 * `commitTaskLedgerDelete` (WFT-24) is the delete counterpart, used by
 * terminal-task retention: a conditional delete gated on a precondition
 * function rather than a transition function, since deletion has no next
 * record to write.
 *
 * @module server/runtime/task-ledger-runtime
 */

import {
  storageConditionalBatch,
  type BatchOperation,
  type ConditionalBatchCondition,
  type Storage,
} from '@lostgradient/storage';
import {
  removedTombstoneKey,
  workerBuildBinding,
  type WorkerBuildIdentity,
} from '../../worker/deployment-records.ts';
import { bytesEqual } from '../application-primitive-commit.ts';
import { awaitedTaskConditions, conditionsMoved } from './awaited-task.ts';
import type {
  TaskLedgerPreconditionResult,
  TaskLedgerTransitionResult,
} from './task-ledger-transitions.ts';
import {
  decodeRemoteTaskRecord,
  encodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from './task-ledger.ts';
import { readStoredTask, reportUnreadableTask } from './unreadable-task-record.ts';

export type TaskLedgerCommitResult<T extends RemoteTaskRecord> =
  | Readonly<{ ok: true; record: T }>
  | Readonly<{
      ok: false;
      reason: string;
      /** Set when the create lost because the build its requirement names has been removed. */
      removedBuild?: WorkerBuildIdentity;
      /** Set when a create was refused because no workflow waits for the task any more. */
      unawaited?: true;
    }>;

export type TaskLedgerDeleteResult =
  Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>;

/**
 * What the create of an entry that requires a build adds to its batch: the build's tombstone must
 * be absent, and its stamp moves with the entry (`deployment-records.ts`). An update of an entry
 * that exists, or an entry that names no build or no deployment, binds nothing.
 */
function createdEntryBinding(
  current: RemoteTaskRecord | null,
  next: RemoteTaskRecord,
): {
  build: WorkerBuildIdentity | undefined;
  conditions: ConditionalBatchCondition[];
  operations: BatchOperation[];
} {
  const { deploymentName, buildId } = next.executionRequirement ?? {};
  if (current !== null || deploymentName === undefined || buildId === undefined) {
    return { build: undefined, conditions: [], operations: [] };
  }
  const build = { deploymentName, buildId };
  const { condition, operation } = workerBuildBinding(build, next.operationId);
  return { build, conditions: [condition], operations: [operation] };
}

/** The result for a create that lost to the removal of the build it requires, or `undefined` when it did not. */
async function removedBuildAfterLoss(
  storage: Pick<Storage, 'get'>,
  build: WorkerBuildIdentity | undefined,
): Promise<{ ok: false; reason: string; removedBuild: WorkerBuildIdentity } | undefined> {
  if (build === undefined) return undefined;
  const tombstone = await storage.get(removedTombstoneKey(build.deploymentName, build.buildId));
  return tombstone === null
    ? undefined
    : {
        ok: false,
        reason: `build ${build.deploymentName}/${build.buildId} has been removed`,
        removedBuild: build,
      };
}

function assertTaskLedgerStorageCapabilities(
  storage: unknown,
): asserts storage is Pick<Storage, 'capabilities'> {
  if (
    typeof storage !== 'object' ||
    storage === null ||
    typeof Reflect.get(storage, 'capabilities') !== 'function'
  ) {
    throw new TypeError('Task ledger deletion requires storage capabilities.');
  }
}

/**
 * Apply `transitionFn` to the stored `bytes`, and give back the record it was applied to. Bytes that
 * cannot be read are reported and refused, unless they are those of the `replaceable` task.
 */
function transitionStoredTask<T extends RemoteTaskRecord>(
  storage: object,
  key: string,
  bytes: Uint8Array | null,
  replaceable: ReplaceableTask | undefined,
  transitionFn: (current: RemoteTaskRecord | null) => TaskLedgerTransitionResult<T>,
): { current: RemoteTaskRecord | null; result: TaskLedgerTransitionResult<T> } {
  if (bytes === null) return { current: null, result: transitionFn(null) };
  const stored = readStoredTask(bytes);
  if (stored.readable) return { current: stored.record, result: transitionFn(stored.record) };
  if (replaceable !== undefined && bytesEqual(bytes, replaceable.bytes)) {
    return { current: null, result: transitionFn(null) };
  }
  reportUnreadableTask(storage, key, 'It was left as it is.', stored.cause);
  return { current: null, result: { ok: false, reason: `the record at "${key}" cannot be read` } };
}

/** A record that cannot be read and that a commit may replace as if it were absent. */
export type ReplaceableTask = Readonly<{
  /** Only these exact bytes are replaced. */
  bytes: Uint8Array;
  /** The rows that tell of the task that is gone, deleted by the commit that replaces it. */
  historyKeys: () => Promise<readonly string[]>;
}>;

/** What a commit deletes beside the record it writes: rows only when it replaces `replaceable`. */
async function replacedHistoryDeletes(
  rawExisting: Uint8Array | null,
  current: RemoteTaskRecord | null,
  replaceable: ReplaceableTask | undefined,
): Promise<BatchOperation[]> {
  // Only an accepted replacement has bytes and yet no record.
  if (rawExisting === null || current !== null || replaceable === undefined) return [];
  const keys = await replaceable.historyKeys();
  return keys.map((key) => ({ type: 'delete', key }));
}

/**
 * Read the current ledger record, apply `transitionFn`, and commit the
 * result with `expectedValue` set to the exact bytes just read — CAS by raw
 * byte equality, not `encode(decode(bytes))` re-serialization (see
 * `task-ledger-transitions.ts`'s module doc comment).
 *
 * Retries only a lost CAS (up to `maxAttempts`), re-reading and
 * re-evaluating `transitionFn` against the fresh record each time — a
 * concurrent heartbeat renewal, for instance, is a benign generation bump
 * worth retrying past. A `transitionFn` precondition rejection returns
 * immediately without consuming a retry, since the fresh record already
 * reflects reality and re-attempting the identical transition cannot change
 * the outcome.
 */
export async function commitTaskLedgerTransition<T extends RemoteTaskRecord>(
  storage: Pick<Storage, 'get' | 'capabilities'> & {
    conditionalBatch?: Storage['conditionalBatch'];
  },
  operationId: string,
  transitionFn: (current: RemoteTaskRecord | null, now: number) => TaskLedgerTransitionResult<T>,
  maxAttempts = 1,
  /**
   * Extra same-transaction preconditions to fence the commit on — for
   * example, "the target workflow's persisted state is still exactly the
   * bytes read at dispatch time" (WFT-20's revision-staleness gate). Checked
   * in the SAME `conditionalBatch` call as the ledger key's own CAS, so a
   * concurrent write to any of these keys between read and commit loses the
   * whole batch atomically, closing the gap a standalone pre-check
   * (read-then-later-write, with unrelated work in between) cannot close.
   * Re-supplied by the caller on each retry attempt since the caller, not
   * this loop, owns re-reading whatever these conditions guard.
   */
  additionalConditions: readonly ConditionalBatchCondition[] = [],
  /**
   * Extra same-transaction WRITES to commit alongside the ledger key's own
   * put — for example, the {@link TaskAttemptRecord} provenance write COR-205
   * ties to every claim, requeue, cancellation, completion, dead-letter, and
   * heartbeat transition (`server/runtime/task-attempt-runtime.ts`). Built
   * from the exact `current`/`nextRecord`/`now` this attempt's `transitionFn`
   * just used, so a caller never risks building it from stale state. Async
   * (unlike `transitionFn` itself, which stays pure and sync) because
   * provenance writes may need their own storage read — e.g. reading the
   * attempt record a disposition update merges into. Runs only after
   * `transitionFn` has already accepted the transition, so it never executes
   * for a rejected precondition (acceptance criterion 2: a failed or
   * conflicting claim produces no attempt record) and always lands in the
   * SAME `conditionalBatch` call as the owning state transition (criterion
   * 11: provenance moves atomically with it).
   */
  buildAdditionalWrites?: (
    current: RemoteTaskRecord | null,
    nextRecord: T,
    now: number,
  ) => Promise<readonly BatchOperation[]>,
  /**
   * The unreadable record that this commit may replace. Only a proven first
   * enqueue passes one (`first-enqueue.ts`): bytes that cannot be read may be a
   * task that already ran, so any other commit that meets some is refused.
   */
  replaceable?: ReplaceableTask,
): Promise<TaskLedgerCommitResult<T>> {
  // storageConditionalBatch re-checks the capability on every call; serve()
  // already fails fast at attachment when it is absent (see src/server/index.ts).
  const key = taskLedgerKey(operationId);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rawExisting = await storage.get(key);
    const now = Date.now();
    const { current, result } = transitionStoredTask(
      storage,
      key,
      rawExisting,
      replaceable,
      (record) => transitionFn(record, now),
    );
    if (!result.ok) return result;

    const awaited = await awaitedTaskConditions(storage, current, result.nextRecord);
    if (awaited === undefined) {
      return {
        ok: false,
        reason: `no workflow waits for operation "${operationId}" any more`,
        unawaited: true,
      };
    }

    const additionalWrites =
      buildAdditionalWrites === undefined
        ? []
        : await buildAdditionalWrites(current, result.nextRecord, now);

    const replacedHistory = await replacedHistoryDeletes(rawExisting, current, replaceable);
    const binding = createdEntryBinding(current, result.nextRecord);
    const committed = await storageConditionalBatch(
      storage,
      [
        { key, expectedValue: rawExisting },
        ...awaited,
        ...additionalConditions,
        ...binding.conditions,
      ],
      [
        { type: 'put', key, value: encodeRemoteTaskRecord(result.nextRecord) },
        ...replacedHistory,
        ...additionalWrites,
        ...binding.operations,
      ],
    );
    if (committed) return { ok: true, record: result.nextRecord };
    const removed = await removedBuildAfterLoss(storage, binding.build);
    if (removed !== undefined) return removed;
    // A running workflow's own record changes often. That is no contest for this task, so it
    // takes none of the caller's attempts.
    if (await conditionsMoved(storage, awaited)) attempt -= 1;
    // Lost the CAS — another writer changed the record (the ledger key
    // itself, or one of `additionalConditions`, such as the fenced workflow
    // revision moving). Retry against fresh state either way; a caller
    // fencing on a moved workflow revision is expected to reject on the next
    // attempt's own freshness check rather than loop forever.
  }

  return {
    ok: false,
    reason: `lost the compare-and-swap race on operation "${operationId}" after ${String(maxAttempts)} attempt(s)`,
  };
}

/**
 * Read the current ledger record, check a delete-only precondition (WFT-24
 * retention: {@link canDeleteRetainedTerminalTask}), and conditionally delete
 * with `expectedValue` set to the exact bytes just read — the delete
 * counterpart to {@link commitTaskLedgerTransition}, needed because
 * `canDeleteRetainedTerminalTask` has no next record to write, only a
 * precondition to satisfy before issuing a delete.
 *
 * Retries only a lost CAS, same as `commitTaskLedgerTransition` — a
 * concurrent writer that changed the record between read and delete (for
 * example a later adoption call bumping `retentionGeneration`) means the
 * fresh record deserves a fresh precondition check, not a delete of state
 * the caller never actually observed.
 */
export async function commitTaskLedgerDelete(
  storage: Pick<Storage, 'get'> & {
    capabilities?: Storage['capabilities'];
    conditionalBatch?: Storage['conditionalBatch'];
  },
  operationId: string,
  preconditionFn: (current: RemoteTaskRecord | null) => TaskLedgerPreconditionResult,
  maxAttempts = 1,
  /**
   * Extra keys to delete in the SAME `conditionalBatch` call as the ledger
   * key — COR-205's retention/purge callers pass every
   * `TaskAttemptRecord` key found under this operation's
   * `taskAttemptPrefix()` (a bounded scan; see that function's doc comment),
   * so a reaped or cleared terminal/dead-lettered task's attempt history is
   * removed atomically with it (acceptance criterion 12) rather than left as
   * an orphaned diagnostic entry.
   */
  additionalDeleteKeys: readonly string[] = [],
): Promise<TaskLedgerDeleteResult> {
  const key = taskLedgerKey(operationId);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rawExisting = await storage.get(key);
    const current = decodeRemoteTaskRecord(rawExisting);
    const result = preconditionFn(current);
    if (!result.ok) return result;

    assertTaskLedgerStorageCapabilities(storage);

    const committed = await storageConditionalBatch(
      storage,
      [{ key, expectedValue: rawExisting }],
      [
        { type: 'delete', key },
        ...additionalDeleteKeys.map((deleteKey): BatchOperation => ({
          type: 'delete',
          key: deleteKey,
        })),
      ],
    );
    if (committed) return { ok: true };
    // Lost the CAS — another writer changed the record. Retry against fresh state.
  }

  return {
    ok: false,
    reason: `lost the compare-and-swap race deleting operation "${operationId}" after ${String(maxAttempts)} attempt(s)`,
  };
}
