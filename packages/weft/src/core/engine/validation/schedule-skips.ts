import { isRecord } from '../../debug-output.ts';
import type { ScheduleSkipIdentity, ScheduleState } from '../../types.ts';
import { rejectInvalidScheduleRecord } from './schedule-warnings.ts';
import { isValidScheduleTimestamp } from './schedule.ts';

/** The skips of a stored schedule: the occurrences, and which skip each of them is. */
export type ScheduleSkips = Pick<ScheduleState, 'skippedOccurrences' | 'skipIdentities'>;

/** The skips of a stored schedule, each field absent when it has none, or `null` for a bad record. */
export function decodeScheduleSkips(
  decoded: Record<string, unknown>,
  scheduleId: string,
): ScheduleSkips | null {
  const occurrences = decodeSkippedOccurrences(decoded, scheduleId);
  if (occurrences === null) return null;
  const identityOf = decodeSkipIdentities(decoded['skipIdentities']);
  if (identityOf === null) {
    return rejectInvalidScheduleRecord(scheduleId, 'with invalid skipIdentities');
  }
  // The identity of an occurrence that isn't skipped names nothing, so it is left out.
  const identities = occurrences.flatMap((occurrence) => {
    const identity = identityOf.get(occurrence);
    return identity === undefined ? [] : [{ occurrence, identity }];
  });
  return {
    ...(occurrences.length > 0 && { skippedOccurrences: occurrences }),
    ...(identities.length > 0 && { skipIdentities: identities }),
  };
}

/**
 * The occurrences a person asked to skip (COR-2018), ascending and without repeats. Absent on every
 * schedule nothing is skipped on. A record written before the set replaced the single skipped
 * occurrence (COR-1829's `skipUntil`) reads as a set of that one. Every value must be a valid
 * timestamp.
 */
function decodeSkippedOccurrences(
  decoded: Record<string, unknown>,
  scheduleId: string,
): number[] | null {
  const skipped = decoded['skippedOccurrences'];
  const legacy = decoded['skipUntil'];
  const values = skipped ?? (legacy === undefined ? [] : [legacy]);
  if (!Array.isArray(values) || !values.every((value) => isValidScheduleTimestamp(value))) {
    return rejectInvalidScheduleRecord(
      scheduleId,
      skipped === undefined ? 'with invalid skipUntil' : 'with invalid skippedOccurrences',
    );
  }
  return [...new Set(values)].toSorted((left, right) => left - right);
}

/**
 * The identity of each skip by its occurrence (COR-3748), or `null` for a malformed one. None on a
 * record written before skips had them, or whose skips have none.
 */
function decodeSkipIdentities(values: unknown = []): ReadonlyMap<number, string> | null {
  if (!Array.isArray(values) || !values.every((value) => isSkipIdentity(value))) return null;
  return new Map(values.map(({ occurrence, identity }) => [occurrence, identity]));
}

function isSkipIdentity(value: unknown): value is ScheduleSkipIdentity {
  return (
    isRecord(value) &&
    isValidScheduleTimestamp(value['occurrence']) &&
    typeof value['identity'] === 'string' &&
    value['identity'].length > 0
  );
}
