import {
  type AgentSession,
  type DurableRunReading,
  type RunResult,
  type SessionListOptions,
  type SessionSummary,
  type SessionInputAdmissionOutcome,
  type SessionInputAdmissionRequest,
  type SessionInputReceipt,
  parseSessionInputPayload,
  snapshotPayload,
} from '@lostgradient/operative';

import type {
  ScheduleFilter,
  ScheduleMissedFire,
  ScheduleSummary,
  ScheduleTriggerResult,
} from '@lostgradient/weft';

import { BureauError, toBadRequest } from './bureau-errors';
import type { BureauContexts, ContextDeletionReport } from './bureau-types/contexts';
import type {
  CreateScheduleOptions,
  DurableScheduleDefinition,
  DurableScheduleUpdate,
  ScheduleRevisionGuard,
} from './bureau-types/schedules';
import type { BureauReviews, PendingReview } from './bureau-types/reviews';
import type { GoalState } from './goal-state';
import type { BureauGoalCreateOutcome, BureauGoalRequest, BureauGoals } from './goal-types';
import type { BureauTasks, StartTaskOptions, TaskInput } from './bureau-types/tasks';
import { RunCreationReceiptUnrecordedError, type RunCreationReceipt } from './command-ledger';
import type {
  TaskCancelOutcome,
  TaskExecutionRunFilter,
  TaskOpenWait,
  TaskView,
} from './task-registry';
import type {
  GoalAttemptVerdict,
  ReviewCommand,
  ReviewOutcome,
  ReviewWait,
} from './temporal/contract';
import type { ScheduleOccurrenceRecord } from './temporal/schedule-contract';

type Reference<Kind> = Readonly<{ kind: Kind; scope: string; id: string }>;

/** The product and session identities acknowledged by a durable start. */
export interface AgentExecutionReference {
  /** Version of the persisted execution reference. */
  readonly version: 1;
  /** The original run ID in its Bureau scope. */
  readonly run: Reference<'agent-run'>;
  /** The original session ID in the same Bureau scope. */
  readonly session: Reference<'session'>;
}

type AgentExecutionCapability = 'supported' | 'unsupported' | 'unverified';
type Unavailable =
  | { readonly status: 'unsupported' | 'unverified' | 'not-found' }
  | {
      readonly status: 'unknown';
      readonly run?: AgentExecutionReference['run'];
      readonly cause?: unknown;
    };

export interface AgentExecutionStart {
  readonly agentName: string;
  readonly input: TaskInput;
  readonly principal: string;
  readonly commandId: string;
  readonly contextId?: string | undefined;
  readonly requestContext?: StartTaskOptions['requestContext'];
  readonly signal?: AbortSignal | undefined;
}

/** One attempt admitted by a supervisor under an owned goal. */
export interface AgentExecutionGoalAttempt extends Pick<
  AgentExecutionStart,
  'agentName' | 'input' | 'principal' | 'signal'
> {
  readonly goalId: string;
  readonly attemptIndex: number;
}

/** A one-time, owner-scoped native invocation. */
interface AgentExecutionSchedule extends Pick<
  AgentExecutionStart,
  'agentName' | 'input' | 'principal' | 'commandId'
> {
  /** UTC instant as an ISO string with whole-second precision. */
  readonly at: string;
}

/**
 * The contexts an execution engine other than Weft holds (COR-3189), which `bureau.contexts` serves
 * for each id that {@link AgentExecutionContexts.owns} claims, never acting on Weft for one. Each
 * member answers as the same `bureau.contexts` member does on a Weft-backed Bureau, and authorizes
 * no caller: that is the caller's to do, through `bureau.ownerOf`.
 */
export interface AgentExecutionContexts {
  /** Whether `contextId` has the shape of a context this engine holds. */
  owns(contextId: string): boolean;
  /** The context's owner of record, or `undefined` when the engine holds no such context. */
  owner(contextId: string): Promise<string | undefined>;
  list(options?: SessionListOptions): Promise<SessionSummary[]>;
  get(contextId: string): Promise<AgentSession | undefined>;
  rename: BureauContexts['rename'];
  archive: BureauContexts['archive'];
  unarchive: BureauContexts['unarchive'];
  fork: BureauContexts['fork'];
  delete(
    contextId: string,
    options?: { readonly incarnation?: string | undefined },
  ): Promise<ContextDeletionReport>;
  input: BureauContexts['input'];
}

