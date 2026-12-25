/**
 * What the steps of a workflow file's run are called in its timeline: the title each step has in the
 * file, never the engine's name for the operation it ran. Every step that asks an agent runs the
 * same `agent` activity, so without its title each of them reads "Agent".
 *
 * An entry is matched to its step by `documentStep`, the index the engine recorded it under, which is
 * how the Bureau names the step a run failed at. An entry no step can be named for has no title here
 * and keeps the engine's name, as every entry of a code workflow does.
 */
import type { WorkflowTimelineEntry, WorkflowTimelineOperationDetail } from '@lostgradient/weft';

import { RUN_STEPS_COPY } from '~/src/application/copy/runs.ts';
import {
  canonicalSteps,
  instanceStepName,
  type InstanceStep,
  type InstanceTimelineNames,
} from '../../runs/run-instance.ts';

/** One field of the step at `index`, from zero, among a file's steps in the engine's order. */
function fieldAt(ordered: readonly unknown[], index: number, field: string): unknown {
  const step = ordered[index];
  return typeof step === 'object' && step !== null ? Reflect.get(step, field) : undefined;
}

/** The indexes of every `map` and `parallel` step the step at `index` is inside. */
function groupsAround(ordered: readonly unknown[], index: number): number[] {
  return ordered.flatMap((candidate, at) => {
    const kind = fieldAt(ordered, at, 'kind');
    if ((kind !== 'map' && kind !== 'parallel') || at >= index) return [];
    return index < at + canonicalSteps([candidate]).length ? [at] : [];
  });
}

/** The only one of `steps`, or `undefined` when there are none or several to choose from. */
function onlyOne(steps: readonly number[]): number | undefined {
  return steps.length === 1 ? steps[0] : undefined;
}

/**
 * Every step that starts the workflow called `workflow`. The engine records no index for a start,
 * only the workflow's name, so several steps can fit one start.
 */
function stepsStarting(ordered: readonly unknown[], workflow: string): number[] {
  return ordered.flatMap((_, at) =>
    fieldAt(ordered, at, 'kind') === 'workflow' && fieldAt(ordered, at, 'workflow') === workflow
      ? [at]
      : [],
  );
}

/** The steps a branch's own operation, or either side of the race it ran, can stand for. */
function stepsOfBranch(
  branch: WorkflowTimelineOperationDetail,
  ordered: readonly unknown[],
): number[] {
  return [branch, ...(branch.branches ?? [])].flatMap(
    (detail) =>
      detail.documentStep ??
      (detail.operationType === 'child-workflow'
        ? stepsStarting(ordered, detail.operationLabel)
        : []),
  );
}

/**
 * The title of step `index`, for an operation of `operationType`. The one activity a step that starts
 * another workflow runs is the check that it may start, which says what it comes before.
 */
function titleOf(
  steps: readonly InstanceStep[],
  ordered: readonly unknown[],
  index: number,
  operationType: string,
): string | undefined {
  const title = instanceStepName(steps, index + 1);
  return title !== undefined &&
    operationType === 'activity' &&
    fieldAt(ordered, index, 'kind') === 'workflow'
    ? RUN_STEPS_COPY.checkBefore(title)
    : title;
}

/** The title of the step one branch ran, or `undefined` when it names none. */
export function documentBranchTitle(
  branch: WorkflowTimelineOperationDetail,
  steps: readonly InstanceStep[] | undefined,
): string | undefined {
  if (steps === undefined) return undefined;
  const ordered = canonicalSteps(steps);
  const step = onlyOne(stepsOfBranch(branch, ordered));
  return step === undefined ? undefined : titleOf(steps, ordered, step, branch.operationType);
}

/**
 * The step an entry that carries no index of its own stands for. A wait with a time limit is a race
 * whose branch names the step. A group is the one `map` or `parallel` around its branches; groups
 * inside groups leave more than one candidate, and then none is named. The engine records the
 * branches when the entry settles, so one that is still going, or was when the run ended, has none:
 * it is placed by `reached`, the step the run's history last started, which is one of its branches.
 */
