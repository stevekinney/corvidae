import {
  ActivityCancellationType,
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  ChildWorkflowCancellationType,
  ChildWorkflowFailure,
  type ChildWorkflowHandle,
  condition,
  defineQuery,
  defineUpdate,
  isCancellation,
  ParentClosePolicy,
  patched,
  proxyActivities,
  setHandler,
  startChild,
  WorkflowIdReusePolicy,
  workflowInfo,
} from '@temporalio/workflow';

import type { ConversationHistory } from 'conversationalist';

import type { GoalState } from '../goal-state';
import {
  type GoalAttemptOutcome,
  type GoalCancelCommand,
  type GoalAdvance,
  type GoalCancelResult,
  type GoalControllerStart,
  type GoalEvent,
  goalCancelUpdate,
  goalStateQuery,
  sessionMemoKey,
  type GoalAttemptVerdict,
  type InputCommand,
  type InputReceiptQuery,
  type ReviewReceiptQuery,
  type InputUpdateOutcome,
  type ReviewCommand,
  type ReviewOutcome,
  type ReviewWait,
  type SessionActivities,
  type SessionStart,
  type SessionState,
  type StoredRunResult,
  sessionInputReceiptQuery,
  sessionInputSupersedeUpdate,
  sessionInputUpdate,
  sessionReviewUpdate,
  sessionReviewReceiptQuery,
  sessionIdOf,
  replayInput,
  replayReview,
  sessionStateQuery,
  RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS,
  validationActivityTimeoutMilliseconds,
} from './contract';
import type { PersistedSessionTaint, SessionInputReceipt } from '@lostgradient/operative';

/**
 * COR-3181: a Run started after this change carries the session's guardrail taint from one step to
 * the next. A Run recorded before it replays without the taint field, as it ran.
 */
const sessionTaintPatch = 'bureau-session-taint-v1';

const input = defineUpdate<InputUpdateOutcome, [InputCommand]>(sessionInputUpdate);
const receipt = defineQuery<InputReceiptQuery, [string]>(sessionInputReceiptQuery);
const review = defineUpdate<ReviewOutcome, [ReviewCommand]>(sessionReviewUpdate);
const state = defineQuery<SessionState>(sessionStateQuery);
const reviewReceipt = defineQuery<ReviewReceiptQuery, [string]>(sessionReviewReceiptQuery);
const activityOptions = {
  // SESSION_ACTIVITY_START_TO_CLOSE_MILLISECONDS, as every recorded history scheduled it.
  startToCloseTimeout: '5 minutes',
  heartbeatTimeout: '15 seconds',
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
} as const;
const { bureauAgentStep, bureauValidateGoalAttempt } = proxyActivities<SessionActivities>({
  ...activityOptions,
  retry: { maximumAttempts: 1 },
});
/**
 * COR-3179: a step of a Run started after this change makes at most three attempts. The step
 * Activity decides whether a later attempt may run: it refuses one that could repeat a tool effect.
 * It is its own Activity type, so a Worker from before this change never runs an attempt of it, and
 * its attempts all end before the records they depend on expire. The goal validator runs no tools
 * and keeps its one attempt.
 */
const stepRetryPatch = 'bureau-step-retry-v1';
const { bureauRetryingAgentStep, bureauContextAgentStep } = proxyActivities<SessionActivities>({
  ...activityOptions,
  scheduleToCloseTimeout: RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS,
  retry: { maximumAttempts: 3 },
});
/**
 * COR-3189: a Run started after this change takes input that replaces a queued input, through an
 * Update of its own. A Run recorded before it registers no handler for that Update, as it ran.
 */
const inputSupersedePatch = 'bureau-input-supersede-v1';
/**
 * COR-3186: a goal's own attempt hands a validator that could not run to its controller instead of
 * failing with it. Only `bureauGoalAttemptSession` asks for that, so a Run of any other type,
 * recorded before or after, never reaches this patch.
 */
const goalAttemptPatch = 'bureau-goal-attempt-v1';
/**
 * COR-3186: a goal attempt whose validator timeout, with its margin, outlasts the five minutes the
 * session Activities may run gives its validation Activity that longer start-to-close timeout, so
 * the validator's own timeout ends it first and the attempt records the verdict Weft records. Only
 * an attempt whose goal set such a timeout reaches this patch, which no Run recorded before it set.
 */
