/**
 * What the step a run is on is called, for a row that shows no timeline of its own: the title the
 * step has in the workflow file, as the run page's Steps tab gives it, and never `agent`, the
 * engine's name for the operation every step that asks an agent runs.
 */
import type { WorkflowTimelineEntry } from '@lostgradient/weft';

import {
  getWorkflowRevisionSummary,
  getWorkflowRunHistory,
  listWorkflowVersionLabels,
} from '~/src/lib/workflow-files.ts';
import { documentStepTitles } from '../detail/steps/document-step-titles.ts';
import { stepName } from '../detail/steps/step-presentation.ts';
import { hasWorkflowFile, stepReached, stepsOfVersion } from './run-instance.ts';

/** The run whose step is named. */
export interface CurrentStepRun {
  readonly id: string;
  /** The workflow type the run ran, or `undefined` when its state could not be read. */
  readonly type: string | undefined;
  /** The workflow version the engine recorded the run on. */
  readonly version: string | undefined;
}

/** The Bureau's reads that name a step, replaceable by a plain test fake. */
export interface CurrentStepReads {
  readonly versions: typeof listWorkflowVersionLabels;
  readonly revisions: typeof getWorkflowRevisionSummary;
  readonly history: typeof getWorkflowRunHistory;
}

const READS: CurrentStepReads = {
  versions: listWorkflowVersionLabels,
  revisions: getWorkflowRevisionSummary,
  history: getWorkflowRunHistory,
};

function valueOf<Value>(result: PromiseSettledResult<Value>): Value | undefined {
  return result.status === 'fulfilled' ? result.value : undefined;
}

/**
 * The name of the step `entries` say the run is on, or `undefined` when none is going, or when the
 * step is a workflow file's and the file's title for it could not be read.
 */
export async function currentStepName(
  run: CurrentStepRun,
  entries: readonly WorkflowTimelineEntry[],
  reads: CurrentStepReads = READS,
): Promise<string | undefined> {
  const going = entries.findLast((entry) => entry.status === 'running');
  if (going === undefined) return undefined;
  const { type } = run;
  if (type === undefined || !hasWorkflowFile(type)) {
    return going.documentStep === undefined ? stepName(going).readable : undefined;
  }
  // Only a group or a wait with a time limit is placed by the step the run's history last started.
  const grouped = going.operationType === 'race' || going.operationType === 'parallel';
  const [versions, revisions, history] = await Promise.allSettled([
    reads.versions(type),
    reads.revisions(type),
    grouped ? reads.history(run.id) : undefined,
  ]);
  const steps = stepsOfVersion(
    run.version,
    valueOf(versions) ?? [],
    valueOf(revisions)?.revisions ?? [],
  );
  const reached = stepReached(valueOf(history)?.events ?? []);
  const title = documentStepTitles(entries, steps, reached).get(going.step);
  return title === undefined && going.documentStep !== undefined
    ? undefined
    : stepName(going, title).readable;
}
