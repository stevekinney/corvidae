import { createHash, randomUUID } from 'node:crypto';

import {
  parseSessionInputPayload,
  snapshotPayload,
  type DurableRunReading,
  type FreshAttemptSourceResolver,
} from '@lostgradient/operative';
import {
  ApplicationFailure,
  type Client,
  type WorkflowExecutionDescription,
  type ScheduleDescription,
  MONTHS,
  ScheduleAlreadyRunning,
  ScheduleNotFoundError,
  ServiceError,
  isGrpcServiceError,
  type WorkflowHandle,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from '@temporalio/client';
import type { JSONValue, ToolRequestContext } from 'armorer';
import { Conversation, isConversationHistory, type ConversationHistory } from 'conversationalist';
import { z } from 'zod';

import {
  BureauError,
  ContextArchivedError,
  ContextDeletedError,
  toBadRequest,
} from '../bureau-errors';
import type { PendingReview, ReviewPolicy } from '../bureau-types/reviews';
import { isApprovalDecisionSurface } from '../approval-decision-metadata';
import { canonicalJson } from '../canonical-json';
import { BureauLedgerConflictError, serializeTaskInput } from '../command-ledger';
import { appendRequestRows, assertConversationAnswerable } from '../run-request-validation';
import {
  createTemporalContexts,
  identitySchema,
  runIdentityOf,
  temporalContextPattern,
} from './contexts';
import { createTemporalGoals } from './goals';
import { createTemporalReviews, type RoutedDecision, type TemporalReviewRun } from './reviews';
import type { ScheduleOccurrenceRecord } from './schedule-contract';
import { createTemporalSchedules } from './schedules';
import { createTemporalTasks } from './tasks';
import type {
  AgentExecutionDriver,
  AgentExecutionGoalAttempt,
  AgentExecutionReference,
  AgentExecutionStart,
} from '../weft-execution-driver';
import {
  type GoalAttempt,
  type InputCommand,
  type InputReceiptQuery,
  type InputUpdateOutcome,
  type ReviewCommand,
  type ReviewOutcome,
  type ReviewReceiptQuery,
  type SessionIdentity,
  type SessionSeed,
  type SessionStart,
  type SessionState,
  type StoredRequestContext,
  type StoredRunResult,
  type TemporalAgentDefinition,
  contextSessionWorkflowName,
  sessionInputReceiptQuery,
  sessionInputSupersedeUpdate,
  sessionInputUpdate,
  sessionMemoKey,
  sessionIdOf,
  sessionReviewUpdate,
  sessionReviewReceiptQuery,
  APPROVAL_SETTLEMENT_FAILED,
  isApprovalReviewId,
  type HeldApprovalQuery,
  sessionApprovalUpdate,
  sessionHeldApprovalQuery,
  replayInput,
  replayReview,
  sessionStateQuery,
  sessionWorkflowName,
  unstartableScheduledRunWorkflowName,
} from './contract';

/** Host dependencies for constructing a Temporal-backed Bureau execution driver. */
export interface TemporalBureauExecutionOptions {
  /** The caller owns the Temporal connection and restricts namespace access to trusted hosts. */
  readonly client: Pick<Client, 'workflow' | 'schedule'>;
  /** A Worker serving the Bureau agent session workflow and its Activities. */
  readonly taskQueue: string;
  /** Only configured definitions can be started. Old revisions must remain available to Workers. */
  readonly resolveAgent: (
    name: string,
  ) => TemporalAgentDefinition | undefined | Promise<TemporalAgentDefinition | undefined>;
  /** Verify the owner and select the pinned validator for an issued goal attempt. */
  readonly authorizeGoalAttempt?: (
    scope: string,
    principal: string,
    goalId: string,
  ) => GoalAttempt['validator'] | undefined | Promise<GoalAttempt['validator'] | undefined>;
  /**
   * Checks a start's request authority before anything starts, as a Weft-backed Bureau's
   * `requestAuthorityValidator` does (COR-3189): only an authority Bureau did not issue itself,
   * whose `authorizationRevision` is neither `bureau:1` nor `bureau:scheduler:1` or that names a
   * workspace. Left out, such a start is refused. Give each Worker the same check, as
   * `createTemporalSessionActivities`'s `requestAuthorityValidator`, for each tool call.
   */
  readonly requestAuthorityValidator?: (context: ToolRequestContext) => boolean | Promise<boolean>;
  /**
   * Vouches for a `fresh-from-artifact` goal's handoff artifact when the goal is created (COR-3186),
   * as a Weft-backed Bureau's `resolveFreshAttemptSource` does. Left out, such a goal is refused.
   */
  readonly resolveFreshAttemptSource?: FreshAttemptSourceResolver;
  /**
   * The review policy a decision on a held tool call answers to (COR-3182), as a Weft-backed
   * Bureau's `reviewPolicy` is: it is asked about the held call's review as the Run holds it, with
   * the call's signed approval and the agent name, and when it matches, a decision must name a
   * `reviewer` its `mayDecide` lets decide and no `arguments`, as Weft requires of a decision under
   * a matching policy. Give it the Bureau's own `reviewPolicy`. Left out, an approve may edit the
   * call's arguments, as on Weft.
   */
  readonly reviewPolicy?: ReviewPolicy;
  /**
   * How long `bureau.reviews` waits for each Run it lists to be described and to answer the Query
   * that reads its reviews, in milliseconds, as a client deadline on those calls (COR-3184). A Run
   * that does not answer in time, such as one no Worker serves, is left out of that listing.
   * `bureau.tasks` waits as long for its visibility listing and for each Run's state or result
   * (COR-3188), and leaves out a running or completed Run that does not answer, whose status needs
   * that read. Left out, 5 seconds. At most one hour: a longer one is refused with `BAD_REQUEST`
   * when the driver is constructed.
   */
  readonly reviewListTimeoutMilliseconds?: number;
  /**
   * The poll interval a repeating schedule's late limit is read from, in milliseconds (COR-3185),
   * as a Weft engine's `schedulerPollIntervalMs` is: an occurrence its controller reaches more than
   * this and one more second after it was due starts nothing and is recorded as missed (`late`).
   * Give it the Weft engine's own value. Left out, 1 second, Weft's default, so the limit is 2
   * seconds. A schedule keeps the value it was created with.
   */
  readonly schedulerPollIntervalMilliseconds?: number;
}

const missing = { status: 'not-found' } as const;

/** Weft's default scheduler poll interval, which Bureau's engine keeps unless configured. */
const DEFAULT_SCHEDULER_POLL_INTERVAL_MILLISECONDS = 1000;

/**
 * The scheduled start of each driver this module builds (COR-3185): a start that names the
 * schedule whose occurrence it is, which `AgentExecutionStart` does not carry. Only the schedule
 * controller's Activity reads it, through {@link startScheduledRun}.
 */
const scheduledStarts = new WeakMap<
  AgentExecutionDriver,
  (request: ScheduledOccurrenceStart) => Promise<ScheduledOccurrenceOutcome>
>();

/** One occurrence of a repeating schedule to start (COR-3185). */
export interface ScheduledOccurrenceStart {
  readonly scheduleId: string;
  readonly agentName: string;
  readonly input: AgentExecutionStart['input'];
  readonly principal: string;
  /** The occurrence's own command: one per schedule and occurrence, or run started now. */
  readonly commandId: string;
  /** The context the occurrence continues, if any. */
  readonly contextId?: string | undefined;
  /**
   * The command of the chat the schedule continues, which its first Run makes: that Run is a new
   * session under this command, whose ID the schedule named when the chat was asked for.
   */
  readonly chatCommandId?: string | undefined;
  readonly renamedSessionAgentName?: string | undefined;
  /** The occurrence is a run a person started now. */
  readonly manual: boolean;
}

/**
 * What an occurrence's start did: its Run started, a session Run or, when the Run could not be
 * started, one that fails with Weft's reason; or it is not known, and is tried again.
 */
export type ScheduledOccurrenceOutcome =
  | {
      readonly status: 'started';
      readonly runId: string;
      readonly sessionId: string;
      /** The Run fails at once with Weft's reason: its agent or its context refused it. */
      readonly unstartable: boolean;
    }
  | { readonly status: 'unknown'; readonly cause?: unknown };

/**
 * Starts one occurrence of a repeating schedule on a driver from
 * {@link createTemporalBureauExecution}, as `start` does, with the occurrence's Run naming its
 * schedule. Any other driver starts nothing, which is not known to have started.
 */
export function startScheduledRun(
  driver: AgentExecutionDriver,
  request: ScheduledOccurrenceStart,
): Promise<ScheduledOccurrenceOutcome> {
  const start = scheduledStarts.get(driver);
  return start === undefined ? Promise.resolve({ status: 'unknown' }) : start(request);
}

/** The repeating schedule an occurrence's Run is a fire of (COR-3185). */
interface RecurringFire {
  readonly scheduleId: string;
  readonly manual: boolean;
  readonly renamedSessionAgentName?: string | undefined;
}

/** What an occurrence's Run records of its schedule. */
function recurringFields(fire: RecurringFire | undefined) {
  if (fire === undefined) return {};
  return {
    recurringScheduleId: fire.scheduleId,
    ...(fire.manual ? { recurringManual: true as const } : {}),
  };
}
/**
 * How many Workflow IDs a continuing start tries (COR-3189): it moves to the next only after an
 * archive that did not commit took the one before, each after the start stalled past its claim.
 */
const CONTINUING_START_ATTEMPTS = 16;
const unsupported = { status: 'unsupported' } as const;
const definitionSchema = z.object({
  revision: z.string().min(1),
  maximumSteps: z.number().int().min(1).max(64),
  reviewBeforeStart: z.boolean().optional(),
});
const executionPattern = /^(bureau-[0-9a-f]{64}(?:-[^@]+)?)@([0-9a-f-]{36})$/;
const schedulePattern = /^bureau-schedule-[0-9a-f]{64}$/;
const cancelSettled = { status: 'recorded', receipt: { receipt: 'canceled' } } as const;
const cancelClosed = {
  status: 'recorded',
  receipt: { receipt: 'rejected', reason: 'already-terminal' },
} as const;

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

const identityOf = runIdentityOf;

/** Bureau issues `bureau:1` and `bureau:scheduler:1` itself; any other authority a transport issued. */
function transportIssued(authority: ToolRequestContext['authority']): boolean {
  return (
    authority.workspace !== undefined ||
    (authority.authorizationRevision !== 'bureau:1' &&
      authority.authorizationRevision !== 'bureau:scheduler:1')
  );
}

/** The part of a request context a Run keeps: no credentials, deadline or trace enter history. */
function storedRequestContext(context: ToolRequestContext): StoredRequestContext {
  const authority = context?.authority;
  if (
    typeof authority !== 'object' ||
    authority === null ||
    typeof authority.principalId !== 'string' ||
    typeof authority.tenantId !== 'string' ||
    typeof authority.ownerId !== 'string' ||
    typeof authority.authorizationRevision !== 'string' ||
    !Array.isArray(authority.capabilities) ||
    !authority.capabilities.every((capability) => typeof capability === 'string')
  ) {
    toBadRequest('"requestContext.authority" must name a principal, tenant, owner and revision');
  }
  return structuredClone({
    authority,
    ...(context.audience === undefined ? {} : { audience: context.audience }),
    ...(context.locale === undefined ? {} : { locale: context.locale }),
  });
}

/** The conversation a start's input appends to the context's, or refuses as Weft refuses it. */
function continuingSeed(
  prior: ConversationHistory,
  value: AgentExecutionStart['input'],
): SessionSeed {
  const conversation = new Conversation(prior);
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    if ('append' in value) appendRequestRows(conversation, value.append);
    else if ('continue' in value) assertConversationAnswerable(conversation);
    else toBadRequest('"input.conversation" seeds a new context; it cannot name a "contextId" too');
    return { conversation: conversation.current };
  }
  const payload = snapshotPayload(parseSessionInputPayload(value));
  conversation.appendMessages({
    role: 'user',
    content:
      typeof payload === 'string'
        ? payload
        : payload.map((part) => (part.type === 'text' ? { type: 'text', text: part.text } : part)),
  });
  return { conversation: conversation.current };
}

