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

/** The people a memory's writer kept with it, or `undefined` when it kept none. */
function keptPeople(
  metadata: Readonly<Record<string, unknown>> | undefined,
): readonly string[] | undefined {
  const kept = metadata?.[SHAPED_BY_METADATA_KEY];
  return Array.isArray(kept) && kept.every((person) => typeof person === 'string')
    ? (kept as string[])
    : undefined;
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
    const people = stored.known ? stored.people : keptPeople(record.metadata);
    return people?.every((person) => current.people.includes(person)) ?? false;
  };
}
