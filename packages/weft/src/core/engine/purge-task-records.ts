import {
  storageKeys,
  type ConditionalBatchCondition,
  type Storage as WeftStorage,
} from '@lostgradient/storage';
import { asyncActivityTokenPrefix } from '../task-ledger/awaited-task.ts';
import { taskAttemptPrefix } from '../task-ledger/task-attempt-keys.ts';
import { taskLedgerKey } from '../task-ledger/task-ledger.ts';
import { taskResultDeliveryKey } from '../task-ledger/task-result-delivery.ts';
import { readStoredTask, reportUnreadableTask } from '../task-ledger/unreadable-task-record.ts';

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
    const stored = readStoredTask(value);
    if (!stored.readable) {
      const consequence =
        'A purge left it where it is, because nothing says which workflow it belongs to.';
      reportUnreadableTask(storage, key, consequence, stored.cause);
      continue;
    }
    const { record } = stored;
    if (record.workflowId !== workflowId) continue;
    deleteKeys.add(key);
    deleteKeys.add(taskResultDeliveryKey(record.operationId));
    for await (const attemptKey of storageKeys(storage, taskAttemptPrefix(record.operationId))) {
      deleteKeys.add(attemptKey);
    }
    if (record.state !== 'terminal') conditions.push({ key, expectedValue: value });
  }
  return conditions;
}