function stepOfCoordinator(
  entry: WorkflowTimelineEntry,
  ordered: readonly unknown[],
  reached: number | undefined,
): number | undefined {
  if (entry.operationType !== 'race' && entry.operationType !== 'parallel') return undefined;
  const inside =
    entry.branches?.flatMap((branch) => stepsOfBranch(branch, ordered)) ??
    (reached === undefined ? [] : [reached]);
  if (entry.operationType === 'race') {
    return inside.find((step) => fieldAt(ordered, step, 'kind') === 'await-signal');
  }
  const groups = new Set(inside.flatMap((step) => groupsAround(ordered, step)));
  return onlyOne([...groups]);
}

/**
 * The step an entry stands for. A step that starts another workflow runs two operations: the check
 * that it may start, which carries the step's index, and the start, which carries none and always
 * comes next.
 */
function stepOfEntry(
  entry: WorkflowTimelineEntry,
  before: WorkflowTimelineEntry | undefined,
  ordered: readonly unknown[],
  reached: number | undefined,
): number | undefined {
  if (entry.documentStep !== undefined) return entry.documentStep;
  if (entry.operationType !== 'child-workflow') return stepOfCoordinator(entry, ordered, reached);
  const checked = before?.documentStep;
  return checked !== undefined && fieldAt(ordered, checked, 'kind') === 'workflow'
    ? checked
    : onlyOne(stepsStarting(ordered, entry.operationLabel));
}

/**
 * Whether two entries are one operation. An operation that was open when the engine restarted is
 * issued again as a later entry under the same `stepIndex`, and the earlier one is left as it was.
 */
function sameOperation(one: WorkflowTimelineEntry, other: WorkflowTimelineEntry): boolean {
  return (
    one.stepIndex !== undefined &&
    one.stepIndex === other.stepIndex &&
    one.operationType === other.operationType
  );
}

/**
 * The file's step each of `entries` stands for, counted from zero, by the entry's `step` (its key in
 * the list). `reachedAt` is the step the run's history last started, counted from one. An entry that
 * is no step of the file, or could be several, is left out.
 */
function documentSteps(
  entries: readonly WorkflowTimelineEntry[],
  ordered: readonly unknown[],
  reachedAt: number | null | undefined,
): ReadonlyMap<number, number> {
  const found = new Map<number, number>();
  const reached = reachedAt === undefined || reachedAt === null ? undefined : reachedAt - 1;
  for (const [position, issued] of entries.entries()) {
    // An operation issued more than once is named by its last entry, the one that has its branches.
    const last = entries.findLastIndex((other) => other === issued || sameOperation(other, issued));
    const entry = entries[last] ?? issued;
    const before = operationBefore(entries, position);
    // The step last started says where the run is, which is its last entry and no earlier one.
    const here = last === entries.length - 1 ? reached : undefined;
    const step = stepOfEntry(entry, before, ordered, here);
    if (step !== undefined) found.set(issued.step, step);
  }
  return found;
}

/** The entry before the one at `position` that is another operation. */
function operationBefore(
  entries: readonly WorkflowTimelineEntry[],
  position: number,
): WorkflowTimelineEntry | undefined {
  const issued = entries[position];
  if (issued === undefined) return undefined;
  return entries.slice(0, position).findLast((other) => !sameOperation(other, issued));
}

/**
 * The number of each of `entries`, by its `step`: the one the rest of the app means by "failed at
 * step 2". In a workflow file's run that is the step's place in the file, so every try of a step has
 * its number, and a pause between tries has none. A code workflow has no file, and a step's number is
 * its durable step's, as on the schedule that started it.
 */
export function stepNumbers(
  entries: readonly WorkflowTimelineEntry[],
  names: InstanceTimelineNames | undefined,
  ofFile: boolean,
): ReadonlyMap<number, number> {
  const steps = ofFile
    ? documentSteps(entries, canonicalSteps(names?.steps ?? []), names?.reachedAt)
    : new Map(
        entries.flatMap((entry) =>
          entry.stepIndex === undefined ? [] : [[entry.step, entry.stepIndex] as const],
        ),
      );
  return new Map([...steps].map(([key, index]) => [key, index + 1]));
}