/** What `bureau.goals` settled about a goal before an execution engine creates it (COR-3186). */
export interface AgentExecutionGoalCreateOptions {
  /** The plugin the goal is created for, which its record stores, as on Weft. */
  readonly source?: string | undefined;
  /** The validator's configuration as the catalog's schema for it parsed it. */
  readonly validatorConfiguration?: GoalState['validatorConfiguration'];
  /** The pinned validator's determinism, by the catalog, which `requireDeterministicValidation` checks. */
  readonly validatorDeterminism?: 'deterministic' | 'stochastic' | undefined;
}

/**
 * The goals an execution engine runs itself (COR-3186), which `bureau.goals` serves on a Bureau built
 * with that engine. Each member answers as the same `bureau.goals` member does on a Weft-backed
 * Bureau, and a principal that does not own a goal reads it as one that does not exist.
 */
export interface AgentExecutionGoals {
  /** Whether the engine holds the goal, for an owner `principal` may read; omitted is trusted. */
  holds(goalRunId: string, principal: string | undefined): Promise<boolean>;
  /**
   * Creates a goal as `bureau.goals.create` does on Weft, with what the Bureau settled about it
   * first: the plugin it is for and its validator as the Bureau's catalog reads it.
   */
  create(
    request: BureauGoalRequest,
    options?: AgentExecutionGoalCreateOptions,
  ): Promise<BureauGoalCreateOutcome>;
  get: BureauGoals['get'];
  list: BureauGoals['list'];
  active: BureauGoals['active'];
  cancel: BureauGoals['cancel'];
}

/**
 * The reviews of the runs an execution engine holds itself (COR-3184), which `bureau.reviews`
 * serves on a Bureau built with that engine. Each member answers as the same `bureau.reviews`
 * member does on a Weft-backed Bureau and, like it, authorizes no one: the management operations
 * check each review's owner, which {@link AgentExecutionReviews.owner} answers from the engine.
 */
export interface AgentExecutionReviews {
  /** Whether `id` has the shape of a run or a review of a run this engine holds. */
  owns(id: string): boolean;
  /** The owner of record of the run, or of the review's run, or `undefined` when there is none. */
  owner(id: string): Promise<string | undefined>;
  /** Every pending review of the engine's runs in this Bureau, as `bureau.reviews.list` lists. */
  list(): Promise<PendingReview[]>;
  get: BureauReviews['get'];
  resolve: BureauReviews['resolve'];
}

/**
 * The runs an execution engine holds itself (COR-3188), which `bureau.tasks` serves on a Bureau
 * built with that engine, beside Weft's own tasks. Each member answers as the same `bureau.tasks`
 * member does for a Weft task and, like it, authorizes no one: the management operations check each
 * task's owner, which {@link AgentExecutionTasks.owner} answers from the engine.
 */
export interface AgentExecutionTasks {
  /** Whether `id` has the shape of a run this engine holds. */
  owns(id: string): boolean;
  /** The owner of record of the run, or `undefined` when there is none. */
  owner(id: string): Promise<string | undefined>;
  /**
   * Whether this Bureau's engine still holds the run: `false` only once the engine says it is
   * gone, so a run that cannot be read in time is still held.
   */
  holds(id: string): Promise<boolean>;
  /** The run as a task view, or `undefined` when this Bureau's engine holds no such run. */
  get(id: string): Promise<TaskView | undefined>;
  /**
   * Every run of this Bureau that may match `filter`, as task views. A run whose status needs a
   * read that does not answer in time is left out, so no listing holds a status it may not have.
   */
  list(filter: TaskExecutionRunFilter): Promise<readonly TaskView[]>;
  /**
   * Cancels the run as its owner, as `bureau.tasks.cancel` does, waiting up to `waitMilliseconds`
   * for it to report itself canceled; `undefined` for no such run.
   */
  cancel(id: string, waitMilliseconds?: number): Promise<TaskCancelOutcome | undefined>;
  /** Settles with the run's result once it completed, as a Weft task's handle does. */
  result(id: string): Promise<RunResult>;
}

/**
 * The repeating schedules an execution engine runs itself (COR-3185), which `bureau.schedules`
 * serves on a Bureau built with that engine: every agent schedule it creates, and each schedule
 * {@link AgentExecutionSchedules.owns} claims, never acting on Weft for one. Each member answers as
 * the same `bureau.schedules` member does on a Weft-backed Bureau, with Weft's errors, and, like
 * it, authorizes no caller: that is the caller's to do, through `bureau.ownerOf`.
 */
