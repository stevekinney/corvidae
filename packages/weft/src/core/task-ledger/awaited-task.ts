/**
 * Whether anyone still waits for a task that is about to be created (COR-3668).
 *
 * A remote `ctx.run()` stores a pending token first and its task second, and the token goes when
 * the answer is taken, the run ends or the run is purged. Creating the task without the token
 * writes the Activity's input into a store that nothing will ever remove it from. Two writers can
 * get there after a purge: an enqueue that was already under way, and a server's delayed
 * redispatch, which holds the whole task in memory and creates a record it does not find.
 */

import type { ConditionalBatchCondition, Storage } from '@lostgradient/storage';
import { KEYS } from '../../storage/keys.ts';
import { bytesEqual } from '../application-primitive-commit.ts';
import { decode } from '../codec.ts';
import { decodeWorkflowState, isTerminalWorkflowStatus } from '../engine/validation.ts';
import type { RemoteTaskRecord } from './task-ledger.ts';

/**
 * The start of every operation ID the engine mints for one of `workflowId`'s Activities. A
 * workflow ID may hold a colon, so this is also the start of the IDs of `<workflowId>:<more>`.
 */
export function asyncActivityTokenPrefix(workflowId: string): string {
  return `async-act:v1:${workflowId}:`;
}

/**
 * What must still hold when `next` is created, or `undefined` when nothing waits for it. A task
 * the engine did not enqueue (one from `dispatchTask`, with an operation ID of its host's
 * choosing) waits for nobody, and a record that already exists is not being created: neither adds
 * a condition.
 */
export async function awaitedTaskConditions(
  storage: Pick<Storage, 'get'>,
  current: RemoteTaskRecord | null,
  next: RemoteTaskRecord,
): Promise<ConditionalBatchCondition[] | undefined> {
  const { workflowId, operationId } = next;
  if (current !== null || workflowId === undefined) return [];
  if (!operationId.startsWith(asyncActivityTokenPrefix(workflowId))) return [];
  const key = KEYS.asyncActivity(workflowId, operationId);
  const token = await storage.get(key);
  if (token === null || !belongsToRun(token, next.workflowExecutionToken)) return undefined;
  // The token outlives the run for a moment: a cancel stores the run's end first and removes the
  // token later. A purge in between has already looked for tasks, so an ended run gets no new one.
  const live = await liveRunCondition(storage, workflowId, next.workflowExecutionToken);
  return live === undefined ? undefined : [{ key, expectedValue: token }, live];
}

/**
 * The condition that `workflowId`'s run has not changed since it was read here, or `undefined`
 * when that run has ended, is gone, or is another run under the same ID. A purge only takes a run
 * that has ended, so a write that carries this commits before the run's end, where the purge's
 * scan finds it, or not at all.
 */
export async function liveRunCondition(
  storage: Pick<Storage, 'get'>,
  workflowId: string,
  workflowExecutionToken: string | undefined,
): Promise<{ key: string; expectedValue: Uint8Array } | undefined> {
  const key = KEYS.workflow(workflowId);
  const bytes = await storage.get(key);
  if (bytes === null) return undefined;
  if (isTerminalWorkflowStatus(decodeWorkflowState(bytes).status)) return undefined;
  return belongsToRun(bytes, workflowExecutionToken) ? { key, expectedValue: bytes } : undefined;
}

/** Whether any of `conditions` no longer holds. */
export async function conditionsMoved(
  storage: Pick<Storage, 'get'>,
  conditions: readonly ConditionalBatchCondition[],
): Promise<boolean> {
  for (const { key, expectedValue } of conditions) {
    const current = await storage.get(key);
    if (current === null || expectedValue === null) {
      if (current !== expectedValue) return true;
    } else if (!bytesEqual(current, expectedValue)) return true;
  }
  return false;
}

/** A run started again under the same ID mints the same tokens; the execution token tells them apart. */
function belongsToRun(record: Uint8Array, workflowExecutionToken: string | undefined): boolean {
  const stored = decode(record) as { workflowExecutionToken?: unknown } | null;
  return (
    stored?.workflowExecutionToken === undefined ||
    workflowExecutionToken === undefined ||
    stored.workflowExecutionToken === workflowExecutionToken
  );
}
