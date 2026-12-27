/**
 * COR-3186: the moves of a goal run on Temporal, made by the `bureauAdvanceGoal` Activity.
 *
 * Each move is Weft's own: the transition is built by the builders Weft's goal controller uses and
 * committed by Weft's goal store, over an in-memory copy of the record the controller Workflow
 * holds, so a goal's statuses, reasons, attempts and audit log read as a Weft goal's do. A move
 * starts nothing. When the goal goes on, it checks the owner's authority and prepares the next
 * attempt's start, which the controller Workflow makes itself.
 */

import { createHash } from 'node:crypto';

import {
  ATTEMPT_RUN_FAILURE_DETAIL,
  buildEvaluationStarted,
  buildGoalForcedFinish,
  buildOpenAttempt,
  buildRunFinishDecision,
  buildStartFailure,
  buildValidationDecision,
  decideAttemptRunFailure,
  decideCancellation,
  decideDeterminismRequirement,
  decideOutcome,
  decideRunFinish,
  decisionContextFor,
  goalAttemptInput,
  goalInputFeedbackFor,
  type GoalWorkflowAttempt,
  type GoalWorkflowIdentifiers,
  type GoalWorkflowTransition,
  type ProjectedValidatorResult,
} from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { ApplicationFailure } from '@temporalio/client';
import { Conversation, type ConversationHistory } from 'conversationalist';

import { canonicalJson } from '../canonical-json';
import {
  attemptSessionId,
  goalAttemptId,
  goalAttemptRunId,
  goalDecisionId,
  goalRecordKey,
  type GoalState,
  goalTransitionId,
  isTerminalGoalStatus,
} from '../goal-state';
import { createGoalStore } from '../goal-store';
import type {
  GoalAdvance,
  GoalAdvanceRequest,
  GoalAttemptOutcome,
  GoalAttemptVerdict,
  SessionIdentity,
  SessionSeed,
  SessionStart,
} from './contract';

/** Checks that the goal's owner may still run its attempts, and names the validator it pinned. */
export type GoalAttemptAuthorizer = (
  scope: string,
  principal: string,
  goalId: string,
) =>
  | { readonly name: string; readonly version: string }
  | undefined
  | Promise<{ readonly name: string; readonly version: string } | undefined>;

const identifiers: GoalWorkflowIdentifiers = {
  transitionId: goalTransitionId,
  attemptId: goalAttemptId,
  attemptRunId: goalAttemptRunId,
  decisionId: goalDecisionId,
};

/**
 * Weft's goal store requires an aggregate bound, which a Temporal goal refuses. A transition is
 * evaluated with this one, which no goal reaches, and the record the controller keeps holds none.
 */
const EVALUATION_BOUND = { maximumTotalSteps: Number.MAX_SAFE_INTEGER } as const;

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/** The Workflow ID of a goal's attempt: the one an attempt started on its own derives. */
function goalAttemptWorkflowId(
  scope: string,
  principal: string,
  goalRunId: string,
  attemptIndex: number,
): string {
  return `bureau-${digest([goalRunId, scope, principal, goalAttemptCommandId(goalRunId, attemptIndex)])}`;
}

function goalAttemptCommandId(goalRunId: string, attemptIndex: number): string {
  return `goal/${goalRunId}/${attemptIndex}`;
}

function withoutEvaluationBound(record: GoalState): GoalState {
  const { maximumTotalSteps: _evaluation, ...bounds } = record.bounds;
  return { ...record, bounds };
}

/** Commits one move to an in-memory copy of the record through Weft's goal store. */
async function commit(
  state: GoalState,
  move: (
    store: ReturnType<typeof createGoalStore>,
  ) => Promise<{ status: string; record?: GoalState }>,
): Promise<GoalState> {
  const kv = textValueStore(new MemoryStorage());
  await kv.set(
    goalRecordKey(state.goalRunId),
    JSON.stringify({ ...state, bounds: { ...state.bounds, ...EVALUATION_BOUND } }),
  );
  const result = await move(createGoalStore(kv));
  if ((result.status !== 'applied' && result.status !== 'updated') || result.record === undefined) {
    throw ApplicationFailure.nonRetryable(
      `Goal "${state.goalRunId}" refused its next move (${result.status}).`,
      'BUREAU_GOAL_TRANSITION_REFUSED',
    );
  }
  return withoutEvaluationBound(result.record);
}

function transition(state: GoalState, request: GoalWorkflowTransition): Promise<GoalState> {
  return commit(state, (store) => store.applyTransition(request));
}

function attemptOf(state: GoalState, attemptIndex: number): GoalWorkflowAttempt {
  const attempt = state.attempts[attemptIndex];
  if (attempt === undefined) {
    throw ApplicationFailure.nonRetryable(
      `Goal "${state.goalRunId}" has no attempt ${attemptIndex}.`,
      'BUREAU_GOAL_TRANSITION_REFUSED',
    );
  }
  return attempt;
}

