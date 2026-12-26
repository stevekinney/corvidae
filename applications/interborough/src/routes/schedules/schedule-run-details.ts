/**
 * What a run of a schedule says beyond its status, read for the rows of the Runs list that need
 * it (COR-2018, the runs timeline of `ScheduleDetail`): whether a person started it with Run now,
 * the step a failed run stopped at and what it said, and the step a run that is going is on. Each
 * part is read on its own, so a read that fails leaves the others, and the row says what it knows.
 */
import type { HttpClient, WorkflowTimelineEntry } from '@lostgradient/weft';
import type { QueryKey } from '@tanstack/svelte-query';

import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { oneLine } from '~/src/lib/one-line.ts';
import {
  getScheduleProvenance,
  type WorkflowScheduleProvenanceClient,
} from '~/src/routes/workflows/detail/workflow-observability.ts';
import { fetchWorkflowTimeline } from '~/src/routes/workflows/detail/workflow-timeline-data.ts';
import { currentStepName } from '~/src/routes/workflows/runs/current-step-name.ts';

/** What the rows of the Runs list read of one run. */
export type RunDetail = {
  /** Whether a person started it with Run now rather than the cadence. */
  readonly manual: boolean;
  /** The one-based step a failed run stopped at, when the engine said. */
  readonly failedStep?: number | undefined;
  /** What the failed run said, in one line. */
  readonly message?: string | undefined;
  /** What the step a run that is going is on is called. */
  readonly currentStep?: string | undefined;
};

/** The reads a run's detail takes off the client, narrowed so a plain test fake can satisfy them. */
export type RunDetailClient = {
  readonly operations: Pick<
    HttpClient['operations'],
    'weft.workflows.get' | 'weft.workflows.timeline.get'
  >;
} & WorkflowScheduleProvenanceClient;

export function runDetailQueryKey(runId: string): QueryKey {
  return ['schedules', 'run-detail', runId] as const;
}

/** A workflow file's own count of its steps, which a pause between tries is not one of, leads. */
function stepOf(entry: Pick<WorkflowTimelineEntry, 'step' | 'stepIndex' | 'documentStep'>): number {
  return (entry.documentStep ?? entry.stepIndex ?? entry.step) + 1;
}

/** Reads what the rows of the Runs list say of one run. `nameStep` names the step it is on. */
export async function fetchRunDetail(
  client: RunDetailClient,
  runId: string,
  nameStep: typeof currentStepName = currentStepName,
): Promise<RunDetail> {
  const [provenance, state, timeline] = await Promise.allSettled([
    getScheduleProvenance(client, runId),
    client.operations['weft.workflows.get']({ workflowId: runId }),
    fetchWorkflowTimeline(client, runId),
  ]);
  const manual = provenance.status === 'fulfilled' && provenance.value?.manual === true;
  const entries = timeline.status === 'fulfilled' ? timeline.value : [];
  const error = state.status === 'fulfilled' ? (state.value?.error ?? undefined) : undefined;
  const failed = entries.findLast((entry) => entry.status === 'failed');
  const read = state.status === 'fulfilled' ? state.value : undefined;
  const currentStep = await nameStep(
    { id: runId, type: read?.type, version: read?.versionTuple?.workflowVersion },
    entries,
  );
  return {
    manual,
    ...(failed === undefined ? {} : { failedStep: stepOf(failed) }),
    ...(error === undefined || error === '' ? {} : { message: oneLine(error) }),
    ...(currentStep === undefined ? {} : { currentStep }),
  };
}

/**
 * The second line of a run's row: how it started and where it is or where it stopped, each a
 * sentence ("Started with Run now. Current step: Collect merged changes", "At step 2: GitHub didn't
 * answer", under the word Failed). A run that went as the cadence says and finished well has nothing to add.
 */
export function runDetailLine(
  detail: RunDetail | undefined,
  status: 'running' | 'failed' | 'other',
): string | undefined {
  if (detail === undefined) return undefined;
  const parts: string[] = [];
  if (detail.manual) parts.push(SCHEDULE_COPY.detail.runs.startedWith(SCHEDULE_COPY.detail.runNow));
  if (status === 'running' && detail.currentStep !== undefined) {
    parts.push(SCHEDULE_COPY.detail.runs.currentStep(detail.currentStep));
  }
  if (status === 'failed') {
    const failure = [
      ...(detail.failedStep === undefined
        ? []
        : [SCHEDULE_COPY.detail.runs.failedAtStep(detail.failedStep)]),
      ...(detail.message === undefined ? [] : [detail.message]),
    ];
    if (failure.length > 0) parts.push(failure.join(': '));
  }
  return parts.length === 0 ? undefined : parts.join('. ');
}
