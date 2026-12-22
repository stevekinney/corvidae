/**
 * Everyone who shaped each run (COR-3422), for Bureau's own use: nothing here is served over HTTP,
 * JSON-RPC, MCP, A2A, AG-UI, events or the audit trail, and nothing an agent can read holds it.
 *
 * The people of a run are whoever started it, when somebody did; the last editors of the schedule,
 * hook, workflow and agent definitions it uses; and everyone recorded on the run that started it.
 * They are recorded as the run starts, because a definition may change while it runs, and the only
 * safe wrong answer is that they are not fully known. A person is a credential's principal: whether
 * it is a human is the reader's to judge.
 *
 * One record per run is kept under `bureau-run-contributors:v1:<encoded run id>`, one of:
 *
 * - `{"version":1,"state":"complete","people":[…],"generation":0}`, with `"ancestors":[{"runId":…,
 *   "generation":0},…]` for a run another run started, nearest first;
 * - `{"version":1,"state":"pending","people":[…],"generation":0}`: a workflow instance whose pinned
 *   revision the engine has not said yet, holding what is known without it;
 * - `{"version":1,"state":"unknown","generation":0}`;
 * - `{"version":1,"state":"removed","generation":1}`, left only for a removed run whose people had
 *   been added to while it ran, so that a run it started before then still reads as not fully known.
 *
 * `generation` rises when recovery adds people to a run that is already going. A run started before
 * then, directly or through others, holds the earlier people, so it reads as not fully known.
 *
 * Who started a goal is kept the same way under `bureau-run-contributors:v1:goal:<encoded goal id>`,
 * which no run's key can be. A goal is never removed, so neither is that record.
 *
 * @module run-contributors
 */

import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import { type DefinitionEditor, editorOfActor } from './definition-editor';
import type { DiagnosticSink } from './bureau-types/options';

const RUN_CONTRIBUTORS_KEY_PREFIX = 'bureau-run-contributors:v1:';

/** The most people a run records. One more reads as not fully known, never as a shorter list. */
const MAXIMUM_RUN_CONTRIBUTORS = 64;

/** The most runs that may have started one another above a run. */
const MAXIMUM_ANCESTORS = 64;

/** The generation a record takes when it could not be brought up to date: no link holds it. */
const UNWRITABLE_GENERATION = 2 ** 40;

/** How many times a write that lost to another writer is read and tried again. */
const WRITE_ATTEMPTS = 64;

/** The answer for a run. */
export type RunContributors =
  { readonly known: true; readonly people: readonly string[] } | { readonly known: false };

const NOT_KNOWN: RunContributors = { known: false };

/** The people one part of a run's shaping names, or `undefined` when they are not all known. */
export type Contribution = readonly string[] | undefined;

/** The people of every part, or `undefined` when any part is not known or there are too many. */
export function combineContributions(...parts: readonly Contribution[]): Contribution {
  const people = new Set<string>();
  for (const part of parts) {
    if (part === undefined) return undefined;
    for (const person of part) people.add(person);
  }
  return people.size > MAXIMUM_RUN_CONTRIBUTORS ? undefined : [...people].toSorted();
}

/** A run that started this one, directly or through others, and the generation it was read at. */
interface AncestorLink {
  readonly runId: string;
  readonly generation: number;
}

type StoredRunContributors =
  | {
      readonly state: 'complete';
      readonly people: readonly string[];
      readonly generation: number;
      readonly ancestors?: readonly AncestorLink[] | undefined;
    }
  | { readonly state: 'pending'; readonly people: readonly string[]; readonly generation: number }
  | { readonly state: 'unknown'; readonly generation: number }
  | { readonly state: 'removed'; readonly generation: number };

/** The stored text of a record: its keys in one order, so equal records have equal text. */
function encodeRunContributors(record: StoredRunContributors): string {
  const { generation } = record;
  if (record.state === 'unknown' || record.state === 'removed') {
    return JSON.stringify({ version: 1, state: record.state, generation });
  }
  const ancestors = record.state === 'complete' ? (record.ancestors ?? []) : [];
  return JSON.stringify({
    version: 1,
    state: record.state,
    people: record.people,
    generation,
    ...(ancestors.length === 0
      ? {}
      : {
          ancestors: ancestors.map((link) => ({
            runId: link.runId,
            generation: link.generation,
          })),
        }),
  });
}

/** The own properties of an object holding no keys but `allowed`. */
function exactRecord(
  value: unknown,
  allowed: readonly string[],
): ReadonlyMap<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  return entries.every(([key]) => allowed.includes(key)) ? new Map(entries) : undefined;
}

