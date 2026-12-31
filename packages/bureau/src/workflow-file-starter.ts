/**
 * What whoever last saved a workflow file or switched it on counts as, when that is not a person
 * ({@link RunStarter}). A workflow that the file's own schedule or plugin trigger starts belongs to
 * them.
 *
 * One record is kept for each content such a writer saved or switched on, under
 * `bureau-workflow-starter:v1:<encoded workflow id>:<digest of the content>`. A content with no
 * record is a person's, and so is one that a hand on the disk wrote. Neither the file nor any answer
 * about it holds the record.
 *
 * Two hosts can save the same content at once, and either can stop at any point. So a key's record
 * is written before its file and is never taken back, which at most leaves a content a key's until a
 * person changes the file to it or switches it on: pausing and resuming clears a record, and so does
 * saving something else and going back, but saving the same content again does not. A person's save
 * takes a record away only once their file is written, and only the one they marked: every write puts
 * a `mark` of its own on the record, and a key's puts one before its file and another after it, so a
 * key's in between stays.
 *
 * The first of a key's two marks adds its save to those still `writing`, and the second takes it
 * out. A person's save that finds one there leaves the content the key's and empties the list, because that file can yet
 * land after theirs, from a host that stops before its second mark. Switching it on once more makes
 * it the person's. Only a file that lands after both of those, from a host that then stops, counts
 * as a person's though a key wrote it.
 *
 * @module workflow-file-starter
 */
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';

import { definitionDigest } from './definition-editor';
import { isRunStarter, nearerToAKey, type RunStarter } from './run-starter';
import type { WorkflowRevisionContent } from './workflow-revision-ledger';

const WORKFLOW_FILE_STARTER_KEY_PREFIX = 'bureau-workflow-starter:v1:';

/** What a file's record says. */
export interface WorkflowFileStarter {
  readonly startedBy: RunStarter;
  /** Epoch milliseconds since when the content is theirs. */
  readonly at: number;
}

/** The records of one Bureau. */
export interface WorkflowFileStarters {
  /**
   * The record of `content` of workflow `id`, or `undefined` when it is a person's. Rejects when the
   * record cannot be read, which could be a key's.
   */
  read(id: string, content: WorkflowRevisionContent): Promise<WorkflowFileStarter | undefined>;
  /**
   * Records who is about to save workflow `id` as `content`, or to switch it on. Resolves what is
   * left to record once the file is written, which is not to be called for one that is not. Rejects
   * when it cannot be saved, and the file is then not to be written.
   */
  save(
    id: string,
    content: WorkflowRevisionContent,
    startedBy: RunStarter | undefined,
  ): Promise<() => Promise<void>>;
}

/** The digest of what a file does and when. Its title is no part of it. */
function contentDigestOf(content: WorkflowRevisionContent): string {
  return definitionDigest({ ...content, title: null });
}

/** Whether two contents of a workflow file do the same. */
export function filesDoTheSame(
  one: WorkflowRevisionContent,
  other: WorkflowRevisionContent,
): boolean {
  return contentDigestOf(one) === contentDigestOf(other);
}

/** A stored record that does not say who last wrote the file, however often it is read. */
class WorkflowWriterUnreadableError extends Error {
  readonly code = 'workflow-writer-unreadable';
  constructor() {
    super('The record of who last wrote a workflow file is not readable');
    this.name = 'WorkflowWriterUnreadableError';
  }
}

function parseStarter(text: string): WorkflowFileStarter {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new WorkflowWriterUnreadableError();
  }
  const field = (name: string): unknown =>
    typeof value === 'object' && value !== null && Object.hasOwn(value, name)
      ? Reflect.get(value, name)
      : undefined;
  const startedBy = field('startedBy');
  const at = field('at');
  if (field('version') !== 1 || !isRunStarter(startedBy) || typeof at !== 'number') {
    throw new WorkflowWriterUnreadableError();
  }
  return { startedBy, at };
}

/** A record as a write finds and leaves it. */
interface FoundStarter extends WorkflowFileStarter {
  /** The saves, not by a person, that said their file is on its way and nothing since. */
  readonly writing: readonly string[];
}

/** A stored record as a new write finds it: one that can't be read may be a key's, from any time. */
function foundStarter(text: string): FoundStarter {
  try {
    const starter = parseStarter(text);
    const writing: unknown = Reflect.get(JSON.parse(text) as object, 'writing');
    return { ...starter, writing: Array.isArray(writing) ? writing.map(String) : [] };
  } catch {
    return { startedBy: 'api-key', at: 0, writing: [] };
  }
}

/** The text of a record, which no other write of it has. */
function marked({ startedBy, at, writing }: FoundStarter): string {
  const mark = crypto.randomUUID();
  const unfinished = writing.length === 0 ? {} : { writing };
  return JSON.stringify({ version: 1, startedBy, at, ...unfinished, mark });
}

/** The records in `store`, or, without one, in this process. */
export function createWorkflowFileStarters(options: {
  readonly store?: Pick<ConditionalTextValueStore, 'get' | 'conditionalBatch'> | undefined;
  readonly now: () => number;
}): WorkflowFileStarters {
  const store = options.store ?? textValueStore(new MemoryStorage());
  const keyOf = (id: string, content: WorkflowRevisionContent): string =>
    `${WORKFLOW_FILE_STARTER_KEY_PREFIX}${encodeURIComponent(id)}:${contentDigestOf(content)}`;

  /** Puts `next` in the place of `current`, or takes it away; `false` when that is not there. */
  const replace = (key: string, current: string | null, next: string | undefined) =>
    store.conditionalBatch(
      [{ key, expectedValue: current }],
      [next === undefined ? { type: 'delete', key } : { type: 'set', key, value: next }],
    );

  return {
    async read(id, content) {
      const text = await store.get(keyOf(id, content));
      return text === null ? undefined : parseStarter(text);
    },
    async save(id, content, startedBy) {
      const key = keyOf(id, content);
      const save = crypto.randomUUID();
      for (;;) {
        const current = await store.get(key);
        const found = current === null ? undefined : foundStarter(current);
        // Until the file is written, the content belongs to whichever of the two is nearer to a key.
        const until = nearerToAKey(found?.startedBy, startedBy);
        // A person's save of a content that no record names.
        if (until === undefined) return async () => {};
        // The time stays: a run of this content that began since then is still theirs.
        const at = found?.at ?? options.now();
        const others = found?.writing ?? [];
        const writing = startedBy === undefined ? others : [...others, save];
        const mark = marked({ startedBy: until, at, writing });
        // Another write came first: what it left is what this one goes on from.
        if (!(await replace(key, current, mark))) continue;
        // The file of another save may still come, so the content stays with the nearer to a key.
        const after = others.length > 0 ? until : startedBy;
        const left = startedBy === undefined ? [] : others;
        return async () => {
          const ended = after && marked({ startedBy: after, at, writing: left });
          if (await replace(key, mark, ended)) return;
          // Another write put its mark on the record since, which a person's save leaves alone.
          if (startedBy === undefined) return;
          for (;;) {
            const latest = await store.get(key);
            const other = latest === null ? undefined : foundStarter(latest);
            const next = marked({
              startedBy: nearerToAKey(other?.startedBy, startedBy) ?? startedBy,
              at: Math.min(other?.at ?? at, at),
              writing: (other?.writing ?? []).filter((one) => one !== save),
            });
            if (await replace(key, latest, next)) return;
          }
        };
      }
    },
  };
}
