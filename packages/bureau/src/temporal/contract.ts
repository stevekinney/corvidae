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
import type { JSONValue, ToolExecutionResult } from 'armorer';
import type { ConversationHistory } from 'conversationalist';

export const sessionWorkflowName = 'bureauAgentSession';
export const sessionInputUpdate = 'bureau/session/input';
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
}

export interface InputCommand {
  readonly id: string;
  readonly deliveryMode: SessionInputDeliveryMode;
  readonly payload: SessionInputPayload;
  readonly payloadDigest: string;
  readonly expiresAt?: string;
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
  bureauValidateGoalAttempt(request: GoalValidationRequest): Promise<GoalAttemptVerdict>;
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
