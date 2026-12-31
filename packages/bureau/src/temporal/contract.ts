import type { Principal } from '@lostgradient/backchannel';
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
import type {
  ApprovalBindingPayload,
  JSONValue,
  SignedPendingToolApproval,
  ToolAction,
  ToolAuthority,
  ToolExecutionResult,
} from 'armorer';
import type { ConversationHistory } from 'conversationalist';

import type { ApprovalDecisionSurface } from '../bureau-types/reviews';
import type { BureauChildParentCancellation, BureauChildRecord } from '../child-topology-store';
import { canonicalJson } from '../canonical-json';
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
/**
 * The memo key of a context record that says a context was deleted and who owned it (COR-3729), at
 * `<context>-deleted`, so a start that would make the context again finds it by its Workflow ID.
 */
export const contextDeletionMemoKey = 'bureauContextDeletion';
export const sessionInputUpdate = 'bureau/session/input';
/**
 * Input that replaces a queued input (COR-3189). A Workflow from before superseding registers no
 * handler for it, so such a Run rejects the input instead of admitting it and ignoring `supersedes`.
 */
export const sessionInputSupersedeUpdate = 'bureau/session/input/supersede';
export const sessionInputReceiptQuery = 'bureau/session/input/receipt';
export const sessionReviewUpdate = 'bureau/session/review';
/**
 * A decision on a tool call held for approval (COR-3182). A Workflow from before tool approvals
 * registers no handler for it, so such a Run refuses the Update instead of reading a `reject` as
 * an approval of the review before its first step.
 */
export const sessionApprovalUpdate = 'bureau/session/approval';
/**
 * A call a Run holds for approval, by its review ID, with the signed approval a review policy is
 * asked about (COR-3182): the one the Run holds now, which after a re-gate is not the one its
 * committed step result holds. The state query's `result` also carries each waiting row's signed
 * pending approval, token included, as the step committed it; `wait` reads only its `approvals`,
 * which carry no token.
 */
export const sessionHeldApprovalQuery = 'bureau/session/approval/held';
/**
 * Marks the failure a tool approval's settlement ended with, which its decision's Update fails with
 * (COR-3182), so the driver tells it from an Update that failed because an operator ended the Run.
 */
export const APPROVAL_SETTLEMENT_FAILED = 'bureau/session/approval/settlement-failed';
export const sessionReviewReceiptQuery = 'bureau/session/review/receipt';
/**
 * Every review a Run holds or held, with what `bureau.reviews` lists and reads of each (COR-3184):
 * the review before the first step and each held call, pending or closed. A Run from before it
 * registers no handler, so the driver reads such a Run's pending reviews from its state Query.
 */
export const sessionReviewsQuery = 'bureau/session/reviews';
export const sessionStateQuery = 'bureau/session/state';
export const sessionMemoKey = 'bureauAgentSession';
/**
 * A child agent a Run dispatched (COR-3187): a session the parent's Workflow started as its child.
 * It is its own Workflow type, so a Worker from before child agents never runs one: such a Worker
 * would neither count the child's level nor give its delegation budget back when it ends.
 */
export const childSessionWorkflowName = 'bureauChildAgentSession';
/**
 * An occurrence of a repeating schedule whose Run could not be started (COR-3185), which fails at
 * once with the reason. It is a task, as Weft's failed fire is, and never a session of a context.
 */
export const unstartableScheduledRunWorkflowName = 'bureauUnstartableScheduledRun';

/** The pinned agent revision and session limits selected for a Temporal Run. */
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
  /** The native one-time schedule of Bureau Temporal 0.1.0 that started the Run. */
  readonly scheduleId?: string | undefined;
  /**
   * The repeating schedule whose occurrence the Run is (COR-3185). A field of its own, so a Worker
   * from before repeating schedules reads the Run's session as a Worker since does: the session it
   * names, never its own Workflow ID as for `scheduleId`.
   */
  readonly recurringScheduleId?: string | undefined;
  /** The occurrence is a run a person started now, as Weft's fire origin marks it `manual`. */
  readonly recurringManual?: true | undefined;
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
  /**
   * A child agent's Run (COR-3187): the Run that dispatched it, as Weft records a child task's
   * origin, so `bureau.tasks` reads its parent without asking the parent's Workflow.
   */
  readonly delegatedBy?: ChildOrigin | undefined;
}