const validatorTimeoutPatch = 'bureau-goal-validator-timeout-v1';
const supersedeInput = defineUpdate<InputUpdateOutcome, [InputCommand]>(
  sessionInputSupersedeUpdate,
);

const goalState = defineQuery<GoalState>(goalStateQuery);
const goalCancel = defineUpdate<GoalCancelResult, [GoalCancelCommand]>(goalCancelUpdate);
/** It starts nothing and reads only the owner's authority, so it may run again until it answers. */
const { bureauAdvanceGoal } = proxyActivities<SessionActivities>({
  startToCloseTimeout: '1 minute',
  retry: { initialInterval: '1 second', maximumInterval: '1 minute' },
});

interface Admission {
  readonly command: InputCommand;
  receipt: SessionInputReceipt;
}

function settleReceipt(admission: Admission, receiptState: SessionInputReceipt['state']) {
  admission.receipt = {
    ...admission.receipt,
    state: receiptState,
    revision: admission.receipt.revision + 1,
  };
}

function pendingAdmission(admission: Admission) {
  return admission.receipt.state === 'queued' || admission.receipt.state === 'accepted';
}

function appendStep(previous: StoredRunResult | undefined, next: StoredRunResult): StoredRunResult {
  if (previous === undefined) return next;
  return {
    ...next,
    steps: [...previous.steps, ...next.steps],
    parts: [...previous.parts, ...next.parts],
    usage: {
      prompt: previous.usage.prompt + next.usage.prompt,
      completion: previous.usage.completion + next.usage.completion,
      total: previous.usage.total + next.usage.total,
      ...(previous.usage.cacheCreationTokens === undefined &&
      next.usage.cacheCreationTokens === undefined
        ? {}
        : {
            cacheCreationTokens:
              (previous.usage.cacheCreationTokens ?? 0) + (next.usage.cacheCreationTokens ?? 0),
          }),
      ...(previous.usage.cacheReadTokens === undefined && next.usage.cacheReadTokens === undefined
        ? {}
        : {
            cacheReadTokens:
              (previous.usage.cacheReadTokens ?? 0) + (next.usage.cacheReadTokens ?? 0),
          }),
      ...(previous.usage.reportedCost === undefined && next.usage.reportedCost === undefined
        ? {}
        : { reportedCost: (previous.usage.reportedCost ?? 0) + (next.usage.reportedCost ?? 0) }),
    },
  };
}

/** Runs a pinned agent, committing each whole step and its consumed input in the same Workflow Task. */
export async function bureauAgentSession(
  start: SessionStart,
): Promise<StoredRunResult | undefined> {
  const { result } = await runSession(start, false);
  return result;
}

/**
 * Runs a session that continues a context or whose start carries request authority (COR-3189):
 * each step, as its own Activity type, is told the context it belongs to and runs the session's
 * tools under that authority.
 */
export async function bureauContextAgentSession(
  start: SessionStart,
): Promise<StoredRunResult | undefined> {
  const { result } = await runSession(start, true);
  return result;
}

/**
 * Runs one attempt of a goal its controller started (COR-3186): a session whose pinned validator
 * judges its result, as an attempt started on its own is judged. It returns the verdict with the
 * result, and a validator that could not run is returned as that, for the controller to decide on.
 */
export async function bureauGoalAttemptSession(start: SessionStart): Promise<GoalAttemptOutcome> {
  let validatorFailure: GoalAttemptOutcome['validatorFailure'];
  const startedAt = new Date().toISOString();
  const { result, verdict } = await runSession(start, false, (error) => {
    const cause = error instanceof ActivityFailure ? error.cause : undefined;
    validatorFailure = {
      unavailable:
        cause instanceof ApplicationFailure && cause.type === 'BUREAU_VALIDATOR_UNAVAILABLE',
      message: cause?.message ?? error.message,
      startedAt,
      completedAt: new Date().toISOString(),
    };
  });
  return { result, verdict, ...(validatorFailure === undefined ? {} : { validatorFailure }) };
}

