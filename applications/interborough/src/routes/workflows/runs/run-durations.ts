/**
 * The times a run's page says, all in the form its step list is drawn in ("3m 10s", "2s", "420ms"),
 * so one page never writes a length of time two ways. The numbers and units of one time never part
 * at the end of a line.
 */
import { formatDuration } from '~/src/lib/format/index.ts';

const SECOND = 1000;

function together(words: string): string {
  return words.replaceAll(' ', '\u00a0');
}

/** How long something that is over took: "3m 10s", or "420ms" under a second. */
export function tookWords(milliseconds: number): string {
  return together(formatDuration(Math.max(0, milliseconds)));
}

/** How long something has gone on, or how far into the run it came: whole seconds from "0s" on. */
export function elapsedWords(milliseconds: number): string {
  return milliseconds < SECOND ? '0s' : tookWords(milliseconds);
}

/** How long a run has waited on a person, in its largest unit only: "40s", "4m", "1h", "2d". */
export function waitingWords(milliseconds: number): string {
  return formatDuration(Math.max(SECOND, milliseconds)).split(' ')[0] ?? '';
}
