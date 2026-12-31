/**
 * A context id with two incarnations, for the tests that hold one incarnation's work apart from
 * another's. The record a delete writes keeps the id taken (COR-3729), so an id gets a second
 * incarnation only in a store whose deletion left no such record, which this makes.
 */
import type { Bureau } from '../bureau-types/facade.ts';
import { contextTombstoneKey } from '../context-tombstone.ts';

/** Drops the record of a deletion of `contextId` that has committed. */
export async function dropDeletionRecord(
  bureau: Pick<Bureau, 'internals'>,
  contextId: string,
): Promise<void> {
  await bureau.internals.kv!.delete(contextTombstoneKey(contextId));
}

/** Deletes `contextId` and drops the record of it, so a start may use the id again. */
export async function deleteUnrecorded(
  bureau: Pick<Bureau, 'internals' | 'contexts'>,
  contextId: string,
): Promise<void> {
  await bureau.contexts.delete(contextId);
  await dropDeletionRecord(bureau, contextId);
}
