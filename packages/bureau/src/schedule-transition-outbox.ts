import { z } from 'zod';
/**
 * COR-194 — the pending record a schedule pause, resume, or cancel commits in the same storage
 * write as the schedule's own new state (Weft's `ScheduleTransitionOptions.additionalOperations`).
 * A process that dies between that commit and the durable history and audit records the
 * transition owes leaves the fact behind for the next boot to record, instead of losing it.
 *
 * The key is `bureau-schedule-transition:<scheduleId>:<committedAtMs>:<ordinal>`, with the schedule
 * id percent-encoded so a `:` in it cannot shift the fields. The Bureau mints the ordinal before
 * the call, because Weft computes the schedule's next revision inside the transition, after the
 * operation is built. The zero-padded commit time ahead of it makes a prefix scan return one
 * schedule's pending transitions in the order they committed. The key is also the dedupe key both
 * records are written under, so the live drain, a retry, and the boot pass write each fact once
 * between them.
 */
import { type BatchOperation } from '@lostgradient/storage';
import { decode, encode } from '@lostgradient/weft';

/** The prefix every pending schedule transition is stored under, outside Weft's reserved prefixes. */
export const SCHEDULE_TRANSITION_KEY_PREFIX = 'bureau-schedule-transition:';

/** The durable record kind of each Bureau schedule transition. */
export type ScheduleTransitionKind = 'schedule.paused' | 'schedule.resumed' | 'schedule.cancelled';

/** A schedule transition committed with the schedule's state and not yet recorded. */
const reassignmentSchema = z
  .object({
    workspaceId: z.string().min(1),
    previousActor: z.string().min(1),
    nextActor: z.string().min(1),
    administrator: z.string().min(1),
    previousRevision: z.number().int().nonnegative(),
    nextRevision: z.number().int().nonnegative(),
  })
  .strict();

/**
 * Who asked for the transition (COR-2545), kept in the pending record so a replay after a crash
 * writes the same audit entry the live drain would have: the caller's owner of record, and the host
 * panel's `ui://` URI when the call came through one.
 */
const actorSchema = z
  .object({ principal: z.string().min(1), panelUri: z.string().min(1).optional() })
  .strict();

export interface PendingScheduleTransition {
  /** Exact Temporal controller Run targeted by this intent, when it belongs to that engine. */
  readonly engineRunId?: string;
  /** Redacted shared configuration audit, committed atomically with the new authority. */
  readonly reassignment?: z.infer<typeof reassignmentSchema>;
  /** Who asked, for the audit entry the transition owes; absent for a transition no caller asked for. */
  readonly actor?: z.infer<typeof actorSchema>;
  readonly kind: ScheduleTransitionKind;
  readonly scheduleId: string;
  /** When the transition was committed, and the time both of its records carry. */
  readonly committedAtMs: number;
}

const TRANSITION_KINDS: ReadonlySet<string> = new Set<ScheduleTransitionKind>([
  'schedule.paused',
  'schedule.resumed',
  'schedule.cancelled',
]);

/** The prefix of one schedule's pending transitions, which a scan returns in commit order. */
export function scheduleTransitionKeyPrefix(scheduleId: string): string {
  return `${SCHEDULE_TRANSITION_KEY_PREFIX}${encodeURIComponent(scheduleId)}:`;
}

/** The storage key of one pending transition, and the dedupe key its records are written under. */
export function scheduleTransitionKey(
  transition: PendingScheduleTransition,
  ordinal: string,
): string {
  const committedAt = String(Math.max(0, Math.trunc(transition.committedAtMs))).padStart(16, '0');
  return `${scheduleTransitionKeyPrefix(transition.scheduleId)}${committedAt}:${ordinal}`;
}

/** The operation that writes `transition`'s pending record under `key`. */
export function scheduleTransitionOperation(
  key: string,
  transition: PendingScheduleTransition,
): BatchOperation {
  return {
    type: 'put',
    key,
    value: encode({
      schemaVersion: 1,
      kind: transition.kind,
      scheduleId: transition.scheduleId,
      committedAtMs: transition.committedAtMs,
      ...(transition.reassignment === undefined ? {} : { reassignment: transition.reassignment }),
      ...(transition.actor === undefined ? {} : { actor: transition.actor }),
      ...(transition.engineRunId === undefined ? {} : { engineRunId: transition.engineRunId }),
    }),
  };
}

/** Reads a stored pending transition back, or `undefined` for a value this build did not write. */
export function decodeScheduleTransition(bytes: Uint8Array): PendingScheduleTransition | undefined {
  let value: unknown;
  try {
    value = decode(bytes);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const kind: unknown = Reflect.get(value, 'kind');
  const scheduleId: unknown = Reflect.get(value, 'scheduleId');
  const committedAtMs: unknown = Reflect.get(value, 'committedAtMs');
  if (
    Reflect.get(value, 'schemaVersion') !== 1 ||
    typeof kind !== 'string' ||
    !TRANSITION_KINDS.has(kind) ||
    typeof scheduleId !== 'string' ||
    typeof committedAtMs !== 'number' ||
    !Number.isFinite(committedAtMs)
  ) {
    return undefined;
  }
  const reassignmentValue: unknown = Reflect.get(value, 'reassignment');
  const reassignment = reassignmentSchema.safeParse(reassignmentValue);
  if (reassignmentValue !== undefined && !reassignment.success) return undefined;
  const actorValue: unknown = Reflect.get(value, 'actor');
  const actor = actorSchema.safeParse(actorValue);
  // An actor this build cannot read is a record it cannot write the audit entry of, so it stays pending.
  if (actorValue !== undefined && !actor.success) return undefined;
  const engineRunId: unknown = Reflect.get(value, 'engineRunId');
  if (engineRunId !== undefined && (typeof engineRunId !== 'string' || engineRunId.length === 0))
    return undefined;
  return {
    kind: kind as ScheduleTransitionKind,
    scheduleId,
    committedAtMs,
    ...(reassignment.success ? { reassignment: reassignment.data } : {}),
    ...(actor.success ? { actor: actor.data } : {}),
    ...(typeof engineRunId === 'string' ? { engineRunId } : {}),
  };
}
