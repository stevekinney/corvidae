/**
 * Who last edited a schedule (COR-3421). Weft raises a schedule's `revision` for a pause and a
 * resume as it does for an edit, and its reads return `metadata`, so an editor is kept beside the
 * schedule (`definition-editor.ts`), bound to a digest of the fields that decide what runs and when.
 * A schedule changed by anything but a Bureau edit, a direct Weft update included, reads unknown.
 *
 * @module schedule-editor
 */

import { decode, type Engine, KEYS, type ScheduleSummary } from '@lostgradient/weft';

import {
  definitionDigest,
  type DefinitionEditorStore,
  definitionEditorKey,
  type StoredDefinitionEditor,
} from './definition-editor';
import { AGENT_SCHEDULE_WORKFLOW_TYPE } from './workflow-schedule';

/**
 * Whether each field of a stored schedule decides what it runs or when. A field added to Weft fails
 * the type-check until it is classified, and one this table does not know is counted.
 */
const SCHEDULE_FIELD_DECIDES = {
  workflowType: true,
  input: true,
  cronExpression: true,
  intervalMs: true,
  timeZone: true,
  overlap: true,
  backfill: true,
  jitterMs: true,
  revisionPolicy: true,
  pinnedRevision: true,
  // The grid of an interval schedule is anchored here.
  createdAt: true,
  id: false,
  description: false,
  // Weft returns it: it holds the owner of a workflow schedule, and reassignment is not an edit.
  metadata: false,
  status: false,
  revision: false,
  updatedAt: false,
  lastFireAt: false,
  lastMissedFireAt: false,
  missedFireCount: false,
  skippedCount: false,
  lastSkippedAt: false,
  nextFireAt: false,
  skippedOccurrences: false,
  skipIdentities: false,
  currentWorkflowId: false,
  queuedRuns: false,
} as const satisfies Record<keyof ScheduleSummary | 'input', boolean>;

/**
 * The parts of an agent schedule's input that say who it runs as and how its runs began, and not
 * what they do.
 */
const AUTHORITY_INPUT_KEYS: ReadonlySet<string> = new Set([
  'workspaceAuthority',
  'authorityHold',
  'startedBy',
]);

/** A schedule's stored state, as far as this module reads it. */
export interface StoredScheduleState {
  readonly workflowType?: unknown;
  readonly input?: unknown;
  readonly revision?: unknown;
  readonly [field: string]: unknown;
}

/**
 * The input a fire of a schedule of `workflowType` runs with, without what reassignment and
 * authority holds write into an agent schedule's. A code workflow's input is its caller's, whole.
 */
export function decidingScheduleInput(workflowType: unknown, input: unknown): unknown {
  if (workflowType !== AGENT_SCHEDULE_WORKFLOW_TYPE || typeof input !== 'object' || !input) {
    return input;
  }
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => !AUTHORITY_INPUT_KEYS.has(key)),
  );
}

function scheduleDigest(state: StoredScheduleState): string {
  const ignored: ReadonlySet<string> = new Set(
    Object.entries(SCHEDULE_FIELD_DECIDES)
      .filter(([, decides]) => !decides)
      .map(([field]) => field),
  );
  const deciding = Object.fromEntries(
    Object.entries(state).filter(([field]) => !ignored.has(field)),
  );
  return definitionDigest({
    ...deciding,
    input: decidingScheduleInput(state.workflowType, state.input),
  });
}

export async function storedScheduleState(
  engine: Pick<Engine, 'storage'>,
  scheduleId: string,
): Promise<StoredScheduleState | undefined> {
  const bytes = await engine.storage.get(KEYS.schedule(scheduleId));
  return bytes === null || bytes === undefined ? undefined : storedScheduleStateOf(bytes);
}

/** The state of a schedule as the engine stores it in `bytes`. */
export function storedScheduleStateOf(bytes: Uint8Array): StoredScheduleState | undefined {
  const state: unknown = decode(bytes);
  return typeof state === 'object' && state !== null ? (state as StoredScheduleState) : undefined;
}

/** The schedule writes of one Bureau, each recording who made it. */
export interface ScheduleEditors {
  /** Records the writer of a schedule just created. */
  created(scheduleId: string, editor: StoredDefinitionEditor | undefined): Promise<void>;
  /**
   * Runs `write`, one change to the stored schedule, and records its writer. A write that leaves
   * what runs as it was, and one made only because an agent was renamed (`keep`), leave the editor
   * it had. A change made by anyone else meanwhile leaves no editor.
   */
  edited(
    scheduleId: string,
    editor: StoredDefinitionEditor | undefined,
    write: () => Promise<void>,
    keep?: boolean,
  ): Promise<void>;
  /** The editor of the schedule as `state` has it. */
  read(scheduleId: string, state: StoredScheduleState): Promise<StoredDefinitionEditor | undefined>;
}

export function createScheduleEditors(
  engine: () => Pick<Engine, 'storage'> | undefined,
  editors: DefinitionEditorStore,
): ScheduleEditors {
  /** The tail of the edits to each schedule, so the last to commit is the last to record. */
  const tails = new Map<string, Promise<unknown>>();

  const keyOf = (scheduleId: string): string => definitionEditorKey('schedule', scheduleId);

  async function stateOf(scheduleId: string): Promise<StoredScheduleState | undefined> {
    const current = engine();
    return current === undefined ? undefined : storedScheduleState(current, scheduleId);
  }

  async function record(
    scheduleId: string,
    revision: number,
    editorFor: (digest: string) => StoredDefinitionEditor | undefined,
  ): Promise<void> {
    // The write committed: a read that fails now loses only its editor, never the write.
    const state = await stateOf(scheduleId).catch(() => undefined);
    // Only the write just made: each raises the revision once.
    if (state === undefined || state.revision !== revision) return;
    const digest = scheduleDigest(state);
    await editors.record(keyOf(scheduleId), digest, editorFor(digest));
  }

  async function edit(
    scheduleId: string,
    editor: StoredDefinitionEditor | undefined,
    write: () => Promise<void>,
    keep: boolean,
  ): Promise<void> {
    const before = await stateOf(scheduleId);
    if (before === undefined) return write();
    const beforeDigest = scheduleDigest(before);
    const previous = await editors.read(keyOf(scheduleId), beforeDigest);
    // Removed first, so a process that stops between the write and its record leaves no editor.
    await editors.forget(keyOf(scheduleId));
    try {
      await write();
    } catch (error) {
      await editors.record(keyOf(scheduleId), beforeDigest, previous);
      throw error;
    }
    const revision = typeof before.revision === 'number' ? before.revision : 0;
    await record(scheduleId, revision + 1, (digest) =>
      keep || digest === beforeDigest ? previous : editor,
    );
  }

  return {
    async created(scheduleId, editor) {
      await record(scheduleId, 1, () => editor);
    },
    async edited(scheduleId, editor, write, keep = false) {
      const run = (tails.get(scheduleId) ?? Promise.resolve()).then(() =>
        edit(scheduleId, editor, write, keep),
      );
      const tail = run.catch(() => undefined);
      tails.set(scheduleId, tail);
      try {
        await run;
      } finally {
        if (tails.get(scheduleId) === tail) tails.delete(scheduleId);
      }
    },
    async read(scheduleId, state) {
      return editors.read(keyOf(scheduleId), scheduleDigest(state));
    },
  };
}