/** The Run that dispatched a child agent, as Weft's `AgentTaskOrigin` names it (COR-3187). */
interface ChildOrigin {
  /** The parent Run's reference, `<Workflow ID>@<Run ID>`. */
  readonly runId: string;
  /** The parent Run's session. */
  readonly contextId: string;
  /** The parent Run's agent. */
  readonly agentName: string;
  /** The tool call that dispatched the child. */
  readonly toolCallId: string;
}

/**
 * Where a child agent's Run stands in its delegation tree (COR-3187), which its own dispatches
 * count from: the tree is named by its root Run, and a root Run's own children are at level 1.
 */
interface ChildDelegation {
  /** The root Run's reference, which names the tree's ledger record. */
  readonly tree: string;
  /** The child's level below the root: 1 for a root's own child. */
  readonly level: number;
  /** The references of the Runs above it, nearest first: its parent, then each ancestor to the root. */
  readonly ancestors: readonly string[];
  /** Whether the tree's ledger holds a `concurrentChildren` slot for it, which it gives back when it ends. */
  readonly reserved: boolean;
  /** The context the tree's root ran in, which every record of the tree names, as Weft's `chat`. */
  readonly chat: { readonly contextId: string; readonly incarnation: string };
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
  /** Only a {@link childSessionWorkflowName} session carries it (COR-3187). */
  readonly delegation?: ChildDelegation;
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
  /** `reject` is a `deny` with a required reason; only a tool approval takes it (COR-3182). */
  readonly decision: 'approve' | 'deny' | 'reject';
  /** The note a tool approval's decision leaves, which a refused call's error result carries. */
  readonly reason?: string;
  /**
   * The arguments a tool approval's `approve` resumes the call with (COR-3182), as Weft passes a
   * reviewer's edited arguments to `resumeApproval`; left out, the call runs with its own. A tool
   * policy that asks again for the edited arguments holds the call under the next revision, and
   * the approve answers `superseded`, as on Weft. The driver refuses a decision that names them when its review policy matches the review, as Weft
   * does. A repeated decision ID replays only with the same arguments.
   */
  readonly arguments?: JSONValue;
  /** Who decided a tool approval, which the driver sets from the caller it checked. */
  readonly principal?: string;
  /**
   * The reviewer a tool approval's decision is made by, as Weft's `ResolveReviewInput.reviewer`
   * (COR-3182): verified by the host's trusted ingress, never read from a request payload. A
   * review policy that matches the held call requires one and asks its `mayDecide` about it. The
   * driver never sends it to the Run, so no Run history holds it.
   */
  readonly reviewer?: Principal;
  /**
   * Set by the driver alone, never by a caller (COR-3183): the driver read the held call's approval
   * as past its binding's `expiresAt`, as Weft's list leaves an expired review out. The Run then
   * answers only the decision ID it is already settling, once it settles, and any other decision
   * on the call as one on a review no longer pending.
   */
  readonly pastExpiry?: true;
  /**
   * Where the person decided a tool approval (COR-3188), as Weft's
   * `ResolveReviewInput.decisionSurface`: `bureau.reviews.resolve` passes the caller's, for a tool
   * approval only. The Run keeps it on the review it closes and the settling Activity on the
   * outcome row's `approvalDecision`. A field an older Run ignores: it issues no command.
   */
  readonly decisionSurface?: ApprovalDecisionSurface;
}

