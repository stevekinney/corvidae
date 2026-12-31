/**
 * The durable fence around a saved file-agent identifier change (COR-2428).
 *
 * A definition source can only publish one object at a time.  This record is
 * deliberately written before that first publication: every process can then
 * make the same name-resolution decision while the old and new objects are
 * temporarily both present.  The executor owns advancing the phase; this
 * store owns only the conditional reservation and the durable phase record.
 */

import type { ConditionalTextValueStore } from '@lostgradient/storage';
import { z } from 'zod';

import type { AgentReferenceDigest } from './agent-reference-documents.ts';
import {
  createDefinitionEditorStore,
  definitionDigest,
  definitionEditorKey,
  definitionEditorOperation,
  type StoredDefinitionEditor,
} from './definition-editor.ts';

const AGENT_ID_RENAME_KEY_PREFIX = 'bureau-agent-id-rename:v1:';
const AGENT_ID_RENAME_COMPLETION_KEY_PREFIX = 'bureau-agent-id-rename-complete:v1:';
const AGENT_ID_RENAME_SCHEDULE_WRITE_KEY_PREFIX = 'bureau-agent-id-rename-schedule-write:v1:';
const AGENT_ID_RENAME_SCHEDULE_MEMBER_KEY_PREFIX = 'bureau-agent-id-rename-schedule-member:v1:';

function scheduleMemberPrefix(agentName: string): string {
  return `${AGENT_ID_RENAME_SCHEDULE_MEMBER_KEY_PREFIX}${encodeURIComponent(agentName)}:`;
}

function scheduleMemberKey(agentName: string, scheduleId: string): string {
  return `${scheduleMemberPrefix(agentName)}${encodeURIComponent(scheduleId)}`;
}

const agentIdRenamePhases = [
  'prepared',
  'target-validated',
  'target-published',
  'cutover',
] as const;
type AgentIdRenamePhase = (typeof agentIdRenamePhases)[number];

export interface AgentIdRenameRecord {
  readonly from: string;
  readonly to: string;
  readonly sourceHash: string;
  /** The immutable edited target reserved with this identifier change. */
  readonly target?: {
    readonly hash: string;
    readonly inputHash: string;
    readonly text: string;
    readonly referenceDocuments: readonly { readonly path: string; readonly text: string }[];
  };
  readonly phase: AgentIdRenamePhase;
}

/** A schedule registration which has passed admission but has not committed its engine record. */
interface AgentIdRenameScheduleWrite {
  readonly agentName: string;
  readonly scheduleId: string;
}

/** The linearizable loser outcome when a schedule registration owns an old identifier. */
class AgentIdRenameScheduleWriteConflict extends Error {
  constructor(readonly write: AgentIdRenameScheduleWrite) {
    super(`A schedule is registering agent "${write.agentName}".`);
    this.name = 'AgentIdRenameScheduleWriteConflict';
  }
}

const recordSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/u),
  target: z
    .object({
      hash: z.string().regex(/^[0-9a-f]{64}$/u),
      inputHash: z.string().regex(/^[0-9a-f]{64}$/u),
      text: z.string(),
      referenceDocuments: z.array(z.object({ path: z.string(), text: z.string() })),
    })
    .optional(),
  phase: z.enum(agentIdRenamePhases),
});

function agentIdRenameKey(id: string): string {
  return `${AGENT_ID_RENAME_KEY_PREFIX}${encodeURIComponent(id)}`;
}

/** A completed rename is keyed by its immutable source/target pair, not either live name. */
function agentIdRenameCompletionKey(from: string, to: string): string {
  return `${AGENT_ID_RENAME_COMPLETION_KEY_PREFIX}${encodeURIComponent(from)}:${encodeURIComponent(to)}`;
}

