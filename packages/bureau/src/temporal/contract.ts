import type {
  PersistedSessionTaint,
  RunResult,
  projectValidatorResult,
  Validator,
  SessionInputAdmissionOutcome,
  SessionInputDeliveryMode,
  SessionInputPayload,
  SessionInputReceipt,
  StepResult,
} from '@lostgradient/operative';
import type { JSONValue, ToolAuthority, ToolExecutionResult } from 'armorer';
import type { ConversationHistory } from 'conversationalist';

import type { GoalState } from '../goal-state';

export const sessionWorkflowName = 'bureauAgentSession';
/**
 * A session that continues a context or whose start carries request authority (COR-3189). It is
 * its own Workflow type, so a Worker from before contexts never runs one: it cannot drop the
 * authority and run the session's tools under Bureau's default grant, or give the step's memory the
 * Run's own Workflow ID for its session.
 */
export const contextSessionWorkflowName = 'bureauContextAgentSession';
/**
 * A record of a context that is not a Run (COR-3189): a revision of its title, archive or
 * deletion, or the root of a forked context. It closes on its own, and its data is in its memo and
 * start input, so reading it never needs a Worker.
 */
export const contextRecordWorkflowName = 'bureauContextRecord';
export const contextRecordMemoKey = 'bureauContextRecord';
/**
 * The memo key of a context record an archive leaves at the Workflow ID of a Run a stalled start
 * claimed (COR-3189), so that start, and every retry of its command, is refused and starts no Run.
 */
export const contextRefusalMemoKey = 'bureauContextRefusal';
/**
 * The memo key of a context record that holds a continuing start's command ID (COR-3189), at the
 * Workflow ID a new session under that command has, so one command ID names one start across every
 * context and new session, as Weft's command ledger holds a request ID.
 */
export const commandMemoKey = 'bureauCommand';
export const sessionInputUpdate = 'bureau/session/input';
/**
 * Input that replaces a queued input (COR-3189). A Workflow from before superseding registers no
 * handler for it, so such a Run rejects the input instead of admitting it and ignoring `supersedes`.
 */
export const sessionInputSupersedeUpdate = 'bureau/session/input/supersede';
export const sessionInputReceiptQuery = 'bureau/session/input/receipt';
export const sessionReviewUpdate = 'bureau/session/review';
export const sessionReviewReceiptQuery = 'bureau/session/review/receipt';
export const sessionStateQuery = 'bureau/session/state';
export const sessionMemoKey = 'bureauAgentSession';

export interface TemporalAgentDefinition {
  /** The exact Worker definition revision selected for the entire run. */
  readonly revision: string;
  /** Upper bound on whole-step Activities in the session. */
  readonly maximumSteps: number;
  /** Require an owner decision before running the first step. */
  readonly reviewBeforeStart?: boolean;
}

export interface SessionIdentity {
  readonly version: 1;
  readonly scope: string;
  readonly principal: string;
  readonly sessionId: string;
  readonly commandId: string;
  readonly digest: string;
  readonly scheduleId?: string | undefined;
  readonly goalId?: string | undefined;
  /** The agent the Run is, so a context can be read without its Workflow's input (COR-3189). */
  readonly agentName?: string | undefined;
  /**
   * A Run that continues a context (COR-3189): the Run ID of the context's root, which names the
   * context's incarnation. Absent on the root itself, whose own Run ID is the incarnation.
   */
  readonly incarnation?: string | undefined;
  /** A forked context's root: the context and message it was branched at (COR-3189). */
  readonly parentContextId?: string | undefined;
  readonly forkedFromMessageId?: string | null | undefined;
}

/**
 * The request authority a start carries (COR-3189), as Weft keeps it for a run: the authority, its
 * audience and locale, and never its credentials, which do not enter Workflow history.
 */
export interface StoredRequestContext {
  readonly authority: ToolAuthority;
  readonly audience?: 'public' | 'tenant' | 'operator' | undefined;
  readonly locale?: string | undefined;
}

/** One revision of a context's mutable state (COR-3189), held in a context record's memo. */
export interface ContextRecord {
  readonly version: 1;
  readonly scope: string;
  readonly principal: string;
  readonly contextId: string;
  readonly incarnation: string;
  readonly revision: number;
  readonly title: string | null;
  readonly archivedAt: string | null;
  readonly deleted: boolean;
}

