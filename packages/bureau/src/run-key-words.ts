/**
 * Which runs and workflow instances count as one a key began for a reason their own record does not
 * hold: one that took words from an API key while it was under way, whoever began it, and an
 * instance that a workflow file's own schedule fired, when a key last wrote that file or switched it
 * on. `runStarter` reads this before the run's own record.
 *
 * One record is kept for each, under `bureau-run-key-words:v1:<encoded run id>`, and it says only
 * that, or that the value is `a2a` for a file such a run last wrote. It is written before the words
 * are admitted, or the instance does anything, so a process that ends in between leaves a record and
 * no words, never the reverse. Nothing takes it back: it goes when the run's own records do.
 *
 * @module run-key-words
 */
import type { ConditionalTextValueStore } from '@lostgradient/storage';

import type { RunStarter } from './run-starter';

const RUN_KEY_WORDS_KEY_PREFIX = 'bureau-run-key-words:v1:';

/** The records of one Bureau. */
export interface RunKeyWordsStore {
  /** Records that run `runId` counts as begun so. Rejects when it could not be written. */
  record(runId: string, startedBy: RunStarter): Promise<void>;
  /** What run `runId` counts as, or `undefined` without a record. Rejects when it can't be read. */
  recorded(runId: string): Promise<RunStarter | undefined>;
  /** Removes the record of run `runId`, with the run. */
  forget(runId: string): Promise<void>;
}

const KEY_RECORD = JSON.stringify({ version: 1 });
const A2A_RECORD = JSON.stringify({ version: 1, startedBy: 'a2a' });

/** The records in `store`. */
export function createRunKeyWordsStore(
  store: Pick<ConditionalTextValueStore, 'get' | 'set' | 'delete'>,
): RunKeyWordsStore {
  const keyOf = (runId: string): string => RUN_KEY_WORDS_KEY_PREFIX + encodeURIComponent(runId);
  return {
    record: (runId, startedBy) =>
      store.set(keyOf(runId), startedBy === 'a2a' ? A2A_RECORD : KEY_RECORD),
    recorded: async (runId) => {
      const stored = await store.get(keyOf(runId));
      if (stored === null) return undefined;
      // Any other text is a key's record, as one that says nothing more is.
      return stored === A2A_RECORD ? 'a2a' : 'api-key';
    },
    forget: (runId) => store.delete(keyOf(runId)),
  };
}