function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPeople(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAXIMUM_RUN_CONTRIBUTORS &&
    value.every((person) => typeof person === 'string' && person !== '') &&
    new Set(value).size === value.length
  );
}

function parseAncestors(value: unknown): readonly AncestorLink[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAXIMUM_ANCESTORS) {
    return undefined;
  }
  const links: AncestorLink[] = [];
  for (const entry of value) {
    const link = exactRecord(entry, ['runId', 'generation']);
    const runId = link?.get('runId');
    const generation = link?.get('generation');
    if (typeof runId !== 'string' || runId === '' || !isGeneration(generation)) return undefined;
    links.push({ runId, generation });
  }
  return links;
}

/** A stored record, or `undefined` when `text` is not one this release reads. */
function parseRunContributors(text: string): StoredRunContributors | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const record = exactRecord(value, ['version', 'state', 'people', 'generation', 'ancestors']);
  if (record === undefined || record.get('version') !== 1) return undefined;
  const state = record.get('state');
  const generation = record.get('generation');
  if (!isGeneration(generation)) return undefined;
  if (state === 'unknown' || state === 'removed') {
    return record.has('people') || record.has('ancestors') ? undefined : { state, generation };
  }
  const people = record.get('people');
  if ((state !== 'complete' && state !== 'pending') || !isPeople(people)) return undefined;
  if (!record.has('ancestors')) return { state, people, generation };
  const ancestors = parseAncestors(record.get('ancestors'));
  return state === 'complete' && ancestors !== undefined
    ? { state, people, generation, ancestors }
    : undefined;
}

/** A complete record of `people`, or the unknown one when they are not all known. */
function recordOf(
  people: Contribution,
  generation: number,
  ancestors: readonly AncestorLink[] = [],
): StoredRunContributors {
  return people === undefined
    ? { state: 'unknown', generation }
    : {
        state: 'complete',
        people,
        generation,
        ...(ancestors.length === 0 ? {} : { ancestors }),
      };
}

/** The contributor records of one Bureau. Every write is conditional on what it read. */
export interface RunContributorStore {
  /** Everyone who shaped run `runId`, or that they are not fully known. Never rejects. */
  contributorsOf(runId: string): Promise<RunContributors>;
  /**
   * Records `people` for run `runId`, and everyone recorded on `parentRunId` as it is now. A run
   * already recorded keeps its people and gains these. Never rejects: a run never fails to start
   * because this write failed, and it then reads as not fully known.
   *
   * A launch that may not wait passes the people as they are still being read and does not await:
   * every read of this record, and of a run started from it, waits for the write.
   */
  begin(
    runId: string,
    people: Contribution | Promise<Contribution>,
    parentRunId?: string,
  ): Promise<void>;
  /** Records who started goal `goalRunId`, as its record is made. Never rejects. */
  beginGoal(goalRunId: string, people: Contribution): Promise<void>;
  /** The people recorded for goal `goalRunId`, or `undefined` when they are not known. */
  goalContribution(goalRunId: string): Promise<Contribution>;
  /**
   * Records what is known of a workflow instance before its pinned revision is, to be completed by
   * {@link complete}. Never rejects.
   */
  beginPending(runId: string, people: Contribution): Promise<void>;
  /**
   * Completes the pending record of `runId` with `people` and the people of `parentRunId`. With no
   * record, `createIfAbsent` makes one, for a run no Bureau start recorded. Any other record is
   * left as it is. `people` is read only when there is something to complete. Never rejects.
   */
  complete(
    runId: string,
    people: () => Promise<Contribution>,
    options?: { readonly createIfAbsent?: boolean; readonly parentRunId?: string | undefined },
  ): Promise<void>;
  /**
   * Adds `people` to a run that is already recorded, before the definition that names them is used.
   * A run with no record stays without one. Rejects when the record cannot be written, so the
   * caller does not go on to use that definition.
   */
  extend(runId: string, people: Contribution): Promise<void>;
  /** Removes the record with the run it describes. Never rejects. */
  forget(runId: string): Promise<void>;
  /** The people a definition's editors are: an agent run's edit is everyone recorded on it. */
  editorContribution(
    editors: readonly DefinitionEditor[] | undefined,
    selfRunId: string,
  ): Promise<Contribution>;
  /** The people the start of run `runId` by `principal` names: nobody when it names nobody. */
  starterContribution(principal: string | undefined, runId: string): Promise<Contribution>;
}