export function sessionIdOf(identity: SessionIdentity, workflowId: string): string {
  return identity.scheduleId === undefined ? identity.sessionId : workflowId;
}

export type SessionSeed = SessionInputPayload | { readonly conversation: ConversationHistory };

export interface SessionStart {
  readonly identity: SessionIdentity;
  readonly agentName: string;
  readonly definition: TemporalAgentDefinition;
  readonly input: SessionSeed;
  readonly goalAttempt?: GoalAttempt;
  /** Only a {@link contextSessionWorkflowName} session carries it. */
  readonly requestContext?: StoredRequestContext;
}

export interface InputCommand {
  readonly id: string;
  readonly deliveryMode: SessionInputDeliveryMode;
  readonly payload: SessionInputPayload;
  readonly payloadDigest: string;
  readonly expiresAt?: string;
  /** The queued input this one replaces; only {@link sessionInputSupersedeUpdate} carries it. */
  readonly supersedes?: string;
}

export interface ReviewCommand {
  readonly id: string;
  readonly reviewId: string;
  readonly revision: number;
  readonly decision: 'approve' | 'deny';
}

export type ReviewOutcome =
  | { readonly status: 'admitted' | 'replayed'; readonly decision: ReviewCommand['decision'] }
  | { readonly status: 'conflict' | 'review-mismatch' | 'closed' };

export interface ReviewWait {
  readonly reviewId: string;
  readonly revision: number;
}

export interface GoalAttempt {
  readonly goalId: string;
  readonly attemptIndex: number;
  readonly validator: Validator['identity'];
  /** The configuration a goal run across attempts passes its validator (COR-3186). */
  readonly configuration?: JSONValue | undefined;
  /** How long a goal run across attempts lets its validator run (COR-3186). */
  readonly timeoutMs?: number | undefined;
}

export type GoalAttemptVerdict = ReturnType<typeof projectValidatorResult>;

export interface GoalValidationRequest {
  readonly scope: string;
  readonly principal: string;
  readonly attempt: GoalAttempt;
  readonly attemptId: string;
  readonly result: StoredRunResult;
}

export interface SessionState {
  readonly review: ReviewWait | undefined;
  readonly result: StoredRunResult | undefined;
  readonly verdict: GoalAttemptVerdict | undefined;
}

export interface StepRequest {
  readonly scope: string;
  readonly principal: string;
  readonly agentName: string;
  readonly revision: string;
  readonly executionId: string;
  readonly step: number;
  readonly seed: SessionSeed;
  readonly pending: readonly SessionInputPayload[];
  /** The session's taint from an earlier step: a step starts tainted when the session is. */
  readonly taint?: PersistedSessionTaint;
  /** The context the Run belongs to; only `bureauContextAgentStep` carries it (COR-3189). */
  readonly sessionId?: string;
  /** The start's request authority; only `bureauContextAgentStep` carries it (COR-3189). */
  readonly requestContext?: StoredRequestContext;
}

type StoredToolResult = Omit<ToolExecutionResult, 'result' | 'stream'> & {
  readonly result: JSONValue;
};

type StoredStep = Omit<StepResult, 'conversation' | 'results'> & {
  readonly results: readonly StoredToolResult[];
};
export type StoredRunResult = Omit<
  RunResult,
  'conversation' | 'steps' | 'error' | 'schemaValidation'
> & {
  readonly conversation: ConversationHistory;
  readonly steps: readonly StoredStep[];
  readonly error?: string;
  readonly schemaValidation?: { readonly success: boolean; readonly error?: string };
};

interface StepOutcome {
  readonly result: StoredRunResult;
  readonly finished: boolean;
  /** The taint this step raised, which holds for the session's later steps. */
  readonly taint?: PersistedSessionTaint;
}

/**
 * The lifetime Bureau gives each record a step writes to the Worker's saved-result store, from when
 * it is written: its saved tool results and their started entries, its call list, its attempt
 * records and its taint record (COR-3179). Expiring them is the store's responsibility: Armorer's
 * `createToolResultCache` expires a saved result after it, and never expires a started entry, which
 * each of the others is.
 */
export const SAVED_RESULT_TTL_MILLISECONDS = 24 * 60 * 60 * 1000;