/**
 * Which try of its step each of `entries` is, by its `step`, from the second on. The engine keeps a
 * try that failed and adds the next one as a later entry of the same step. An entry a restart left
 * behind never failed, and the check before a step's workflow is another operation, so neither is a
 * try. Only a workflow file's run gives the tries of a step one number to be known by.
 */
export function tryNumbers(
  entries: readonly WorkflowTimelineEntry[],
  numbers: ReadonlyMap<number, number>,
  ofFile: boolean,
): ReadonlyMap<number, number> {
  const tries = new Map<number, number>();
  if (!ofFile) return tries;
  const failed = new Map<string, number>();
  for (const entry of entries) {
    const number = numbers.get(entry.step);
    if (number === undefined) continue;
    const operation = `${String(number)} ${entry.operationType}`;
    const before = failed.get(operation) ?? 0;
    if (before > 0) tries.set(entry.step, before + 1);
    if (entry.status === 'failed' || entry.status === 'timed-out')
      failed.set(operation, before + 1);
  }
  return tries;
}

/**
 * Whether the entry at `position` of a workflow file's run is the pause the engine takes after a
 * failed try: a sleep that is no step of the file. A sleep the file asks for carries its step.
 */
function isPause(entries: readonly WorkflowTimelineEntry[], position: number): boolean {
  const entry = entries[position];
  const before = operationBefore(entries, position);
  return (
    entry?.operationType === 'sleep' &&
    entry.documentStep === undefined &&
    (before?.status === 'failed' || before?.status === 'timed-out')
  );
}

/**
 * The try each pause follows, both by `step`. A pause is no step: the list shows it under the try
 * that failed. Only a workflow file's run has them.
 */
export function pausesAfterTries(
  entries: readonly WorkflowTimelineEntry[],
  ofFile: boolean,
): ReadonlyMap<number, number> {
  const pauses = new Map<number, number>();
  if (!ofFile) return pauses;
  for (const [position, entry] of entries.entries()) {
    const before = operationBefore(entries, position);
    if (before !== undefined && isPause(entries, position)) pauses.set(entry.step, before.step);
  }
  return pauses;
}

/**
 * How many steps `entries` are, counted as their `numbers` count them: every try of a step is that
 * one step. The pauses between tries are not among them (`pausesAfterTries`).
 */
export function countSteps(
  entries: readonly WorkflowTimelineEntry[],
  numbers: ReadonlyMap<number, number>,
): number {
  const numbered = new Set(entries.flatMap((entry) => numbers.get(entry.step) ?? []));
  const others = entries.filter((entry) => !numbers.has(entry.step));
  return numbered.size + others.length;
}

/** How many tries `entries` are. An entry a restart left behind is the same try as its next one. */
export function countTries(
  entries: readonly WorkflowTimelineEntry[],
  numbers: ReadonlyMap<number, number>,
  tries: ReadonlyMap<number, number>,
): number {
  const numbered = new Set(
    entries.flatMap((entry) => {
      const number = numbers.get(entry.step);
      return number === undefined
        ? []
        : [`${String(number)} ${String(tries.get(entry.step) ?? 1)}`];
    }),
  );
  return numbered.size + entries.filter((entry) => !numbers.has(entry.step)).length;
}

/**
 * The titles of `entries`, by each entry's `step` (its key in the list). `reachedAt` is the step the
 * run's history last started, counted from one. The pause the engine takes after a failed try is no
 * step of the file, and says what it is.
 */
export function documentStepTitles(
  entries: readonly WorkflowTimelineEntry[],
  steps: readonly InstanceStep[] | undefined,
  reachedAt?: number | null,
): ReadonlyMap<number, string> {
  const titles = new Map<number, string>();
  if (steps === undefined) return titles;
  const ordered = canonicalSteps(steps);
  const found = documentSteps(entries, ordered, reachedAt);
  for (const [position, entry] of entries.entries()) {
    const step = found.get(entry.step);
    const title = isPause(entries, position)
      ? RUN_STEPS_COPY.beforeNextTry
      : step === undefined
        ? undefined
        : titleOf(steps, ordered, step, entry.operationType);
    if (title !== undefined) titles.set(entry.step, title);
  }
  return titles;
}
