/**
 * The partial output of the step an instance is on (row 54m): a step that streams writes its
 * output to a durable stream of the run as it goes, one chunk at a time, and the timeline names the
 * stream (`operationType` "stream", its label the stream's key). The entry for the active step
 * shows the chunks written so far, which grow while the run goes on.
 *
 * Pure, so each rule is a table test and the component only reads and draws.
 */
import type { StreamChunk } from '../detail/streams/stream-chunks-data.ts';

/** The part of an engine timeline entry the stream lookup reads. */
export type StreamedEntry = {
  readonly documentStep?: number | undefined;
  readonly operationType: string;
  readonly operationLabel: string;
};

/**
 * The key of the stream the step `at` (counted from one) writes its output to, or `undefined` when
 * the step writes none.
 */
export function streamKeyOfStep(
  entries: readonly StreamedEntry[] | undefined,
  at: number | null | undefined,
): string | undefined {
  if (entries === undefined || at === null || at === undefined) return undefined;
  const found = entries.find(
    (entry) => entry.documentStep === at - 1 && entry.operationType === 'stream',
  );
  return found === undefined || found.operationLabel === '' ? undefined : found.operationLabel;
}

/** The text one chunk adds: a string as it is, a record's `text` or `delta`; anything else adds none. */
export function textOfChunk(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return '';
  for (const field of ['text', 'delta']) {
    const text: unknown = Reflect.get(value, field);
    if (typeof text === 'string') return text;
  }
  return '';
}

/** What the chunks written so far say, in the order they were written. */
export function partialOutputOf(chunks: readonly StreamChunk[]): string {
  return chunks
    .toSorted((left, right) => left.sequence - right.sequence)
    .map((chunk) => textOfChunk(chunk.value))
    .join('');
}