/** A Bureau's contributor records: in its key-value store, or for this process when it has none. */
export function createRunContributorStore(
  kv: ConditionalTextValueStore | undefined,
  diagnose: DiagnosticSink,
): RunContributorStore {
  const store = kv ?? textValueStore(new MemoryStorage());
  const keyOf = (runId: string): string =>
    `${RUN_CONTRIBUTORS_KEY_PREFIX}${encodeURIComponent(runId)}`;
  // No run's key is this: `encodeURIComponent` leaves no `:`.
  const goalKeyOf = (goalRunId: string): string =>
    `${RUN_CONTRIBUTORS_KEY_PREFIX}goal:${encodeURIComponent(goalRunId)}`;

  /** Names nobody: the cause from storage is kept, and no record's content is. */
  const report = (message: string, cause: unknown): void => {
    diagnose({ level: 'error', scope: 'durable-maintenance', message, cause });
  };

  /** The record at `key`: `null` for none, `undefined` for one that cannot be read. */
  async function read(key: string): Promise<StoredRunContributors | null | undefined> {
    const text = await store.get(key);
    return text === null ? null : parseRunContributors(text);
  }

  /**
   * Writes what `next` makes of the record of `runId`, until no other writer came between the read
   * and the write. `next` answers `undefined` to leave the record as it is, `null` to delete it.
   */
  async function write(
    runId: string,
    next: (
      current: StoredRunContributors | null | undefined,
    ) => StoredRunContributors | null | undefined,
  ): Promise<void> {
    const key = keyOf(runId);
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const text = await store.get(key);
      const record = next(text === null ? null : parseRunContributors(text));
      if (record === undefined) return;
      const value = record === null ? null : encodeRunContributors(record);
      if (value === text) return;
      const committed = await store.conditionalBatch(
        [{ key, expectedValue: text }],
        [value === null ? { type: 'delete', key } : { type: 'set', key, value }],
      );
      if (committed) return;
    }
    throw new Error(`The contributor record of run "${runId}" kept changing.`);
  }

  async function resolve(runId: string): Promise<RunContributors> {
    const record = await read(keyOf(runId));
    if (record?.state !== 'complete') return NOT_KNOWN;
    for (const link of record.ancestors ?? []) {
      if (link.runId === runId) return NOT_KNOWN;
      const ancestor = await read(keyOf(link.runId));
      // One that was removed leaves what this run holds of it.
      if (ancestor === null) continue;
      if (
        ancestor === undefined ||
        ancestor.state === 'unknown' ||
        ancestor.generation !== link.generation
      ) {
        return NOT_KNOWN;
      }
    }
    return { known: true, people: record.people };
  }

  /** The records this process is still making, so no read finds one half way. */
  const beginning = new Map<string, Promise<void>>();

  async function contributorsOf(runId: string): Promise<RunContributors> {
    await beginning.get(runId);
    try {
      return await resolve(runId);
    } catch (error) {
      report('Could not read who shaped a run; it reads as not fully known.', error);
      return NOT_KNOWN;
    }
  }

  async function contributionOf(runId: string): Promise<Contribution> {
    const answer = await contributorsOf(runId);
    return answer.known ? answer.people : undefined;
  }

  /** The people of `parentRunId` as they are now, and the links that notice they were added to. */
  async function inherited(
    runId: string,
    parentRunId: string | undefined,
  ): Promise<{ readonly people: Contribution; readonly ancestors: readonly AncestorLink[] }> {
    if (parentRunId === undefined) return { people: [], ancestors: [] };
    if (parentRunId === runId) return { people: undefined, ancestors: [] };
    await beginning.get(parentRunId);
    // Read before the people, so an addition between the two is noticed rather than missed.
    const record = await read(keyOf(parentRunId));
    if (record?.state !== 'complete') return { people: undefined, ancestors: [] };
    const ancestors = [
      { runId: parentRunId, generation: record.generation },
      ...(record.ancestors ?? []),
    ];
    if (ancestors.length > MAXIMUM_ANCESTORS) return { people: undefined, ancestors: [] };
    return { people: await contributionOf(parentRunId), ancestors };
  }

  /**
   * A write that must not fail its caller: a record it could not bring up to date is made unknown,
   * so it never reads as the whole list, and nor does a run started from it.
   */
  async function recording(runId: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      report('Could not record who shaped a run; it reads as not fully known.', error);
      try {
        if ((await store.get(keyOf(runId))) !== null) {
          await store.set(
            keyOf(runId),
            encodeRunContributors({ state: 'unknown', generation: UNWRITABLE_GENERATION }),
          );
        }
      } catch (cause) {
        report('Could not mark the contributor record of a run unknown.', cause);
      }
    }
  }

  return {
    contributorsOf,
    begin(runId, people, parentRunId) {
      // Read before the first await: the caller owns it.
      const own = people === undefined || people instanceof Promise ? people : [...people];
      const earlier = beginning.get(runId);
      const record = async (): Promise<void> => {
        const [mine] = await Promise.all([own, earlier]);
        const from = await inherited(runId, parentRunId);
        const combined = combineContributions(mine, from.people);
        await write(runId, (current) => {
          if (current === null) return recordOf(combined, 0, from.ancestors);
          if (current === undefined || current.state === 'unknown') return undefined;
          // A removed run's id used again starts over, past the generation its children hold.
          if (current.state === 'removed') {
            return recordOf(combined, current.generation + 1, from.ancestors);
          }
          const union = combineContributions(current.people, combined);
          // An instance still waiting for its revision stays waiting.
          if (current.state === 'pending' && union !== undefined) {
            return { state: 'pending', people: union, generation: current.generation };
          }
          return recordOf(
            union,
            current.generation,
            current.state === 'complete' ? current.ancestors : [],
          );
        });
      };
      const work: Promise<void> = recording(runId, record).finally(() => {
        if (beginning.get(runId) === work) beginning.delete(runId);
      });
      beginning.set(runId, work);
      return work;
    },
    async beginGoal(goalRunId, people) {
      const record = recordOf(combineContributions(people), 0);
      try {
        // The goal's own record was just created, so nothing else writes this one.
        await store.set(goalKeyOf(goalRunId), encodeRunContributors(record));
      } catch (error) {
        report('Could not record who started a goal; its runs read as not fully known.', error);
      }
    },
    async goalContribution(goalRunId) {
      try {
        const record = await read(goalKeyOf(goalRunId));
        return record?.state === 'complete' ? record.people : undefined;
      } catch (error) {
        report('Could not read who started a goal.', error);
        return undefined;
      }
    },
    async beginPending(runId, people) {
      const combined = combineContributions(people);
      await recording(runId, () =>
        write(runId, (current) => {
          if (current === null) {
            return combined === undefined
              ? { state: 'unknown', generation: 0 }
              : { state: 'pending', people: combined, generation: 0 };
          }
          // Two starts under one idempotency key may both take the instance for their own, in
          // either order: its people are both of theirs, never only the second's or the first's.
          if (current?.state !== 'pending' && current?.state !== 'complete') return undefined;
          const union = combineContributions(current.people, combined);
          return union === undefined
            ? { state: 'unknown', generation: current.generation }
            : { ...current, people: union };
        }),
      );
    },
    async complete(runId, people, options = {}) {
      const { createIfAbsent = false, parentRunId } = options;
      await recording(runId, async () => {
        const before = await read(keyOf(runId));
        if (before?.state !== 'pending' && !(before === null && createIfAbsent)) return;
        const own = await people();
        const from = await inherited(runId, parentRunId);
        const found = combineContributions(own, from.people);
        await write(runId, (current) => {
          if (current === null) {
            return createIfAbsent ? recordOf(found, 0, from.ancestors) : undefined;
          }
          if (current?.state !== 'pending') return undefined;
          return recordOf(
            combineContributions(current.people, found),
            current.generation,
            from.ancestors,
          );
        });
      });
    },
    async extend(runId, people) {
      const added = people === undefined ? undefined : [...people];
      await beginning.get(runId);
      await write(runId, (current) => {
        if (current?.state !== 'complete') return undefined;
        const union = combineContributions(current.people, added);
        if (union !== undefined && union.length === current.people.length) return undefined;
        return recordOf(union, current.generation + 1, current.ancestors);
      });
    },
    async forget(runId) {
      await beginning.get(runId);
      await recording(runId, () =>
        write(runId, (current) => {
          if (current === null) return undefined;
          return current === undefined || current.generation === 0
            ? null
            : { state: 'removed', generation: current.generation };
        }),
      );
    },
    async editorContribution(editors, selfRunId) {
      if (editors === undefined) return undefined;
      const parts: Contribution[] = [];
      for (const editor of editors) {
        if (editor.by === 'person') parts.push([editor.principal]);
        else if (editor.by === 'deployment') parts.push([]);
        else if (editor.by === 'agent-run' && editor.runId !== selfRunId) {
          parts.push(await contributionOf(editor.runId));
        } else parts.push(undefined);
      }
      return combineContributions(...parts);
    },
    async starterContribution(principal, runId) {
      const editor = editorOfActor(principal);
      if (editor === undefined) return [];
      if (editor.by === 'person') return [editor.principal];
      return editor.runId === runId ? undefined : contributionOf(editor.runId);
    },
  };
}
