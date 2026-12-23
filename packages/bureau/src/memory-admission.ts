/**
 * COR-3235 — which recalled memories a run of a shared workspace may be shown. A memory carries the
 * words of whoever shaped the run that stored it, so it is left out unless each of them is already
 * on the recalling run's record. A memory no run stored is used only when a person wrote it
 * through the operator surface, into their own memory.
 */

import type { RecallForModelOptions } from '@lostgradient/memory';

import type { RunContributors } from './run-contributors';

/** What a recall asks of each memory. */
export type MemoryAdmission = NonNullable<RecallForModelOptions['admit']>;

/**
 * The extension metadata key a conversation memory keeps the people of its run under, so that it
 * is still judged on them once the run's own record has gone with its task. Only Bureau's own write
 * gives it: neither the operator surface nor a model's memory tool takes metadata from its caller.
 */
export const SHAPED_BY_METADATA_KEY = 'shapedBy';

/** The people a memory's writer kept with it, or `undefined` when it kept no list of them. */
function keptPeople(
  metadata: Readonly<Record<string, unknown>> | undefined,
): readonly unknown[] | undefined {
  const kept = metadata?.[SHAPED_BY_METADATA_KEY];
  return Array.isArray(kept) ? kept : undefined;
}

/** For a run whose people cannot be read: only what a person wrote themselves. */
export const admitOwnMemoryOnly: MemoryAdmission = (record) =>
  record.runId === undefined && record.source === 'operator';

/**
 * `admit` while more than one person may use the workspace, and every memory while they may not.
 * `isShared` is asked at each recall; without it the workspace is shared.
 */
export function admitWhileShared(
  admit: MemoryAdmission | undefined,
  isShared: () => boolean = () => true,
): MemoryAdmission | undefined {
  if (admit === undefined) return undefined;
  return async (record) => !isShared() || admit(record);
}

/**
 * The admission of run `runId`. Its people are read once, at its first recall, so that someone who
 * joins it later brings nothing back that it left out. A restart composes the run again with a new
 * admission, which reads them as they are then, with whoever has joined.
 */
export function createSharedMemoryAdmission(
  contributorsOf: (runId: string) => Promise<RunContributors>,
  /** `undefined` for a run with no identifier, which has nobody on record. */
  runId: string | undefined,
): MemoryAdmission {
  let own: Promise<RunContributors> | undefined;
  return async (record) => {
    if (record.runId === undefined) return admitOwnMemoryOnly(record);
    if (runId === undefined) return false;
    own ??= contributorsOf(runId);
    const current = await own;
    if (!current.known) return false;
    const stored = await contributorsOf(record.runId);
    const people: readonly unknown[] | undefined = stored.known
      ? stored.people
      : keptPeople(record.metadata);
    // What was kept need not be a list of people: anything else in it is nobody on this run.
    const present: ReadonlySet<unknown> = new Set(current.people);
    return people?.every((person) => present.has(person)) ?? false;
  };
}