/**
 * The goal record a caller reads: Weft's record, whose attempts name the IDs Weft's decoder derives,
 * with each attempt's Temporal Run reference and session in their place.
 */
function withRunReferences(
  record: GoalState,
  references: ReadonlyMap<number, { readonly runId: string; readonly sessionId: string }>,
): GoalState {
  const active = record.active;
  const activeIndex = record.attempts.findIndex(
    (attempt) => attempt.attemptId === active?.attemptId,
  );
  const activeReference = references.get(activeIndex);
  return {
    ...record,
    attempts: record.attempts.map((attempt) => ({
      ...attempt,
      ...references.get(attempt.attemptIndex),
    })),
    ...(active?.kind === 'attempt' && activeReference !== undefined
      ? { active: { ...active, runId: activeReference.runId } }
      : {}),
  };
}

/**
 * Runs a goal across attempts (COR-3186). The goal's record is this Workflow's state. Each move,
 * the record's next transition and the next attempt's start, is decided by the
 * `bureauAdvanceGoal` Activity, which starts nothing; this Workflow starts each attempt as a child
 * under the ID that Activity returned, so an attempt starts once whatever Worker runs a task.
 */
export async function bureauGoalController(start: GoalControllerStart): Promise<GoalState> {
  let record = start.state;
  const references = new Map<number, { runId: string; sessionId: string }>();
  const shown = () => withRunReferences(record, references);
  let cancel: Extract<GoalEvent, { kind: 'cancel' }>['marker'] | undefined;
  let done = false;
  /** What a cancel interrupts: the wait for the next attempt's authority, or the running attempt. */
  let current: CancellationScope | undefined;
  let previous: ConversationHistory | undefined;
  let baseline: ConversationHistory | undefined;
  const advanceGoal = async (event: GoalEvent) => {
    if (event.kind === 'ended' && event.outcome.result !== undefined) {
      previous = event.outcome.result.conversation;
      if (event.attemptIndex === 0) baseline = previous;
    }
    const advanced = await bureauAdvanceGoal({
      start,
      state: record,
      event,
      ...(previous === undefined ? {} : { previous }),
      ...(baseline === undefined ? {} : { baseline }),
    });
    record = advanced.state;
    return advanced.next;
  };
  setHandler(goalState, shown);
  setHandler(goalCancel, async (command): Promise<GoalCancelResult> => {
    const answer = (): GoalCancelResult => ({
      outcome: record.status === 'canceled' ? 'canceled' : 'already-terminal',
      goal: shown(),
    });
    if (done) return answer();
    if (command.expectedRevision !== undefined && command.expectedRevision !== record.revision) {
      return { outcome: 'stale-revision', goal: shown() };
    }
    cancel ??= {
      requestedAt: new Date().toISOString(),
      principal: command.principal,
      ...(command.reason === undefined ? {} : { reason: command.reason }),
    };
    current?.cancel();
    await condition(() => done);
    return answer();
  });
  try {
    let event: GoalEvent | undefined;
    for (;;) {
      if (cancel !== undefined) {
        await advanceGoal({ kind: 'cancel', marker: cancel });
        break;
      }
      // An attempt's outcome is recorded first. Recording it asks for no one's authority.
      if (event !== undefined) {
        await advanceGoal(event);
        event = undefined;
        continue;
      }
      // The next attempt's start asks a Worker for the owner's authority, which can wait for a
      // Worker able to answer. A cancel interrupts that wait.
      const asking = new CancellationScope();
      current = asking;
      let next: GoalAdvance['next'];
      try {
        next = await asking.run(() => advanceGoal({ kind: 'next' }));
      } catch (error) {
        if (cancel !== undefined && isCancellation(error)) continue;
        throw error;
      } finally {
        current = undefined;
      }
      if (next === undefined) break;
      if (cancel !== undefined) continue;
      const scope = new CancellationScope();
      current = scope;
      let child: ChildWorkflowHandle<typeof bureauGoalAttemptSession>;
      try {
        child = await scope.run(() =>
          startChild(bureauGoalAttemptSession, {
            workflowId: next.workflowId,
            args: [next.start],
            memo: { [sessionMemoKey]: next.start.identity },
            workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
            parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
            cancellationType: ChildWorkflowCancellationType.WAIT_CANCELLATION_COMPLETED,
          }),
        );
      } catch (error) {
        current = undefined;
        if (cancel !== undefined && isCancellation(error)) continue;
        // The SDK's own class lives in `@temporalio/common`, which the Workflow does not import.
        if (!(error instanceof Error) || error.name !== 'WorkflowExecutionAlreadyStartedError') {
          throw error;
        }
        event = {
          kind: 'start-failed',
          message: `attempt ${next.attemptIndex}'s Workflow "${next.workflowId}" already exists`,
        };
        continue;
      }
      references.set(next.attemptIndex, {
        runId: `${next.workflowId}@${child.firstExecutionRunId}`,
        sessionId: next.workflowId,
      });
      await advanceGoal({ kind: 'started', attemptIndex: next.attemptIndex });
      try {
        event = { kind: 'ended', attemptIndex: next.attemptIndex, outcome: await child.result() };
      } catch (error) {
        if (cancel !== undefined && isCancellation(error)) continue;
        const cause = error instanceof ChildWorkflowFailure ? error.cause : undefined;
        event = {
          kind: 'failed',
          attemptIndex: next.attemptIndex,
          message: cause?.message ?? (error instanceof Error ? error.message : String(error)),
        };
      } finally {
        current = undefined;
      }
    }
  } finally {
    done = true;
  }
  return shown();
}

