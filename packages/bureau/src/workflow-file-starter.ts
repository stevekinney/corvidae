/**
 * What whoever last saved a workflow file or switched it on counts as, when that is not a person
 * ({@link RunStarter}). A workflow that the file's own schedule or plugin trigger starts belongs to
 * them.
 *
 * One record is kept for each content such a writer saved or switched on, under
 * `bureau-workflow-starter:v1:<encoded workflow id>:<digest of the content>`. It is written before
 * the file is, so no file of theirs is without it, and it is removed as a person saves that content
 * or switches it on. A content with no record is a person's, and so is one that a hand on the disk
 * wrote. Neither the file nor any answer about it holds the record.
 *
 * @module workflow-file-starter
 */
import { MemoryStorage, type TextValueStore, textValueStore } from '@lostgradient/storage';

import { definitionDigest } from './definition-editor';
import { isRunStarter, type RunStarter } from './run-starter';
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
   * Records who saves workflow `id` as `content`, or switches it on; a person leaves no record.
   * Resolves how to put back what was there, for a file that is then not written. Rejects when it
   * cannot be saved, and the file is then not to be written.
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

function parseStarter(text: string): WorkflowFileStarter {
  const value: unknown = JSON.parse(text);
  const field = (name: string): unknown =>
    typeof value === 'object' && value !== null && Object.hasOwn(value, name)
      ? Reflect.get(value, name)
      : undefined;
  const startedBy = field('startedBy');
  const at = field('at');
  if (field('version') !== 1 || !isRunStarter(startedBy) || typeof at !== 'number') {
    throw new Error('The record of who last wrote a workflow file is not readable');
  }
  return { startedBy, at };
}

/** Whether a stored record already says `startedBy`; one that can't be read says nothing. */
function saysAlready(text: string, startedBy: RunStarter): boolean {
  try {
    return parseStarter(text).startedBy === startedBy;
  } catch {
    return false;
  }
}

/** The records in `store`, or, without one, in this process. */
export function createWorkflowFileStarters(options: {
  readonly store?: Pick<TextValueStore, 'get' | 'set' | 'delete'> | undefined;
  readonly now: () => number;
}): WorkflowFileStarters {
  const store = options.store ?? textValueStore(new MemoryStorage());
  const keyOf = (id: string, content: WorkflowRevisionContent): string =>
    `${WORKFLOW_FILE_STARTER_KEY_PREFIX}${encodeURIComponent(id)}:${contentDigestOf(content)}`;
  return {
    async read(id, content) {
      const text = await store.get(keyOf(id, content));
      return text === null ? undefined : parseStarter(text);
    },
    async save(id, content, startedBy) {
      const key = keyOf(id, content);
      const before = await store.get(key);
      if (startedBy === undefined) {
        if (before === null) return async () => {};
        await store.delete(key);
      } else if (before !== null && saysAlready(before, startedBy)) {
        return async () => {};
      } else {
        await store.set(key, JSON.stringify({ version: 1, startedBy, at: options.now() }));
      }
      return () => (before === null ? store.delete(key) : store.set(key, before));
    },
  };
}