function initialInput(value: AgentExecutionStart['input']): SessionSeed {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    if ('conversation' in value) {
      const conversation = structuredClone(value.conversation);
      if (!isConversationHistory(conversation)) {
        toBadRequest('The input conversation must be valid ConversationHistory');
      }
      return { conversation };
    }
    // A new context's conversation is empty: rows are appended to it, and a `continue` of it
    // has nothing to answer, as on Weft.
    return continuingSeed(new Conversation().current, value);
  }
  return snapshotPayload(parseSessionInputPayload(value));
}

/**
 * A review decision as the caller sent it, checked before anything reads the Run: an exact review
 * and revision, and Weft's rule that a reject carries a reason (COR-3182).
 */
function reviewCommandOf(request: ReviewCommand): ReviewCommand {
  const command = { ...request };
  if (
    typeof command.id !== 'string' ||
    command.id.trim().length === 0 ||
    typeof command.reviewId !== 'string' ||
    !Number.isSafeInteger(command.revision) ||
    (command.decision !== 'approve' && command.decision !== 'deny' && command.decision !== 'reject')
  ) {
    toBadRequest('The review decision must identify an exact review and revision');
  }
  if (command.reason !== undefined && typeof command.reason !== 'string') {
    toBadRequest('A review decision’s reason must be a string');
  }
  if (command.decision === 'reject' && (command.reason ?? '').trim() === '') {
    toBadRequest('reject requires a reason');
  }
  // Where the person decided is `chat` or `reviews`, exactly, as Weft's surface is (COR-3188).
  if (
    command.decisionSurface !== undefined &&
    !isApprovalDecisionSurface(command.decisionSurface)
  ) {
    toBadRequest('A review decision’s surface must be "chat" or "reviews"');
  }
  // The decider's principal is the caller the driver checked, never one the request names, the
  // reviewer is the driver's to check, never the Run's to keep in its history, and only the driver
  // marks a decision past the call's expiry (COR-3183).
  const { principal: _named, reviewer: _reviewer, pastExpiry: _pastExpiry, ...decision } = command;
  if (!Object.hasOwn(command, 'arguments') || command.arguments === undefined) {
    const { arguments: _none, ...named } = decision;
    return named;
  }
  let shown: JSONValue;
  try {
    shown = JSON.parse(JSON.stringify(command.arguments)) as JSONValue;
  } catch {
    toBadRequest('A review decision’s arguments must be JSON');
  }
  return { ...decision, arguments: shown };
}

/**
 * Whether `workflowId` is a Run of the continuing start whose first Workflow ID is `baseId`
 * (COR-3189): `baseId` itself or one of `baseId-1`, `baseId-2` and so on.
 */
function runOfCommand(workflowId: string, baseId: string): boolean {
  return (
    workflowId === baseId ||
    (workflowId.startsWith(`${baseId}-`) && /^\d+$/.test(workflowId.slice(baseId.length + 1)))
  );
}

/** Whether a decision carries what only a tool approval's decision takes. */
function hasApprovalFields(command: ReviewCommand): boolean {
  return command.reason !== undefined || Object.hasOwn(command, 'arguments');
}

/**
 * The pending review a review policy is asked whether it matches, for a call a Run holds
 * (COR-3182): Weft's tool-approval review of that call, with its review ID, the call's signed
 * approval, token and binding, as the Run holds it, the agent name and the round. A held call
 * carries no request time, so it reads as requested at 0.
 */
function heldCallReview(
  reference: AgentExecutionReference,
  { wait, approval, agentName }: HeldApprovalQuery,
): PendingReview {
  return {
    kind: 'tool-approval',
    id: wait.reviewId,
    runId: reference.run.id,
    sessionId: reference.session.id,
    agentName,
    approval,
    requestedAt: 0,
    ageMilliseconds: 0,
    status: 'pending',
    round: wait.revision - 1,
  };
}