/**
 * A context record (COR-3189): its data is its memo and start input, so it has nothing to do. Its
 * Workflow execution timeout closes it even when no Worker runs it.
 */
export async function bureauContextRecord(): Promise<void> {}

/**
 * Runs a session. `onValidatorFailure` is given a goal attempt's validator failure instead of the
 * session failing with it; only a goal's own attempt (COR-3186) passes one.
 */
async function runSession(
  start: SessionStart,
  contextual: boolean,
  onValidatorFailure?: (error: Error) => void,
): Promise<{ result: StoredRunResult | undefined; verdict: GoalAttemptVerdict | undefined }> {
  const { identity, definition } = start;
  const { workflowId, runId } = workflowInfo();
  const sessionId = sessionIdOf(identity, workflowId);
  const executionId = `${workflowId}@${runId}`;
  const admissions = new Map<string, Admission>();
  const reviews = new Map<string, ReviewCommand>();
  let openReview: ReviewWait | undefined = definition.reviewBeforeStart
    ? { reviewId: `${executionId}/review`, revision: 1 }
    : undefined;
  let decision: ReviewCommand['decision'] | undefined;
  let result: StoredRunResult | undefined;
  let accepting = true;
  let verdict: GoalAttemptVerdict | undefined;
  const carriesTaint = patched(sessionTaintPatch);
  let taint: PersistedSessionTaint | undefined;
  const retries = patched(stepRetryPatch);
  const agentStep = contextual
    ? bureauContextAgentStep
    : retries
      ? bureauRetryingAgentStep
      : bureauAgentStep;
  const supersedes = patched(inputSupersedePatch);

  const admit = (command: InputCommand): InputUpdateOutcome => {
    const prior = admissions.get(command.id);
    if (prior !== undefined) return replayInput(prior, command);
    if (!accepting) return { outcome: 'session-terminal', sessionId };
    if (admissions.size >= 64) {
      return { outcome: 'backlog-exhausted', scope: 'session', limit: 64 };
    }
    const accepted: SessionInputReceipt = {
      id: command.id,
      sessionId,
      deliveryMode: command.deliveryMode,
      admissionSequence: admissions.size + 1,
      revision: 1,
      state: command.deliveryMode === 'queue' ? 'queued' : 'accepted',
      admittedAt: new Date().toISOString(),
    };
    admissions.set(command.id, { command, receipt: accepted });
    return { outcome: 'admitted', receipt: accepted };
  };
  setHandler(state, () => ({ review: openReview, result, verdict }));
  setHandler(receipt, (id) => admissions.get(id));
  setHandler(reviewReceipt, (id) => reviews.get(id));
  setHandler(input, admit);
  if (supersedes) {
    // The replaced input settles `superseded` in the same Update that admits its successor, so it
    // is never delivered: a step takes only the inputs pending when it is scheduled.
    setHandler(supersedeInput, (command) => {
      const outcome = admit(command);
      const replaced =
        command.supersedes === undefined ? undefined : admissions.get(command.supersedes);
      if (
        outcome.outcome === 'admitted' &&
        replaced !== undefined &&
        replaced.command.id !== command.id &&
        pendingAdmission(replaced)
      ) {
        settleReceipt(replaced, 'superseded');
      }
      return outcome;
    });
  }

  setHandler(review, (command) => {
    const prior = reviews.get(command.id);
    if (prior !== undefined) return replayReview(prior, command);
    if (openReview === undefined) return { status: 'closed' };
    if (command.reviewId !== openReview.reviewId || command.revision !== openReview.revision) {
      return { status: 'review-mismatch' };
    }
    decision = command.decision;
    reviews.set(command.id, command);
    openReview = undefined;
    return { status: 'admitted', decision };
  });

  let pendingState: 'rejected' | 'canceled' = 'rejected';
  try {
    if (openReview !== undefined) await condition(() => decision !== undefined);
    if (decision === 'deny') return { result: undefined, verdict };

    for (let step = 1; step <= definition.maximumSteps; step += 1) {
      const pending = [...admissions.values()].filter(pendingAdmission);
      const now = Date.now();
      const eligible = pending.filter((admission) => {
        const expiry = admission.command.expiresAt;
        if (expiry === undefined || Date.parse(expiry) > now) return true;
        settleReceipt(admission, 'expired');
        return false;
      });
      const outcome = await agentStep({
        scope: identity.scope,
        principal: identity.principal,
        agentName: start.agentName,
        revision: definition.revision,
        executionId,
        step,
        seed: result === undefined ? start.input : { conversation: result.conversation },
        pending: eligible.map(({ command }) => command.payload),
        ...(carriesTaint && taint !== undefined ? { taint } : {}),
        ...(contextual ? { sessionId } : {}),
        ...(contextual && start.requestContext !== undefined
          ? { requestContext: start.requestContext }
          : {}),
      });
      // The first taint holds, as Weft's compare-and-swap keeps the first one a session stores.
      if (carriesTaint) taint ??= outcome.taint;
      for (const admission of eligible) settleReceipt(admission, 'promoted');
      const finished = outcome.finished && ![...admissions.values()].some(pendingAdmission);
      const atLimit = step === definition.maximumSteps;
      const final = finished || atLimit || outcome.result.error !== undefined;
      const committed = {
        ...outcome.result,
        steps: outcome.result.steps.map((record) => ({ ...record, final })),
      };
      result = appendStep(result, committed);
      if (finished || result.error !== undefined) break;
      if (atLimit) result = { ...result, finishReason: 'maximum-steps' };
    }
    accepting = false;
    if (start.goalAttempt !== undefined && result?.finishReason === 'stop-condition') {
      const longer = validationActivityTimeoutMilliseconds(start.goalAttempt.timeoutMs);
      const validate =
        longer !== undefined && patched(validatorTimeoutPatch)
          ? proxyActivities<SessionActivities>({
              ...activityOptions,
              startToCloseTimeout: longer,
              retry: { maximumAttempts: 1 },
            }).bureauValidateGoalAttempt
          : bureauValidateGoalAttempt;
      const validation = validate({
        scope: identity.scope,
        principal: identity.principal,
        attempt: start.goalAttempt,
        attemptId: executionId,
        result,
      });
      if (onValidatorFailure === undefined || !patched(goalAttemptPatch)) {
        verdict = await validation;
      } else {
        try {
          verdict = await validation;
        } catch (error) {
          if (isCancellation(error) || !(error instanceof Error)) throw error;
          onValidatorFailure(error);
        }
      }
    }
    return { result, verdict };
  } catch (error) {
    if (isCancellation(error)) pendingState = 'canceled';
    throw error;
  } finally {
    accepting = false;
    openReview = undefined;
    for (const admission of admissions.values()) {
      if (pendingAdmission(admission)) settleReceipt(admission, pendingState);
    }
  }
}