/** An attempt that ended without a result to judge: the run failed, or committed nothing. */
function runRejected(state: GoalState, attemptIndex: number, message: string, now: number) {
  return transition(
    state,
    buildRunFinishDecision(
      state,
      identifiers,
      now,
      attemptOf(state, attemptIndex),
      { finishReason: 'error', steps: 0, tokens: 0 },
      {
        decision: decideAttemptRunFailure(ATTEMPT_RUN_FAILURE_DETAIL.runRejected(message)),
        attemptStatus: 'failed',
      },
    ),
  );
}

/** The verdict an attempt's validator gave, or the one that says why it gave none, as Weft says it. */
function verdictOf(
  outcome: GoalAttemptOutcome,
  pinned: GoalState['validator'],
  now: number,
): GoalAttemptVerdict {
  if (outcome.verdict !== undefined) return outcome.verdict;
  const failure = outcome.validatorFailure;
  const message = failure?.message ?? 'The validator returned no verdict.';
  const error = {
    kind: 'load' as const,
    code: failure?.unavailable === true ? 'VALIDATOR_UNAVAILABLE' : 'VALIDATOR_FAILED',
    message,
  };
  const at = new Date(now).toISOString();
  return {
    identity: pinned,
    startedAt: failure?.startedAt ?? at,
    completedAt: failure?.completedAt ?? at,
    outcome:
      failure?.unavailable === true
        ? { kind: 'unavailable', error, reason: message }
        : { kind: 'error', error },
  };
}

async function judged(
  state: GoalState,
  attemptIndex: number,
  outcome: GoalAttemptOutcome,
  now: number,
): Promise<GoalState> {
  const result = outcome.result;
  if (result === undefined) {
    return runRejected(state, attemptIndex, 'the attempt committed no result', now);
  }
  const cost = result.costEstimate?.totalCost;
  const finished = {
    finishReason: result.finishReason,
    steps: result.steps.length,
    tokens: result.usage.total,
    ...(cost === undefined ? {} : { costUsd: cost }),
  };
  const feedback = goalInputFeedbackFor(state.attempts, attemptIndex);
  const attempt = attemptOf(state, attemptIndex);
  const finish = decideRunFinish(decisionContextFor(state, now), {
    finishReason: finished.finishReason,
    operatorAborted: false,
    costEstimateReported: cost !== undefined && result.accounting?.costIncomplete !== true,
    feedback,
  });
  if (finish.kind === 'decision') {
    return transition(
      state,
      buildRunFinishDecision(state, identifiers, now, attempt, finished, finish),
    );
  }
  const evaluating = await transition(
    state,
    buildEvaluationStarted(state, identifiers, now, attempt, finished),
  );
  const verdict: ProjectedValidatorResult = verdictOf(outcome, state.validator, now);
  const decision = decideOutcome(decisionContextFor(evaluating, now), {
    // The projected outcome is the outcome the validator gave, made JSON-safe.
    outcome: verdict.outcome,
    inputFeedback: feedback,
    operatorAborted: false,
  });
  return transition(
    evaluating,
    buildValidationDecision(
      evaluating,
      identifiers,
      now,
      attemptOf(evaluating, attemptIndex),
      verdict,
      decision,
    ),
  );
}

/** The conversation a retry starts from, by the goal's conversation policy, as Weft seats it. */
function seedOf(request: GoalAdvanceRequest, state: GoalState, attemptIndex: number): SessionSeed {
  const policy = state.conversationPolicy;
  const turn = goalAttemptInput(
    policy.kind,
    state.objective.prompt,
    attemptIndex,
    goalInputFeedbackFor(state.attempts, attemptIndex),
  );
  if (attemptIndex === 0) return turn;
  const base: ConversationHistory | undefined =
    policy.kind === 'continue'
      ? request.previous
      : policy.kind === 'fork-from-baseline'
        ? request.baseline
        : request.start.plan.freshConversation;
  if (base === undefined) {
    throw ApplicationFailure.nonRetryable(
      `Goal "${state.goalRunId}" has no conversation to start attempt ${attemptIndex} from.`,
      'BUREAU_GOAL_TRANSITION_REFUSED',
    );
  }
  const conversation = new Conversation(base);
  conversation.appendUserMessage(turn);
  return { conversation: conversation.current };
}