export type ReviewOutcome =
  | {
      readonly status: 'admitted' | 'replayed';
      readonly decision: ReviewCommand['decision'];
      /**
       * An approve whose call the tool's policy asked again for (COR-3182), as Weft's
       * `ResolveReviewResult.superseded`: the call did not run and is held under the review's next
       * revision.
       */
      readonly superseded?: true;
    }
  | {
      readonly status: 'conflict' | 'review-mismatch' | 'closed';
      /**
       * Why a tool approval's decision was refused without being recorded (COR-3182), as Weft says
       * it: its CONFLICT `Cannot approve: ...` for an approve refused before the call ran, that the
       * review is already being resolved, or that its round changed, and, with `closed`, its
       * `NOT_FOUND` `No pending review with id "<review ID>"` for a review no longer pending. Absent
       * for a decision ID's own conflict and for a review that is not a tool approval.
       */
      readonly message?: string;
    };

export interface ReviewWait {
  readonly reviewId: string;
  readonly revision: number;
  /** A tool approval's call (COR-3182); absent for the review before the first step. */
  readonly callId?: string;
  readonly toolName?: string;
  readonly arguments?: JSONValue;
  /**
   * The action a held call asked approval with, as Weft lists it on the call's review, so a
   * review policy can match it (COR-3182).
   */
  readonly action?: ToolAction;
  /**
   * When a held call's approval lapses (COR-3183): its signed binding's `expiresAt`, in epoch
   * milliseconds, as Weft expires the call's review. Absent for a Run started before approvals
   * expired, and for the review before the first step, which never expires.
   */
  readonly expiresAt?: number;
}

/** The review ID of the tool approval that holds `callId` in a Run (COR-3182). */
export function approvalReviewId(executionId: string, callId: string): string {
  return `${executionId}/approval/${callId}`;
}

/** Whether a review ID names a tool approval of the Run `executionId` (COR-3182). */
export function isApprovalReviewId(executionId: string, reviewId: string): boolean {
  return reviewId.startsWith(`${executionId}/approval/`);
}

/**
 * A tool call held for approval as a Run keeps it (COR-3182): the step's signed pending approval,
 * with its token and binding, as the step committed it.
 */
export type HeldApproval = SignedPendingToolApproval & {
  readonly approvalBinding: ApprovalBindingPayload;
};

/** A call a Run holds for approval, as {@link sessionHeldApprovalQuery} answers it (COR-3182). */
export interface HeldApprovalQuery {
  readonly wait: ReviewWait;
  /** The call's signed approval, with its token and binding, as the Run holds it. */
  readonly approval: HeldApproval;
  /** The agent the Run runs, as Weft names it on the call's review. */
  readonly agentName: string;
}

/**
 * One review a Run holds or held, as {@link sessionReviewsQuery} answers it (COR-3184). `status`
 * is Weft's review status: `pending` while the Run holds it, then how it closed. A decided review
 * names who decided it and when, with the reason given; an expired one is decided by
 * `system:expiry` at the binding's expiry, as Weft's expiry pass records it.
 */
export interface SessionReviewRecord {
  /** `tool-approval` for a held call, `human-wait` for the review before the first step. */
  readonly kind: 'tool-approval' | 'human-wait';
  readonly wait: ReviewWait;
  /** When the Run asked, in epoch milliseconds of Workflow time. */
  readonly requestedAt: number;
  readonly status: 'pending' | 'approved' | 'denied' | 'rejected' | 'expired' | 'canceled';
  /** A tool approval's signed approval, as the Run held it. */
  readonly approval?: HeldApproval;
  readonly decidedBy?: string;
  /** When it closed, in epoch milliseconds. */
  readonly decidedAt?: number;
  readonly reason?: string;
  /** Where a decided tool approval was decided, when its decision said (COR-3188). */
  readonly decisionSurface?: ApprovalDecisionSurface;
}

/** What {@link sessionReviewsQuery} answers (COR-3184). */
export interface SessionReviews {
  /** The agent the Run runs, as Weft names it on each review. */
  readonly agentName: string;
  /** The review before the first step, then each held call, oldest first. */
  readonly reviews: readonly SessionReviewRecord[];
}

/** How the owner decided a held call, as the settling Activity is told (COR-3182). */
interface ApprovalDecision {
  readonly decision: ReviewCommand['decision'];
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly reason?: string;
  /** The arguments an `approve` resumes the call with, when the decider named them. */
  readonly arguments?: JSONValue;
  /** Where the decider decided, when the decision said (COR-3188). */
  readonly decisionSurface?: ApprovalDecisionSurface;
}

