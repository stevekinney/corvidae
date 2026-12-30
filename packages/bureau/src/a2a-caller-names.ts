/**
 * The name a remote agent gave itself when it began an A2A task, for whoever is asked to approve a
 * call in that task. The task's `a2a.call` audit record keeps it. It is the caller's own claim, never
 * an identity.
 *
 * @module a2a-caller-names
 */
import type { AuditTrail } from './audit-trail';
import type { TaskRecord } from './task-registry';

/** The audit record type of one call that started a task over A2A (COR-2009). */
export const A2A_CALL_AUDIT_TYPE = 'a2a.call';

/** The characters that set the direction of the text around them: marks, embeddings, overrides and isolates. */
const DIRECTION_CONTROLS = /[\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

/** `name` on one line, without the characters that would reorder the words after it; `null` for none. */
function shownName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const shown = name.replaceAll(DIRECTION_CONTROLS, '').replaceAll(/\s+/g, ' ').trim();
  return shown === '' ? null : shown;
}

/** Reads and holds the names A2A callers gave themselves. */
export interface A2ACallerNames {
  /**
   * Answers `name` for the task until the returned function is called, for a run that asks for an
   * approval before its `a2a.call` record is written.
   */
  hold(taskId: string, name: string): () => void;
  /**
   * The name of the caller whose task `runId` belongs to: its first run, one that continues it, or
   * an agent either of them called. It is one line that sets no direction for the text around it.
   * `undefined` when it gave none, or the record is gone.
   */
  nameOf(runId: string): Promise<string | undefined>;
}

/** Builds the names of one Bureau over its task records and audit trail. */
export function createA2ACallerNames(sources: {
  readonly record: (runId: string) => Promise<TaskRecord | undefined>;
  readonly trail: () => Pick<AuditTrail, 'query'> | undefined;
}): A2ACallerNames {
  const held = new Map<string, string | null>();
  /** What each call's record says, which never changes; `null` for a caller that gave no name. */
  const read = new Map<string, string | null>();

  /** The task `runId` belongs to, which a caller's message began, and when its record was made. */
  async function firstRunOf(runId: string): Promise<{ id: string; createdAt: string } | undefined> {
    const seen = new Set<string>();
    let current: string | undefined = runId;
    while (current !== undefined && !seen.has(current)) {
      seen.add(current);
      const record = await sources.record(current);
      if (record?.a2aTask !== undefined && record.a2aTask !== current) {
        const first = await sources.record(record.a2aTask);
        return { id: record.a2aTask, createdAt: first?.createdAt ?? '' };
      }
      const origin = record?.origin;
      if (origin?.kind !== 'agent' && origin?.kind !== 'parent') {
        return record === undefined ? undefined : { id: current, createdAt: record.createdAt };
      }
      // An origin another version wrote may name no parent.
      const parent: unknown = origin.parentRunId;
      current = typeof parent === 'string' ? parent : undefined;
    }
    return undefined;
  }

  return {
    hold(taskId, name) {
      held.set(taskId, shownName(name));
      return () => held.delete(taskId);
    },
    async nameOf(runId) {
      const task = await firstRunOf(runId);
      if (task === undefined) return undefined;
      const known = held.has(task.id) ? held.get(task.id) : read.get(task.id);
      if (known !== undefined) return known ?? undefined;
      const began = Date.parse(task.createdAt);
      const [call] =
        (await sources.trail()?.query({
          runId: task.id,
          type: A2A_CALL_AUDIT_TYPE,
          limit: 1,
          // Nothing older than the task is read to find its record.
          ...(Number.isNaN(began) ? {} : { after: { timestampMs: began, sequence: -2 } }),
        })) ?? [];
      if (call === undefined) return undefined;
      const detail = call.detail as { readonly callerName?: unknown } | null | undefined;
      const name = shownName(detail?.callerName);
      read.set(task.id, name);
      return name ?? undefined;
    },
  };
}
