/**
 * Which runs and workflow instances took words from an API key while they were under way. One that
 * did counts as one a key began, whoever began it: `runStarter` reads this before the run's own
 * record.
 *
 * One record is kept for each, under `bureau-run-key-words:v1:<encoded run id>`, and it says only
 * that. It is written before the words are admitted, so a process that ends in between leaves a
 * record and no words, never the reverse. Nothing takes it back: it goes when the run's own records
 * do.
 *
 * @module run-key-words
 */
import type { ConditionalTextValueStore } from '@lostgradient/storage';

const RUN_KEY_WORDS_KEY_PREFIX = 'bureau-run-key-words:v1:';

/** The records of one Bureau. */
export interface RunKeyWordsStore {
  /** Records that run `runId` took words from a key. Rejects when it could not be written. */
  record(runId: string): Promise<void>;
  /** Whether run `runId` took words from a key. Rejects when it could not be read. */
  recorded(runId: string): Promise<boolean>;
  /** Removes the record of run `runId`, with the run. */
  forget(runId: string): Promise<void>;
}

/** The records in `store`. */
export function createRunKeyWordsStore(
  store: Pick<ConditionalTextValueStore, 'get' | 'set' | 'delete'>,
): RunKeyWordsStore {
  const keyOf = (runId: string): string => RUN_KEY_WORDS_KEY_PREFIX + encodeURIComponent(runId);
  return {
    record: (runId) => store.set(keyOf(runId), JSON.stringify({ version: 1 })),
    recorded: async (runId) => (await store.get(keyOf(runId))) !== null,
    forget: (runId) => store.delete(keyOf(runId)),
  };
}
