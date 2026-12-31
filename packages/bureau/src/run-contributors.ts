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
 *   "generation":0},…]` for a run another run started, nearest first, and with `"instance":…` (the
 *   time the engine created it) for a workflow instance, so that a new instance under a used id is
 *   never answered from the old one's record;
 * - `{"version":1,"state":"pending","people":[…],"generation":0}`: a workflow instance whose pinned
 *   revision the engine has not said yet, holding what is known without it;
 * - `{"version":1,"state":"unknown","generation":0}`;
 * - `{"version":1,"state":"removed","generation":1}`, left only for a removed run whose people had
 *   been added to while it ran, so that a run it started before then still reads as not fully known.
 *
 * `generation` rises whenever people are added to a run that is already recorded: by recovery, a
 * signal, an input, a regenerated answer, or a second start under one key. A run started before
 * then, directly or through others, holds the earlier people, so it reads as not fully known.
 *
 * Who started a goal, and whoever changed it since, is kept the same way under
 * `bureau-run-contributors:v1:goal:<encoded goal id>`, which no run's key can be. A goal is never
 * removed, so neither is that record.
 *
 * Who shaped a chat (COR-3235) is kept under `bureau-run-contributors:v1:context:<encoded chat id>`,
 * since a request made for one run carries the earlier messages of others. It is one of:
 *
 * - `{"version":1,"state":"complete","people":[…],"generation":0,"incarnation":"…"}`, answered only
 *   for that incarnation of the chat, so a chat made again under one id starts over;
 * - `{"version":1,"state":"pending","people":[…],"generation":0}`: a chat being made, whose
 *   incarnation the store has not given yet. It reads as not fully known;
 * - `{"version":1,"state":"unknown","generation":0}`.
 *
 * Everyone on a run's record joins its chat's before their words can be in its history, and a run
 * that is not fully known leaves the chat so. A record is complete only when the save that made the
 * chat was recorded, or a fork copied a complete one: a chat with words and no record, as one made
 * before these records or imported, is left unknown. Nobody is ever taken off, and the record goes
 * when the chat is deleted. A subagent's answer adds nobody to its parent's chat.
 *
 * What is not counted: content a run reads back. A parent's record does not name the editors of a
 * subagent whose output returns to it, and a workflow step's does not name the agents of earlier
 * steps; the child or step is judged on its own full set. A review decision (who approves a step)
 * is not counted.
 *
 * What is not recorded, so a caller must cover it before it relies on `known: true`: steering a
 * session (`contexts.steer`: model, effort, permission mode, pause), and calls a host relays
 * straight to Weft (signal, bulk signal, start-or-signal, update).
 *
 * Waiting. No write here waits for another write still under way, so records cannot wait for each
 * other. A record still being written is read as not known by whatever inherits from it, and what
 * inherits it is stored as not known. What is waited for: a launch or a change awaits its own
 * write; {@link RunContributorStore.contributorsOf} (the host's read) and `forget` await the
 * writes under way for the run they name. A caller may also write a run above before its own (a
 * workflow instance before its step or child, and each run above an instance, to a fixed depth).
 * That is another write it makes itself, against storage and the engine, not a wait on one under
 * way. Writes need no order among themselves: each is conditional on what it read, and a change
 * that finds no record yet leaves it not known, which the first write then keeps.
 *
 * A record that could neither be brought up to date nor marked not known is remembered by this
 * process only, and marked when the storage answers again. A process that ends before then leaves
 * the record as it was written, without whoever that write would have added.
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
import { ANONYMOUS_LOCAL_OWNER } from './owner-of-record';
import { createRunKeyWordsStore, type RunKeyWordsStore } from './run-key-words';

const RUN_CONTRIBUTORS_KEY_PREFIX = 'bureau-run-contributors:v1:';

/** The most people a run records. One more reads as not fully known, never as a shorter list. */
const MAXIMUM_RUN_CONTRIBUTORS = 64;

/** The most runs that may have started one another above a run. */
const MAXIMUM_ANCESTORS = 64;

/** The generation a record takes when it could not be brought up to date: no link holds it. */
const UNWRITABLE_GENERATION = 2 ** 40;

/** The record a change leaves where it finds none yet, which a first write never replaces. */
const NOTHING_TO_ADD_TO: StoredRunContributors = { state: 'unknown', generation: 0 };

/** How many times a write that lost to another writer is read and tried again. */
const WRITE_ATTEMPTS = 64;

/**
 * The answer for a run. `known: true` with an empty list means that nobody was named, and is never
 * permission.
 */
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
      readonly instance?: number | undefined;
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
    ...(record.state === 'complete' && record.instance !== undefined
      ? { instance: record.instance }
      : {}),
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
  const record = exactRecord(value, [
    'version',
    'state',
    'people',
    'generation',
    'ancestors',
    'instance',
  ]);
  if (record === undefined || record.get('version') !== 1) return undefined;
  const state = record.get('state');
  const generation = record.get('generation');
  if (!isGeneration(generation)) return undefined;
  const carries = record.has('ancestors') || record.has('instance');
  if (state === 'unknown' || state === 'removed') {
    return record.has('people') || carries ? undefined : { state, generation };
  }
  const people = record.get('people');
  if ((state !== 'complete' && state !== 'pending') || !isPeople(people)) return undefined;
  if (state === 'pending') return carries ? undefined : { state, people, generation };
  const ancestors = record.has('ancestors') ? parseAncestors(record.get('ancestors')) : [];
  const instance = record.get('instance');
  if (ancestors === undefined || (record.has('instance') && !isGeneration(instance))) {
    return undefined;
  }
  return recordOf(people, generation, ancestors, instance as number | undefined);
}

type StoredChatContributors =
  | {
      readonly state: 'complete';
      readonly people: readonly string[];
      readonly generation: number;
      readonly incarnation: string;
    }
  | { readonly state: 'pending'; readonly people: readonly string[]; readonly generation: number }
  | { readonly state: 'unknown'; readonly generation: number };

function encodeChatContributors(record: StoredChatContributors): string {
  const { state, generation } = record;
  if (record.state === 'unknown') return JSON.stringify({ version: 1, state, generation });
  return JSON.stringify({
    version: 1,
    state,
    people: record.people,
    generation,
    ...(record.state === 'complete' ? { incarnation: record.incarnation } : {}),
  });
}

/** A stored chat record, or `undefined` when `text` is not one this release reads. */
function parseChatContributors(text: string): StoredChatContributors | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const record = exactRecord(value, ['version', 'state', 'people', 'generation', 'incarnation']);
  if (record === undefined || record.get('version') !== 1) return undefined;
  const state = record.get('state');
  const generation = record.get('generation');
  if (!isGeneration(generation)) return undefined;
  if (state === 'unknown') {
    return record.has('people') || record.has('incarnation') ? undefined : { state, generation };
  }
  const people = record.get('people');
  if (!isPeople(people)) return undefined;
  if (state === 'pending') {
    return record.has('incarnation') ? undefined : { state, people, generation };
  }
  const incarnation = record.get('incarnation');
  if (state !== 'complete' || typeof incarnation !== 'string' || incarnation === '') {
    return undefined;
  }
  return { state, people, generation, incarnation };
}

/** `current` with `people` added, or `undefined` when nothing would change. */
function addingToChat(
  current: Exclude<StoredChatContributors, { state: 'unknown' }>,
  people: Contribution,
): StoredChatContributors | undefined {
  const union = combineContributions(current.people, people);
  if (union === undefined) return { state: 'unknown', generation: current.generation + 1 };
  if (union.length === current.people.length) return undefined;
  return { ...current, people: union, generation: current.generation + 1 };
}

/** The record of a chat that is being made and has no words yet. */
function openingChat(people: Contribution, generation: number): StoredChatContributors {
  return people === undefined
    ? { state: 'unknown', generation }
    : { state: 'pending', people, generation };
}

/** A chat with words and no record: left not known, which no later write undoes. */
const UNRECORDED_CHAT: StoredChatContributors = { state: 'unknown', generation: 0 };

/** The incarnation the chat has now, or `undefined` when there is no such chat. */
type ChatIncarnation = () => Promise<string | undefined>;

/** Reads the incarnation of chat `chatId` from `sessions`, which a host may not have. */
export function chatIncarnationFrom(
  sessions:
    | {
        load(id: string): Promise<{ readonly incarnation?: string | undefined } | null | undefined>;
      }
    | undefined,
  chatId: string,
): ChatIncarnation {
  return async () => {
    const session = await sessions?.load(chatId);
    return session?.incarnation;
  };
}

/** A chat as a run that is about to write in it read it. */
interface ChatBeforeRun {
  readonly incarnation?: string | undefined;
  readonly conversationHistory: { readonly ids: readonly unknown[] };
}

/**
 * Everyone who shaped each chat (COR-3235). Someone is added before anything of theirs is in the
 * chat's history, and nobody is ever taken off. Every write here rejects when the chat could be left
 * reading as complete without whom it adds.
 */
interface ChatContributorStore {
  /** Before the first words of a chat that has none. */
  open(chatId: string, people: Contribution, current: ChatIncarnation): Promise<void>;
  /** After the save that made the chat: its opened record is now that incarnation's. */
  seal(chatId: string, incarnation: string): Promise<void>;
  /**
   * Before words reach a chat that has some. A chat with no record is left one that is not known.
   * `writer` is the incarnation the words are for; a later body of the same id is left alone.
   */
  add(
    chatId: string,
    people: Contribution,
    writer: string | undefined,
    current: ChatIncarnation,
  ): Promise<void>;
  /**
   * After a fork: the copy takes the people of its source, read after the history was copied. A
   * source whose record is not complete for the incarnation forked leaves the copy not known.
   */
  copy(
    source: { readonly chatId: string; readonly incarnation: string },
    copy: { readonly chatId: string; readonly incarnation: string },
  ): Promise<void>;
  /** Everyone who shaped the chat of that incarnation, or that they are not fully known. */
  contributorsOf(chatId: string, incarnation: string): Promise<RunContributors>;
  /**
   * Whether the chat was opened by {@link open} for first words it does not hold yet, by people
   * who are all known: it has not been sealed by a save.
   */
  opened(chatId: string): Promise<boolean>;
  /** As {@link contributorsOf}, or `undefined` for a chat that nothing was ever recorded for. */
  recorded(chatId: string, incarnation: string): Promise<RunContributors | undefined>;
  /** Removes the record with the chat it describes. Never rejects. */
  forget(chatId: string, incarnation: string): Promise<void>;
}

/** A complete record of `people`, or the unknown one when they are not all known. */
function recordOf(
  people: Contribution,
  generation: number,
  ancestors: readonly AncestorLink[] = [],
  instance?: number,
): StoredRunContributors {
  return people === undefined
    ? { state: 'unknown', generation }
    : {
        state: 'complete',
        people,
        generation,
        ...(ancestors.length === 0 ? {} : { ancestors }),
        ...(instance === undefined ? {} : { instance }),
      };
}

/**
 * What the record `current` becomes when `people` are added to it, or `undefined` when nothing
 * would change. The one place people join a record: people added to a complete one advance its
 * generation, so that a run started from it before then reads as not fully known.
 */
function adding(
  current: StoredRunContributors | null | undefined,
  people: Contribution,
): StoredRunContributors | undefined {
  if (current?.state !== 'complete' && current?.state !== 'pending') return undefined;
  const union = combineContributions(current.people, people);
  if (union !== undefined && union.length === current.people.length) return undefined;
  // Nothing was started from a pending record.
  if (current.state === 'pending') {
    return union === undefined
      ? { state: 'unknown', generation: current.generation }
      : { ...current, people: union };
  }
  return recordOf(union, current.generation + 1, current.ancestors, current.instance);
}

/** The contributor records of one Bureau. Every write is conditional on what it read. */
export interface RunContributorStore {
  readonly chats: ChatContributorStore;
  /** Which runs took words from an API key. A run's record goes when its contributor record does. */
  readonly keyWords: Pick<RunKeyWordsStore, 'record' | 'recorded'>;
  /**
   * What run `runId`'s record holds now, read without waiting for a write under way: each writer
   * passes its own addition on once it has made it.
   */
  recordedContribution(runId: string): Promise<Contribution>;
  /** Everyone who shaped run `runId`, or that they are not fully known. Never rejects. */
  contributorsOf(runId: string): Promise<RunContributors>;
  /**
   * Records `people` for run `runId`, and everyone recorded on `parentRunId` as it is now. A run
   * already recorded keeps its people and gains these. Never rejects: a run never fails to start
   * because this write failed, and it then reads as not fully known.
   *
   * A launch that may not wait passes the people as they are still being read and does not await:
   * the host's read of this run waits for the write, and a run that inherits from it before then
   * is not known.
   */
  begin(
    runId: string,
    people: Contribution | Promise<Contribution>,
    parentRunId?: string,
  ): Promise<void>;
  /** Records who started goal `goalRunId`, as its record is made. Never rejects. */
  beginGoal(goalRunId: string, people: Contribution): Promise<void>;
  /** Adds whoever changes goal `goalRunId`, before the change is written. Never rejects. */
  joinGoal(goalRunId: string, people: Contribution): Promise<void>;
  /** The people recorded for goal `goalRunId`, or `undefined` when they are not known. */
  goalContribution(goalRunId: string): Promise<Contribution>;
  /**
   * Records what is known of a workflow instance before its pinned revision is, to be completed by
   * {@link complete}. Never rejects.
   *
   * With no `instance`, the engine holds nothing under `runId` yet: a record already there is some
   * other run's, so it becomes unknown. With the engine's creation time of the instance this start
   * made, a record of an earlier one starts over. Answers whether this call made the record, so
   * that a refused start removes only what it made.
   */
  beginPending(runId: string, people: Contribution, instance?: number): Promise<boolean>;
  /**
   * Completes the pending record of `runId`, the instance the engine created at `instance`, with
   * `people` and the people of `parentRunId`. With no record, or one of an earlier instance,
   * `createIfAbsent` makes one, for a run no Bureau start recorded; without it the record of an
   * earlier instance becomes unknown. `people` is read only when there is something to complete.
   * Never rejects.
   */
  complete(
    runId: string,
    people: () => Promise<Contribution>,
    options: {
      readonly instance: number;
      readonly createIfAbsent?: boolean;
      readonly parentRunId?: string | undefined;
    },
  ): Promise<void>;
  /**
   * Adds `people` to a run that is already going, before whatever they sent or saved reaches it;
   * `undefined` when they cannot all be named. A run with no record yet is left one that is not
   * known. Never rejects: a record that cannot be written reads as not fully known.
   *
   * `existingOnly` leaves a run with no record without one, for recovery: it reaches a run that is
   * only starting, whose first write is still to come.
   */
  join(
    runId: string,
    people: Contribution | Promise<Contribution>,
    options?: { readonly existingOnly?: boolean },
  ): Promise<void>;
  /**
   * Who somebody nobody names is: the one person of an install that has one, since a key is always
   * named, and otherwise `undefined`, so not fully known.
   */
  unnamedContribution(): Contribution;
  /**
   * The people `actor` adds by changing a run that is already going: {@link unnamedContribution}
   * for one that names nobody in particular.
   */
  changeContribution(actor: string | undefined, runId: string): Promise<Contribution>;
  /** Removes the record with the run it describes. Never rejects. */
  forget(runId: string): Promise<void>;
  /**
   * Puts run `runId` and chat `chatId` on each other's records, before the run's words are saved
   * there: the run's people join the chat, and the chat's join the run, which is sent what they
   * wrote. `before` is the chat as read, and one with no words yet is opened, to be sealed once
   * saved. Rejects when the chat could be left reading as complete without whom it should hold.
   */
  joinChat(
    runId: string,
    chatId: string,
    before: ChatBeforeRun | null | undefined,
    current: ChatIncarnation,
  ): Promise<void>;
  /**
   * Removes the records of runs that are gone. One is removed only when `exists` has answered no
   * on two passes at least `graceMilliseconds` apart, so no run still being started is taken, it is
   * not waiting for its instance, and no other record was started from it.
   */
  reconcile(input: {
    readonly now: number;
    readonly graceMilliseconds: number;
    readonly exists: (runId: string) => Promise<boolean>;
  }): Promise<void>;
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
  /** Whether only one person may use the workspace, asked at each change. */
  onePerson: () => boolean = () => false,
): RunContributorStore {
  const store = kv ?? textValueStore(new MemoryStorage());
  const keyWords = createRunKeyWordsStore(store);
  const keyOf = (runId: string): string =>
    `${RUN_CONTRIBUTORS_KEY_PREFIX}${encodeURIComponent(runId)}`;
  // No run's key is this: `encodeURIComponent` leaves no `:`.
  const goalKeyOf = (goalRunId: string): string =>
    `${RUN_CONTRIBUTORS_KEY_PREFIX}goal:${encodeURIComponent(goalRunId)}`;

  /** Names nobody: the cause from storage is kept, and no record's content is. */
  const report = (message: string, cause: unknown): void => {
    diagnose({ level: 'error', scope: 'durable-maintenance', message, cause });
  };

  /** The keys of records that could not be brought up to date, nor marked so. */
  const unwritten = new Map<string, unknown>();

  /** Whether the record at `key` is behind, marking it so in storage if storage answers now. */
  async function behind(key: string): Promise<boolean> {
    if (!unwritten.has(key)) return false;
    try {
      await store.set(key, markedBehind);
      unwritten.delete(key);
    } catch (error) {
      report('Could not mark a contributor record unknown.', error);
    }
    return true;
  }
  const markedBehind = encodeRunContributors({
    state: 'unknown',
    generation: UNWRITABLE_GENERATION,
  });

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
    await writeKey(keyOf(runId), next);
  }

  async function writeKey(
    key: string,
    next: (
      current: StoredRunContributors | null | undefined,
    ) => StoredRunContributors | null | undefined,
  ): Promise<void> {
    await changeText(key, async (text) => {
      const record = next(text === null ? null : parseRunContributors(text));
      if (record === undefined) return undefined;
      return record === null ? null : encodeRunContributors(record);
    });
  }

  /** `next` answers the text to store, `null` to delete, `undefined` to leave the key alone. */
  async function changeText(
    key: string,
    next: (text: string | null) => Promise<string | null | undefined>,
  ): Promise<void> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const text = await store.get(key);
      const value = await next(text);
      if (value === undefined || value === text) return;
      const committed = await store.conditionalBatch(
        [{ key, expectedValue: text }],
        [value === null ? { type: 'delete', key } : { type: 'set', key, value }],
      );
      if (committed) return;
    }
    throw new Error(`The contributor record at "${key}" kept changing.`);
  }

  async function resolve(runId: string): Promise<RunContributors> {
    if (await behind(keyOf(runId))) return NOT_KNOWN;
    const record = await read(keyOf(runId));
    if (record?.state !== 'complete') return NOT_KNOWN;
    for (const link of record.ancestors ?? []) {
      if (link.runId === runId || (await behind(keyOf(link.runId)))) return NOT_KNOWN;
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

  /** The runs this process is writing a record of, each until all of those writes end. */
  const beginning = new Map<string, { writes: number; done: PromiseWithResolvers<void> }>();

  /** What is stored of run `runId`, read without waiting for anything being written. */
  async function stored(runId: string): Promise<RunContributors> {
    try {
      return await resolve(runId);
    } catch (error) {
      report('Could not read who shaped a run; it reads as not fully known.', error);
      return NOT_KNOWN;
    }
  }

  async function contributorsOf(runId: string): Promise<RunContributors> {
    await beginning.get(runId)?.done.promise;
    return stored(runId);
  }

  /** What another run's record takes from run `runId`: nothing known while that is being written. */
  async function contributionOf(runId: string): Promise<Contribution> {
    if (beginning.has(runId)) return undefined;
    const answer = await stored(runId);
    return answer.known ? answer.people : undefined;
  }

  /** The people of `parentRunId` as they are now, and the links that notice they were added to. */
  async function inherited(
    runId: string,
    parentRunId: string | undefined,
  ): Promise<{ readonly people: Contribution; readonly ancestors: readonly AncestorLink[] }> {
    if (parentRunId === undefined) return { people: [], ancestors: [] };
    if (parentRunId === runId) return { people: undefined, ancestors: [] };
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
  async function recording(key: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      report('Could not record who shaped a run; it reads as not fully known.', error);
      unwritten.set(key, error);
      await behind(key);
    }
  }

  /** Writes the record of `runId`, noted as being written until this and any other write end. */
  async function writing(runId: string, work: () => Promise<void>): Promise<void> {
    const entry = beginning.get(runId) ?? { writes: 0, done: Promise.withResolvers<void>() };
    beginning.set(runId, entry);
    entry.writes += 1;
    try {
      await recording(keyOf(runId), work);
    } finally {
      entry.writes -= 1;
      if (entry.writes === 0) {
        beginning.delete(runId);
        entry.done.resolve();
      }
    }
  }

  /** Adds `people` to the record at `key`, or leaves it not known when there is none yet. */
  async function add(key: string, people: Contribution, existingOnly = false): Promise<void> {
    await writeKey(key, (current) => {
      if (current !== null) return adding(current, people);
      return existingOnly ? undefined : NOTHING_TO_ADD_TO;
    });
  }

  /** The records seen with no run, and when each was first seen so. */
  const absentSince = new Map<string, number>();

  /** Which of the records at `keys` may go: those of runs long gone that nothing links to. */
  async function removable(
    keys: readonly string[],
    input: Parameters<RunContributorStore['reconcile']>[0],
  ): Promise<ReadonlyMap<string, string>> {
    const candidates = new Map<string, string>();
    const linked = new Set<string>();
    const seen = new Set<string>();
    for (const key of keys) {
      const text = await store.get(key);
      if (text === null) continue;
      const record = parseRunContributors(text);
      if (record?.state === 'complete') {
        for (const link of record.ancestors ?? []) linked.add(link.runId);
      }
      const runId = decodeURIComponent(key.slice(RUN_CONTRIBUTORS_KEY_PREFIX.length));
      // A pending record's instance may not exist yet.
      if (record?.state === 'pending' || beginning.has(runId) || (await input.exists(runId))) {
        continue;
      }
      seen.add(runId);
      const since = absentSince.get(runId) ?? input.now;
      absentSince.set(runId, since);
      if (input.now - since >= input.graceMilliseconds) candidates.set(runId, text);
    }
    for (const runId of absentSince.keys()) if (!seen.has(runId)) absentSince.delete(runId);
    for (const runId of linked) candidates.delete(runId);
    return candidates;
  }

  // No run's or goal's key is this: `encodeURIComponent` leaves no `:`.
  const chatKeyOf = (chatId: string): string =>
    `${RUN_CONTRIBUTORS_KEY_PREFIX}context:${encodeURIComponent(chatId)}`;

  /** Changes the record of a chat: `null` none yet, `undefined` one this release cannot read. */
  async function changeChat(
    chatId: string,
    next: (
      current: StoredChatContributors | null | undefined,
    ) => Promise<StoredChatContributors | null | undefined>,
  ): Promise<void> {
    const key = chatKeyOf(chatId);
    await recording(key, () =>
      changeText(key, async (text) => {
        const record = await next(text === null ? null : parseChatContributors(text));
        if (record === undefined) return undefined;
        return record === null ? null : encodeChatContributors(record);
      }),
    );
  }

  /**
   * As {@link changeChat}, rejecting when the record could be left short of whom it should hold:
   * one that is, or can still be sealed, complete, and could not be marked not known. With no such
   * record the chat reads as not known whatever becomes of this process.
   */
  async function mustChangeChat(...change: Parameters<typeof changeChat>): Promise<void> {
    const key = chatKeyOf(change[0]);
    // An earlier write that was lost is marked first, so it refuses nothing once storage is back.
    if (unwritten.has(key)) await behind(key);
    await changeChat(...change);
    if (!unwritten.has(key)) return;
    const text = await store.get(key);
    const left = text === null ? undefined : parseChatContributors(text);
    if (left !== undefined && left.state !== 'unknown') {
      throw new Error('Who shaped the chat could not be recorded.', { cause: unwritten.get(key) });
    }
  }

  const chats: ChatContributorStore = {
    open(chatId, people, current) {
      const added = people === undefined ? undefined : [...people];
      return mustChangeChat(chatId, async (record) => {
        if (record === null) return openingChat(added, 0);
        if (record === undefined || record.state === 'unknown') return undefined;
        if (record.state === 'pending' || record.incarnation === (await current())) {
          return addingToChat(record, added);
        }
        // What a body of this id that is gone left behind.
        return openingChat(added, record.generation + 1);
      });
    },
    seal(chatId, incarnation) {
      return mustChangeChat(chatId, async (record) =>
        record?.state === 'pending' && incarnation !== ''
          ? { ...record, state: 'complete', incarnation }
          : undefined,
      );
    },
    add(chatId, people, writer, current) {
      const added = people === undefined ? undefined : [...people];
      return mustChangeChat(chatId, async (record) => {
        if (record === null) {
          const now = await current();
          if (now === undefined || (writer !== undefined && now !== writer)) return undefined;
          return UNRECORDED_CHAT;
        }
        if (record === undefined || record.state === 'unknown') return undefined;
        if (record.state === 'complete' && writer !== undefined && record.incarnation !== writer) {
          return undefined;
        }
        return addingToChat(record, added);
      });
    },
    async copy(source, { chatId, incarnation }) {
      const taken = await chats.contributorsOf(source.chatId, source.incarnation);
      const added = taken.known ? taken.people : undefined;
      await mustChangeChat(chatId, async (record) => {
        if (record === null) {
          return added === undefined
            ? UNRECORDED_CHAT
            : { state: 'complete', people: added, generation: 0, incarnation };
        }
        if (record === undefined || record.state === 'unknown') return undefined;
        return record.state === 'complete' && record.incarnation === incarnation
          ? addingToChat(record, added)
          : { state: 'unknown', generation: record.generation + 1 };
      });
    },
    async contributorsOf(chatId, incarnation) {
      try {
        if (await behind(chatKeyOf(chatId))) return NOT_KNOWN;
        const text = await store.get(chatKeyOf(chatId));
        const record = text === null ? undefined : parseChatContributors(text);
        return record?.state === 'complete' && record.incarnation === incarnation
          ? { known: true, people: record.people }
          : NOT_KNOWN;
      } catch (error) {
        report('Could not read who shaped a chat; it reads as not fully known.', error);
        return NOT_KNOWN;
      }
    },
    async opened(chatId) {
      try {
        if (await behind(chatKeyOf(chatId))) return false;
        const text = await store.get(chatKeyOf(chatId));
        return text !== null && parseChatContributors(text)?.state === 'pending';
      } catch (error) {
        report('Could not read who shaped a chat; it reads as not fully known.', error);
        return false;
      }
    },
    async recorded(chatId, incarnation) {
      try {
        const none =
          !(await behind(chatKeyOf(chatId))) && (await store.get(chatKeyOf(chatId))) === null;
        if (none) return undefined;
      } catch (error) {
        report('Could not read who shaped a chat; it reads as not fully known.', error);
        return NOT_KNOWN;
      }
      return chats.contributorsOf(chatId, incarnation);
    },
    forget(chatId, incarnation) {
      return changeChat(chatId, async (record) =>
        record === undefined ||
        record?.state === 'unknown' ||
        (record?.state === 'complete' && record.incarnation === incarnation)
          ? null
          : undefined,
      );
    },
  };

  return {
    chats,
    keyWords,
    async recordedContribution(runId) {
      const answer = await stored(runId);
      return answer.known ? answer.people : undefined;
    },
    contributorsOf,
    async joinChat(runId, chatId, before, current) {
      const people = await this.recordedContribution(runId);
      if (before === null || before === undefined || before.conversationHistory.ids.length === 0) {
        await chats.open(chatId, people, current);
        return;
      }
      await chats.add(chatId, people, before.incarnation, current);
      const written = await chats.contributorsOf(chatId, before.incarnation ?? '');
      await this.join(runId, written.known ? written.people : undefined);
    },
    begin(runId, people, parentRunId) {
      // Read before the first await: the caller owns it.
      const own = people === undefined || people instanceof Promise ? people : [...people];
      return writing(runId, async () => {
        const mine = await own;
        const from = await inherited(runId, parentRunId);
        const combined = combineContributions(mine, from.people);
        await write(runId, (current) => {
          if (current === null) return recordOf(combined, 0, from.ancestors);
          // A removed run's id used again starts over, past the generation its children hold.
          if (current?.state === 'removed') {
            return recordOf(combined, current.generation + 1, from.ancestors);
          }
          return adding(current, combined);
        });
      });
    },
    join(runId, people, { existingOnly = false } = {}) {
      const added = people === undefined || people instanceof Promise ? people : [...people];
      return writing(runId, async () => add(keyOf(runId), await added, existingOnly));
    },
    async joinGoal(goalRunId, people) {
      const added = people === undefined ? undefined : [...people];
      const key = goalKeyOf(goalRunId);
      await recording(key, () => add(key, added));
    },
    async beginGoal(goalRunId, people) {
      const record = recordOf(combineContributions(people), 0);
      const key = goalKeyOf(goalRunId);
      // The goal exists before this, so an edit may have come first: what it left stays.
      await recording(key, () =>
        writeKey(key, (current) => (current === null ? record : undefined)),
      );
    },
    async goalContribution(goalRunId) {
      try {
        if (await behind(goalKeyOf(goalRunId))) return undefined;
        const record = await read(goalKeyOf(goalRunId));
        return record?.state === 'complete' ? record.people : undefined;
      } catch (error) {
        report('Could not read who started a goal.', error);
        return undefined;
      }
    },
    async beginPending(runId, people, instance) {
      const combined = combineContributions(people);
      const startingAt = (generation: number): StoredRunContributors =>
        combined === undefined
          ? { state: 'unknown', generation }
          : { state: 'pending', people: combined, generation };
      let made = false;
      await recording(keyOf(runId), () =>
        write(runId, (current) => {
          made = current === null;
          if (current === null) return startingAt(0);
          if (current === undefined) return undefined;
          if (instance === undefined) {
            return current.state === 'unknown'
              ? undefined
              : { state: 'unknown', generation: current.generation + 1 };
          }
          // Two starts under one idempotency key may both take the instance for their own, in
          // either order: its people are both of theirs, never only the second's or the first's.
          if (
            current.state === 'pending' ||
            (current.state === 'complete' && current.instance === instance)
          ) {
            return adding(current, combined);
          }
          // What an earlier instance under this id left.
          return current.state === 'unknown' ? undefined : startingAt(current.generation + 1);
        }),
      );
      return made;
    },
    async complete(runId, people, options) {
      const { instance, createIfAbsent = false, parentRunId } = options;
      await recording(keyOf(runId), async () => {
        const before = await read(keyOf(runId));
        if (before === undefined || before?.state === 'unknown') return;
        if (before === null && !createIfAbsent) return;
        if (before?.state === 'complete' && before.instance === instance) return;
        if (before?.state === 'removed' && !createIfAbsent) return;
        // A record of an earlier instance under this id, and nothing to tell this one's from.
        if (before?.state === 'complete' && !createIfAbsent) {
          await write(runId, (current) =>
            current?.state === 'complete' && current.instance !== instance
              ? { state: 'unknown', generation: current.generation + 1 }
              : undefined,
          );
          return;
        }
        const own = await people();
        const from = await inherited(runId, parentRunId);
        const found = combineContributions(own, from.people);
        await write(runId, (current) => {
          if (current === null) {
            return createIfAbsent ? recordOf(found, 0, from.ancestors, instance) : undefined;
          }
          if (current?.state === 'pending') {
            return recordOf(
              combineContributions(current.people, found),
              current.generation,
              from.ancestors,
              instance,
            );
          }
          if (current?.state === 'unknown' || current === undefined) return undefined;
          if (current.state === 'complete' && current.instance === instance) return undefined;
          return createIfAbsent
            ? recordOf(found, current.generation + 1, from.ancestors, instance)
            : undefined;
        });
      });
    },
    unnamedContribution: () => (onePerson() ? [ANONYMOUS_LOCAL_OWNER] : undefined),
    async changeContribution(actor, runId) {
      const editor = editorOfActor(actor);
      if (editor === undefined) return this.unnamedContribution();
      if (editor.by === 'person') return [editor.principal];
      // A run that changes itself brings nobody it does not hold already.
      return editor.runId === runId ? [] : contributionOf(editor.runId);
    },
    async reconcile(input) {
      // A goal's or a chat's record has a `:` past the prefix, which no run's key does.
      const listed = await store.list(RUN_CONTRIBUTORS_KEY_PREFIX);
      const keys = listed.filter(
        (key) => !key.slice(RUN_CONTRIBUTORS_KEY_PREFIX.length).includes(':'),
      );
      for (const [runId, text] of await removable(keys, input)) {
        const key = keyOf(runId);
        await store.conditionalBatch([{ key, expectedValue: text }], [{ type: 'delete', key }]);
        await keyWords.forget(runId);
        absentSince.delete(runId);
      }
    },
    async forget(runId) {
      await beginning.get(runId)?.done.promise;
      await recording(keyOf(runId), () =>
        write(runId, (current) => {
          if (current === null) return undefined;
          return current === undefined || current.generation === 0
            ? null
            : { state: 'removed', generation: current.generation };
        }),
      );
      try {
        await keyWords.forget(runId);
      } catch (error) {
        report('Could not remove the record that a run took words from a key.', error);
      }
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