/** Checks the owner's authority and prepares the attempt's start, or ends the goal before it. */
async function prepare(
  request: GoalAdvanceRequest,
  state: GoalState,
  attemptIndex: number,
  authorize: GoalAttemptAuthorizer | undefined,
  now: number,
): Promise<GoalAdvance> {
  const { scope, principal, goalRunId } = request.start.identity;
  if (authorize === undefined) {
    // A Worker given no check is a Worker to fix, not a verdict on the goal: another may run it.
    throw ApplicationFailure.retryable(
      'This Worker cannot check a goal attempt: it was given no `authorizeGoalAttempt`.',
      'BUREAU_GOAL_AUTHORITY_UNCONFIGURED',
    );
  }
  const validator = await authorize(scope, principal, goalRunId);
  if (validator?.name !== state.validator.name || validator.version !== state.validator.version) {
    const refused = `the owner of goal "${goalRunId}" may not run attempt ${attemptIndex} with its pinned validator`;
    return {
      state: await transition(
        state,
        buildStartFailure(
          state,
          identifiers,
          now,
          decideAttemptRunFailure(ATTEMPT_RUN_FAILURE_DETAIL.runStart(refused)),
        ),
      ),
    };
  }
  const workflowId = goalAttemptWorkflowId(scope, principal, goalRunId, attemptIndex);
  const commandId = goalAttemptCommandId(goalRunId, attemptIndex);
  const agentName = state.objective.agentName;
  const input = seedOf(request, state, attemptIndex);
  const identity: SessionIdentity = {
    version: 1,
    scope,
    principal,
    commandId,
    sessionId: workflowId,
    digest: digest([agentName, input]),
    agentName,
    goalId: goalRunId,
  };
  const start: SessionStart = {
    identity,
    agentName,
    definition: request.start.plan.definition,
    input,
    goalAttempt: {
      goalId: goalRunId,
      attemptIndex,
      validator: state.validator,
      // The validator runs with the goal's configuration and timeout, as on Weft.
      ...(state.validatorConfiguration === undefined
        ? {}
        : { configuration: state.validatorConfiguration }),
      ...(state.validatorTimeoutMs === undefined ? {} : { timeoutMs: state.validatorTimeoutMs }),
    },
  };
  return { state, next: { attemptIndex, workflowId, start } };
}

/**
 * A new goal whose pinned validator cannot give the determinism it requires, ended `failed` before
 * any attempt, as Weft ends it when its controller would start (COR-638); `undefined` when the goal
 * may run.
 */
export async function endedForDeterminism(
  state: GoalState,
  determinism: 'deterministic' | 'stochastic' | undefined,
  now: number,
): Promise<GoalState | undefined> {
  const unsupported = decideDeterminismRequirement(
    state.requireDeterministicValidation,
    determinism,
  );
  if (unsupported?.kind !== 'fail') return undefined;
  return commit(state, (store) =>
    store.applyTransition({
      goalRunId: state.goalRunId,
      seq: 1,
      transitionId: goalTransitionId(state.goalRunId, 1),
      to: 'failed',
      at: new Date(now).toISOString(),
      cause: `fail: ${unsupported.reason}`,
      terminalReason: unsupported.reason,
      ...(unsupported.failureDetail === undefined
        ? {}
        : { failureDetail: unsupported.failureDetail }),
    }),
  );
}

/** The goal controller's next move for `request.event`. */
export async function advanceGoal(
  request: GoalAdvanceRequest,
  authorize: GoalAttemptAuthorizer | undefined,
): Promise<GoalAdvance> {
  const { event } = request;
  const state = request.state;
  const now = Date.now();
  if (isTerminalGoalStatus(state.status)) return { state };
  switch (event.kind) {
    case 'next':
      // The first attempt, or the retry a recorded outcome decided on.
      return state.active === undefined &&
        (state.attempts.length === 0 || state.status === 'retrying')
        ? prepare(request, state, state.attempts.length, authorize, now)
        : { state };
    case 'started':
      // The record keeps the IDs Weft's decoder derives for the attempt; the controller shows
      // callers the attempt's Temporal Run and session in their place (`withRunReferences`).
      return {
        state: await transition(
          state,
          buildOpenAttempt(state, identifiers, now, {
            attemptIndex: event.attemptIndex,
            sessionId: attemptSessionId(
              state.goalRunId,
              state.conversationPolicy.kind,
              event.attemptIndex,
            ),
          }),
        ),
      };
    case 'start-failed':
      return {
        state: await transition(
          state,
          buildStartFailure(
            state,
            identifiers,
            now,
            decideAttemptRunFailure(ATTEMPT_RUN_FAILURE_DETAIL.runStart(event.message)),
          ),
        ),
      };
    case 'failed':
      return { state: await runRejected(state, event.attemptIndex, event.message, now) };
    case 'ended':
      return { state: await judged(state, event.attemptIndex, event.outcome, now) };
    case 'cancel': {
      const marked = await commit(state, (store) =>
        store.requestCancellation(
          state.goalRunId,
          {
            requestedAt: event.marker.requestedAt,
            ...(event.marker.principal === undefined ? {} : { principal: event.marker.principal }),
            ...(event.marker.reason === undefined ? {} : { reason: event.marker.reason }),
          },
          new Date(now).toISOString(),
        ),
      );
      return {
        state: await transition(
          marked,
          buildGoalForcedFinish(marked, identifiers, now, decideCancellation()),
        ),
      };
    }
  }
}