export interface AgentExecutionSchedules {
  /** Whether `scheduleId` has the shape of a schedule this engine holds. */
  owns(scheduleId: string): boolean;
  /** The schedule's owner of record, or `undefined` when the engine holds no such schedule. */
  owner(scheduleId: string): Promise<string | undefined>;
  /**
   * Creates an agent schedule on the engine, as `bureau.schedules.create` does on Weft, and
   * answers the chat's session ID when the schedule continues a chat it makes, as Weft names it.
   */
  create(
    definition: DurableScheduleDefinition,
    options?: CreateScheduleOptions,
    beforeStart?: (scheduleId: string) => Promise<void>,
  ): Promise<{ readonly summary: ScheduleSummary; readonly sessionId?: string | undefined }>;
  /** The schedule's summary, or `null` when the engine holds no such schedule. */
  get(scheduleId: string): Promise<ScheduleSummary | null>;
  /** Fence an abandoned start or identify its existing controller during a saved-agent cutover. */
  sealMissingForRename(
    scheduleId: string,
    admission: { readonly renameFrom: string },
  ): Promise<'sealed' | 'controller'>;
  /**
   * Every schedule of this Bureau the engine holds that `filter` matches, unpaged. A read that
   * cannot finish in time fails `STORAGE_UNAVAILABLE`, never answering part of the listing.
   */
  list(filter?: ScheduleFilter): Promise<ScheduleSummary[]>;
  /**
   * Pauses the schedule. Resolves whether it changed, as Weft writes, and the Bureau records, a
   * pause only of an active schedule; `resume` and `cancel` resolve the same, and a dry run of a
   * cancel never changes it. `transitionKey` names the record the Bureau wrote for the transition
   * before it asked, which the engine keeps when the transition changes the schedule.
   */
  pause(
    scheduleId: string,
    guard?: ScheduleRevisionGuard,
    transitionKey?: string,
    targetRunId?: string,
  ): Promise<boolean>;
  resume(
    scheduleId: string,
    guard?: ScheduleRevisionGuard,
    transitionKey?: string,
    targetRunId?: string,
  ): Promise<boolean>;
  cancel(
    scheduleId: string,
    guard?: ScheduleRevisionGuard & { readonly dryRun?: boolean | undefined },
    transitionKey?: string,
    targetRunId?: string,
  ): Promise<boolean>;
  /**
   * Whether the transition `transitionKey` changed the schedule: `true` once the engine applied
   * it, `false` when it never will, and `undefined` when the engine cannot say in time.
   */
  transitionTarget(scheduleId: string): Promise<string>;
  transitionApplied(
    scheduleId: string,
    transitionKey: string,
    targetRunId: string,
  ): Promise<boolean | undefined>;
  /**
   * Gives the engine the Bureau's recorder of what happens to an occurrence, which the engine's
   * Workers reach through it: attempts, skips, misses, fires and how each Run ended.
   */
  attach(record: (occurrence: ScheduleOccurrenceRecord) => Promise<void>): void;
  update(
    scheduleId: string,
    update: DurableScheduleUpdate,
    guard?: ScheduleRevisionGuard,
    internal?: {
      readonly renameFrom?: string;
      readonly beforeApply?: () => Promise<void>;
      readonly onRejected?: () => Promise<void>;
    },
  ): Promise<true>;
  skipNext(scheduleId: string, guard?: ScheduleRevisionGuard, occurrence?: number): Promise<true>;
  unskip(
    scheduleId: string,
    occurrence: number,
    guard?: ScheduleRevisionGuard & { readonly skipIdentity?: string | undefined },
  ): Promise<true>;
  runNow(scheduleId: string): Promise<ScheduleTriggerResult>;
  missed(
    scheduleId: string,
    options?: { readonly limit?: number | undefined },
  ): Promise<ScheduleMissedFire[] | null>;
  agentName(scheduleId: string): Promise<string | undefined>;
  inputPreview(scheduleId: string): Promise<string | undefined>;
  continuesChat(scheduleId: string): Promise<boolean | undefined>;
}

