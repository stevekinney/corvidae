import {
  ActivityCancellationType,
  ActivityFailure,
  allHandlersFinished,
  ApplicationFailure,
  CancellationScope,
  ChildWorkflowCancellationType,
  ChildWorkflowFailure,
  type ChildWorkflowHandle,
  condition,
  defineQuery,
  defineUpdate,
  getExternalWorkflowHandle,
  isCancellation,
  ParentClosePolicy,
  patched,
  proxyActivities,
  setHandler,
  startChild,
  WorkflowIdReusePolicy,
  workflowInfo,
} from '@temporalio/workflow';

import type { JSONValue } from 'armorer';
import type { ConversationHistory } from 'conversationalist';

import type { GoalState } from '../goal-state';
import {
  APPROVAL_SETTLEMENT_FAILED,
  childSessionWorkflowName,
  type ChildCallRequest,
  type ChildRecord,
  type DeferredChildCall,
  type SessionIdentity,
  type ApprovalSettlement,
  approvalReviewId,
  type HeldApproval,
  type HeldApprovalQuery,
  sessionApprovalUpdate,
  sessionHeldApprovalQuery,
  type StepRequest,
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
  type SessionReviewRecord,
  type SessionReviews,
  type SessionStart,
  type SessionState,
  sessionReviewsQuery,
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
  UNBOUNDED_VALIDATION_MILLISECONDS,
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
/**
 * COR-3184: a Run started after this change answers {@link sessionReviewsQuery} with every review
 * it holds or held, which `bureau.reviews` lists and reads. A Run recorded before it registers no
 * such Query, and the driver reads its pending reviews from the state Query.
 */
const sessionReviewsPatch = 'bureau-session-reviews-v1';
const sessionReviews = defineQuery<SessionReviews>(sessionReviewsQuery);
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
/**
 * COR-3186: a goal attempt whose goal set no validator timeout waits on its validator as Weft
 * does, without the five minutes the session Activities may run: its validation Activity's
 * start-to-close timeout is {@link UNBOUNDED_VALIDATION_MILLISECONDS}, and its heartbeat timeout
 * still ends an attempt whose Worker stopped. Only such an attempt reaches this patch.
 */
const unboundedValidatorPatch = 'bureau-goal-validator-unbounded-v1';
/**
 * COR-3187 correction 1: a goal's cancel that lands after its attempt's start command and before
 * the attempt has started is lost by Temporal, which asks to cancel an attempt that does not exist
 * yet, and that request fails; the start then succeeds and the goal waits on an attempt nothing
 * stops. A controller that reaches this patch asks the started attempt to stop itself. Only a
 * controller whose cancel landed during a start reaches it, and no such Run recorded before it
 * ever ended.
 */
const goalStartCancelPatch = 'bureau-goal-cancel-after-start-v1';
const supersedeInput = defineUpdate<InputUpdateOutcome, [InputCommand]>(
  sessionInputSupersedeUpdate,
);
/**
 * COR-3182: a Run started after this change holds a tool call that asks for approval as a wait
 * between steps, and settles the owner's decision before its next step. Its steps run as
 * `bureauApprovalAgentStep` and each decision as `bureauSettleToolApproval`, Activity types a
 * Worker from before this change does not register, and it takes decisions through an Update of
 * their own and answers a held call's signed approval through a Query of its own. A Run recorded
 * before it runs its steps as it did.
 */
const toolApprovalPatch = 'bureau-tool-approval-v1';
const { bureauApprovalAgentStep, bureauSettleToolApproval } = proxyActivities<SessionActivities>({
  ...activityOptions,
  scheduleToCloseTimeout: RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS,
  retry: { maximumAttempts: 3 },
});
const approvalDecision = defineUpdate<ReviewOutcome, [ReviewCommand]>(sessionApprovalUpdate);
const heldApproval = defineQuery<HeldApprovalQuery | undefined, [string]>(sessionHeldApprovalQuery);
/**
 * COR-3183: a Run started after this change lets a held call's approval lapse at its signed
 * binding's `expiresAt`, as Weft expires the call's review: it waits for a decision only until
 * then, on a timer of Workflow time that runs while another call's decision settles, and a decision
 * that lands after it answers as one on a review no longer pending. A step whose last held call to
 * finish lapsed starts no step for its decisions: the Run ends with the result, or takes its next
 * step only to answer input it admitted meanwhile whose own `expiresAt` has not passed; input that
 * expired settles `expired` and starts no step, after a lapse or a finished step alike. When a
 * settlement and another call's lapse reach the Run in one Workflow Task, the lapse is taken first
 * and the settlement finishes last. A Run recorded before it waits for each
 * decision, as it did. No history recorded before the patch was released holds it.
 */
const approvalExpiryPatch = 'bureau-approval-expiry-v1';
/**
 * COR-3187: a Run started after this change can dispatch child agents, as a Weft run does through
 * Bureau's child-run tools. Its steps run as `bureauDelegatingAgentStep`, an Activity type a Worker
 * from before it does not register, whose child-run calls run nothing: the Run answers each between
 * steps. A dispatch is checked and reserved by `bureauPrepareChildAgent` and started by this
 * Workflow as a `bureauChildAgentSession` child, under a Workflow ID derived from the step and the
 * call, so it starts once whatever retries, replays or restarts. A wait holds the Run between steps
 * until the child ends, and `bureauSettleChildCalls` writes the answers over the calls' rows,
 * scanned by the parent's guardrails. A cancel of the Run cancels its `cascade` children. A Run
 * recorded before it runs its steps as it did.
 *
 * Correction 1, while the patch is unreleased: a held call is offered as soon as its step commits,
 * and a decision on it is settled while the Run waits on a child, by
 * `bureauSettleDelegatingToolApproval`, which answers an approved child-run call for this Workflow
 * to dispatch or cancel as it does an unheld one. Each child's start and end are audited by
 * `bureauRecordChildAudit`, and the Run gives an ended child's slot back, as well as the child from
 * its own end. The Run issues both only from its own flow, at a step, dispatch, cancel, the end of
 * a wait and its own end, never from a child's end, so their commands keep one order on replay.
 */
const childAgentsPatch = 'bureau-child-agents-v1';
const { bureauDelegatingAgentStep, bureauSettleDelegatingToolApproval } =
  proxyActivities<SessionActivities>({
    ...activityOptions,
    scheduleToCloseTimeout: RETRYING_STEP_SCHEDULE_TO_CLOSE_MILLISECONDS,
    retry: { maximumAttempts: 3 },
  });
/**
 * They start, wait on and cancel nothing, and a retry answers what the first attempt did, so each
 * may run again until it answers, waiting meanwhile for a Worker that registers it.
 */
const {
  bureauPrepareChildAgent,
  bureauReleaseChildAgent,
  bureauSettleChildCalls,
  bureauRecordChildAudit,
} = proxyActivities<SessionActivities>({
  ...activityOptions,
  retry: { initialInterval: '1 second', maximumInterval: '1 minute' },
});

/** A child agent a Run started, as its child-run tools read it (COR-3187). */
interface ChildEntry {
  record: ChildRecord;
  readonly workflowId: string;
  readonly runId: string;
  /** Whether the child's Workflow has ended, which a cancel's cascade waits for. */
  ended: boolean;
  /** Why the Run asked the child to stop, which its record keeps once it ends canceled. */
  cancelReason?: string | undefined;
  /** Whether a delegation ledger holds a `concurrentChildren` slot for the child. */
  readonly reserved: boolean;
  /** Whether the Run has audited the child's end and given its slot back. */
  observed: boolean;
  /** Whether the child's `child.started` entry is written, before which its end is not audited. */
  announced: boolean;
}

/** How a child ended, as Weft's child record says it (`settlementFromRunResult`). */
function childSettlement(
  result: StoredRunResult | undefined,
): Pick<ChildRecord, 'status' | 'outcome'> {
  if (result === undefined) return { status: 'completed', outcome: {} };
  const status =
    result.finishReason === 'aborted'
      ? 'aborted'
      : result.finishReason === 'stop-condition'
        ? 'completed'
        : 'failed';
  return {
    status,
    outcome: {
      finishReason: result.finishReason,
      content: result.content,
      ...(result.parts === undefined ? {} : { parts: result.parts }),
      ...(result.error === undefined ? {} : { reason: result.error }),
    },
  };
}

/**
 * A Run's child agents (COR-3187): the children it started, kept in its own state, and the answers
 * to a step's child-run calls, as Weft's child-run tools answer them. A dispatch is prepared and
 * started in a non-cancellable scope, so a cancel that lands meanwhile finds the child started and
 * cascades to it. `root` is the Run's root scope, whose cancel this reads.
 */
function createChildAgents(context: {
  readonly start: SessionStart;
  readonly executionId: string;
  readonly sessionId: string;
  readonly root: CancellationScope;
}) {
  const { start, executionId, sessionId, root } = context;
  const { scope, principal } = start.identity;
  const delegation = start.delegation;
  const tree = delegation?.tree ?? executionId;
  const level = delegation?.level ?? 0;
  const ancestors = [executionId, ...(delegation?.ancestors ?? [])];
  // The root's context, as Weft stamps a chain's chat on each of its records (COR-1955): a Run
  // that continues a context names its incarnation, and a context's first Run is its incarnation.
  const chat = delegation?.chat ?? {
    contextId: sessionId,
    incarnation: start.identity.incarnation ?? workflowInfo().runId,
  };
  const children = new Map<string, ChildEntry>();
  /** The Run's child audit writes and slot releases, which run one at a time, whatever cancel lands. */
  let serial: Promise<unknown> = Promise.resolve();
  /**
   * Runs `work` once every audit write and release asked before it has finished, so a caller that
   * finds nothing left to observe never runs ahead of another caller still writing, and a child's
   * `child.<status>` always follows its `child.started`.
   */
  const inOrder = (work: () => Promise<void>): Promise<void> => {
    const run = serial.then(() => CancellationScope.nonCancellable(work));
    serial = run.catch(() => undefined);
    return run;
  };
  /** Moves a running record to how it ended, once, as Weft's `settle` does. */
  const settle = (entry: ChildEntry, ended: Pick<ChildRecord, 'status' | 'outcome'>) => {
    if (entry.record.status !== 'running') return;
    const now = Date.now();
    entry.record = {
      ...entry.record,
      ...ended,
      revision: entry.record.revision + 1,
      updatedAt: now,
      settledAt: now,
    };
  };
  /**
   * Records Weft's `child.<status>` entry for each child the Run has seen end and not yet audited,
   * in the order the Run started them, and gives each one's slot back, as Weft's `afterSettled`
   * does, so a child that ends however it ends, terminated included, frees its slot once its parent
   * sees it; the child's own end gives it back too, and a second release writes nothing. The Run
   * calls it only from its own flow, one command at a time, and never from a child's end: whatever
   * Workflow Tasks the child's end and the Run's own Activities land in, the commands come in one
   * order.
   */
  const observe = (): Promise<void> =>
    inOrder(async () => {
      // The children as they stand now: one that starts during the walk, or whose `child.started`
      // is not yet written, is left to the Run's next flow point, so its end follows its start
      // (correction 2).
      const present = Array.from(children.values());
      for (const entry of present) {
        if (entry.record.status === 'running' || entry.observed || !entry.announced) continue;
        entry.observed = true;
        const record = entry.record;
        await bureauRecordChildAudit({ scope, principal, event: 'settled', record });
        if (entry.reserved) {
          await bureauReleaseChildAgent({
            scope,
            principal,
            tree,
            childWorkflowId: entry.workflowId,
          });
        }
      }
    });
  const watch = (
    entry: ChildEntry,
    handle: ChildWorkflowHandle<typeof bureauChildAgentSession>,
  ) => {
    const ended = async (): Promise<Pick<ChildRecord, 'status' | 'outcome'>> => {
      try {
        return childSettlement(await handle.result());
      } catch (error) {
        if (isCancellation(error)) {
          // A child its owner cancelled directly reads as Weft's own cancel does (correction 1).
          return {
            status: 'aborted',
            outcome: { reason: entry.cancelReason ?? 'Canceled via Bureau' },
          };
        }
        const cause = error instanceof ChildWorkflowFailure ? error.cause : undefined;
        return {
          status: 'failed',
          outcome: {
            reason: cause?.message ?? (error instanceof Error ? error.message : String(error)),
          },
        };
      }
    };
    void ended().then((settlement) => {
      entry.ended = true;
      settle(entry, settlement);
      return settlement;
    });
  };
  const requestCancel = async (entry: ChildEntry) => {
    await CancellationScope.nonCancellable(() =>
      getExternalWorkflowHandle(entry.workflowId, entry.runId).cancel(),
    );
  };
  const dispatch = (
    request: Extract<ChildCallRequest, { kind: 'dispatch' }>,
    callId: string,
    step: number,
    ordinal: number,
  ): Promise<JSONValue> => {
    // A Run asked to stop admits no new child, as Weft's `parent-terminal` refusal.
    if (root.consideredCancelled) {
      return Promise.resolve({
        outcome: 'rejected',
        code: 'parent-terminal',
        reason: `Run "${executionId}" is being cancelled`,
      });
    }
    return CancellationScope.nonCancellable(async (): Promise<JSONValue> => {
      // A slot an ended child gives back is free before the next child is counted.
      await observe();
      const prepared = await bureauPrepareChildAgent({
        scope,
        principal,
        parentRunId: executionId,
        parentAgentName: start.agentName,
        agentName: request.agent,
        step,
        ordinal,
        tree,
        level,
        ancestors,
      });
      if (prepared.status === 'rejected') {
        return { outcome: 'rejected', code: prepared.code, reason: prepared.reason };
      }
      const { childWorkflowId } = prepared;
      const identity: SessionIdentity = {
        version: 1,
        scope,
        principal,
        sessionId: childWorkflowId,
        commandId: `child/${executionId}/${callId}`,
        digest: prepared.digest,
        agentName: request.agent,
        delegatedBy: {
          runId: executionId,
          contextId: sessionId,
          agentName: start.agentName,
          toolCallId: callId,
        },
      };
      const childStart: SessionStart = {
        identity,
        agentName: request.agent,
        definition: prepared.definition,
        input: request.input,
        // A child starts with no taint of its parent's, as a catalog dispatch does on Weft.
        delegation: { tree, level: level + 1, ancestors, reserved: prepared.reserved, chat },
      };
      let handle: ChildWorkflowHandle<typeof bureauChildAgentSession>;
      try {
        handle = await startChild(bureauChildAgentSession, {
          workflowId: childWorkflowId,
          args: [childStart],
          memo: { [sessionMemoKey]: identity },
          workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          // Only a cancel of the parent reaches a child, as on Weft: a parent that completes or
          // fails leaves it running.
          parentClosePolicy: ParentClosePolicy.ABANDON,
          cancellationType: ChildWorkflowCancellationType.ABANDON,
        });
      } catch (error) {
        // A start that failed gives its slot back, so no reservation outlives it.
        if (prepared.reserved) {
          await bureauReleaseChildAgent({ scope, principal, tree, childWorkflowId });
        }
        return {
          outcome: 'rejected',
          code: 'start-failed',
          reason: error instanceof Error ? error.message : String(error),
        };
      }
      const now = Date.now();
      const childRunId = `${childWorkflowId}@${handle.firstExecutionRunId}`;
      const entry: ChildEntry = {
        workflowId: childWorkflowId,
        runId: handle.firstExecutionRunId,
        ended: false,
        reserved: prepared.reserved,
        observed: false,
        announced: false,
        record: {
          schemaVersion: 2,
          parentRunId: executionId,
          childRunId,
          parentAgentName: start.agentName,
          childAgentName: request.agent,
          status: 'running',
          revision: 1,
          createdAt: now,
          updatedAt: now,
          recoveries: 0,
          workflow: {
            kind: 'durable',
            workflowType: childSessionWorkflowName,
            workflowId: childWorkflowId,
          },
          parentCancellation: request.parentCancellation,
          principal,
          // Under Weft's delegation limits, the child's own grant and the one it counts against.
          ...(prepared.parentGrantId === undefined
            ? {}
            : { grantId: `delegation:${childRunId}`, parentGrantId: prepared.parentGrantId }),
          chat,
        },
      };
      children.set(entry.record.childRunId, entry);
      const started = entry.record;
      watch(entry, handle);
      // Weft's `child.started`, once the start has committed, under the dispatching principal.
      await inOrder(async () => {
        await bureauRecordChildAudit({ scope, principal, event: 'started', record: started });
        entry.announced = true;
      });
      return { outcome: 'started', child: started as unknown as JSONValue };
    });
  };
  /** Weft's `children.cancel`: a running child is asked to stop, and its record reads aborted. */
  const cancel = async (childRunId: string): Promise<JSONValue> => {
    const entry = children.get(childRunId);
    if (entry === undefined) return { status: 'not-found' };
    const record = () => entry.record as unknown as JSONValue;
    if (entry.record.status !== 'running') return { status: 'already-terminal', child: record() };
    const reason = 'Canceled via Bureau';
    entry.cancelReason = reason;
    try {
      await requestCancel(entry);
    } catch {
      // The child ended before the request reached it, and its own end settles its record.
      await CancellationScope.nonCancellable(() => condition(() => entry.ended));
      return { status: 'already-terminal', child: record() };
    }
    settle(entry, { status: 'aborted', outcome: { reason } });
    const requested = record();
    await observe();
    return { status: 'requested', child: requested };
  };
  return {
    /**
     * Answers a step's child-run calls in the order the step asked them, then writes the answers
     * over their rows. A wait on a running child holds the Run here until the child ends; a second
     * wait in the step is refused, as Weft parks one wait at a time. An `approved` call, which its
     * owner approved after the step, never holds the Run: a wait on a running child is refused, as
     * Weft's resolve answers it with no durable wait to park on.
     */
    async answer(
      calls: readonly DeferredChildCall[],
      step: StoredRunResult['steps'][number],
      stepNumber: number,
      approved = false,
    ): Promise<{
      readonly answers: { callId: string; toolName: string; answer: JSONValue }[];
      readonly parked: boolean;
    }> {
      const answers: { callId: string; toolName: string; answer: JSONValue }[] = [];
      let parked: { readonly entry: ChildEntry; readonly index: number } | undefined;
      for (const { callId, request } of calls) {
        const toolName = step.results.find((row) => row.callId === callId)?.toolName ?? '';
        let answer: JSONValue;
        if (request.kind === 'dispatch') {
          // The call's place among the step's calls names its child, so a dispatch approved
          // later never shares a Workflow ID with one the step answered at once.
          const index = step.toolCalls.findIndex((call) => call.id === callId);
          answer = await dispatch(
            request,
            callId,
            stepNumber,
            index === -1 ? step.toolCalls.length + answers.length : index,
          );
        } else if (request.kind === 'list') {
          answer = {
            status: 'ok',
            children: [...children.values()].map(({ record }) => record) as unknown as JSONValue,
          };
        } else if (request.kind === 'cancel') {
          answer = await cancel(request.childRunId);
        } else {
          const entry = children.get(request.childRunId);
          const record = entry?.record as unknown as JSONValue;
          if (entry === undefined) answer = { status: 'not-found' };
          else if (request.kind === 'get') answer = { status: 'ok', child: record };
          else if (entry.record.status !== 'running') answer = { status: 'settled', child: record };
          else if (approved) {
            answer = {
              status: 'refused',
              reason: 'Durable child wait is unavailable for this tool call.',
            };
          } else if (parked !== undefined) answer = { status: 'refused', reason: 'already-parked' };
          else {
            parked = { entry, index: answers.length };
            answer = { status: 'pending' };
          }
        }
        answers.push({ callId, toolName, answer });
      }
      if (parked !== undefined) {
        const { entry, index } = parked;
        await condition(() => entry.record.status !== 'running');
        await observe();
        const waited = answers[index];
        if (waited !== undefined) {
          answers[index] = {
            callId: waited.callId,
            // A wait that held the Run is answered under the name the step called it by, as
            // Weft answers a parked wait (`durable-child-wait` when the call is gone).
            toolName:
              step.toolCalls.find((call) => call.id === waited.callId)?.name ??
              'durable-child-wait',
            answer: { status: 'settled', child: entry.record as unknown as JSONValue },
          };
        }
      }
      return { answers, parked: parked !== undefined };
    },
    /** Audits each child the Run has seen end, and gives its slot back. */
    observe,
    /**
     * A cancel of the Run cancels each running `cascade` child, as Weft's parent-cancellation
     * policy does, and waits until each has ended; a `detach` child keeps running.
     */
    async cascade(): Promise<void> {
      await CancellationScope.nonCancellable(async () => {
        const cascading = [...children.values()].filter(
          (entry) => !entry.ended && entry.record.parentCancellation === 'cascade',
        );
        for (const entry of cascading) {
          entry.cancelReason ??= `parent ${executionId} cancelled: Canceled via Bureau`;
          try {
            await requestCancel(entry);
          } catch {
            // The child ended before the request reached it.
          }
        }
        await condition(() => cascading.every((entry) => entry.ended));
      });
      await observe();
    },
  };
}

/** When a held call's approval lapses, in epoch milliseconds, or `undefined` if it never does. */
function lapsesAt(approval: HeldApproval): number | undefined {
  const expiresAt = approval.approvalBinding.expiresAt;
  return typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? expiresAt : undefined;
}

/**
 * What a decision on a review the Run no longer holds answers, as Weft's `NOT_FOUND` for a review
 * that is not pending says it.
 */
function noPendingReview(reviewId: string): ReviewOutcome {
  return { status: 'closed', message: `No pending review with id "${reviewId}"` };
}

/**
 * A decision on a held call while the Run settles it, and its answer once the Run has: an outcome,
 * or the failure its settlement ended with, which the decision fails with.
 */
interface Settling {
  readonly command: ReviewCommand & { readonly decidedAt: string };
  answer?: ReviewOutcome | undefined;
  failure?: ApplicationFailure | undefined;
}

/**
 * The failure a settlement ended with, as its decision fails with it: the Activity's own failure,
 * with its type and message, as the error Weft's `resumeApproval` threw reaches its caller. It is
 * marked, so the driver tells it from an Update that failed because an operator ended the Run.
 */
function settlementFailure(error: unknown): ApplicationFailure {
  const cause = error instanceof ActivityFailure && error.cause !== undefined ? error.cause : error;
  if (cause instanceof ApplicationFailure) {
    return ApplicationFailure.create({
      message: cause.message,
      ...(typeof cause.type === 'string' ? { type: cause.type } : {}),
      nonRetryable: true,
      details: [APPROVAL_SETTLEMENT_FAILED],
    });
  }
  const failure = cause instanceof Error ? cause : new Error(String(cause));
  return ApplicationFailure.create({
    message: failure.message,
    type: failure.name,
    nonRetryable: true,
    details: [APPROVAL_SETTLEMENT_FAILED],
  });
}

/** A tool call a Run holds for its owner's decision, and the decision it is settling, if any. */
interface HeldCall {
  /** The waiting row's call ID. */
  readonly callId: string;
  /** When the Run began to hold the call, in epoch milliseconds of Workflow time (COR-3184). */
  readonly requestedAt: number;
  approval: HeldApproval;
  wait: ReviewWait;
  settling?: Settling | undefined;
  /** The step that asked, for a Run that holds calls across a child's wait (COR-3187). */
  readonly step?: number;
}

/** How a Run that dispatches children waits on its held calls (COR-3187 correction 1). */
interface HeldWait {
  /**
   * Settles decisions as they land until `until` ends, then lets the calls still undecided stay
   * held, with no wait for them.
   */
  readonly until?: Promise<unknown>;
  /** Waits until no held call `waitFor` names remains; every held call when unset. */
  readonly waitFor?: (entry: HeldCall) => boolean;
}

/**
 * The tool calls a Run holds for approval (COR-3182): each is its own review, decided through
 * {@link sessionApprovalUpdate}, and the step that asked is followed by no other until every call
 * it held is settled. A decision binds to the review's revision; one that names another is refused
 * and leaves the call held. A decision answers once the Run has settled it, as Weft's
 * `bureau.reviews.resolve` returns once the call ran: an approve refused before the call ran
 * answers Weft's `Cannot approve` CONFLICT, records nothing and leaves the call held, so its
 * decision ID can be sent again. While one decision settles, the call stays held, and a decision
 * under another ID is refused as Weft refuses a review already being resolved. Only a final
 * decision is recorded, as Weft keeps a resolved record of a final decision only: a recorded
 * decision ID replays its receipt, and a later decision under another ID meets the settled one: the
 * same decision reads as a review no longer pending, another as a conflict, as a resolved review
 * answers on Weft. A superseded approve and a settlement that failed record nothing.
 *
 * A decision whose Update the Run accepted is settled to its end, as Weft runs the call once its
 * resolve has accepted the decision: its settlement runs in a non-cancellable scope, so the Run's
 * cancel waits for it and then ends the Run. A decision sent once the Run has taken its cancel
 * finds no pending review, as on Weft, where the cancel leaves none. `root` is the Run's root
 * scope, whose cancel this reads.
 *
 * With `expiring` (COR-3183), a call whose decision is not being settled lapses when a timer set for
 * its binding's `expiresAt` fires, as Weft's expiry pass skips a review being resolved: it is no
 * longer held, its waiting row stays as the step left it, and every decision on it answers as one
 * on a review no longer pending, as Weft answers a decision on an expired review, which has no
 * decision to conflict with.
 */
function createApprovalHold(
  reviews: Map<string, ReviewCommand>,
  root: CancellationScope,
  expiring: boolean,
) {
  const held: HeldCall[] = [];
  const decided = new Map<string, ReviewCommand>();
  /** The calls whose approval lapsed, by review ID, with when the Run let them lapse. */
  const expired = new Map<string, { readonly wait: ReviewWait; readonly at: number }>();
  /**
   * How the last held call the Run let go finished, so `settle` can tell whether a step's last
   * call lapsed (COR-3183, correction 1).
   */
  let lastFinished: 'settled' | 'lapsed' | undefined;
  const lapsed = (entry: HeldCall, now: number) => {
    const at = lapsesAt(entry.approval);
    return expiring && entry.settling === undefined && at !== undefined && at <= now;
  };
  /**
   * Every call the Run no longer holds, by review ID, as `bureau.reviews` reads it (COR-3184).
   * This record-keeping, like `closePreStart` in `runSession`, issues no commands, so it runs
   * outside `bureau-session-reviews-v1` and replays the same on every history; only the Query
   * that reads it is behind that patch.
   */
  const closed = new Map<string, SessionReviewRecord>();
  const close = (
    entry: HeldCall,
    status: SessionReviewRecord['status'],
    decidedAt: number,
    command?: ReviewCommand,
  ) => {
    closed.set(entry.wait.reviewId, {
      kind: 'tool-approval',
      wait: entry.wait,
      requestedAt: entry.requestedAt,
      status,
      approval: entry.approval,
      decidedAt,
      ...(status === 'expired' ? { decidedBy: 'system:expiry' } : {}),
      ...(command?.principal === undefined ? {} : { decidedBy: command.principal }),
      ...(command?.reason === undefined ? {} : { reason: command.reason }),
      // Where the decision was made (COR-3188): record-keeping, which issues no command.
      ...(command?.decisionSurface === undefined
        ? {}
        : { decisionSurface: command.decisionSurface }),
    });
  };
  const expire = (entry: HeldCall, now: number) => {
    held.splice(held.indexOf(entry), 1);
    expired.set(entry.wait.reviewId, { wait: entry.wait, at: now });
    close(entry, 'expired', now);
    lastFinished = 'lapsed';
  };
  /**
   * Holds each call `step` asked approval for, as its own review, offered from now on. `stepNumber`
   * names the step for a Run that holds calls across a child's wait (COR-3187).
   */
  const hold = (
    step: StoredRunResult['steps'][number] | undefined,
    executionId: string,
    stepNumber?: number,
  ) => {
    for (const asked of step?.results ?? []) {
      const approval = asked.pendingApproval;
      if (
        asked.outcome !== 'action_required' ||
        approval?.approvalToken === undefined ||
        approval.approvalBinding === undefined
      ) {
        continue;
      }
      const expiresAt = expiring ? lapsesAt(approval as HeldApproval) : undefined;
      held.push({
        callId: asked.callId,
        requestedAt: Date.now(),
        approval: approval as HeldApproval,
        wait: {
          reviewId: approvalReviewId(executionId, asked.callId),
          revision: 1,
          callId: asked.callId,
          toolName: approval.toolName,
          arguments: approval.arguments,
          action: approval.action,
          ...(expiresAt === undefined ? {} : { expiresAt }),
        },
        ...(stepNumber === undefined ? {} : { step: stepNumber }),
      });
    }
  };
  const answered = async (settling: Settling): Promise<ReviewOutcome> => {
    // A Run canceled while it settles a decision still answers that decision.
    await CancellationScope.nonCancellable(() =>
      condition(() => settling.answer !== undefined || settling.failure !== undefined),
    );
    if (settling.failure !== undefined) throw settling.failure;
    return settling.answer as ReviewOutcome;
  };
  const decide = async (command: ReviewCommand): Promise<ReviewOutcome> => {
    const prior = reviews.get(command.id);
    if (prior !== undefined) return replayReview(prior, command);
    const open = held.find((entry) => entry.wait.reviewId === command.reviewId);
    const settling = open?.settling;
    if (settling !== undefined) {
      // The decision being settled, sent again, answers as it does.
      if (settling.command.id === command.id) {
        return replayReview(settling.command, command).status === 'conflict'
          ? { status: 'conflict' }
          : answered(settling);
      }
      // Past its expiry the call is no longer offered, so only the decision being settled is.
      if (command.pastExpiry === true) return noPendingReview(command.reviewId);
      return {
        status: 'conflict',
        message: `Review with id "${command.reviewId}" is already being resolved`,
      };
    }
    // The Run reads no clock here: a call lapses only when its timer fires, so a decision the Run
    // accepts first is settled, as Weft's expiry pass skips a review being resolved. A decision the
    // driver sends once the call's `expiresAt` has passed on its clock, as Weft's list leaves out
    // an expired review before its expiry pass runs, is marked `pastExpiry`: above, it is answered
    // only as a repeat of the decision being settled, and below, never taken (COR-3183).
    if (open === undefined || root.consideredCancelled) {
      const earlier = decided.get(command.reviewId);
      if (earlier !== undefined && earlier.decision !== command.decision) {
        return { status: 'conflict' };
      }
      return earlier !== undefined ||
        expired.has(command.reviewId) ||
        held.length === 0 ||
        root.consideredCancelled
        ? noPendingReview(command.reviewId)
        : { status: 'review-mismatch' };
    }
    if (command.pastExpiry === true) return noPendingReview(command.reviewId);
    if (command.decision === 'reject' && (command.reason ?? '').trim() === '') {
      return { status: 'review-mismatch' };
    }
    // A review's round, as Weft counts it, is its revision less one.
    if (command.revision !== open.wait.revision) {
      return {
        status: 'conflict',
        message: `Review "${command.reviewId}" is at round ${open.wait.revision - 1}, not the round ${command.revision - 1} you read; read it again before deciding`,
      };
    }
    const mine: Settling = { command: { ...command, decidedAt: new Date().toISOString() } };
    open.settling = mine;
    return answered(mine);
  };
  return {
    decide,
    /** The calls the Run holds, oldest first, with any whose decision is being settled. */
    waits: () => held.map(({ wait }) => wait),
    /** The calls whose approval lapsed, oldest first, with when each lapsed. */
    lapsed: () => [...expired.values()],
    /** Each call the Run holds or held, closed ones first, oldest first (COR-3184). */
    records: (): SessionReviewRecord[] => [
      ...closed.values(),
      ...held.map((entry): SessionReviewRecord => ({
        kind: 'tool-approval',
        wait: entry.wait,
        requestedAt: entry.requestedAt,
        status: 'pending',
        approval: entry.approval,
      })),
    ],
    /** The call held under `reviewId`, with its signed approval, if the Run holds it. */
    held: (reviewId: string) => {
      const entry = held.find((candidate) => candidate.wait.reviewId === reviewId);
      return entry === undefined ? undefined : { wait: entry.wait, approval: entry.approval };
    },
    /**
     * Releases the Run's held calls, and answers a decision the Run never settled, because another
     * settlement ended the Run first, as one on a review no longer pending.
     */
    clear: () => {
      const now = Date.now();
      for (const entry of held) {
        const { settling, wait } = entry;
        if (settling !== undefined) settling.answer ??= noPendingReview(wait.reviewId);
        close(entry, 'canceled', now);
      }
      held.length = 0;
    },
    /**
     * Holds each call `step` asked approval for, and settles every one: an approval runs the call
     * once and its result replaces the waiting row, and a deny or reject writes an error result
     * carrying the reason. A call asked for approval again stays held under the review's next
     * revision, and one refused before it ran stays held at its own. With `expiring`, a call whose
     * approval lapses is no longer held, even while another call's decision settles; this answers
     * `true` when the last call the step held to finish lapsed, so the Run takes no step for the
     * decisions, as Weft answers a decision made while another review is pending `waiting` and
     * starts nothing when that review expires, and `false` when the last one was settled by a
     * decision, as Weft continues once the last pending review is decided (COR-3183).
     */
    hold,
    async settle(
      step: StoredRunResult['steps'][number] | undefined,
      settle: (entry: HeldCall, decision: Settling['command']) => Promise<ApprovalSettlement>,
      executionId: string,
      waiting?: HeldWait,
    ): Promise<boolean> {
      lastFinished = undefined;
      hold(step, executionId);
      const unsettled = (entry: HeldCall) =>
        entry.settling !== undefined && entry.settling.answer === undefined;
      /**
       * Lets every held call whose approval lapses by `deadline`, the moment the timer that fired
       * was armed for, and whose decision is not settling, go, as having lapsed then.
       */
      const expireDue = (deadline: number) => {
        for (const entry of held.filter((candidate) => lapsed(candidate, deadline))) {
          expire(entry, deadline);
        }
      };
      /** The earliest moment a held call not being settled lapses, if one does. */
      const nextLapse = () => {
        let earliest: number | undefined;
        for (const entry of held) {
          const at = entry.settling === undefined ? lapsesAt(entry.approval) : undefined;
          if (at !== undefined && (earliest === undefined || at < earliest)) earliest = at;
        }
        return earliest;
      };
      /**
       * Waits for `work`, a settlement, and meanwhile lets each other held call lapse when its
       * timer fires, so no branch reads the clock. A lapse in an earlier Workflow Task than the
       * settlement's completion finishes first, and one in a later task finishes last. When the
       * settlement's completion and a lapse timer reach the Run in one Workflow Task, whatever
       * order the history records them in within it, the timer wins this wait: the SDK settles
       * the timer's promise before it next checks the condition, so the call lapses here, and the
       * settlement, which finishes once `work` does, always counts as finishing last.
       */
      const lapsingWhile = async <T>(work: Promise<T>): Promise<T> => {
        if (!expiring) return work;
        const progress = { finished: false };
        const done = work.then(
          () => {
            progress.finished = true;
            return true;
          },
          () => {
            progress.finished = true;
            return true;
          },
        );
        for (
          let lapse = nextLapse();
          lapse !== undefined && !progress.finished;
          lapse = nextLapse()
        ) {
          if (await condition(() => progress.finished, Math.max(lapse - Date.now(), 1))) break;
          expireDue(lapse);
        }
        await done;
        return work;
      };
      // Every accepted decision is settled to its end, whatever cancel lands meanwhile, including
      // one on another held call that the Run accepted while an earlier one settled.
      const settleAccepted = () =>
        CancellationScope.nonCancellable(async () => {
          for (let next = held.find(unsettled); next !== undefined; next = held.find(unsettled)) {
            await settleOne(next);
          }
        });
      const settleOne = async (entry: HeldCall): Promise<void> => {
        const settling = entry.settling;
        if (settling === undefined) return;
        const { decidedAt: _decidedAt, ...command } = settling.command;
        const admitted = { status: 'admitted', decision: command.decision } as const;
        let settlement: ApprovalSettlement;
        try {
          settlement = await lapsingWhile(settle(entry, settling.command));
        } catch (error) {
          // Nothing is recorded, as Weft records no decision when `resumeApproval` throws, and the
          // Run ends failed with the failure once the decision has answered with it, as Weft's
          // error reaches its caller, whether or not a cancel is pending.
          settling.failure = settlementFailure(error);
          throw error;
        }
        entry.settling = undefined;
        // Refused before the call ran: nothing is recorded, as Weft records no decision, so the
        // call stays held at its revision, as Weft keeps the round.
        if (settlement.status === 'refused') {
          settling.answer = { status: 'conflict', message: settlement.message };
          return;
        }
        if (settlement.status === 'settled') {
          reviews.set(command.id, command);
          settling.answer = admitted;
          held.splice(held.indexOf(entry), 1);
          decided.set(entry.wait.reviewId, command);
          close(
            entry,
            command.decision === 'approve'
              ? 'approved'
              : command.decision === 'deny'
                ? 'denied'
                : 'rejected',
            Date.parse(settling.command.decidedAt),
            command,
          );
          lastFinished = 'settled';
          return;
        }
        // A call asked again is the review's next revision, as Weft's re-gate is its next round,
        // and its approve answers superseded, as Weft's does. A superseded decision is not final,
        // as Weft keeps no resolved record of it, so it records no receipt: sent again, it names
        // a round the call has moved past. Its new approval lapses at its own binding's expiry.
        settling.answer = { ...admitted, superseded: true };
        entry.approval = settlement.approval;
        const { expiresAt: _previous, ...asked } = entry.wait;
        const expiresAt = expiring ? lapsesAt(entry.approval) : undefined;
        entry.wait = {
          ...asked,
          revision: entry.wait.revision + 1,
          toolName: entry.approval.toolName,
          arguments: entry.approval.arguments,
          action: entry.approval.action,
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
      };
      /**
       * A Run that dispatches children (COR-3187 correction 1): settles each decision as it lands,
       * first any accepted while the Run did something else, until `until` ends, and otherwise
       * until no call `waitFor` names is held. Calls it no longer waits for stay held and offered.
       */
      const settleWhile = async ({ until, waitFor = () => true }: HeldWait) => {
        const progress = { ended: false };
        void until?.then(
          () => (progress.ended = true),
          () => (progress.ended = true),
        );
        const waited = () => (until === undefined ? held.some(waitFor) : !progress.ended);
        await settleAccepted();
        while (waited()) {
          const woken = () => held.some(unsettled) || !waited();
          const lapse = expiring ? nextLapse() : undefined;
          try {
            if (lapse === undefined) await condition(woken);
            else if (!(await condition(woken, Math.max(lapse - Date.now(), 1)))) {
              expireDue(lapse);
            }
          } catch (error) {
            if (!isCancellation(error)) throw error;
            await settleAccepted();
            throw error;
          }
          await settleAccepted();
          if (root.consideredCancelled) await root.cancelRequested;
        }
        return lastFinished === 'lapsed';
      };
      if (waiting !== undefined) return settleWhile(waiting);
      while (held.length > 0) {
        const woken = () => held.some(unsettled);
        // A wait for a decision ends, too, when the earliest held call's approval lapses. The
        // timer that ends it, not a reading of the clock, lets the calls due by then lapse: a
        // Workflow Task that replays history to answer a Query reads the time of the last task
        // it replayed, so a branch on the clock there would differ from the history's.
        const lapse = expiring ? nextLapse() : undefined;
        try {
          if (lapse === undefined) await condition(woken);
          else if (!(await condition(woken, Math.max(lapse - Date.now(), 1)))) {
            expireDue(lapse);
          }
        } catch (error) {
          if (!isCancellation(error)) throw error;
          // A decision accepted before the cancel landed, even in the same Workflow Task, is
          // settled as it would have been without it.
          await settleAccepted();
          throw error;
        }
        await settleAccepted();
        // A cancel that landed while a decision settled ends the Run once that decision has.
        if (root.consideredCancelled) await root.cancelRequested;
      }
      return lastFinished === 'lapsed';
    },
  };
}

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
      // A count either step left unstated stays unstated. Inline: the Workflow bundle imports no
      // Operative code.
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
      // A cancel taken while the start was in flight may never have reached the attempt.
      if (cancel !== undefined && patched(goalStartCancelPatch)) {
        try {
          await getExternalWorkflowHandle(next.workflowId, child.firstExecutionRunId).cancel();
        } catch {
          // The attempt already ended, which its result below reads.
        }
      }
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
 * Runs a child agent another Run dispatched (COR-3187): a session of its own, owned by its
 * parent's principal, whose own dispatches count from its level in the parent's tree. It gives its
 * `concurrentChildren` slot back when it ends, however it ends.
 */
export async function bureauChildAgentSession(
  start: SessionStart,
): Promise<StoredRunResult | undefined> {
  const { result } = await runSession(start, false);
  return result;
}

/**
 * A context record (COR-3189): its data is its memo and start input, so it has nothing to do. Its
 * Workflow execution timeout closes it even when no Worker runs it.
 */
export async function bureauContextRecord(): Promise<void> {}

/** A repeating schedule's controller (COR-3185), a Workflow type of its own. */
export { bureauScheduleController } from './schedule-controller';

/** Retains an abandoned schedule ID so a delayed controller start cannot cross a cutover. */
export async function bureauScheduleRefusal(): Promise<void> {
  await condition(() => false);
}

/**
 * An occurrence of a repeating schedule whose Run could not be started (COR-3185): its agent is
 * gone or unusable, or the context it continues refuses it. It fails at once with the reason Weft's
 * fire fails with, so the occurrence reads as the failed Run Weft records for it.
 */
export async function bureauUnstartableScheduledRun(start: {
  readonly reason: string;
}): Promise<never> {
  throw ApplicationFailure.create({ message: start.reason, nonRetryable: true });
}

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
  const supersedes = patched(inputSupersedePatch);
  const holdsApprovals = patched(toolApprovalPatch);
  const expiresApprovals = holdsApprovals && patched(approvalExpiryPatch);
  const delegates = expiresApprovals && patched(childAgentsPatch);
  const agentStep = delegates
    ? bureauDelegatingAgentStep
    : holdsApprovals
      ? bureauApprovalAgentStep
      : contextual
        ? bureauContextAgentStep
        : retries
          ? bureauRetryingAgentStep
          : bureauAgentStep;
  const approvals = createApprovalHold(reviews, CancellationScope.current(), expiresApprovals);
  const children = delegates
    ? createChildAgents({
        start,
        executionId,
        sessionId,
        root: CancellationScope.current(),
      })
    : undefined;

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
  setHandler(state, () => ({
    review: openReview,
    result,
    verdict,
    ...(holdsApprovals ? { approvals: approvals.waits() } : {}),
    ...(expiresApprovals ? { expired: approvals.lapsed() } : {}),
  }));
  // The review before the first step, as `bureau.reviews` reads it: asked when the Run started, and
  // closed by its decision or by the Run's end (COR-3184).
  const preStart = openReview;
  let preStartClosed: SessionReviewRecord | undefined;
  const closePreStart = (status: SessionReviewRecord['status'], command?: ReviewCommand): void => {
    if (preStart === undefined || preStartClosed !== undefined) return;
    preStartClosed = {
      kind: 'human-wait',
      wait: preStart,
      requestedAt: workflowInfo().runStartTime.getTime(),
      status,
      decidedAt: Date.now(),
      ...(command?.principal === undefined ? {} : { decidedBy: command.principal }),
    };
  };
  if (patched(sessionReviewsPatch)) {
    setHandler(sessionReviews, () => ({
      agentName: start.agentName,
      reviews: [
        ...(preStartClosed !== undefined
          ? [preStartClosed]
          : openReview === undefined
            ? []
            : [
                {
                  kind: 'human-wait',
                  wait: openReview,
                  requestedAt: workflowInfo().runStartTime.getTime(),
                  status: 'pending',
                } satisfies SessionReviewRecord,
              ]),
        ...approvals.records(),
      ],
    }));
  }
  if (holdsApprovals) {
    setHandler(approvalDecision, approvals.decide);
    setHandler(heldApproval, (reviewId) => {
      const found = approvals.held(reviewId);
      return found === undefined ? undefined : { ...found, agentName: start.agentName };
    });
  }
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
    closePreStart(decision === 'approve' ? 'approved' : 'denied', command);
    return { status: 'admitted', decision };
  });

  /**
   * Whether admitted input still waits to be delivered. Under approval expiry (COR-3183), input
   * whose own `expiresAt` has passed by Workflow time does not wait: it settles `expired` here, as
   * a step start settles it, so it never starts a step on its own, as an expired message to a Weft
   * run starts nothing. A Run recorded before that patch counts it, as it did.
   */
  const inputWaits = () => {
    if (!expiresApprovals) return [...admissions.values()].some(pendingAdmission);
    const now = Date.now();
    let waits = false;
    for (const admission of admissions.values()) {
      if (!pendingAdmission(admission)) continue;
      const expiry = admission.command.expiresAt;
      if (expiry !== undefined && Date.parse(expiry) <= now) settleReceipt(admission, 'expired');
      else waits = true;
    }
    return waits;
  };

  const stepRequestAt = (step: number, seed: StepRequest['seed']): StepRequest => ({
    scope: identity.scope,
    principal: identity.principal,
    agentName: start.agentName,
    revision: definition.revision,
    executionId,
    step,
    seed,
    pending: [],
    ...(carriesTaint && taint !== undefined ? { taint } : {}),
    ...(contextual ? { sessionId } : {}),
    ...(contextual && start.requestContext !== undefined
      ? { requestContext: start.requestContext }
      : {}),
  });
  /** The step the Run last took, which a held call's settlement is requested at. */
  let lastStep = 1;
  /** Each step that held a call, by its number, for an approved child-run call to answer. */
  const askedSteps = new Map<number, StoredRunResult['steps'][number]>();
  /**
   * Runs one write of the conversation at a time (COR-3187 correction 1): a decision settled while
   * the Run waits on a child and the child's answers each read the conversation and write it back,
   * so neither may overwrite the other's row.
   */
  let writes: Promise<unknown> = Promise.resolve();
  const writing = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writes.then(work, work);
    writes = run.catch(() => undefined);
    return run;
  };
  /**
   * Settles a decision on a call a Run that dispatches children holds (COR-3187 correction 1), as
   * the Run settles any other: an approved child-run call ran nothing, so the Run answers it here,
   * as it answers one the step made, through the same prepare and start, and writes the answer.
   */
  const settleHeld = (
    { callId, approval, step: heldAt }: HeldCall,
    decided: Settling['command'],
  ): Promise<ApprovalSettlement> =>
    writing(async () => {
      const current = result;
      if (current === undefined) throw new Error('A held call was settled before any step.');
      // At the step that asked, as a call settled before its next step always was.
      const settlement = await bureauSettleDelegatingToolApproval({
        ...stepRequestAt(heldAt ?? lastStep, { conversation: current.conversation }),
        seed: { conversation: current.conversation },
        callId,
        approval,
        decision: {
          decision: decided.decision,
          decidedBy: decided.principal ?? identity.principal,
          decidedAt: decided.decidedAt,
          ...(decided.reason === undefined ? {} : { reason: decided.reason }),
          ...(decided.arguments === undefined ? {} : { arguments: decided.arguments }),
          ...(decided.decisionSurface === undefined
            ? {}
            : { decisionSurface: decided.decisionSurface }),
        },
      });
      if (settlement.status !== 'settled') return settlement;
      result = { ...(result ?? current), conversation: settlement.conversation };
      if (carriesTaint) taint ??= settlement.taint;
      const asked = heldAt === undefined ? undefined : askedSteps.get(heldAt);
      if (settlement.childCall !== undefined && children !== undefined && asked !== undefined) {
        const { answers } = await children.answer(
          [settlement.childCall],
          asked,
          heldAt ?? lastStep,
          true,
        );
        const now = result;
        const written = await bureauSettleChildCalls({
          ...stepRequestAt(heldAt ?? lastStep, { conversation: now.conversation }),
          seed: { conversation: now.conversation },
          answers,
          approved: true,
        });
        result = { ...now, conversation: written.conversation };
        if (carriesTaint) taint ??= written.taint;
      }
      return settlement;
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
      const stepRequest = (seed: StepRequest['seed']): StepRequest => stepRequestAt(step, seed);
      lastStep = step;
      // A child the Run has seen end since its last step is audited and gives its slot back.
      await children?.observe();
      const outcome = await agentStep({
        ...stepRequest(result === undefined ? start.input : { conversation: result.conversation }),
        pending: eligible.map(({ command }) => command.payload),
      });
      // The first taint holds, as Weft's compare-and-swap keeps the first one a session stores.
      if (carriesTaint) taint ??= outcome.taint;
      for (const admission of eligible) settleReceipt(admission, 'promoted');
      const finished = outcome.finished && !inputWaits();
      const atLimit = step === definition.maximumSteps;
      const final = finished || atLimit || outcome.result.error !== undefined;
      const committed = {
        ...outcome.result,
        steps: outcome.result.steps.map((record) => ({ ...record, final })),
      };
      result = appendStep(result, committed);
      const childCalls = outcome.childCalls ?? [];
      const asked = committed.steps.at(-1);
      let parked = false;
      if (children !== undefined && asked !== undefined && result.error === undefined) {
        // The calls the step held are offered as soon as it commits, before its child-run calls
        // are answered, so a call held in the step that waits on a child is decided while the
        // child runs, as Weft lists it then (COR-3187 correction 1). Only a step that would reach
        // the decisions holds them, as before.
        const holding = !finished;
        if (holding) {
          askedSteps.set(step, asked);
          approvals.hold(asked, executionId, step);
        }
        if (childCalls.length > 0) {
          // The step's child-run calls are answered between steps (COR-3187), as Weft's tools
          // answer them within the step that asked, and a decision that lands meanwhile is settled
          // as it lands. Their answers and a settlement write the conversation one at a time.
          const answering = (async () => {
            const answered = await children.answer(childCalls, asked, step);
            parked = answered.parked;
            await writing(async () => {
              const current = result ?? committed;
              const settled = await bureauSettleChildCalls({
                ...stepRequest({ conversation: current.conversation }),
                seed: { conversation: current.conversation },
                answers: answered.answers,
              });
              const written = new Map(settled.results.map((entry) => [entry.callId, entry.result]));
              const latest = result ?? committed;
              // A settlement meanwhile writes the conversation only, so the step is still last.
              const last = latest.steps.at(-1);
              result = {
                ...latest,
                conversation: settled.conversation,
                steps: latest.steps.map((record) =>
                  record === last
                    ? {
                        ...record,
                        results: record.results.map((row) => written.get(row.callId) ?? row),
                      }
                    : record,
                ),
              };
              if (carriesTaint) taint ??= settled.taint;
            });
          })();
          const [answeredChildren, decided] = await Promise.allSettled([
            answering,
            holding
              ? approvals.settle(undefined, settleHeld, executionId, { until: answering })
              : 0,
          ]);
          if (answeredChildren.status === 'rejected') throw answeredChildren.reason;
          if (decided.status === 'rejected') throw decided.reason;
        }
      }
      if (finished || result.error !== undefined) break;
      if (delegates) {
        // Weft starts the next step once a parked wait's child ends, with a call the step held
        // still pending (`run-workflow-park.ts`), so a step that waited on a child waits for no
        // decision; any other step waits for the calls it held, as before (correction 1).
        const lapsedLast = await approvals.settle(
          undefined,
          settleHeld,
          executionId,
          parked ? { until: Promise.resolve() } : { waitFor: (entry) => entry.step === step },
        );
        if (lapsedLast && !inputWaits()) break;
      } else if (holdsApprovals) {
        // A decision takes no step of `maximumSteps`, as Weft's `resumeApproval` starts no run.
        // When the last call the step held to finish lapsed, the decisions start no step: with
        // no input pending, the Run ends with the step's result, as a Weft run that stopped on an
        // approval stays ended when its review expires (COR-3183), and with input it admitted
        // meanwhile, it takes its next step to answer that input, as a new message to a stopped
        // Weft run starts work, since admitted input is always delivered. Input that expired
        // meanwhile settles `expired` and starts nothing.
        const lapsedLast = await approvals.settle(
          committed.steps.at(-1),
          async ({ callId, approval }, decided) => {
            const settlement = await bureauSettleToolApproval({
              ...stepRequest({ conversation: (result ?? committed).conversation }),
              seed: { conversation: (result ?? committed).conversation },
              callId,
              approval,
              decision: {
                decision: decided.decision,
                decidedBy: decided.principal ?? identity.principal,
                decidedAt: decided.decidedAt,
                ...(decided.reason === undefined ? {} : { reason: decided.reason }),
                ...(decided.arguments === undefined ? {} : { arguments: decided.arguments }),
                // An Activity input field, which schedules the same command (COR-3188); a Worker
                // from before it writes the outcome row without it.
                ...(decided.decisionSurface === undefined
                  ? {}
                  : { decisionSurface: decided.decisionSurface }),
              },
            });
            if (settlement.status === 'settled') {
              result = { ...(result ?? committed), conversation: settlement.conversation };
              if (carriesTaint) taint ??= settlement.taint;
            }
            return settlement;
          },
          executionId,
        );
        if (lapsedLast && !inputWaits()) break;
      }
      if (atLimit) result = { ...result, finishReason: 'maximum-steps' };
    }
    // A Run that dispatches children ends once every call it still holds from a step that waited
    // on a child is decided or lapses, as Weft keeps that review pending after its run stops and
    // writes its outcome once it is decided (correction 1). A Run that failed holds none.
    if (delegates && result?.error === undefined && approvals.waits().length > 0) {
      await approvals.settle(undefined, settleHeld, executionId, {});
    }
    accepting = false;
    if (start.goalAttempt !== undefined && result?.finishReason === 'stop-condition') {
      const unbounded =
        start.goalAttempt.timeoutMs === undefined && patched(unboundedValidatorPatch);
      const longer = unbounded
        ? UNBOUNDED_VALIDATION_MILLISECONDS
        : validationActivityTimeoutMilliseconds(start.goalAttempt.timeoutMs);
      const validate =
        longer !== undefined && (unbounded || patched(validatorTimeoutPatch))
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
    if (isCancellation(error)) {
      pendingState = 'canceled';
      // A canceled Run cancels its `cascade` children first, as on Weft (COR-3187).
      await children?.cascade();
    }
    throw error;
  } finally {
    accepting = false;
    if (openReview !== undefined) closePreStart('canceled');
    openReview = undefined;
    approvals.clear();
    for (const admission of admissions.values()) {
      if (pendingAdmission(admission)) settleReceipt(admission, pendingState);
    }
    // Every child the Run has seen end is audited and gives its slot back before the Run ends.
    await children?.observe();
    // A child gives its `concurrentChildren` slot back however it ends (COR-3187).
    const delegation = start.delegation;
    if (delegates && delegation?.reserved === true) {
      await CancellationScope.nonCancellable(() =>
        bureauReleaseChildAgent({
          scope: identity.scope,
          principal: identity.principal,
          tree: delegation.tree,
          childWorkflowId: workflowId,
        }),
      );
    }
    // A decision answers before the Run ends, so a settlement that ends it still answers.
    if (holdsApprovals)
      await CancellationScope.nonCancellable(() => condition(allHandlersFinished));
  }
}
