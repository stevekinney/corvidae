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

/** The kind of the step at `index`, from zero, among a file's steps in the engine's order. */
function kindAt(ordered: readonly unknown[], index: number): unknown {
  const step = ordered[index];
  return typeof step === 'object' && step !== null ? Reflect.get(step, 'kind') : undefined;
}

/** The indexes of every `map` and `parallel` step the step at `index` is inside. */
function groupsAround(ordered: readonly unknown[], index: number): number[] {
  return ordered.flatMap((candidate, at) => {
    const kind = kindAt(ordered, at);
    if ((kind !== 'map' && kind !== 'parallel') || at >= index) return [];
    return index < at + canonicalSteps([candidate]).length ? [at] : [];
  });
}

/** The steps a branch's own operation, or either side of the race it ran, was recorded under. */
function stepsOfBranch(branch: WorkflowTimelineOperationDetail): number[] {
  return [branch, ...(branch.branches ?? [])].flatMap((detail) => detail.documentStep ?? []);
}

/** The title of the step one branch ran, or `undefined` when it names none. */
export function documentBranchTitle(
  branch: WorkflowTimelineOperationDetail,
  steps: readonly InstanceStep[] | undefined,
): string | undefined {
  const step = stepsOfBranch(branch)[0];
  return steps === undefined || step === undefined ? undefined : instanceStepName(steps, step + 1);
}

/**
 * The step an entry that carries no index of its own stands for. A wait with a time limit is a race
 * whose branch names the step. A group is the one `map` or `parallel` around its branches; groups
 * inside groups leave more than one candidate, and then none is named.
 */
function stepOfCoordinator(
  entry: WorkflowTimelineEntry,
  ordered: readonly unknown[],
): number | undefined {
  const inside = (entry.branches ?? []).flatMap(stepsOfBranch);
  if (entry.operationType === 'race') return inside[0];
  if (entry.operationType !== 'parallel') return undefined;
  const groups = new Set(inside.flatMap((step) => groupsAround(ordered, step)));
  return groups.size === 1 ? [...groups][0] : undefined;
}

/**
 * The titles of `entries`, by each entry's `step` (its key in the list). A step that starts another
 * workflow runs two operations: the check that it may start, which carries the step's index, and the
 * start, which carries none and always comes next. The start has the step's title, and the check says
 * what it comes before.
 */
export function documentStepTitles(
  entries: readonly WorkflowTimelineEntry[],
  steps: readonly InstanceStep[] | undefined,
): ReadonlyMap<number, string> {
  const titles = new Map<number, string>();
  if (steps === undefined) return titles;
  const ordered = canonicalSteps(steps);
  const startsWorkflow = (index: number): boolean => kindAt(ordered, index) === 'workflow';
  for (const [position, entry] of entries.entries()) {
    const before = entries[position - 1]?.documentStep;
    const step =
      entry.documentStep ??
      (entry.operationType === 'child-workflow' && before !== undefined && startsWorkflow(before)
        ? before
        : stepOfCoordinator(entry, ordered));
    const title = step === undefined ? undefined : instanceStepName(steps, step + 1);
    if (step === undefined || title === undefined) continue;
    const check = entry.operationType === 'activity' && startsWorkflow(step);
    titles.set(entry.step, check ? RUN_STEPS_COPY.checkBefore(title) : title);
  }
  return titles;
}