/**
 * Refuses a decision a review policy that matches the held call's review refuses, as Weft's
 * `policyForDecision` and `assertPolicyAllows` refuse it, before anything is sent to the Run: one
 * that names no reviewer or edits the call's arguments with Weft's `BAD_REQUEST`, and one whose
 * reviewer the policy's `mayDecide` refuses with Weft's `NOT_FOUND`. A decision `bureau.reviews`
 * routed here (`routed`) is refused the same way when its caller named no round, asked for it to
 * be remembered, or named `arguments` at all, as Weft's `policyForDecision` reads its input. The
 * review is read from the Run, never from the caller, and the policy is asked whenever the Run
 * holds the call, as Weft asks it of every decision on a pending review.
 */
async function refuseUnderPolicy(
  policy: ReviewPolicy | undefined,
  reference: AgentExecutionReference,
  handle: WorkflowHandle,
  command: ReviewCommand,
  reviewer: ReviewCommand['reviewer'],
  routed: RoutedDecision | undefined,
): Promise<void> {
  if (policy === undefined) return;
  const held = await handle.query<HeldApprovalQuery | undefined, [string]>(
    sessionHeldApprovalQuery,
    command.reviewId,
  );
  if (held === undefined) return;
  const review = heldCallReview(reference, held);
  if (!policy.matches(review)) return;
  if (
    reviewer === undefined ||
    Object.hasOwn(command, 'arguments') ||
    routed?.roundNamed === false ||
    routed?.remember === true ||
    routed?.argumentsNamed === true
  ) {
    toBadRequest(
      'Review decision requires reviewer authority, the displayed round, and unchanged arguments',
    );
  }
  if (!(await policy.mayDecide(review, reviewer))) {
    throw new BureauError(`No pending review with id "${review.id}"`, 'NOT_FOUND');
  }
}

/** What a decision on a tool approval the Run no longer holds answers, as Weft's `NOT_FOUND`. */
function closedApproval(reviewId: string): ReviewOutcome {
  return { status: 'closed', message: `No pending review with id "${reviewId}"` };
}

/** Whether a decision's Update failed with its settlement's own failure (COR-3182). */
function settlementFailureOf(cause: unknown): ApplicationFailure | undefined {
  if (!(cause instanceof WorkflowUpdateFailedError)) return undefined;
  const failure = cause.cause;
  return failure instanceof ApplicationFailure &&
    failure.details?.[0] === APPROVAL_SETTLEMENT_FAILED
    ? failure
    : undefined;
}

function runResult(
  stored: StoredRunResult | undefined,
  reason: 'aborted' | 'error' | 'elicitation-denied',
) {
  const conversation = new Conversation(stored?.conversation);
  if (stored === undefined) {
    return {
      conversation,
      steps: [],
      content: '',
      parts: [],
      usage: { prompt: 0, completion: 0, total: 0 },
      finishReason: reason,
    };
  }
  // Why a step failed is the task view's to show (COR-3188), never a field of the run's result.
  const { failure: _failure, ...result } = stored;
  return {
    ...result,
    conversation,
    steps: stored.steps.map((step) => ({ ...step, conversation })),
  };
}

/**
 * The longest review list timeout the driver takes, an hour. Temporal's client refuses a deadline
 * far enough out with "Deadline is too far in the future", which would leave every Run out of the
 * listing, so a longer one is refused when the driver is constructed.
 */
const MAXIMUM_REVIEW_LIST_TIMEOUT_MILLISECONDS = 3_600_000;

