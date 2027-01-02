/**
 * Reading what Bureau stored about one failed run and explaining it (COR-2532, COR-2543): the one
 * path `bureau.tasks.explain` and the `tasks-explain` agent tool both take, so the operation, the
 * tool, the Run page, the CLI and the failure explanation panel give one answer. It is the part
 * after the caller has been let in to the run: who may read a run is the operation's and the
 * tool's own check, never decided here.
 *
 * @module run-failure-read
 */

import {
  isUpstreamHttpFailure,
  type FailureCategory,
  type UpstreamHttpFailure,
  type WorkflowState,
  type WorkflowTimelineEntry,
} from '@lostgradient/weft';

import {
  classifyAgentRunFailure,
  explainRunFailure,
  isModelStep,
  workerEndingCode,
  type RunFailureExplanation,
  type RunFailureStep,
  type RunVerdict,
  type WorkflowFailureStep,
} from './run-failure-explanation.ts';
import { failedStepTries } from './run-timeline.ts';
import { truncateFailureText } from './task-failure.ts';
import type { TaskView } from './task-registry.ts';
import { workflowFileStepsInCanonicalOrder } from './workflow-file.ts';
import type { WorkflowRevisionSteps } from './workflow-review-waits.ts';
import { failedStepIndexOf } from './workflow-run-retry.ts';

/** What the engine holds of a run that the explanation reads. */
interface RunFailureState {
  readonly status: string;
  readonly failureCategory?: FailureCategory | null | undefined;
  readonly errorCode?: string | undefined;
  readonly upstreamFailure?: UpstreamHttpFailure | undefined;
  readonly failedStep?: RunFailureStep | undefined;
  /** The run's engine type and the Weft revision it is pinned to, which name the steps it ran. */
  readonly type: string;
  readonly workflowVersion: string;
}

/** The part of the engine's `state` the explanation reads, or `undefined` for a run it does not hold. */
export function runFailureStateOf(
  state: WorkflowState | null | undefined,
): RunFailureState | undefined {
  return state === null || state === undefined
    ? undefined
    : {
        status: state.status,
        failureCategory: state.failureCategory,
        errorCode: state.errorCode,
        upstreamFailure: state.upstreamFailure,
        failedStep: state.failedStep,
        type: state.type,
        workflowVersion: state.versionTuple.workflowVersion,
      };
}

/** What {@link readRunFailure} reads about a run, for a caller already let in to it. */
export interface RunFailureReads {
  /** The engine's state of the run, or `undefined` for a Bureau with no durable engine or no such run. */
  readonly runState: (runId: string) => Promise<RunFailureState | undefined>;
  /** The engine's timeline of the run, or `undefined` for a Bureau with no durable engine. */
  readonly runTimeline: (runId: string) => Promise<readonly WorkflowTimelineEntry[] | undefined>;
  /**
   * The steps as written, titles included, of the workflow revision an instance ran, or `undefined`
   * when no file or saved version is that revision.
   */
  readonly revisionSteps: (
    type: string,
    workflowVersion: string,
  ) => Promise<WorkflowRevisionSteps | undefined>;
  /** The host's code for why a step on the run's paired Worker ended, or `undefined` for none. */
  readonly workerReason: (runId: string) => Promise<string | undefined>;
  /** The guardrails that fired in the run, read from the audit trail. */
  readonly runVerdicts: (
    runId: string,
    kind: 'agent' | 'workflow',
  ) => Promise<readonly RunVerdict[]>;
}

/** The run to explain: an agent run with its task, or an instance of a workflow file. */
export type RunToExplain =
  { readonly kind: 'agent'; readonly task: TaskView } | { readonly kind: 'workflow' };

/** The explanation as plain, mutable data: nothing of the stored facts is shared with the caller. */
type PlainRunFailureExplanation = Omit<RunFailureExplanation, 'verdicts' | 'nextCommands'> & {
  verdicts: RunVerdict[];
  nextCommands: string[];
};

/**
 * What the read found: the explanation of a failed run, a run that did not fail (with the status it
 * has), or a workflow instance the Bureau cannot read because it has no durable engine.
 */
export type RunFailureRead =
  | { readonly outcome: 'explained'; readonly explanation: PlainRunFailureExplanation }
  | { readonly outcome: 'not-failed'; readonly status: string }
  | { readonly outcome: 'unsupported' };