/**
 * How long every attempt of a retrying step may take together, from when the Workflow schedules it
 * (COR-3179). Derived from the saved-result lifetime and well under it, because everything a step
 * records is written after it is scheduled: a store that expires records no sooner than that
 * lifetime never expires one while an attempt of its step can still read it.
 */
export const RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS = SAVED_RESULT_TTL_MILLISECONDS / 24;

/**
 * How long each attempt of a session's Activities may run, the goal validator's included: the
 * `startToCloseTimeout` of `activityOptions` in `workflow.ts`.
 */
export const SESSION_ACTIVITY_START_TO_CLOSE_MILLISECONDS = 5 * 60 * 1000;

/**
 * How much longer than its goal's validator timeout a validation Activity may run (COR-3186): time
 * to resolve the validator and report its verdict after the timeout ends it.
 */
export const VALIDATOR_ACTIVITY_MARGIN_MILLISECONDS = 60 * 1000;

/**
 * The start-to-close timeout of a goal attempt's validation Activity when its goal's validator
 * timeout, with the margin, outlasts the session Activities' own (COR-3186), so the validator's
 * timeout always ends it first and the attempt records the verdict Weft records; `undefined` when
 * the session Activities' timeout already does.
 */
export function validationActivityTimeoutMilliseconds(
  validatorTimeoutMs: number | undefined,
): number | undefined {
  if (validatorTimeoutMs === undefined) return undefined;
  const needed = Math.ceil(validatorTimeoutMs) + VALIDATOR_ACTIVITY_MARGIN_MILLISECONDS;
  return needed > SESSION_ACTIVITY_START_TO_CLOSE_MILLISECONDS ? needed : undefined;
}

export interface SessionActivities {
  /** A step of a Run started before step retries, or of a Run's single-attempt step. */
  bureauAgentStep(request: StepRequest): Promise<StepOutcome>;
  /**
   * A step that may make several attempts (COR-3179). It is its own Activity type, which every
   * Worker from step retries on registers, with or without a saved-result store, so a Worker from
   * before step retries never runs one: it fails the attempt without running it, with the SDK's
   * retryable `NotFoundError`, which uses up the attempt. A later attempt on an upgraded Worker then
   * refuses to run, as one after an attempt on a Worker given no store does.
   */
  bureauRetryingAgentStep(request: StepRequest): Promise<StepOutcome>;
  /**
   * A step of a {@link contextSessionWorkflowName} session (COR-3189), retried as
   * `bureauRetryingAgentStep` is. It is its own Activity type, so a Worker from before contexts
   * never runs one: it fails the attempt with the SDK's `NotFoundError` instead of running the
   * step's tools under the default grant or remembering it under the Run's own Workflow ID.
   */
  bureauContextAgentStep(request: StepRequest): Promise<StepOutcome>;
  bureauValidateGoalAttempt(request: GoalValidationRequest): Promise<GoalAttemptVerdict>;
  /**
   * The goal controller's next move (COR-3186): commits what happened to the goal's record and,
   * when the goal goes on, checks the owner's authority and prepares the next attempt's start. It
   * starts nothing, so a retry or a lost Worker repeats no effect: the controller starts each
   * attempt itself, as a child Workflow under the ID this returns. It is its own Activity type, so a
   * Worker from before goals never runs one.
   */
  bureauAdvanceGoal(request: GoalAdvanceRequest): Promise<GoalAdvance>;
}

/**
 * A goal's controller (COR-3186): its record is the Workflow's state, read through
 * {@link goalStateQuery} while it runs and from its result once it ends.
 */
export const goalControllerWorkflowName = 'bureauGoalController';
/**
 * One attempt of a goal run by a {@link goalControllerWorkflowName} (COR-3186): a session that
 * validates its own result, as an attempt started on its own does, and returns the verdict with it.
 */
export const goalAttemptWorkflowName = 'bureauGoalAttemptSession';
export const goalStateQuery = 'bureau/goal/state';
export const goalCancelUpdate = 'bureau/goal/cancel';
export const goalMemoKey = 'bureauGoal';

/** What a goal controller's memo says of it, so a goal is found without asking a Worker. */
export interface GoalControllerIdentity {
  readonly version: 1;
  readonly scope: string;
  readonly principal: string;
  readonly goalRunId: string;
  /** The digest of the create request, so a repeated create is told from a conflicting one. */
  readonly digest: string;
}