/** What settling a decided tool approval asks a Worker to do (COR-3182). */
export interface ApprovalSettlementRequest extends StepRequest {
  /** The step's committed conversation, whose waiting row the outcome replaces. */
  readonly seed: { readonly conversation: ConversationHistory };
  /** The call ID of the waiting row, which can differ from the one the approval was signed with. */
  readonly callId: string;
  readonly approval: HeldApproval;
  readonly decision: ApprovalDecision;
}

/**
 * What settling a tool approval did (COR-3182): the outcome replaced the waiting row
 * (`settled`); the resumed call asked for approval again, so the review stays open with the new
 * approval (`asked-again`); or the call was refused before it ran, so it stays open as it was
 * (`refused`).
 */
export type ApprovalSettlement =
  | {
      readonly status: 'settled';
      readonly conversation: ConversationHistory;
      /** A taint a guardrail's scan of the approved call's result raised. */
      readonly taint?: PersistedSessionTaint;
      /**
       * An approved child-run call (COR-3187 correction 1), which ran nothing: its row is pending,
       * and the Workflow answers it as it answers a call that was never held. Only
       * `bureauSettleDelegatingToolApproval` returns it.
       */
      readonly childCall?: DeferredChildCall;
    }
  | { readonly status: 'asked-again'; readonly approval: HeldApproval }
  | { readonly status: 'refused'; readonly message: string };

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
  /** The tool calls the Run holds for an owner decision (COR-3182), oldest first. */
  readonly approvals?: readonly ReviewWait[];
  /**
   * The held calls whose approval lapsed before anyone decided them (COR-3183), oldest first, each
   * with the Workflow time it lapsed at. Absent for a Run started before approvals expired.
   */
  readonly expired?: readonly { readonly wait: ReviewWait; readonly at: number }[];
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

export type StoredToolResult = Omit<ToolExecutionResult, 'result' | 'stream'> & {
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
  /**
   * What the run's `RunErrorEvent` said of the error that ended the step (COR-3188), as Weft keeps
   * it for a task's failure. Absent from a result with no error, and from one an older Worker wrote.
   */
  readonly failure?: StoredRunFailure;
};

/** How two parts of one run's cost were worked out, as one. */
function combineAccounting(
  previous: StoredRunResult['accounting'],
  next: StoredRunResult['accounting'],
): StoredRunResult['accounting'] {
  if (previous === undefined || next === undefined) return previous ?? next;
  const bases = new Set(
    [previous.costBasis, next.costBasis].filter((basis) => basis !== undefined),
  );
  const [basis] = bases;
  const billing = [...new Set([...(previous.billing ?? []), ...(next.billing ?? [])])].toSorted();
  return {
    ...(basis === undefined ? {} : { costBasis: bases.size > 1 ? 'mixed' : basis }),
    ...(previous.costIncomplete || next.costIncomplete ? { costIncomplete: true } : {}),
    ...(billing.length > 0 ? { billing } : {}),
    ...(previous.tokensUnstated || next.tokensUnstated ? { tokensUnstated: true } : {}),
  };
}

/** The known cost of two parts of one run; `accounting` says when a part of it is unknown. */
function combineCost(
  previous: StoredRunResult['costEstimate'],
  next: StoredRunResult['costEstimate'],
  usage: StoredRunResult['usage'],
): StoredRunResult['costEstimate'] {
  if (previous === undefined || next === undefined) {
    const only = previous ?? next;
    return only === undefined ? undefined : { ...only, usage };
  }
  return {
    ...next,
    promptCost: previous.promptCost + next.promptCost,
    completionCost: previous.completionCost + next.completionCost,
    cacheWriteCost: previous.cacheWriteCost + next.cacheWriteCost,
    cacheReadCost: previous.cacheReadCost + next.cacheReadCost,
    ...(previous.reportedCost === undefined && next.reportedCost === undefined
      ? {}
      : { reportedCost: (previous.reportedCost ?? 0) + (next.reportedCost ?? 0) }),
    totalCost: previous.totalCost + next.totalCost,
    usage,
  };
}

