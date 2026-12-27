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
import { decode } from '../codec.ts';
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
  return [{ key, expectedValue: token }];
}

/** A run started again under the same ID mints the same tokens; the execution token tells them apart. */
function belongsToRun(token: Uint8Array, workflowExecutionToken: string | undefined): boolean {
  const stored = decode(token) as { workflowExecutionToken?: unknown } | null;
  return (
    stored?.workflowExecutionToken === undefined ||
    workflowExecutionToken === undefined ||
    stored.workflowExecutionToken === workflowExecutionToken
  );
}