/** Reads the fenced source-retirement marker when a source implementation leaves one behind. */
export function agentIdRenameRetirementIntent(
  text: string,
): Pick<AgentIdRenameRecord, 'from' | 'to' | 'sourceHash'> | undefined {
  const marker = text.match(/<!-- bureau-agent-id-rename-retired:(\{.*\}) -->/u);
  if (marker?.[1] === undefined) return undefined;
  try {
    const parsed = z
      .object({
        from: z.string().min(1),
        to: z.string().min(1),
        sourceHash: z.string().regex(/^[0-9a-f]{64}$/u),
      })
      .safeParse(JSON.parse(marker[1]));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function agentIdRenameScheduleWriteKey(id: string): string {
  return `${AGENT_ID_RENAME_SCHEDULE_WRITE_KEY_PREFIX}${encodeURIComponent(id)}`;
}

function parseScheduleWrite(text: string | null): AgentIdRenameScheduleWrite | undefined {
  if (text === null) return undefined;
  try {
    const parsed = z
      .object({ agentName: z.string().min(1), scheduleId: z.string().min(1) })
      .safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parse(text: string | null): AgentIdRenameRecord | undefined {
  if (text === null) return undefined;
  try {
    const parsed = recordSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    const { target, ...record } = parsed.data;
    return { ...record, ...(target === undefined ? {} : { target }) };
  } catch {
    return undefined;
  }
}

/**
 * COR-3421 — who asked for a change is kept beside its journal, which keeps its stored form: an
 * older release advances it by comparing its text. The record is written and removed only in the
 * batch that makes or ends the journal, so a caller that did not make the journal never writes it.
 */
function renamerKey(record: Pick<AgentIdRenameRecord, 'from'>): string {
  return definitionEditorKey('rename', record.from);
}

/**
 * The change a renamer was recorded for, its edited target included, and the documents they read
 * (COR-3670), so that they aren't named for a document that changed before the change was complete.
 */
function renamerDigest(
  record: Omit<AgentIdRenameRecord, 'phase'>,
  read: readonly AgentReferenceDigest[],
): string {
  const { from, to, sourceHash, target } = record;
  return definitionDigest({
    from,
    to,
    sourceHash,
    target: target?.hash ?? null,
    ...(read.length === 0 ? {} : { read }),
  });
}

/** A durable, two-name reservation. */
export interface AgentIdRenameStore {
  /** The intent that reserves `id`, if any. */
  get(id: string): Promise<AgentIdRenameRecord | undefined>;
  /**
   * Reserve both identifiers. A retry of the exact request returns its
   * existing record; an overlapping request never overwrites it. `renamer` is recorded only by
   * the call that makes the record, with the documents they read.
   */
  reserve(
    record: Omit<AgentIdRenameRecord, 'phase'>,
    renamer?: StoredDefinitionEditor,
    read?: readonly AgentReferenceDigest[],
  ): Promise<AgentIdRenameRecord>;
  /** Who made the reservation `record` having read `read`, or `undefined` when that is not recorded. */
  renamer(
    record: AgentIdRenameRecord,
    read?: readonly AgentReferenceDigest[],
  ): Promise<StoredDefinitionEditor | undefined>;
  /** Advance only the exact durable intent the caller read. */
  advance(record: AgentIdRenameRecord, phase: AgentIdRenamePhase): Promise<AgentIdRenameRecord>;
  /** Clear the exact finished intent from both keys. */
  clear(record: AgentIdRenameRecord): Promise<boolean>;
  /** Commit a replay receipt while releasing the active two-name reservation. */
  complete(record: AgentIdRenameRecord): Promise<boolean>;
  /** The durable result of a completed exact rename, if it has one. */
  completed(from: string, to: string): Promise<AgentIdRenameRecord | undefined>;
  hasCompletedSource(from: string): Promise<boolean>;
  /** Atomically admit an engine schedule registration while no rename owns the identifier. */
  beginScheduleWrite(write: AgentIdRenameScheduleWrite): Promise<void>;
  listScheduleMembers(agentName: string): Promise<string[]>;
  addScheduleMember(agentName: string, scheduleId: string): Promise<void>;
  /** Release the exact admission after engine registration and its synchronous event have completed. */
  finishScheduleWrite(write: AgentIdRenameScheduleWrite): Promise<boolean>;
  /** Atomically admit a managed source write while no rename owns the identifier. */
  beginSourceWrite(write: AgentIdRenameScheduleWrite): Promise<void>;
  /** Release the exact managed source-write admission after the source CAS settles. */
  finishSourceWrite(write: AgentIdRenameScheduleWrite): Promise<boolean>;
  /**
   * Removes write admissions left by a process that is proven unable to write.
   *
   * Callers must hold an external, crash-released exclusive lifetime lock over
   * both the source and schedule writers. This store's CAS alone cannot prove
   * that an admission's owner is dead.
   */
  recoverAfterExclusiveOwnerRestart(): Promise<void>;
}

export function createAgentIdRenameStore(store: ConditionalTextValueStore): AgentIdRenameStore {
  async function entries(id: string): Promise<AgentIdRenameRecord | undefined> {
    return parse(await store.get(agentIdRenameKey(id)));
  }
  function serialized(record: AgentIdRenameRecord): string {
    return JSON.stringify(record);
  }
  function sameIntent(left: AgentIdRenameRecord, right: AgentIdRenameRecord): boolean {
    return (
      left.from === right.from &&
      left.to === right.to &&
      left.sourceHash === right.sourceHash &&
      JSON.stringify(left.target) === JSON.stringify(right.target)
    );
  }
  function serializedScheduleWrite(write: AgentIdRenameScheduleWrite): string {
    return JSON.stringify(write);
  }

  return {
    get: entries,
    renamer: async (record, read = []) =>
      createDefinitionEditorStore(store, () => undefined).read(
        renamerKey(record),
        renamerDigest(record, read),
      ),
    async reserve(input, renamer, read = []) {
      const record: AgentIdRenameRecord = {
        from: input.from,
        to: input.to,
        sourceHash: input.sourceHash,
        ...(input.target === undefined ? {} : { target: input.target }),
        phase: 'prepared',
      };
      if (record.from === record.to)
        throw new Error('An agent identifier change needs two identifiers.');
      const fromKey = agentIdRenameKey(record.from);
      const toKey = agentIdRenameKey(record.to);
      const fromWriteKey = agentIdRenameScheduleWriteKey(record.from);
      const toWriteKey = agentIdRenameScheduleWriteKey(record.to);
      for (let attempts = 0; attempts < 8; attempts += 1) {
        const [fromText, toText, fromWriteText, toWriteText] = await Promise.all([
          store.get(fromKey),
          store.get(toKey),
          store.get(fromWriteKey),
          store.get(toWriteKey),
        ]);
        const from = parse(fromText);
        const to = parse(toText);
        const write = parseScheduleWrite(fromWriteText) ?? parseScheduleWrite(toWriteText);
        if (write !== undefined) throw new AgentIdRenameScheduleWriteConflict(write);
        if (from !== undefined && sameIntent(from, record)) return from;
        if (to !== undefined && sameIntent(to, record)) return to;
        if (from !== undefined || to !== undefined) {
          throw new Error(
            `An agent identifier change already reserves "${from?.from ?? to?.from}" or "${from?.to ?? to?.to}".`,
          );
        }
        if (
          await store.conditionalBatch(
            [
              { key: fromKey, expectedValue: fromText },
              { key: toKey, expectedValue: toText },
              { key: fromWriteKey, expectedValue: fromWriteText },
              { key: toWriteKey, expectedValue: toWriteText },
            ],
            [
              { type: 'set', key: fromKey, value: serialized(record) },
              { type: 'set', key: toKey, value: serialized(record) },
              definitionEditorOperation(renamerKey(record), renamerDigest(record, read), renamer),
            ],
          )
        )
          return record;
      }
      throw new Error(
        `The identifier change from "${record.from}" to "${record.to}" kept changing.`,
      );
    },
    async advance(record, phase) {
      if (agentIdRenamePhases.indexOf(phase) < agentIdRenamePhases.indexOf(record.phase)) {
        throw new Error('An agent identifier change cannot move backwards.');
      }
      const next = { ...record, phase };
      const fromKey = agentIdRenameKey(record.from);
      const toKey = agentIdRenameKey(record.to);
      const before = serialized(record);
      if (
        !(await store.conditionalBatch(
          [
            { key: fromKey, expectedValue: before },
            { key: toKey, expectedValue: before },
          ],
          [
            { type: 'set', key: fromKey, value: serialized(next) },
            { type: 'set', key: toKey, value: serialized(next) },
          ],
        ))
      ) {
        const current = await entries(record.from);
        if (current !== undefined && sameIntent(current, record) && current.phase === phase)
          return current;
        throw new Error(
          `The identifier change from "${record.from}" to "${record.to}" changed concurrently.`,
        );
      }
      return next;
    },
    clear: async (record) =>
      store.conditionalBatch(
        [
          { key: agentIdRenameKey(record.from), expectedValue: serialized(record) },
          { key: agentIdRenameKey(record.to), expectedValue: serialized(record) },
        ],
        [
          { type: 'delete', key: agentIdRenameKey(record.from) },
          { type: 'delete', key: agentIdRenameKey(record.to) },
          { type: 'delete', key: renamerKey(record) },
        ],
      ),
    complete: async (record) =>
      store.conditionalBatch(
        [
          { key: agentIdRenameKey(record.from), expectedValue: serialized(record) },
          { key: agentIdRenameKey(record.to), expectedValue: serialized(record) },
          { key: agentIdRenameCompletionKey(record.from, record.to), expectedValue: null },
        ],
        [
          { type: 'delete', key: agentIdRenameKey(record.from) },
          { type: 'delete', key: agentIdRenameKey(record.to) },
          { type: 'delete', key: renamerKey(record) },
          {
            type: 'set',
            key: agentIdRenameCompletionKey(record.from, record.to),
            value: serialized(record),
          },
        ],
      ),
    completed: async (from, to) => parse(await store.get(agentIdRenameCompletionKey(from, to))),
    hasCompletedSource: async (from) => {
      const keys = await store.list(
        `${AGENT_ID_RENAME_COMPLETION_KEY_PREFIX}${encodeURIComponent(from)}:`,
      );
      return keys.length > 0;
    },
    async beginScheduleWrite(write) {
      const renameKey = agentIdRenameKey(write.agentName);
      const writeKey = agentIdRenameScheduleWriteKey(write.agentName);
      const value = serializedScheduleWrite(write);
      for (let attempts = 0; attempts < 8; attempts += 1) {
        const [renameText, writeText] = await Promise.all([
          store.get(renameKey),
          store.get(writeKey),
        ]);
        if (parse(renameText) !== undefined)
          throw new Error(`An agent identifier change reserves "${write.agentName}".`);
        const current = parseScheduleWrite(writeText);
        if (current !== undefined) {
          if (current.agentName === write.agentName && current.scheduleId === write.scheduleId)
            return;
          throw new AgentIdRenameScheduleWriteConflict(current);
        }
        if (
          await store.conditionalBatch(
            [
              { key: renameKey, expectedValue: renameText },
              { key: writeKey, expectedValue: writeText },
            ],
            [{ type: 'set', key: writeKey, value }],
          )
        )
          return;
      }
      throw new Error(`Schedule registration for "${write.agentName}" kept changing.`);
    },
    finishScheduleWrite: async (write) =>
      store.conditionalBatch(
        [
          {
            key: agentIdRenameScheduleWriteKey(write.agentName),
            expectedValue: serializedScheduleWrite(write),
          },
        ],
        [{ type: 'delete', key: agentIdRenameScheduleWriteKey(write.agentName) }],
      ),
    async listScheduleMembers(agentName) {
      const keys = await store.list(scheduleMemberPrefix(agentName));
      const values = await Promise.all(keys.map((key) => store.get(key)));
      return values.filter((value): value is string => value !== null);
    },
    addScheduleMember: async (agentName, scheduleId) =>
      store.set(scheduleMemberKey(agentName, scheduleId), scheduleId),
    beginSourceWrite: async (write) => {
      const renameKey = agentIdRenameKey(write.agentName);
      const writeKey = agentIdRenameScheduleWriteKey(write.agentName);
      const value = serializedScheduleWrite(write);
      for (let attempts = 0; attempts < 8; attempts += 1) {
        const [renameText, writeText] = await Promise.all([
          store.get(renameKey),
          store.get(writeKey),
        ]);
        if (parse(renameText) !== undefined)
          throw new Error(`An agent identifier change reserves "${write.agentName}".`);
        const current = parseScheduleWrite(writeText);
        if (current !== undefined) throw new AgentIdRenameScheduleWriteConflict(current);
        if (
          await store.conditionalBatch(
            [
              { key: renameKey, expectedValue: renameText },
              { key: writeKey, expectedValue: writeText },
            ],
            [{ type: 'set', key: writeKey, value }],
          )
        )
          return;
      }
      throw new Error(`Source write for "${write.agentName}" kept changing.`);
    },
    finishSourceWrite: async (write) =>
      store.conditionalBatch(
        [
          {
            key: agentIdRenameScheduleWriteKey(write.agentName),
            expectedValue: serializedScheduleWrite(write),
          },
        ],
        [{ type: 'delete', key: agentIdRenameScheduleWriteKey(write.agentName) }],
      ),
    async recoverAfterExclusiveOwnerRestart() {
      const keys = await store.list(AGENT_ID_RENAME_SCHEDULE_WRITE_KEY_PREFIX);
      await Promise.all(keys.map((key) => store.delete(key)));
    },
  };
}
