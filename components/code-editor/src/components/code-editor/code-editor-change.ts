/** One replacement that turns a document into another. */
export interface TextChange {
  /** Offset where the replaced text starts, in the old document. */
  from: number;
  /** Offset where the replaced text ends, in the old document. */
  to: number;
  /** The text that takes its place. */
  insert: string;
}

/** Line breaks as CodeMirror and a `textarea` hold them. */
export function normalizeLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Whether `index` falls between the two halves of a surrogate pair. */
function splitsPair(text: string, index: number): boolean {
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/**
 * The smallest single replacement that turns `previous` into `next`, or `undefined` when they are
 * equal. The unchanged start is taken first, so an ambiguous insertion lands as late as it can and
 * leaves a cursor before it where it was.
 */
export function minimalChange(previous: string, next: string): TextChange | undefined {
  if (previous === next) return undefined;
  const shortest = Math.min(previous.length, next.length);
  let start = 0;
  while (start < shortest && previous[start] === next[start]) start += 1;
  if (splitsPair(previous, start) || splitsPair(next, start)) start -= 1;
  let end = 0;
  while (
    end < shortest - start &&
    previous[previous.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end += 1;
  }
  if (splitsPair(previous, previous.length - end) || splitsPair(next, next.length - end)) end -= 1;
  return { from: start, to: previous.length - end, insert: next.slice(start, next.length - end) };
}
