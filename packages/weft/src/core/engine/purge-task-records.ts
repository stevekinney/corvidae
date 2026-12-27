import {
  storageKeys,
  type ConditionalBatchCondition,
  type Storage as WeftStorage,
} from '@lostgradient/storage';
import { asyncActivityTokenPrefix } from '../task-ledger/awaited-task.ts';
import { taskAttemptPrefix } from '../task-ledger/task-attempt-keys.ts';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../task-ledger/task-ledger.ts';
import { taskResultDeliveryKey } from '../task-ledger/task-result-delivery.ts';

/**
 * Every row a purge removes for the tasks `workflowId` enqueued (COR-3668), added to `deleteKeys`:
 * the task itself (`task-ledger:`, which holds the Activity's input), its attempts
 * (`task-attempt:`) and the log of the results it was sent (`task-result-delivery:`).
 *
 * A task's operation ID starts with its workflow's ID, and a workflow ID may hold a colon, so the
 * key only narrows the scan: `a:1` and `a:1:2` share a prefix. The workflow the record names
 * decides. A record that cannot be read names none, and is left where it is.
 *
 * Returns what the purge must still find true when it commits. A task that has not ended can be
 * claimed after the scan below listed its attempts, which writes an attempt the purge never saw;
 * every such change also rewrites the task's own record.
 */
export async function addTaskRecordDeleteKeys(
  storage: WeftStorage,
  deleteKeys: Set<string>,
  workflowId: string,
): Promise<ConditionalBatchCondition[]> {
  const conditions: ConditionalBatchCondition[] = [];
  const prefix = taskLedgerKey(asyncActivityTokenPrefix(workflowId));
  for await (const [key, value] of storage.scan(prefix)) {
    const record = readTaskRecord(storage, key, value);
    if (record === null || record.workflowId !== workflowId) continue;
    deleteKeys.add(key);
    deleteKeys.add(taskResultDeliveryKey(record.operationId));
    for await (const attemptKey of storageKeys(storage, taskAttemptPrefix(record.operationId))) {
      deleteKeys.add(attemptKey);
    }
    if (record.state !== 'terminal') conditions.push({ key, expectedValue: value });
  }
  return conditions;
}

/** The unreadable records already reported, by store: every purge that shares a prefix meets them. */
const reportedUnreadable = new WeakMap<WeftStorage, Set<string>>();

/** The task stored at `key`, or `null` for bytes that hold none, reported once. */
function readTaskRecord(
  storage: WeftStorage,
  key: string,
  value: Uint8Array,
): RemoteTaskRecord | null {
  let record: RemoteTaskRecord | null = null;
  let cause: unknown;
  try {
    record = decodeRemoteTaskRecord(value);
  } catch (error) {
    // Bytes that are not MessagePack at all, where a decoded value of the wrong shape gives `null`.
    cause = error;
  }
  if (record !== null) return record;
  const reported = reportedUnreadable.get(storage) ?? new Set<string>();
  reportedUnreadable.set(storage, reported);
  if (!reported.has(key)) {
    reported.add(key);
    console.error(
      `[weft] A purge left the task ledger record at "${key}": it cannot be read, so nothing says which workflow it belongs to.`,
      ...(cause === undefined ? [] : [cause]),
    );
  }
  return null;
}
