import {
  ActivityCancellationType,
  condition,
  defineQuery,
  defineUpdate,
  isCancellation,
  patched,
  proxyActivities,
  setHandler,
  workflowInfo,
} from '@temporalio/workflow';

import {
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
const supersedeInput = defineUpdate<InputUpdateOutcome, [InputCommand]>(
  sessionInputSupersedeUpdate,
);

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
  return runSession(start, false);
}

/**
 * Runs a session that continues a context or whose start carries request authority (COR-3189):
 * each step, as its own Activity type, is told the context it belongs to and runs the session's
 * tools under that authority.
 */
export async function bureauContextAgentSession(
  start: SessionStart,
): Promise<StoredRunResult | undefined> {
  return runSession(start, true);
}

/**
 * A context record (COR-3189): its data is its memo and start input, so it has nothing to do. Its
 * Workflow execution timeout closes it even when no Worker runs it.
 */
export async function bureauContextRecord(): Promise<void> {}

async function runSession(
  start: SessionStart,
  contextual: boolean,
): Promise<StoredRunResult | undefined> {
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
    if (decision === 'deny') return undefined;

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
      verdict = await bureauValidateGoalAttempt({
        scope: identity.scope,
        principal: identity.principal,
        attempt: start.goalAttempt,
        attemptId: executionId,
        result,
      });
    }
    return result;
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
