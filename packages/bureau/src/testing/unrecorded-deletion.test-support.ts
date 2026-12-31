/**
 * A context id with two incarnations, for the tests that hold one incarnation's work apart from
 * another's. The record a delete writes keeps the id taken (COR-3729), so this version creates a
 * second incarnation only once that record is gone, which this arranges. A host of an earlier
 * version writes the record too and holds only an AG-UI run to it, so another start there creates
 * the second incarnation beside it.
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
