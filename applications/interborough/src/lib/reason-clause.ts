/**
 * A reason said as one of a run's facts or inside a line ("failed at step 2 of 4", then "the check
 * timed out"): its first letter is lower-cased when its first word is a plain capitalised word, one
 * capital and then lower-case letters, other than "I". A proper noun or an acronym with a capital
 * inside it ("GitHub", "HTTP") keeps its case, as does a reason that starts with anything else.
 * Used by the Runs list's line two and the run page's header.
 */
export function reasonClause(reason: string): string {
  const trimmed = reason.trim();
  const first = /^\p{L}+/u.exec(trimmed)?.[0];
  if (first === undefined || first === 'I') return trimmed;
  if (!/^\p{Lu}\p{Ll}+$/u.test(first)) return trimmed;
  return `${trimmed.charAt(0).toLocaleLowerCase()}${trimmed.slice(1)}`;
}