/** An identifier a stored value may be answered as: letters, digits and a few separators. */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/;

function identifierOrNull(value: string | null | undefined): string | null {
  return value !== undefined && value !== null && IDENTIFIER.test(value) ? value : null;
}

/**
 * The step a workflow instance failed at as its file writes it: its number from the timeline, and its
 * title from the version the instance ran. `null` for a failure outside a step.
 *
 * A later version that changes what the workflow does never names it. One that only renames a step
 * does, because titles are no part of the engine's version: the run page's own step rows take the
 * newest title the same way, so the two always agree.
 */
async function workflowFailureStep(
  reads: RunFailureReads,
  state: RunFailureState,
  entries: readonly WorkflowTimelineEntry[],
): Promise<WorkflowFailureStep | null> {
  const index = failedStepIndexOf(entries);
  if (index === undefined) return null;
  const revision = await reads.revisionSteps(state.type, state.workflowVersion);
  const title =
    revision === undefined
      ? undefined
      : workflowFileStepsInCanonicalOrder(revision.steps)[index]?.step['title'];
  return {
    number: index + 1,
    title: typeof title === 'string' ? truncateFailureText(title) : null,
  };
}

/**
 * The explanation of the run `runId`, from what is stored of it. `retryable` is asked only for a
 * failed workflow instance, and says whether a retry would run it again for the caller.
 */
export async function readRunFailure(
  reads: RunFailureReads,
  run: RunToExplain,
  runId: string,
  retryable: () => Promise<boolean>,
): Promise<RunFailureRead> {
  const state = await reads.runState(runId);

  let category: FailureCategory | null;
  let code: string | null;
  let errorKind: string | null;
  let step: RunFailureStep | null;
  if (run.kind === 'agent') {
    if (run.task.status !== 'failed') return { outcome: 'not-failed', status: run.task.status };
    const failure = run.task.failure;
    code = identifierOrNull(failure?.errorCode);
    errorKind = identifierOrNull(failure?.errorKind);
    // An agent run ends as a completed engine run that carries a failed result, so the engine
    // holds a category only for one it failed itself; the task's own finish reason says the rest.
    category =
      state?.failureCategory ??
      classifyAgentRunFailure({ finishReason: run.task.finishReason, errorKind });
    step = failure?.step ?? null;
    // The error of a model step has no code of the host's, so what ended it on a Worker is recorded
    // with the run (COR-3671). A failure anywhere else has its own cause.
    if (isModelStep(step)) code = workerEndingCode(await reads.workerReason(runId)) ?? code;
  } else {
    // An instance exists only on a durable engine: no state to read is a Bureau that keeps none,
    // not a run that did not fail.
    if (state === undefined) return { outcome: 'unsupported' };
    if (state.status !== 'failed' && state.status !== 'timed-out') {
      return { outcome: 'not-failed', status: state.status };
    }
    category = state.failureCategory ?? (state.status === 'timed-out' ? 'timeout' : null);
    code = identifierOrNull(state.errorCode);
    errorKind = null;
    step = state.failedStep ?? null;
  }

  const entries = await reads.runTimeline(runId);
  // An agent run with no timeline keeps `tries: null`; a workflow instance has one or the Bureau
  // has no durable engine.
  if (entries === undefined && run.kind === 'workflow') return { outcome: 'unsupported' };
  const explanation = explainRunFailure({
    kind: run.kind,
    runId,
    category,
    code,
    errorKind,
    step: step === null ? null : { index: step.index, label: step.label },
    workflowStep:
      run.kind === 'workflow' && step !== null && state !== undefined && entries !== undefined
        ? await workflowFailureStep(reads, state, entries)
        : null,
    tries: entries === undefined ? null : failedStepTries(entries),
    verdicts: await reads.runVerdicts(runId, run.kind),
    retryable: run.kind === 'workflow' && (await retryable()),
    upstreamFailure:
      run.kind === 'workflow' && isUpstreamHttpFailure(state?.upstreamFailure)
        ? state.upstreamFailure
        : undefined,
  });
  // The answer is plain, mutable data: nothing of the stored facts is shared with the caller.
  return {
    outcome: 'explained',
    explanation: {
      ...explanation,
      step: explanation.step === null ? null : { ...explanation.step },
      verdicts: explanation.verdicts.map((verdict) => ({ ...verdict })),
      nextCommands: [...explanation.nextCommands],
    },
  };
}