/** What every attempt of a goal starts from, fixed when the goal is created (COR-3186). */
export interface GoalAttemptPlan {
  readonly definition: TemporalAgentDefinition;
  /**
   * The conversation a `fresh-from-artifact` retry starts from: the instructions and the handoff
   * artifact the host vouched for when the goal was created.
   */
  readonly freshConversation?: ConversationHistory | undefined;
}

export interface GoalControllerStart {
  readonly identity: GoalControllerIdentity;
  /** The goal's record as created, with only an attempt bound. */
  readonly state: GoalState;
  readonly plan: GoalAttemptPlan;
}

/** What an attempt of a goal returns: its result and its pinned validator's verdict. */
export interface GoalAttemptOutcome {
  readonly result: StoredRunResult | undefined;
  readonly verdict: GoalAttemptVerdict | undefined;
  /** The validator could not run: the pinned version was unavailable, or its Activity failed. */
  readonly validatorFailure?:
    | {
        readonly unavailable: boolean;
        readonly message: string;
        readonly startedAt: string;
        readonly completedAt: string;
      }
    | undefined;
}

/**
 * What the goal controller asks `bureauAdvanceGoal` to record or decide. Only `next`, the next
 * attempt's start, asks for the owner's authority; every other event records an outcome.
 */
export type GoalEvent =
  | { readonly kind: 'next' }
  | { readonly kind: 'started'; readonly attemptIndex: number }
  | { readonly kind: 'start-failed'; readonly message: string }
  | { readonly kind: 'ended'; readonly attemptIndex: number; readonly outcome: GoalAttemptOutcome }
  | { readonly kind: 'failed'; readonly attemptIndex: number; readonly message: string }
  | {
      readonly kind: 'cancel';
      readonly marker: {
        readonly requestedAt: string;
        readonly principal?: string | undefined;
        readonly reason?: string | undefined;
      };
    };

export interface GoalAdvanceRequest {
  readonly start: GoalControllerStart;
  readonly state: GoalState;
  readonly event: GoalEvent;
  /** The conversation the last attempt committed, which a `continue` retry starts from. */
  readonly previous?: ConversationHistory | undefined;
  /** The conversation attempt 0 committed, which a `fork-from-baseline` retry starts from. */
  readonly baseline?: ConversationHistory | undefined;
}

export interface GoalAdvance {
  readonly state: GoalState;
  /** The attempt to start next; absent when the goal has ended or waits on its running attempt. */
  readonly next?:
    | {
        readonly attemptIndex: number;
        readonly workflowId: string;
        readonly start: SessionStart;
      }
    | undefined;
}

export interface GoalCancelCommand {
  /** The caller, which the cancellation records; a trusted cancel names none, as on Weft. */
  readonly principal?: string | undefined;
  readonly reason?: string | undefined;
  readonly expectedRevision?: number | undefined;
}

export interface GoalCancelResult {
  readonly outcome: 'canceled' | 'already-terminal' | 'stale-revision';
  readonly goal: GoalState;
}

export interface InputObservation {
  readonly command: InputCommand;
  readonly receipt: SessionInputReceipt;
}

export type InputReceiptQuery = InputObservation | undefined;
export type ReviewReceiptQuery = ReviewCommand | undefined;

export function replayInput(prior: InputObservation, command: InputCommand): InputUpdateOutcome {
  const original = prior.command;
  const reason =
    original.deliveryMode !== command.deliveryMode
      ? 'delivery-mode-mismatch'
      : original.payloadDigest !== command.payloadDigest || original.expiresAt !== command.expiresAt
        ? 'payload-mismatch'
        : undefined;
  return reason === undefined
    ? { outcome: 'replayed', receipt: prior.receipt }
    : {
        outcome: 'conflict',
        conflict: { id: command.id, reason, originalReceipt: prior.receipt },
      };
}

export function replayReview(prior: ReviewCommand, command: ReviewCommand): ReviewOutcome {
  return prior.reviewId === command.reviewId &&
    prior.revision === command.revision &&
    prior.decision === command.decision
    ? { status: 'replayed', decision: prior.decision }
    : { status: 'conflict' };
}
export type InputUpdateOutcome = SessionInputAdmissionOutcome;
