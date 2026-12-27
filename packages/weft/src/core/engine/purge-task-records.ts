import {
  storageKeys,
  type ConditionalBatchCondition,
  type Storage as WeftStorage,
} from '@lostgradient/storage';
import { KEYS } from '../../storage/keys.ts';
import { asyncActivityTokenPrefix } from '../task-ledger/awaited-task.ts';
import { taskAttemptPrefix } from '../task-ledger/task-attempt-keys.ts';
import { decodeRemoteTaskRecord, taskLedgerKey } from '../task-ledger/task-ledger.ts';
import { taskResultDeliveryKey } from '../task-ledger/task-result-delivery.ts';
import type { WorkflowState } from '../types.ts';
import { commitFencedEngineWriteAllowingPreconditionFailure } from './fenced-write.ts';
import type { EngineInternals } from './internals.ts';
import { isScannedRun } from './purge-supersession.ts';
import { trackPurgeWrite } from './purge-write-tracking.ts';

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
    const record = decodeRemoteTaskRecord(value);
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

/**
 * Remove the task rows of a finished run on their own, before the run itself is replaced
 * (COR-3668). A start that replaces a finished run commits once and does not collect again when a
 * task moves, so its tasks go first: with no task left, no Worker can claim one or store its
 * answer while the rest is collected. Does nothing once `state` is no longer the stored run.
 */
export async function removeTaskRecords(
  internals: EngineInternals,
  state: WorkflowState,
): Promise<void> {
  const workflowKey = KEYS.workflow(state.id);
  for (;;) {
    const taskKeys = new Set<string>();
    const conditions = await addTaskRecordDeleteKeys(internals.storage, taskKeys, state.id);
    if (taskKeys.size === 0) return;
    const workflowBytes = await internals.storage.get(workflowKey);
    if (!isScannedRun(workflowBytes, state)) return;
    const removed = await commitFencedEngineWriteAllowingPreconditionFailure(
      internals,
      null,
      [...taskKeys].map((key) => ({ type: 'delete', key })),
      [...conditions, { key: workflowKey, expectedValue: workflowBytes }],
      (write) => trackPurgeWrite(internals, write),
    );
    // A loss means a task or the run moved on. A finished run gets no new task, so this ends.
    if (removed) return;
  }
}