/** A run's result so far, with its next step's added. The Workflow bundle imports no Operative code. */
export function appendStep(
  previous: StoredRunResult | undefined,
  next: StoredRunResult,
): StoredRunResult {
  if (previous === undefined) return next;
  const appended: StoredRunResult = {
    ...next,
    steps: [...previous.steps, ...next.steps],
    parts: [...previous.parts, ...next.parts],
    usage: {
      prompt: previous.usage.prompt + next.usage.prompt,
      completion: previous.usage.completion + next.usage.completion,
      total: previous.usage.total + next.usage.total,
      // A count either step left unstated stays unstated.
      ...(previous.usage.unstated === undefined && next.usage.unstated === undefined
        ? {}
        : {
            unstated: [
              ...new Set([...(previous.usage.unstated ?? []), ...(next.usage.unstated ?? [])]),
            ],
          }),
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
  const accounting = combineAccounting(previous.accounting, next.accounting);
  const costEstimate = combineCost(previous.costEstimate, next.costEstimate, appended.usage);
  return {
    ...appended,
    ...(accounting === undefined ? {} : { accounting }),
    ...(costEstimate === undefined ? {} : { costEstimate }),
  };
}

/** The error that ended a step, as its run's `RunErrorEvent` named it (COR-3188). */
export interface StoredRunFailure {
  /** `AgentRunError.code`, as the run raised it. */
  readonly code: string;
  /** `AgentRunError.kind`, as the run raised it. */
  readonly kind: string;
  /** The failing step's index in the Run, from zero. */
  readonly step: number;
  /** The tool call whose error ended the step, by the tool's name and the call's ID. */
  readonly toolCall?: { readonly name: string; readonly callId: string };
}

interface StepOutcome {
  readonly result: StoredRunResult;
  readonly finished: boolean;
  /** The taint this step raised, which holds for the session's later steps. */
  readonly taint?: PersistedSessionTaint;
  /**
   * The child-agent calls the step left for its Workflow to answer (COR-3187), each by the call ID
   * of its pending row. Only `bureauDelegatingAgentStep` returns them.
   */
  readonly childCalls?: readonly DeferredChildCall[];
}

/**
 * The input a dispatch starts a child with (COR-3187): a message, content parts, or a
 * conversation, as a session's seed is.
 */
type ChildInput = SessionSeed;

/**
 * What one of the five child-run tools asked of the Workflow (COR-3187). The tools run nothing in
 * the step: the Workflow answers each, between steps, as Weft's tool answers it.
 */
export type ChildCallRequest =
  | {
      readonly kind: 'dispatch';
      readonly agent: string;
      readonly input: ChildInput;
      readonly parentCancellation: BureauChildParentCancellation;
    }
  | { readonly kind: 'list' }
  | { readonly kind: 'get' | 'wait' | 'cancel'; readonly childRunId: string };

/** A child-run tool call a step left for its Workflow, by the call ID of its pending row. */
export interface DeferredChildCall {
  readonly callId: string;
  readonly request: ChildCallRequest;
}

/**
 * A child agent's record as the parent's child-run tools answer it (COR-3187): Weft's child record,
 * whose `childRunId` is the child's Run reference and whose workflow is its Temporal Workflow.
 */
export type ChildRecord = BureauChildRecord;

/** What the Workflow asks before it starts a child agent (COR-3187). */
export interface ChildPreparationRequest {
  readonly scope: string;
  readonly principal: string;
  /** The dispatching Run's reference and agent. */
  readonly parentRunId: string;
  readonly parentAgentName: string;
  /** The child's agent. */
  readonly agentName: string;
  /**
   * The dispatch's place in the parent: its step, and the dispatch call's ordinal among the
   * step's tool calls, from which the child's Workflow ID is derived, so a dispatch held for
   * approval and one answered at once never share it.
   */
  readonly step: number;
  readonly ordinal: number;
  /** The tree the dispatching Run belongs to, named by its root Run's reference. */
  readonly tree: string;
  /** The dispatching Run's level: 0 for a root. */
  readonly level: number;
  /** The Runs above the child, nearest first: the dispatching Run, then each ancestor to the root. */
  readonly ancestors: readonly string[];
}

/**
 * Whether a child may start (COR-3187): with the definition it is pinned to and whether a
 * `concurrentChildren` slot was reserved for it, or refused with Weft's dispatch rejection.
 */
export type ChildPreparation =
  | {
      readonly status: 'prepared';
      readonly definition: TemporalAgentDefinition;
      readonly reserved: boolean;
      /**
       * The child's Workflow ID, `bureau-` and a digest of the parent's Run, the step and the
       * ordinal, so a retry, replay or restart names the same child, and no context of the
       * parent's, which owns the Workflow IDs that start with its own, claims it.
       */
      readonly childWorkflowId: string;
      /** The digest the child's session identity carries, of its Workflow ID and agent. */
      readonly digest: string;
      /**
       * The grant the child's budget was reserved against, as Weft names it: the root's, or the
       * dispatching child's own. Set only when the Worker sets Weft's delegation limits.
       */
      readonly parentGrantId?: string;
    }
  | {
      readonly status: 'rejected';
      readonly code: 'unknown-agent' | 'depth-exhausted' | 'budget-exhausted';
      readonly reason: string;
    };

/**
 * One of Weft's child audit entries for the Worker's host to record (COR-3187 correction 1): the
 * child's start once it committed, or how it ended once its parent observed it, with the child's
 * record as the parent holds it then.
 */
export interface ChildAuditRequest {
  readonly scope: string;
  readonly principal: string;
  readonly event: 'started' | 'settled';
  readonly record: ChildRecord;
}

/** Gives back a child's `concurrentChildren` slot (COR-3187). */
export interface ChildReleaseRequest {
  readonly scope: string;
  readonly principal: string;
  readonly tree: string;
  readonly childWorkflowId: string;
}

/** What the Workflow answered a step's child-run calls with (COR-3187). */
export interface ChildCallsRequest extends StepRequest {
  /** The step's committed conversation, whose pending rows the answers replace. */
  readonly seed: { readonly conversation: ConversationHistory };
  /**
   * Whether the answers are of calls an owner approved (correction 1), which the parent's
   * guardrails scan as Weft scans an approved call's result: outside any step, at step 0.
   */
  readonly approved?: boolean;
  readonly answers: readonly {
    readonly callId: string;
    /** The tool the call named, as its pending row in the step's result names it. */
    readonly toolName: string;
    readonly answer: JSONValue;
  }[];
}

/** The answers written over their rows, as the parent's guardrails passed them (COR-3187). */
export interface ChildCallsSettlement {
  readonly conversation: ConversationHistory;
  /** Each answer as it was written, by call ID, so the step's result holds what its rows hold. */
  readonly results: readonly { readonly callId: string; readonly result: StoredToolResult }[];
  /** A taint a guardrail's scan of an answer raised. */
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
const SESSION_ACTIVITY_START_TO_CLOSE_MILLISECONDS = 5 * 60 * 1000;

/**
 * How much longer than its goal's validator timeout a validation Activity may run (COR-3186): time
 * to resolve the validator and report its verdict after the timeout ends it.
 */
const VALIDATOR_ACTIVITY_MARGIN_MILLISECONDS = 60 * 1000;

/**
 * The start-to-close timeout of the validation Activity of a goal that set no validator timeout
 * (COR-3186): a year, so the validator runs as long as it does on Weft, which sets it no bound. Its
 * heartbeat timeout still ends an attempt whose Worker stopped.
 */
export const UNBOUNDED_VALIDATION_MILLISECONDS = 365 * 24 * 60 * 60 * 1000;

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
  /**
   * A step of a Run that holds a tool call for its owner's approval (COR-3182), with or without a
   * context, retried as `bureauRetryingAgentStep` is. A call that asks for approval ends the step
   * with the signed pending approval in its result, which the Workflow holds as a wait. It is its
   * own Activity type, so a Worker from before tool approvals never runs one: such a Worker would
   * neither sign the approval for another process nor keep a retry from asking twice.
   */
  bureauApprovalAgentStep(request: StepRequest): Promise<StepOutcome>;
  /**
   * Settles a decided tool approval (COR-3182): runs the approved call through `resumeApproval`,
   * or revokes a refused one, and writes the outcome over the call's waiting row. Its claim of the
   * call, compared and set in the saved-result store, is the fence between attempts: an attempt
   * that finds or loses it never runs the call, and fails closed as one that may have run it.
   */
  bureauSettleToolApproval(request: ApprovalSettlementRequest): Promise<ApprovalSettlement>;
  bureauValidateGoalAttempt(request: GoalValidationRequest): Promise<GoalAttemptVerdict>;
  /**
   * The goal controller's next move (COR-3186): commits what happened to the goal's record and,
   * when the goal goes on, checks the owner's authority and prepares the next attempt's start. It
   * starts nothing, so a retry or a lost Worker repeats no effect: the controller starts each
   * attempt itself, as a child Workflow under the ID this returns. It is its own Activity type, so a
   * Worker from before goals never runs one.
   */
  bureauAdvanceGoal(request: GoalAdvanceRequest): Promise<GoalAdvance>;
  /**
   * A step of a Run that can dispatch child agents (COR-3187), with or without a context, retried
   * and holding approvals as `bureauApprovalAgentStep` does. When the resolver names the agent's
   * `children`, its toolbox holds Weft's five child-run tools, which run nothing: each leaves its
   * call for the Workflow to answer between steps. It is its own Activity type, so a Worker from
   * before child agents never runs one.
   */
  bureauDelegatingAgentStep(request: StepRequest): Promise<StepOutcome>;
  /**
   * Pins a child agent's definition and checks Weft's delegation limits before the Workflow starts
   * it (COR-3187), reserving the child's budget in the Worker's ledger. It starts nothing, and a
   * retry answers the reservation the child already holds.
   */
  bureauPrepareChildAgent(request: ChildPreparationRequest): Promise<ChildPreparation>;
  /** Gives back a child's `concurrentChildren` slot once it ends or failed to start (COR-3187). */
  bureauReleaseChildAgent(request: ChildReleaseRequest): Promise<void>;
  /**
   * Settles a decided tool approval of a Run that can dispatch child agents (COR-3187 correction
   * 1), as `bureauSettleToolApproval` does, with the step's child-run tools in its toolbox. An
   * approved child-run call runs nothing: its row is left pending and the call returned as
   * `childCall`, which the Workflow answers. It is its own Activity type, so a Worker without the
   * child-run tools never settles such a call.
   */
  bureauSettleDelegatingToolApproval(
    request: ApprovalSettlementRequest,
  ): Promise<ApprovalSettlement>;
  /**
   * Records one of Weft's child audit entries with the Worker's host's audit writer (COR-3187
   * correction 1), under a key that records it once however often it runs.
   */
  bureauRecordChildAudit(request: ChildAuditRequest): Promise<void>;
  /**
   * Writes the Workflow's answers to a step's child-run calls over their pending rows (COR-3187),
   * each passed through the parent's tool-result guardrails first, as Weft scans a child's answer.
   * It dispatches, waits on and cancels nothing.
   */
  bureauSettleChildCalls(request: ChildCallsRequest): Promise<ChildCallsSettlement>;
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

/** A repeated decision ID replays its receipt when it asks the same; otherwise it conflicts. */
export function replayReview(prior: ReviewCommand, command: ReviewCommand): ReviewOutcome {
  return prior.reviewId === command.reviewId &&
    prior.revision === command.revision &&
    prior.decision === command.decision &&
    prior.reason === command.reason &&
    canonicalJson(prior.arguments) === canonicalJson(command.arguments)
    ? { status: 'replayed', decision: prior.decision }
    : { status: 'conflict' };
}
export type InputUpdateOutcome = SessionInputAdmissionOutcome;