/** The fixed interactions supported by a durable agent execution driver. */
export interface AgentExecutionDriver {
  /** The repeating schedules this engine runs, when it runs its own rather than Weft's (COR-3185). */
  readonly schedules?: AgentExecutionSchedules;
  /** The contexts this engine holds, when it holds its own rather than Weft's (COR-3189). */
  readonly contexts?: AgentExecutionContexts;
  /** The goals this engine runs, when it runs its own rather than Weft's (COR-3186). */
  readonly goals?: AgentExecutionGoals;
  /** The reviews of the runs this engine holds, when it holds its own rather than Weft's (COR-3184). */
  readonly reviews?: AgentExecutionReviews;
  /** The runs this engine holds, as tasks, when it holds its own rather than Weft's (COR-3188). */
  readonly tasks?: AgentExecutionTasks;
  /**
   * Whether this Bureau can serve each durable interaction and which Bureau features a session
   * on this engine can use. An operation key (`start` through `schedule`) describes a driver call.
   * A feature key (`memory` through `existingContext`) says whether the engine can provide that
   * feature, not whether this Bureau configured it.
   */
  readonly capabilities: Readonly<
    Record<
      | 'start'
      | 'input'
      | 'wait'
      | 'cancel'
      | 'result'
      | 'review'
      | 'goal'
      | 'goalAttempt'
      | 'schedule'
      | 'memory'
      | 'guardrails'
      | 'toolApproval'
      | 'expiringWait'
      | 'recurringSchedule'
      | 'childAgents'
      | 'tasks'
      | 'existingContext',
      AgentExecutionCapability
    >
  >;
  /** Admit one run. Retry the same command ID and arguments to recover its receipt. */
  start(request: AgentExecutionStart): Promise<
    | {
        readonly status: 'admitted';
        readonly reference: AgentExecutionReference;
        readonly receipt: RunCreationReceipt | undefined;
      }
    | Unavailable
  >;
  /** Read the durable receipt for a command belonging to this run and session. */
  inputReceipt(
    reference: AgentExecutionReference,
    principal: string,
    commandId: string,
  ): Promise<{ readonly status: 'recorded'; readonly receipt: SessionInputReceipt } | Unavailable>;
  /** Admit input to the existing session mailbox for the specified run. */
  input(
    reference: AgentExecutionReference,
    request: SessionInputAdmissionRequest,
  ): Promise<
    { readonly status: 'recorded'; readonly admission: SessionInputAdmissionOutcome } | Unavailable
  >;
  /** Read the current human waits and scheduled wake-up for this run. */
  wait(
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<
    | {
        readonly status: 'waiting';
        readonly waits: readonly TaskOpenWait[];
        readonly wakeAt: string | null;
        readonly review?: ReviewWait;
      }
    | { readonly status: 'not-waiting' }
    | Unavailable
  >;
  /** Decide the current owned execution review, when the driver supports that operation. */
  review?(
    this: void,
    reference: AgentExecutionReference,
    principal: string,
    command: ReviewCommand,
  ): Promise<ReviewOutcome | Unavailable>;
  /** Start an authorized goal attempt with the pinned validator selected by the host. */
  startGoalAttempt?(
    this: void,
    request: AgentExecutionGoalAttempt,
  ): ReturnType<AgentExecutionDriver['start']>;
  /** Read the verdict committed with this owned attempt. */
  goalAttemptVerdict?(
    this: void,
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<
    | { readonly status: 'not-terminal' | 'no-verdict' }
    | { readonly status: 'recorded'; readonly verdict: GoalAttemptVerdict }
    | Unavailable
  >;
  /** Register a single native occurrence under the same execution authority. */
  schedule?(
    this: void,
    request: AgentExecutionSchedule,
  ): Promise<{ readonly status: 'scheduled'; readonly scheduleId: string } | Unavailable>;
  /** Read the exact run that a native one-time occurrence started. */
  scheduleOccurrence?(
    this: void,
    scheduleId: string,
    principal: string,
  ): Promise<
    | { readonly status: 'pending' }
    | { readonly status: 'started'; readonly reference: AgentExecutionReference }
    | Unavailable
  >;
  /** Request cancellation and read the native outcome when it is known. */
  cancel(
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<{ readonly status: 'recorded'; readonly receipt: TaskCancelOutcome } | Unavailable>;
  /** Read the current durable run state and reconstruct its result after settlement. */
  result(
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<DurableRunReading | Unavailable>;
}

interface WeftExecutionDriverOptions {
  readonly scope: string;
  readonly tasks: Pick<BureauTasks, 'start' | 'get' | 'cancel'>;
  readonly submitInput: (
    sessionId: string,
    request: SessionInputAdmissionRequest,
    runId: string,
  ) => Promise<SessionInputAdmissionOutcome>;
  readonly inputSupported: boolean;
  readonly readInputReceipt: (
    sessionId: string,
    runId: string,
    principal: string,
    id: string,
  ) => Promise<SessionInputReceipt | undefined>;
  readonly readResult: ((runId: string) => Promise<DurableRunReading>) | undefined;
}

export function createWeftExecutionDriver({
  scope,
  tasks,
  submitInput,
  inputSupported,
  readInputReceipt,
  readResult,
}: WeftExecutionDriverOptions): AgentExecutionDriver {
  const durable = readResult === undefined ? 'unsupported' : 'supported';
  const unavailable = { status: 'unsupported' } as const;
  const missing = { status: 'not-found' } as const;
  const unknown = { status: 'unknown' } as const;
  const capabilities = Object.freeze({
    start: durable,
    input: inputSupported ? 'supported' : 'unsupported',
    wait: durable,
    cancel: durable,
    result: durable,
    review: 'unsupported',
    goal: 'unsupported',
    goalAttempt: 'unsupported',
    schedule: 'unsupported',
    memory: durable,
    guardrails: durable,
    toolApproval: durable,
    expiringWait: durable,
    recurringSchedule: durable,
    childAgents: durable,
    tasks: durable,
    existingContext: durable,
  } as const);
  const runRef = (id: string): AgentExecutionReference['run'] => ({ kind: 'agent-run', scope, id });

  function ownedTask(reference: AgentExecutionReference, principal: string) {
    const version = reference?.version;
    const run = reference?.run;
    const session = reference?.session;
    const runId = run?.id;
    const sessionId = session?.id;
    if (
      version !== 1 ||
      run?.kind !== 'agent-run' ||
      session?.kind !== 'session' ||
      run.scope !== scope ||
      session.scope !== scope ||
      typeof runId !== 'string' ||
      runId.length === 0 ||
      typeof sessionId !== 'string' ||
      sessionId.length === 0 ||
      typeof principal !== 'string' ||
      principal.length === 0
    ) {
      return undefined;
    }
    return tasks
      .get(runId)
      .then((task) =>
        task?.owner === principal && task.contextId === sessionId ? task : undefined,
      );
  }

  return {
    capabilities,
    async start({ agentName, input, principal, commandId, contextId, requestContext, signal }) {
      if (capabilities.start === 'unsupported') return unavailable;
      if (typeof principal !== 'string' || principal.trim().length === 0) {
        toBadRequest('"principal" must identify the caller');
      }
      if (typeof commandId !== 'string' || commandId.trim().length === 0) {
        toBadRequest('"commandId" must be a non-empty string');
      }
      try {
        const task = await tasks.start(agentName, input, {
          principal,
          commandId,
          ...(contextId === undefined ? {} : { contextId }),
          ...(requestContext === undefined ? {} : { requestContext }),
          ...(signal === undefined ? {} : { signal }),
        });
        return {
          status: 'admitted',
          reference: {
            version: 1,
            run: runRef(task.id),
            session: { kind: 'session', scope, id: task.contextId },
          },
          receipt: task.receipt,
        };
      } catch (error) {
        if (error instanceof RunCreationReceiptUnrecordedError) {
          return { status: 'unknown', run: runRef(error.runId) };
        }
        if (error instanceof BureauError && error.code === 'NOT_FOUND') return missing;
        throw error;
      }
    },
    async input(reference, request) {
      if (capabilities.input === 'unsupported') return unavailable;
      const snapshot = {
        ...request,
        payload: snapshotPayload(parseSessionInputPayload(request.payload)),
      };
      const task = await ownedTask(reference, snapshot.principal);
      if (task === undefined) return missing;
      const admission = await submitInput(task.contextId, snapshot, task.id);
      if (admission.outcome === 'not-found') return missing;
      if (admission.outcome === 'unsupported-capability') return unavailable;
      return { status: 'recorded', admission };
    },
    async inputReceipt(reference, principal, commandId) {
      if (capabilities.input === 'unsupported') return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      const receipt = await readInputReceipt(task.contextId, task.id, principal, commandId);
      return receipt === undefined ? missing : { status: 'recorded', receipt };
    },
    async wait(reference, principal) {
      if (capabilities.wait === 'unsupported') return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      if (task.openWaits.length === 0 && task.wakeAt === null) return { status: 'not-waiting' };
      return { status: 'waiting', waits: task.openWaits, wakeAt: task.wakeAt };
    },
    async cancel(reference, principal) {
      if (capabilities.cancel === 'unsupported') return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      try {
        const receipt = await tasks.cancel(task.id);
        return receipt.receipt === 'unknown-outcome' ? unknown : { status: 'recorded', receipt };
      } catch (error) {
        if (error instanceof BureauError && error.code === 'NOT_FOUND') return missing;
        throw error;
      }
    },
    async result(reference, principal) {
      if (readResult === undefined) return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      try {
        const reading = await readResult(task.id);
        return reading.status === 'missing' ? missing : reading;
      } catch (cause) {
        return { status: 'unknown', cause };
      }
    },
  };
}
