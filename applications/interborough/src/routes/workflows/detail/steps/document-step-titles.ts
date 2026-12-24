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
import { canonicalSteps, instanceStepName, type InstanceStep } from '../../runs/run-instance.ts';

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

/**
 * The step that starts the workflow called `workflow`, when just one does. The engine records no
 * index for a start, only the workflow's name.
 */
function stepStarting(ordered: readonly unknown[], workflow: string): number | undefined {
  const starting = ordered.flatMap((_, at) =>
    fieldAt(ordered, at, 'kind') === 'workflow' && fieldAt(ordered, at, 'workflow') === workflow
      ? [at]
      : [],
  );
  return starting.length === 1 ? starting[0] : undefined;
}

/** The steps a branch's own operation, or either side of the race it ran, was recorded under. */
function stepsOfBranch(
  branch: WorkflowTimelineOperationDetail,
  ordered: readonly unknown[],
): number[] {
  return [branch, ...(branch.branches ?? [])].flatMap(
    (detail) =>
      detail.documentStep ??
      (detail.operationType === 'child-workflow'
        ? (stepStarting(ordered, detail.operationLabel) ?? [])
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
  const step = stepsOfBranch(branch, ordered)[0];
  return step === undefined ? undefined : titleOf(steps, ordered, step, branch.operationType);
}

/**
 * The step an entry that carries no index of its own stands for. A wait with a time limit is a race
 * whose branch names the step. A group is the one `map` or `parallel` around its branches; groups
 * inside groups leave more than one candidate, and then none is named. The engine records the
 * branches when the entry settles, so one still going is placed by `reached`, the step the run's
 * history last started, which is one of its branches.
 */
function stepOfCoordinator(
  entry: WorkflowTimelineEntry,
  ordered: readonly unknown[],
  reached: number | undefined,
): number | undefined {
  if (entry.operationType !== 'race' && entry.operationType !== 'parallel') return undefined;
  const going = entry.status === 'running' && entry.branches === undefined;
  const inside = going
    ? reached === undefined
      ? []
      : [reached]
    : (entry.branches ?? []).flatMap((branch) => stepsOfBranch(branch, ordered));
  if (entry.operationType === 'race') {
    return inside.find((step) => fieldAt(ordered, step, 'kind') === 'await-signal');
  }
  const groups = new Set(inside.flatMap((step) => groupsAround(ordered, step)));
  return groups.size === 1 ? [...groups][0] : undefined;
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
    : stepStarting(ordered, entry.operationLabel);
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
  const reached = reachedAt === undefined || reachedAt === null ? undefined : reachedAt - 1;
  for (const [position, entry] of entries.entries()) {
    const before = entries[position - 1];
    const step = stepOfEntry(entry, before, ordered, reached);
    const pause =
      step === undefined &&
      entry.operationType === 'sleep' &&
      before?.documentStep !== undefined &&
      before.status === 'failed';
    const title = pause
      ? RUN_STEPS_COPY.beforeNextTry
      : step === undefined
        ? undefined
        : titleOf(steps, ordered, step, entry.operationType);
    if (title !== undefined) titles.set(entry.step, title);
  }
  return titles;
}