/** Creates a scope-bound Temporal execution driver for a Bureau. */
export function createTemporalBureauExecution({
  client,
  taskQueue,
  resolveAgent,
  authorizeGoalAttempt,
  requestAuthorityValidator,
  resolveFreshAttemptSource,
  reviewPolicy,
  reviewListTimeoutMilliseconds,
  schedulerPollIntervalMilliseconds = DEFAULT_SCHEDULER_POLL_INTERVAL_MILLISECONDS,
}: TemporalBureauExecutionOptions): (scope: string) => AgentExecutionDriver {
  if (taskQueue.trim().length === 0) toBadRequest('A Temporal task queue is required');
  if (
    !Number.isSafeInteger(schedulerPollIntervalMilliseconds) ||
    schedulerPollIntervalMilliseconds < 1
  ) {
    toBadRequest('A scheduler poll interval must be a positive whole number of milliseconds');
  }
  if (
    reviewListTimeoutMilliseconds !== undefined &&
    !(
      Number.isFinite(reviewListTimeoutMilliseconds) &&
      reviewListTimeoutMilliseconds > 0 &&
      reviewListTimeoutMilliseconds <= MAXIMUM_REVIEW_LIST_TIMEOUT_MILLISECONDS
    )
  ) {
    toBadRequest(
      'A review list timeout must be a positive number of milliseconds, at most one hour',
    );
  }
  /** The recorder of occurrences each Bureau built with this execution attached, by its scope. */
  const recorders = new Map<string, (occurrence: ScheduleOccurrenceRecord) => Promise<void>>();
  const createExecution = (scope: string): AgentExecutionDriver => {
    const workflows = client.workflow;
    const contexts = createTemporalContexts({ scope, client, taskQueue });
    const goals = createTemporalGoals({
      scope,
      client,
      taskQueue,
      definitionOf: async (agentName) => {
        const registered = await resolveAgent(agentName);
        return registered === undefined
          ? undefined
          : (definitionSchema.parse(registered) as TemporalAgentDefinition);
      },
      resolveFreshAttemptSource,
    });
    const capabilities = Object.freeze({
      start: 'supported',
      input: 'supported',
      wait: 'supported',
      cancel: 'supported',
      result: 'supported',
      review: 'supported',
      goal: 'supported',
      goalAttempt: authorizeGoalAttempt === undefined ? 'unsupported' : 'supported',
      schedule: 'supported',
      memory: 'supported',
      guardrails: 'supported',
      toolApproval: 'supported',
      // A held call's approval lapses at its binding's expiry, as on Weft (COR-3183).
      expiringWait: 'supported',
      // A schedule is a controller Workflow that runs Weft's own schedule code (COR-3185).
      recurringSchedule: 'supported',
      // A session dispatches, waits on and cancels child agents between steps, as on Weft (COR-3187).
      childAgents: 'supported',
      // Each Run is a task of `bureau.tasks`, read from visibility and the Run (COR-3188).
      tasks: 'supported',
      existingContext: 'supported',
    } as const);

    async function describe(handle: WorkflowHandle) {
      try {
        return await handle.describe();
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return undefined;
        throw error;
      }
    }

    async function owned(reference: AgentExecutionReference, principal: string) {
      const run = reference?.run;
      const session = reference?.session;
      if (
        reference?.version !== 1 ||
        run?.kind !== 'agent-run' ||
        session?.kind !== 'session' ||
        run.scope !== scope ||
        session.scope !== scope ||
        typeof run.id !== 'string' ||
        typeof session.id !== 'string' ||
        typeof principal !== 'string' ||
        principal.trim().length === 0
      ) {
        return undefined;
      }
      const sessionId = session.id;
      const execution = executionPattern.exec(run.id);
      const workflowId = execution?.[1];
      const runId = execution?.[2];
      if (workflowId === undefined || runId === undefined) return undefined;
      const handle = workflows.getHandle(workflowId, runId, {
        firstExecutionRunId: runId,
        followRuns: false,
      });
      const description = await describe(handle);
      if (description === undefined || description.runId !== runId) return undefined;
      const identity = identityOf(description);
      return identity?.scope === scope &&
        identity.principal === principal &&
        sessionIdOf(identity, description.workflowId) === sessionId
        ? { handle, description, sessionId, identity }
        : undefined;
    }

    /**
     * What `bureau.reviews` routed with each decision it sends here, by the command (COR-3184):
     * who decides it, the caller the management operations checked, who may hold the cross-owner
     * scope, and what that caller named, which a matching review policy asks about. Only this
     * driver's own reviews member sets it, so no caller of `review` can name a decider.
     */
    const routedDecisions = new WeakMap<ReviewCommand, RoutedDecision>();

    /**
     * The Run of a run ID this driver issued, in this Bureau, with its owner and reference, read
     * from its memo (COR-3184); `undefined` for any other ID.
     */
    async function runOf(runId: string): Promise<TemporalReviewRun | undefined> {
      const execution = executionPattern.exec(runId);
      const workflowId = execution?.[1];
      const executionRunId = execution?.[2];
      if (workflowId === undefined || executionRunId === undefined) return undefined;
      const handle = workflows.getHandle(workflowId, executionRunId, {
        firstExecutionRunId: executionRunId,
        followRuns: false,
      });
      const description = await describe(handle);
      if (description === undefined || description.runId !== executionRunId) return undefined;
      const identity = identityOf(description);
      if (identity?.scope !== scope) return undefined;
      return { handle, description, identity, reference: referenceOf(description, identity) };
    }

    function referenceOf(
      description: Pick<WorkflowExecutionDescription, 'workflowId' | 'runId'>,
      identity: SessionIdentity,
    ) {
      return {
        version: 1,
        run: { kind: 'agent-run', scope, id: `${description.workflowId}@${description.runId}` },
        session: { kind: 'session', scope, id: sessionIdOf(identity, description.workflowId) },
      } as const;
    }

    async function readSchedule(id: string): Promise<ScheduleDescription | undefined> {
      try {
        return await client.schedule.getHandle(id).describe();
      } catch (error) {
        if (error instanceof ScheduleNotFoundError) return undefined;
        throw error;
      }
    }

    function admitted(description: WorkflowExecutionDescription, identity: SessionIdentity) {
      const prior = identityOf(description);
      if (
        prior?.scope !== identity.scope ||
        prior.principal !== identity.principal ||
        prior.commandId !== identity.commandId ||
        prior.digest !== identity.digest
      ) {
        throw new BureauError('The start command already names a different request', 'CONFLICT');
      }
      const reference = referenceOf(description, prior);
      return {
        status: 'admitted',
        reference,
        receipt: {
          runId: reference.run.id,
          requestId: prior.commandId,
          createdAt: description.startTime.toISOString(),
          status: 'submitted',
        },
      } as const;
    }

    /**
     * What a start finds at its Workflow ID: a Run, whose receipt it replays; a refusal an archive
     * left for a stalled start, which it reads again; or another start's hold on its command ID,
     * which Weft's command ledger refuses as a reused request ID (COR-3189).
     */
    function admittedOrRefused(
      description: WorkflowExecutionDescription,
      identity: SessionIdentity,
    ): Extract<Awaited<ReturnType<AgentExecutionDriver['start']>>, { status: 'admitted' }> {
      if (contexts.refusalOf(description) !== undefined) {
        throw new ContextArchivedError(identity.sessionId);
      }
      if (contexts.reservationOf(description) !== undefined) {
        throw commandReused(identity.commandId, description);
      }
      return admitted(description, identity);
    }

    /** A command ID another start holds, refused as Weft's command ledger refuses it. */
    function commandReused(
      commandId: string,
      holder: Pick<WorkflowExecutionDescription, 'startTime'>,
    ): BureauLedgerConflictError {
      return new BureauLedgerConflictError(commandId, randomUUID(), {
        originalClaimedAt: holder.startTime.toISOString(),
      });
    }

    /** The Workflow ID of a new session's Run, which is the session's ID. */
    function newSessionId(principal: string, commandId: string, goalId?: string): string {
      return `bureau-${digest([goalId, scope, principal, commandId])}`;
    }

    function validateCommand(principal: string, commandId: string) {
      if (typeof principal !== 'string' || principal.trim().length === 0) {
        toBadRequest('"principal" must identify the caller');
      }
      if (typeof commandId !== 'string' || commandId.trim().length === 0) {
        toBadRequest('"commandId" must be a non-empty string');
      }
    }

    /**
     * Checks a start's request authority as `run-creation.ts` does, before anything starts: an
     * authority a transport issued needs the configured check, and fails it with Weft's errors.
     */
    async function checkedAuthority(
      requestContext: AgentExecutionStart['requestContext'],
      agentName: string,
    ): Promise<StoredRequestContext | undefined> {
      if (requestContext === undefined) return undefined;
      const stored = storedRequestContext(requestContext);
      if (transportIssued(stored.authority)) {
        if (requestAuthorityValidator === undefined) {
          throw new BureauError(
            'Cannot create run: transport-issued request authority cannot be validated.',
            'CONFLICT',
          );
        }
        const checked: ToolRequestContext = {
          authority: stored.authority,
          agentId: agentName,
          ...(stored.audience === undefined ? {} : { audience: stored.audience }),
          ...(stored.locale === undefined ? {} : { locale: stored.locale }),
        };
        if (!(await requestAuthorityValidator(checked))) {
          throw new BureauError(
            'Cannot create run: request authority is no longer current.',
            'CONFLICT',
          );
        }
      }
      return stored;
    }

    /**
     * Starts a Run on an existing context (COR-3189): its own Workflow, under an ID derived from
     * the context and command, whose identity names the context and its incarnation, seeded with
     * the context's conversation as it stands. A start first holds its command ID, as Weft's ledger
     * does, then claims the context with a revision of its record, which an archive must wait out
     * or, once the claim lapses, refuse by taking the Run's Workflow ID first. A retry then tries
     * the next Workflow ID, `<run>-1` and so on, which the context refuses while it is archived:
     * the refusal stands while the archive does, and a start whose archive lost the context to
     * another write, or that was unarchived since, runs there, as Weft admits it. Once the Run
     * exists, it checks the context again and cancels the Run when a deletion overtook it.
     */
    async function continueContext(
      { agentName, commandId, contextId, input, principal, signal }: AgentExecutionStart,
      authority: StoredRequestContext | undefined,
      fire?: RecurringFire,
    ): ReturnType<AgentExecutionDriver['start']> {
      if (typeof contextId !== 'string' || contextId.trim().length === 0) {
        toBadRequest('"contextId" must be a non-empty string');
      }
      if (
        typeof input === 'object' &&
        input !== null &&
        !Array.isArray(input) &&
        'conversation' in input
      ) {
        toBadRequest('"input.conversation" seeds a new context; it cannot name a "contextId" too');
      }
      const baseId = `${contextId}-run-${digest([scope, principal, commandId])}`;
      const base = {
        version: 1,
        scope,
        principal,
        commandId,
        sessionId: contextId,
        agentName,
        // The request as sent, never the conversation it resolved to, so a retry after another
        // Run of the context ended is still the same command.
        digest: digest([
          'context',
          agentName,
          contextId,
          serializeTaskInput(input),
          authority ?? null,
          ...(fire?.renamedSessionAgentName === undefined ? [] : [fire.renamedSessionAgentName]),
        ]),
        // A schedule's occurrence names its schedule (COR-3185).
        ...recurringFields(fire),
      } as const;
      for (let attempt = 0; attempt < CONTINUING_START_ATTEMPTS; attempt += 1) {
        // An exact retry answers first, as Weft's ledger does, before the archive is checked.
        const slot = await contexts.runSlot(baseId);
        if (slot.found !== undefined) return admittedOrRefused(slot.found, base);
        const outcome = await startOnContext(
          { workflowId: slot.workflowId, baseId },
          base,
          authority,
          fire?.renamedSessionAgentName,
          {
            agentName,
            commandId,
            contextId,
            input,
            principal,
            signal,
          },
        );
        // `undefined`: an archive took the Run's Workflow ID while the start stalled past its
        // claim, so the start reads its slot again, the next Workflow ID, where the context refuses
        // it while the archive stands.
        if (outcome !== undefined) return outcome;
      }
      throw new BureauError(
        `Context "${contextId}" kept refusing the start's Run while it was being started; try again.`,
        'CONFLICT',
      );
    }

    /**
     * One try of a continuing start at `slot` (COR-3189): answers the start's outcome, or
     * `undefined` when an archive took the slot's Workflow ID before the Run started there.
     */
    async function startOnContext(
      slot: { readonly workflowId: string; readonly baseId: string },
      base: Omit<SessionIdentity, 'incarnation'>,
      authority: StoredRequestContext | undefined,
      retainedAgent: string | undefined,
      {
        agentName,
        commandId,
        contextId,
        input,
        principal,
        signal,
      }: AgentExecutionStart & { readonly contextId: string },
    ): Promise<Awaited<ReturnType<AgentExecutionDriver['start']>> | undefined> {
      const { workflowId } = slot;
      const context = await contexts.resolve(contextId);
      if (context === undefined && (await contexts.deletedOwner(contextId)) === principal) {
        throw new ContextDeletedError(contextId);
      }
      if (context === undefined || context.principal !== principal) return missing;
      // The command's Run at a later Workflow ID, once retention removed a refusal before it, so
      // the slot reads free again: a retry answers with that Run rather than start another.
      const started = context.runs.find(({ info }) => runOfCommand(info.workflowId, slot.baseId));
      if (started !== undefined) {
        const found = await describe(workflows.getHandle(started.info.workflowId));
        if (found !== undefined) return admittedOrRefused(found, base);
      }
      // A start an archive refused is refused while the context stays archived; once it is
      // unarchived, a retry of its command starts at the next Workflow ID, as Weft admits it.
      contexts.assertOpen(context);
      if (
        context.agentName !== undefined &&
        context.agentName !== agentName &&
        context.agentName !== retainedAgent
      ) {
        toBadRequest(
          `Session "${contextId}" belongs to agent "${context.agentName}", so a run cannot name ` +
            `agent "${agentName}".`,
        );
      }
      const registered = await resolveAgent(agentName);
      if (registered === undefined) return missing;
      const definition = definitionSchema.parse(registered) as TemporalAgentDefinition;
      const seed = continuingSeed(await contexts.conversationOf(context), input);
      signal?.throwIfAborted();
      // One command ID names one start, whichever context or new session it is for, as on Weft.
      const reservationId = newSessionId(principal, commandId);
      const holder = await contexts.reserveCommand(reservationId, {
        version: 1,
        scope,
        principal,
        commandId,
        contextId,
        digest: base.digest,
      });
      if (holder !== undefined) {
        // This context's own hold for another request conflicts as a repeated Run would; any
        // other hold, or a new session, is the reused request ID Weft's ledger refuses.
        if (contexts.reservationOf(holder)?.contextId === contextId) {
          throw new BureauError('The start command already names a different request', 'CONFLICT');
        }
        throw commandReused(commandId, holder);
      }
      // The claim is for the incarnation the start read: one deleted and restarted meanwhile is
      // another context, which the start does not reach.
      const claimed = await contexts.writeRecord(
        contextId,
        (current) => {
          if (current.principal !== principal) {
            throw new BureauError(`Context "${contextId}" was not found`, 'NOT_FOUND');
          }
          contexts.assertOpen(current);
          return { write: {}, claim: workflowId, answer: undefined };
        },
        { initial: context, incarnation: context.incarnation },
      );
      if (claimed === undefined) return missing;
      const identity: SessionIdentity = { ...base, incarnation: context.incarnation };
      const start: SessionStart = {
        identity,
        agentName,
        definition,
        input: seed,
        ...(authority === undefined ? {} : { requestContext: authority }),
      };
      let outcome: Awaited<ReturnType<typeof startWorkflow>>;
      try {
        outcome = await startWorkflow(workflowId, start, identity);
      } catch (error) {
        if (error instanceof ContextArchivedError) return undefined;
        throw error;
      }
      if (outcome.status !== 'admitted') return outcome;
      // An archive cannot overtake a claimed start: it waits while the claim is live and takes the
      // Run's Workflow ID once it lapses. A deletion does not wait, so the Run it overtook ends.
      const after = await contexts.resolve(contextId);
      if (after !== undefined && after.incarnation === context.incarnation) return outcome;
      try {
        await workflows.getHandle(workflowId, outcome.reference.run.id.split('@')[1]).cancel();
      } catch (error) {
        if (!(error instanceof WorkflowNotFoundError)) throw error;
      }
      return missing;
    }

    async function startWorkflow(
      workflowId: string,
      start: SessionStart,
      identity: SessionIdentity,
    ): ReturnType<AgentExecutionDriver['start']> {
      let handle: WorkflowHandle;
      try {
        // A Run that continues a context or carries request authority is its own Workflow type,
        // which a Worker from before contexts never runs.
        const contextual = start.requestContext !== undefined || identity.sessionId !== workflowId;
        const started = await workflows.start(
          contextual ? contextSessionWorkflowName : sessionWorkflowName,
          {
            workflowId,
            taskQueue,
            args: [start],
            memo: { [sessionMemoKey]: identity },
            workflowIdReusePolicy: 'REJECT_DUPLICATE',
          },
        );
        handle = workflows.getHandle(workflowId, started.firstExecutionRunId);
      } catch (cause) {
        if (!(cause instanceof WorkflowExecutionAlreadyStartedError)) {
          return { status: 'unknown', cause };
        }
        handle = workflows.getHandle(workflowId);
      }
      const accepted = await describe(handle);
      return accepted === undefined ? { status: 'unknown' } : admittedOrRefused(accepted, identity);
    }

    async function startSession(
      request: AgentExecutionStart,
      goal?: Pick<AgentExecutionGoalAttempt, 'goalId' | 'attemptIndex'>,
      fire?: RecurringFire,
    ): ReturnType<AgentExecutionDriver['start']> {
      const { agentName, commandId, contextId, input, principal, requestContext, signal } = request;
      validateCommand(principal, commandId);
      const authority = await checkedAuthority(requestContext, agentName);
      if (contextId !== undefined && goal === undefined) {
        return continueContext(request, authority, fire);
      }
      const seed = initialInput(input);
      signal?.throwIfAborted();
      const workflowId = newSessionId(principal, commandId, goal?.goalId);
      const identity: SessionIdentity = {
        version: 1,
        scope,
        principal,
        commandId,
        sessionId: workflowId,
        // A start with no authority digests as Bureau Temporal 0.1.0 did, so its retry replays.
        digest: digest(authority === undefined ? [agentName, seed] : [agentName, seed, authority]),
        agentName,
        ...(goal === undefined ? {} : { goalId: goal.goalId }),
        // A schedule's occurrence names its schedule, and is a session of its own (COR-3185).
        ...recurringFields(fire),
      };
      // The ID of a deleted session stays taken (COR-3729): its command makes no second one.
      await contexts.assertNotDeleted(workflowId);
      const existing = await describe(workflows.getHandle(workflowId));
      if (existing !== undefined) return admittedOrRefused(existing, identity);
      const registered = await resolveAgent(agentName);
      if (registered === undefined) return missing;
      const definition = definitionSchema.parse(registered) as TemporalAgentDefinition;
      let goalAttempt: GoalAttempt | undefined;
      if (goal !== undefined) {
        const validator = await authorizeGoalAttempt?.(scope, principal, goal.goalId);
        if (validator === undefined) return missing;
        if (
          typeof validator.name !== 'string' ||
          typeof validator.version !== 'string' ||
          validator.name.trim().length === 0 ||
          validator.version.trim().length === 0
        ) {
          toBadRequest('The goal attempt requires a named, pinned validator');
        }
        goalAttempt = { ...goal, validator: { name: validator.name, version: validator.version } };
      }
      const start: SessionStart = {
        identity,
        agentName,
        definition,
        input: seed,
        ...(goalAttempt === undefined ? {} : { goalAttempt }),
        ...(authority === undefined ? {} : { requestContext: authority }),
      };
      signal?.throwIfAborted();
      const outcome = await startWorkflow(workflowId, start, identity);
      const rootRunId =
        outcome.status === 'admitted' ? outcome.reference.run.id.split('@')[1] : undefined;
      if (rootRunId !== undefined) await contexts.withdrawIfDeleted(workflowId, rootRunId);
      return outcome;
    }

    /**
     * Starts an occurrence of a repeating schedule (COR-3185): a session Run, as `start` starts
     * one, or, when its agent or its context refuses it, a Run that fails at once with the reason
     * Weft's fire fails with, as Weft records a fire whose run services are unavailable. The
     * failing Run takes the occurrence's own command, so a retry of the start finds it.
     */
    async function startOccurrence(
      request: ScheduledOccurrenceStart,
    ): Promise<ScheduledOccurrenceOutcome> {
      const { agentName, principal, commandId, contextId, chatCommandId } = request;
      validateCommand(principal, commandId);
      const fire: RecurringFire = {
        scheduleId: request.scheduleId,
        manual: request.manual,
        ...(request.renamedSessionAgentName === undefined
          ? {}
          : { renamedSessionAgentName: request.renamedSessionAgentName }),
      };
      const failingId = `bureau-${digest(['unstartable-scheduled-run', scope, principal, commandId])}`;
      const failedDigest = digest([
        'unstartable',
        agentName,
        request.input,
        contextId,
        chatCommandId,
        fire,
      ]);
      const failed = await describe(workflows.getHandle(failingId));
      if (failed?.type === unstartableScheduledRunWorkflowName) {
        const identity = identityOf(failed);
        if (
          identity?.scope === scope &&
          identity.principal === principal &&
          identity.commandId === commandId &&
          identity.agentName === agentName &&
          identity.recurringScheduleId === request.scheduleId &&
          identity.digest === failedDigest
        ) {
          return {
            status: 'started',
            runId: `${failed.workflowId}@${failed.runId}`,
            sessionId: identity.sessionId,
            unstartable: true,
          };
        }
      }
      const sessionCommand = chatCommandId ?? commandId;
      const sessionId = contextId ?? newSessionId(principal, sessionCommand);
      const fireName = `scheduled fire ${failingId}`;
      const unusableAgent = `${fireName} cannot run agent "${agentName}": resolver-failed`;
      const missingAgent = `${fireName} cannot run agent "${agentName}": missing-agent`;
      let reason: string;
      // The start goes first: it answers a Run its command already started before it reads the
      // agent, so a retry finds that Run whatever the agent is now.
      try {
        const outcome = await startSession(
          {
            agentName,
            input: request.input,
            principal,
            commandId: sessionCommand,
            ...(contextId === undefined ? {} : { contextId }),
          },
          undefined,
          fire,
        );
        if (outcome.status === 'admitted') {
          return {
            status: 'started',
            runId: outcome.reference.run.id,
            sessionId: outcome.reference.session.id,
            unstartable: false,
          };
        }
        if (outcome.status === 'unknown') return { status: 'unknown', cause: outcome.cause };
        // Nothing found: the agent, or the context the occurrence continues.
        reason =
          contextId === undefined || (await resolveAgent(agentName)) === undefined
            ? missingAgent
            : `${fireName} names session "${contextId}", which was not found`;
      } catch (error) {
        // A failure to reach Temporal may pass, so the start is tried again.
        if (error instanceof ServiceError || isGrpcServiceError(error)) throw error;
        if (error instanceof ContextArchivedError) {
          reason = `${fireName} names session "${sessionId}", which is archived (context-archived)`;
        } else if (error instanceof ContextDeletedError) {
          reason = `${fireName} names session "${sessionId}", which was not found`;
        } else if (error instanceof BureauError) {
          reason = `${fireName} could not start: ${error.message}`;
        } else {
          // A definition the driver refuses, or an agent resolver that throws, as Weft's catalog
          // resolution fails `resolver-failed`.
          reason = unusableAgent;
        }
      }
      return startUnstartable(failingId, reason, {
        version: 1,
        scope,
        principal,
        commandId,
        sessionId,
        digest: failedDigest,
        agentName,
        ...recurringFields(fire),
      });
    }

    /** Starts the Run of an occurrence that could not start, which fails at once with `reason`. */
    async function startUnstartable(
      workflowId: string,
      reason: string,
      identity: SessionIdentity,
    ): Promise<ScheduledOccurrenceOutcome> {
      let runId: string;
      try {
        const started = await workflows.start(unstartableScheduledRunWorkflowName, {
          workflowId,
          taskQueue,
          args: [{ reason }],
          memo: { [sessionMemoKey]: identity },
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
        });
        runId = started.firstExecutionRunId;
      } catch (cause) {
        if (!(cause instanceof WorkflowExecutionAlreadyStartedError)) {
          return { status: 'unknown', cause };
        }
        const found = await describe(workflows.getHandle(workflowId));
        if (
          found === undefined ||
          found.type !== unstartableScheduledRunWorkflowName ||
          canonicalJson(identityOf(found)) !== canonicalJson(identity)
        ) {
          return { status: 'unknown', cause };
        }
        runId = found.runId;
      }
      return {
        status: 'started',
        runId: `${workflowId}@${runId}`,
        sessionId: identity.sessionId,
        unstartable: true,
      };
    }

    const driver: AgentExecutionDriver = {
      capabilities,
      goals,
      // COR-3185: this Bureau's repeating agent schedules, each a controller Workflow.
      schedules: createTemporalSchedules({
        scope,
        client,
        taskQueue,
        definitionOf: async (agentName) => {
          const registered = await resolveAgent(agentName);
          return registered === undefined
            ? undefined
            : (definitionSchema.parse(registered) as TemporalAgentDefinition);
        },
        context: async (contextId) => {
          const context = await contexts.resolve(contextId);
          return context === undefined
            ? undefined
            : {
                principal: context.principal,
                agentName: context.agentName,
                archived: contexts.archivedAtOf(context) !== null,
              };
        },
        deletedContextOwner: contexts.deletedOwner,
        pollIntervalMilliseconds: schedulerPollIntervalMilliseconds,
        chatSessionOf: (principal, chatCommandId) => newSessionId(principal, chatCommandId),
        readTimeoutMilliseconds: reviewListTimeoutMilliseconds,
        attach: (record) => {
          recorders.set(scope, record);
        },
      }),
      // COR-3184: the reviews of this Bureau's Runs, which `bureau.reviews` serves. A decision goes
      // through `review` below as the Run's owner, after the management operations checked the
      // caller.
      reviews: createTemporalReviews({
        scope,
        client,
        ownsRun: (runId) => typeof runId === 'string' && executionPattern.test(runId),
        run: runOf,
        decide: (reference, owner, routed, command) => {
          const { review } = driver;
          if (review === undefined) return Promise.resolve(unsupported);
          routedDecisions.set(command, routed);
          return review(reference, owner, command);
        },
        ...(reviewListTimeoutMilliseconds === undefined
          ? {}
          : { listTimeoutMilliseconds: reviewListTimeoutMilliseconds }),
      }),
      // COR-3188: this Bureau's Runs as tasks, which `bureau.tasks` serves beside Weft's. A cancel
      // goes through `cancel` below as the Run's owner, after the management operations checked
      // the caller.
      tasks: createTemporalTasks({
        scope,
        client,
        ownsRun: (runId) => typeof runId === 'string' && executionPattern.test(runId),
        run: runOf,
        cancel: (reference, owner) => driver.cancel(reference, owner),
        result: (reference, owner) => driver.result(reference, owner),
        ...(reviewListTimeoutMilliseconds === undefined
          ? {}
          : { readTimeoutMilliseconds: reviewListTimeoutMilliseconds }),
      }),
      contexts: {
        owns: (contextId) =>
          typeof contextId === 'string' && temporalContextPattern.test(contextId),
        owner: (contextId) => contexts.owner(contextId),
        list: (options) => contexts.list(options),
        get: (contextId) => contexts.get(contextId),
        // Each change takes the caller's options, whose incarnation leaves a context restarted
        // since the caller read it untouched.
        rename: (contextId, title, options) => contexts.rename(contextId, title, options),
        archive: (contextId, options) => contexts.archive(contextId, options),
        unarchive: (contextId, options) => contexts.unarchive(contextId, options),
        fork: (contextId, options) => contexts.fork(contextId, options),
        delete: (contextId, options) => contexts.delete(contextId, options),
        /**
         * Input to a context reaches its live Run, the newest when several are live, as Weft
         * targets a session's sole live run, else its last; with none live the context takes none.
         */
        async input(contextId, request) {
          const context = await contexts.resolve(contextId);
          if (
            context === undefined ||
            context.principal !== request?.principal ||
            (request.incarnation !== undefined && request.incarnation !== context.incarnation)
          ) {
            return { outcome: 'not-found' };
          }
          contexts.assertOpen(context);
          const live = context.runs.filter(({ info }) => info.status.name === 'RUNNING').at(-1);
          if (live === undefined) return { outcome: 'session-terminal', sessionId: contextId };
          const outcome = await driver.input(referenceOf(live.info, live.identity), request);
          if (outcome.status === 'recorded') return outcome.admission;
          if (outcome.status === 'not-found') return { outcome: 'not-found' };
          throw new BureauError(
            `Input to context "${contextId}" was not confirmed: retry it with the same id.`,
            'STORAGE_UNAVAILABLE',
          );
        },
      },
      start: startSession,
      async startGoalAttempt({ agentName, input, principal, signal, goalId, attemptIndex }) {
        if (authorizeGoalAttempt === undefined || attemptIndex !== 0) return unsupported;
        if (typeof goalId !== 'string' || goalId.trim().length === 0) {
          toBadRequest('The goal attempt must identify its goal');
        }
        return startSession(
          { agentName, input, principal, signal, commandId: `goal/${goalId}/${attemptIndex}` },
          { goalId, attemptIndex },
        );
      },
      async goalAttemptVerdict(reference, principal) {
        if (authorizeGoalAttempt === undefined) return unsupported;
        const execution = await owned(reference, principal);
        if (execution === undefined || execution.identity.goalId === undefined) return missing;
        if (execution.description.status.name === 'RUNNING') return { status: 'not-terminal' };
        try {
          const { verdict } = await execution.handle.query<SessionState>(sessionStateQuery);
          return verdict === undefined ? { status: 'no-verdict' } : { status: 'recorded', verdict };
        } catch (cause) {
          return { status: 'unknown', cause };
        }
      },
      async input(reference, request) {
        const payload = snapshotPayload(parseSessionInputPayload(request.payload));
        const { principal, deliveryMode, expiresAt, supersedes, incarnation } = request;
        const id = request.id ?? randomUUID();
        if (typeof id !== 'string' || id.trim().length === 0) {
          toBadRequest('An input command ID must be a non-empty string');
        }
        if (deliveryMode !== 'queue' && deliveryMode !== 'steer') {
          toBadRequest('Unknown session input delivery mode');
        }
        if (expiresAt !== undefined && !Number.isFinite(Date.parse(expiresAt))) {
          toBadRequest('An input expiry must be a valid instant');
        }
        if (
          supersedes !== undefined &&
          (typeof supersedes !== 'string' || supersedes.trim().length === 0)
        ) {
          toBadRequest('"supersedes" must name the id of a queued input');
        }
        const command: InputCommand = {
          id,
          payload,
          deliveryMode,
          // The input a command replaces is part of what it asks, so a retry naming another conflicts.
          payloadDigest: digest(supersedes === undefined ? payload : [payload, supersedes]),
          ...(expiresAt === undefined ? {} : { expiresAt }),
          ...(supersedes === undefined ? {} : { supersedes }),
        };
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { handle, description, sessionId } = execution;
        // A context's incarnation is its root's Run ID; input naming another is never admitted.
        const runIncarnation = execution.identity.incarnation ?? description.runId;
        if (incarnation !== undefined && incarnation !== runIncarnation) return missing;
        const record = await contexts.latestRecord(sessionId, runIncarnation);
        if (record?.deleted === true) return missing;
        if (record?.archivedAt != null) throw new ContextArchivedError(sessionId);
        const update = supersedes === undefined ? sessionInputUpdate : sessionInputSupersedeUpdate;
        const observe = () =>
          handle.query<InputReceiptQuery, [string]>(sessionInputReceiptQuery, id);
        const terminal = {
          status: 'recorded',
          admission: { outcome: 'session-terminal', sessionId },
        } as const;
        try {
          const prior = await observe();
          if (prior !== undefined) {
            return { status: 'recorded', admission: replayInput(prior, command) };
          }
          if (description.status.name !== 'RUNNING') return terminal;
          const admission = await handle.executeUpdate<InputUpdateOutcome, [InputCommand]>(update, {
            args: [command],
            updateId: digest([update, command]),
          });
          return { status: 'recorded', admission };
        } catch (cause) {
          try {
            const prior = await observe();
            if (prior !== undefined) {
              return { status: 'recorded', admission: replayInput(prior, command) };
            }
            const current = await describe(handle);
            if (current === undefined) return missing;
            if (current.status.name !== 'RUNNING') return terminal;
          } catch {
            return { status: 'unknown', cause };
          }
          return { status: 'unknown', cause };
        }
      },
      async inputReceipt(reference, principal, commandId) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        try {
          const prior = await execution.handle.query<InputReceiptQuery, [string]>(
            sessionInputReceiptQuery,
            commandId,
          );
          return prior === undefined ? missing : { status: 'recorded', receipt: prior.receipt };
        } catch (cause) {
          return { status: 'unknown', cause };
        }
      },
      async wait(reference, principal) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        if (execution.description.status.name !== 'RUNNING') return { status: 'not-waiting' };
        const { review, approvals = [] } =
          await execution.handle.query<SessionState>(sessionStateQuery);
        if (review !== undefined) {
          return {
            status: 'waiting',
            waits: [
              { kind: 'human-wait', reviewId: review.reviewId, signalName: sessionReviewUpdate },
            ],
            wakeAt: null,
            review,
          };
        }
        // Each tool call the Run holds for approval is its own review (COR-3182). One whose
        // approval has lapsed is left out as soon as it lapses, before the Run's timer lets it go,
        // as Weft's list leaves out an expired review before its expiry pass runs (COR-3183).
        const now = Date.now();
        const live = approvals.filter(
          (wait) => wait.expiresAt === undefined || wait.expiresAt > now,
        );
        const [first] = live;
        return first === undefined
          ? { status: 'not-waiting' }
          : {
              status: 'waiting',
              waits: live.map((wait) => ({
                kind: 'tool-approval',
                reviewId: wait.reviewId,
                callId: wait.callId ?? '',
              })),
              wakeAt: null,
              review: first,
            };
      },
      async review(reference, principal, request) {
        const command = reviewCommandOf(request);
        // Read once, before anything is awaited: the reviewer a trusted ingress verified, and who
        // decides, which is the owner unless `bureau.reviews` decided as another caller.
        const { reviewer } = request;
        const routed = routedDecisions.get(request);
        const decider = routed?.decider ?? principal;
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { handle, description } = execution;
        // A tool approval's decision goes to its own Update, which a Run from before tool
        // approvals does not register (COR-3182); every other review keeps the original one.
        const approval = isApprovalReviewId(reference.run.id, command.reviewId);
        if (!approval && (command.decision === 'reject' || hasApprovalFields(command))) {
          toBadRequest('Only a tool approval takes a reject, a reason or arguments');
        }
        const observe = () =>
          handle.query<ReviewReceiptQuery, [string]>(sessionReviewReceiptQuery, command.id);
        // A tool approval on a Run that no longer holds it answers as Weft's review that is not
        // pending does; any other review answers `closed` as it always has.
        const closed = (): ReviewOutcome =>
          approval ? closedApproval(command.reviewId) : { status: 'closed' };
        let settles = false;
        try {
          const prior = await observe();
          if (prior !== undefined) return replayReview(prior, command);
          if (description.status.name !== 'RUNNING') return closed();
          // A Run from before tool approvals holds none, and answers an approval's review ID as
          // it answers any other review it does not hold.
          const current = approval
            ? await handle.query<SessionState>(sessionStateQuery)
            : undefined;
          const held = current?.approvals;
          // A call whose approval has lapsed is no longer offered, as `wait` leaves it out, so a
          // decision on it answers as one on a review no longer pending, before the Run's timer
          // lets it go (COR-3183). The Run answers that, since only it knows whether the decision
          // is the one it is already settling, which it answers once it settles.
          const expiresAt = held?.find((wait) => wait.reviewId === command.reviewId)?.expiresAt;
          const pastExpiry = expiresAt !== undefined && expiresAt <= Date.now();
          // Weft's list leaves an expired review out before its policy is asked.
          if (held !== undefined && !pastExpiry) {
            await refuseUnderPolicy(reviewPolicy, reference, handle, command, reviewer, routed);
          }
          settles = held !== undefined;
          const update = held === undefined ? sessionReviewUpdate : sessionApprovalUpdate;
          // Every decision names who decided it, which the Run reports on the review (COR-3184).
          // Only a tool approval keeps where it was decided, as Weft's `decisionSurfaceOf` reads it.
          const { decisionSurface, ...asked } = command;
          const decided: ReviewCommand = {
            ...asked,
            principal: decider,
            ...(pastExpiry ? { pastExpiry: true } : {}),
            ...(approval && decisionSurface !== undefined ? { decisionSurface } : {}),
          };
          return await handle.executeUpdate<ReviewOutcome, [ReviewCommand]>(update, {
            args: [decided],
            // A tool approval's decision refused before the call ran is sent again under its own
            // ID, which the Run must answer anew, so each send is its own Update; the Run answers
            // a decision ID it recorded, or is settling, itself.
            updateId: held === undefined ? digest([update, decided]) : randomUUID(),
          });
        } catch (cause) {
          if (cause instanceof BureauError) throw cause;
          // A tool approval's settlement failed: its failure reaches the approver, as the error
          // Weft's `resumeApproval` threw reaches the caller of `bureau.reviews.resolve`. Any
          // other failure of the Update, such as an operator ending the Run while it settled,
          // answers as below.
          const failed = settles ? settlementFailureOf(cause) : undefined;
          if (failed !== undefined) throw failed;
          try {
            const prior = await observe();
            if (prior !== undefined) return replayReview(prior, command);
            const current = await describe(handle);
            if (current === undefined) return missing;
            if (current.status.name !== 'RUNNING') return closed();
          } catch {
            return { status: 'unknown', cause };
          }
          return { status: 'unknown', cause };
        }
      },
      async schedule({ agentName, commandId, input, principal, at }) {
        validateCommand(principal, commandId);
        const time = new Date(at);
        const month = MONTHS[time.getUTCMonth()];
        if (month === undefined || time.getUTCMilliseconds() !== 0) {
          toBadRequest('A schedule requires a valid whole-second instant');
        }
        const seed = initialInput(input);
        if (seed === undefined) return unsupported;
        const key = digest([scope, principal, commandId]);
        const scheduleId = `bureau-schedule-${key}`;
        const workflowId = `bureau-${key}`;
        const identity: SessionIdentity = {
          version: 1,
          scope,
          principal,
          commandId,
          scheduleId,
          sessionId: workflowId,
          digest: digest([agentName, seed, time.toISOString()]),
        };
        const acknowledged = { status: 'scheduled', scheduleId } as const;
        const checkExisting = (description: ScheduleDescription) => {
          const saved = identitySchema.safeParse(description.memo?.[sessionMemoKey]);
          if (!saved.success || canonicalJson(saved.data) !== canonicalJson(identity)) {
            throw new BureauError(
              'The schedule command already names a different request',
              'CONFLICT',
            );
          }
          return acknowledged;
        };
        const existing = await readSchedule(scheduleId);
        if (existing !== undefined) return checkExisting(existing);
        const registered = await resolveAgent(agentName);
        if (registered === undefined) return missing;
        const definition = definitionSchema.parse(registered) as TemporalAgentDefinition;
        const start: SessionStart = { identity, agentName, definition, input: seed };
        try {
          await client.schedule.create({
            scheduleId,
            memo: { [sessionMemoKey]: identity },
            spec: {
              calendars: [
                {
                  year: time.getUTCFullYear(),
                  month,
                  dayOfMonth: time.getUTCDate(),
                  hour: time.getUTCHours(),
                  minute: time.getUTCMinutes(),
                  second: time.getUTCSeconds(),
                },
              ],
              timezone: 'UTC',
            },
            state: { remainingActions: 1 },
            action: {
              type: 'startWorkflow',
              workflowType: sessionWorkflowName,
              taskQueue,
              workflowId,
              args: [start],
              memo: { [sessionMemoKey]: identity },
            },
          });
          return acknowledged;
        } catch (cause) {
          if (!(cause instanceof ScheduleAlreadyRunning)) return { status: 'unknown', cause };
          const raced = await readSchedule(scheduleId);
          return raced === undefined ? { status: 'unknown', cause } : checkExisting(raced);
        }
      },
      async scheduleOccurrence(scheduleId, principal) {
        if (!schedulePattern.test(scheduleId)) return missing;
        const schedule = await readSchedule(scheduleId);
        const saved = identitySchema.safeParse(schedule?.memo?.[sessionMemoKey]);
        if (
          schedule === undefined ||
          !saved.success ||
          saved.data.scope !== scope ||
          saved.data.principal !== principal ||
          saved.data.scheduleId !== scheduleId
        ) {
          return missing;
        }
        const occurrence = schedule.info.recentActions.at(-1)?.action.workflow;
        if (occurrence === undefined) return { status: 'pending' };
        const native = await describe(
          workflows.getHandle(occurrence.workflowId, occurrence.firstExecutionRunId),
        );
        const identity = native === undefined ? undefined : identityOf(native);
        if (
          identity === undefined ||
          native === undefined ||
          canonicalJson(identity) !== canonicalJson(saved.data)
        )
          return missing;
        return { status: 'started', reference: referenceOf(native, identity) };
      },
      async cancel(reference, principal) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { handle, description } = execution;
        if (description.status.name === 'CANCELLED') return cancelSettled;
        if (description.status.name !== 'RUNNING') return cancelClosed;
        try {
          await handle.cancel();
          return { status: 'recorded', receipt: { receipt: 'cancel-requested' } };
        } catch (cause) {
          const current = await describe(handle);
          if (current === undefined) return missing;
          if (current.status.name === 'CANCELLED') return cancelSettled;
          if (current.status.name !== 'RUNNING') return cancelClosed;
          return { status: 'unknown', cause };
        }
      },
      async result(reference, principal) {
        const execution = await owned(reference, principal);
        if (execution === undefined) return missing;
        const { description, handle } = execution;
        const status = description.status.name;
        if (status === 'RUNNING') return { status: 'not-terminal' };
        try {
          if (status === 'COMPLETED') {
            const stored: StoredRunResult | undefined = await handle.result();
            return { status: 'completed', result: runResult(stored, 'elicitation-denied') };
          }
          const { result } = await handle.query<SessionState>(sessionStateQuery);
          const workflowStatus: Extract<DurableRunReading, { status: 'ended' }>['workflowStatus'] =
            status === 'CANCELLED' ? 'cancelled' : status === 'TIMED_OUT' ? 'timed-out' : 'failed';
          const finishReason = status === 'CANCELLED' ? 'aborted' : 'error';
          return {
            status: 'ended',
            workflowStatus,
            finishReason,
            detail: undefined,
            result: { ...runResult(result, finishReason), finishReason },
          };
        } catch (cause) {
          return { status: 'unknown', cause };
        }
      },
    };
    scheduledStarts.set(driver, startOccurrence);
    return driver;
  };
  scheduleRecorders.set(createExecution, recorders);
  return createExecution;
}

/** The recorders of occurrences of each execution {@link createTemporalBureauExecution} built. */
const scheduleRecorders = new WeakMap<
  (scope: string) => AgentExecutionDriver,
  ReadonlyMap<string, (occurrence: ScheduleOccurrenceRecord) => Promise<void>>
>();

/**
 * The recorder a Worker in the same process as its Bureau gives `createTemporalSessionActivities`
 * as `schedules.record` (COR-3185): it hands each occurrence notice to the Bureau built with
 * `execution` for the notice's scope. A notice for a Bureau not built, or disposed, fails, so its
 * Activity is tried again.
 */
export function temporalScheduleRecorder(
  execution: (scope: string) => AgentExecutionDriver,
): (occurrence: ScheduleOccurrenceRecord) => Promise<void> {
  return async (occurrence) => {
    const record = scheduleRecorders.get(execution)?.get(occurrence.scope);
    if (record === undefined) {
      throw new Error(
        `No Bureau of scope "${occurrence.scope}" records this schedule's occurrences.`,
      );
    }
    await record(occurrence);
  };
}
