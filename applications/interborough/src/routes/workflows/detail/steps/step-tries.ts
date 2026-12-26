/**
 * The tries of a step that was tried more than once, which the list puts under one heading: the
 * heading says once what they share, and each try's row says only what is its own.
 */
import type { WorkflowTimelineEntry } from '@lostgradient/weft';

import { formatDuration } from '~/src/lib/format/index.ts';
import { stepErrorSentence } from './step-contents.ts';

/**
 * The tries among `shown` that follow each other in the list, two or more to a step, in order. `tries`
 * says which entries are a second try or later (`tryNumbers`).
 */
export function groupTries(
  shown: readonly WorkflowTimelineEntry[],
  numbers: ReadonlyMap<number, number>,
  tries: ReadonlyMap<number, number>,
): readonly (readonly WorkflowTimelineEntry[])[] {
  const runs: WorkflowTimelineEntry[][] = [];
  for (const entry of shown) {
    const run = runs.at(-1);
    const above = run?.at(-1);
    const again =
      above !== undefined &&
      tries.has(entry.step) &&
      numbers.get(above.step) === numbers.get(entry.step);
    if (run !== undefined && again) run.push(entry);
    else runs.push([entry]);
  }
  return runs.filter((run) => run.length > 1);
}

/** A step with more tries than this shows its latest ones, and the rest when they are asked for. */
const FOLDED_FROM = 5;
const LATEST = 3;

/** The earlier tries of `group` that its heading stands for until a person asks to see them. */
export function earlierTries(
  group: readonly WorkflowTimelineEntry[],
): readonly WorkflowTimelineEntry[] {
  return group.length < FOLDED_FROM ? [] : group.slice(0, -LATEST);
}

/** Why the tries failed, when all that did gave the same reason; the open try has its own. */
export function sharedReason(group: readonly WorkflowTimelineEntry[]): string | undefined {
  const reasons = new Set(
    group
      .filter((entry) => entry.status === 'failed' || entry.status === 'timed-out')
      .map((entry) =>
        entry.outputSummary === undefined ? '' : stepErrorSentence(entry.outputSummary),
      ),
  );
  const [reason] = reasons;
  return reasons.size === 1 && reason !== '' ? reason : undefined;
}

/** How long the engine waited between tries, as the shortest and longest wait, each in words. */
export interface WaitsBetween {
  readonly shortest: string;
  readonly longest: string;
}

/** `waits` are the finished pauses between the tries. */
export function waitsBetween(waits: readonly WorkflowTimelineEntry[]): WaitsBetween | undefined {
  const lengths = waits.flatMap((wait) => wait.duration ?? []);
  if (lengths.length === 0) return undefined;
  return {
    shortest: formatDuration(Math.min(...lengths)),
    longest: formatDuration(Math.max(...lengths)),
  };
}

/** From the start of the first try to the end of the last, or `undefined` when that is not kept. */
export function spanOfTries(
  group: readonly WorkflowTimelineEntry[],
  elapsed: number | undefined,
): number | undefined {
  const first = group[0];
  const last = group.at(-1);
  const took = elapsed ?? last?.duration;
  return first === undefined || last === undefined || took === undefined
    ? undefined
    : Math.max(0, last.timestamp + took - first.timestamp);
}
