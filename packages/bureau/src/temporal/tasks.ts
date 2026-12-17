/**
 * `bureau.tasks` for the Runs of a Temporal-backed Bureau (COR-3188): every session Run of the
 * Bureau as a task view, read from visibility and from each Run; one Run read by its ID; a cancel
 * routed to the driver's own; and a Run's result once it ends. Temporal is the source of truth and
 * nothing here keeps an index: a listing reads visibility each time. Nothing here authorizes a
 * caller: as on Weft, the management operations check each task's owner, which `owner` reads from
 * the Run's memo.
 */
import { RUN_ENGINE_WORKFLOW_TYPE, type RunResult } from '@lostgradient/operative';
import {
  ApplicationFailure,
  type Client,
  isGrpcDeadlineError,
  WorkflowFailedError,
  type WorkflowExecutionInfo,
} from '@temporalio/client';

import { BureauError } from '../bureau-errors';
import { goalAttemptId } from '../goal-state';
import { serializeUnknownError } from '../serialization';
import { failureViewOf, type TaskFailure } from '../task-failure';
import type { TaskOrigin } from '../task-origin';
import {
  settledTaskState,
  type TaskCancelOutcome,
  type TaskOpenWait,
  type TaskState,
  type TaskExecutionRunFilter,
  type TaskView,
} from '../task-registry';
import type {
  AgentExecutionDriver,
  AgentExecutionReference,
  AgentExecutionTasks,
} from '../weft-execution-driver';
import { sessionIdentityOf } from './contexts';
import {
  contextSessionWorkflowName,
  goalAttemptWorkflowName,
  type SessionIdentity,
  type SessionState,
  type StoredRunResult,
  sessionIdOf,
  sessionReviewUpdate,
  sessionStateQuery,
  sessionWorkflowName,
} from './contract';
import type { TemporalReviewRun } from './reviews';

export interface TemporalTasksDependencies {
  readonly scope: string;
  readonly client: Pick<Client, 'workflow'>;
  /** Whether `runId` has the shape of a Run ID the driver issues. */
  readonly ownsRun: (runId: string) => boolean;
  /** The Run of a run ID the driver issued, in this Bureau, or `undefined`. */
  readonly run: (runId: string) => Promise<TemporalReviewRun | undefined>;
  /** The driver's own `cancel`, which checks the owner and answers as Weft's receipts do. */
  readonly cancel: AgentExecutionDriver['cancel'];
  /** The driver's own `result`, which reads a Run's result as its owner. */
  readonly result: AgentExecutionDriver['result'];
  /**
   * How long a listing waits for visibility, and a read for each Run to answer the Query or result
   * that completes its view, in milliseconds; 5 seconds when left out.
   */
  readonly readTimeoutMilliseconds?: number;
}

/** How long a read waits for each Run by default. */
const READ_TIMEOUT_MILLISECONDS = 5_000;

/** How many Runs a listing reads at once, so a long listing does not open a call per Run. */
const TASK_READ_CONCURRENCY = 8;

/** The longest status message a failed Run's view keeps, as Weft cuts a settlement's message. */
const STATUS_MESSAGE_LIMIT = 1000;

/**
 * The status message of a Run whose own read did not answer in time: its status is the one
 * visibility reports, which a running Run holding a review, or a completed Run whose result names
 * a failure, does not have.
 */
const UNREAD_RUN_STATUS_MESSAGE =
  'The Run did not answer in time, so its status is the one Temporal visibility reports.';

/** The session Workflow types, whose Runs are tasks. */
const SESSION_TYPES = [sessionWorkflowName, contextSessionWorkflowName, goalAttemptWorkflowName]
  .map((name) => `'${name}'`)
  .join(', ');

/** The visibility query that lists every session Run of the namespace, running or closed. */
const sessionRunsQuery = `WorkflowType IN (${SESSION_TYPES})`;

/** What a Run's own reads add to what visibility says of it. */
interface RunReading {
  /** Whether the Run answered: without it, a running or completed Run's status is a guess. */
  readonly answered: boolean;
  /** The reviews a running Run holds, as `wait` names them. */
  readonly openWaits: readonly TaskOpenWait[];
  /** The finish reason a completed Run's result records, or `undefined` when it was not read. */
  readonly finishReason?: string | null | undefined;
  /** Why a failed Run failed, as far as its failure says, or `undefined` when nothing does. */
  readonly failure?: TaskFailure | undefined;
  /** The error text of a Run that failed, as Weft's settlement keeps it. */
  readonly message?: string | undefined;
}

/** A reading of a Run that did not answer in time. */
const UNANSWERED: RunReading = { answered: false, openWaits: [] };

/** The waits a Run's state holds: the review before its first step, or each held call. */
function openWaitsOf(state: SessionState, now: number): TaskOpenWait[] {
  if (state.review !== undefined) {
    return [
      { kind: 'human-wait', reviewId: state.review.reviewId, signalName: sessionReviewUpdate },
    ];
  }
  // A held call whose approval lapsed is left out as soon as it lapses, as `wait` leaves it out.
  return (state.approvals ?? [])
    .filter((wait) => wait.expiresAt === undefined || wait.expiresAt > now)
    .map((wait) => ({ kind: 'tool-approval', reviewId: wait.reviewId, callId: wait.callId ?? '' }));
}

/**
 * Why a closed Run failed, from the error its `result` threw (COR-3188): the code is the type of
 * the `ApplicationFailure` that ended it, and the message is that failure's, or the Workflow's own
 * when none did, such as a timeout or a termination. A failure names no step, kind or tool call:
 * Temporal reports none of them, and Weft leaves out what a failure does not name. Anything but a
 * Workflow failure is the read's own error, thrown again.
 */
function failureReadingOf(error: unknown): RunReading {
  if (!(error instanceof WorkflowFailedError)) throw error;
  let cause: unknown = error.cause;
  let application: ApplicationFailure | undefined;
  // Bounded, as Weft's cause chain is: the Activity's failure wraps the one its step threw.
  for (let depth = 0; depth < 8 && cause instanceof Error; depth += 1) {
    if (cause instanceof ApplicationFailure) {
      application = cause;
      break;
    }
    cause = cause.cause;
  }
  const described = application ?? error.cause ?? error;
  return {
    answered: true,
    openWaits: [],
    ...(application === undefined
      ? {}
      : { failure: application.type == null ? {} : { errorCode: application.type } }),
    message: serializeUnknownError(described).slice(0, STATUS_MESSAGE_LIMIT),
  };
}

/**
 * The status and finish reason of a Run, as Weft settles a task for the same outcome: a completed
 * Run by its result's finish reason, a canceled one `aborted`, and a failed, timed-out or terminated
 * one `error`, as the driver's `result` reads them.
 */
function outcomeOf(
  workflowStatus: string,
  reading: RunReading,
): { readonly status: TaskState; readonly finishReason: string | null } {
  switch (workflowStatus) {
    case 'RUNNING':
      return {
        status: reading.openWaits.length > 0 ? 'input-required' : 'working',
        finishReason: null,
      };
    case 'COMPLETED': {
      const finishReason = reading.finishReason ?? null;
      return { status: settledTaskState('completed', finishReason ?? undefined), finishReason };
    }
    case 'CANCELLED':
      return { status: 'canceled', finishReason: 'aborted' };
    default:
      return { status: 'failed', finishReason: 'error' };
  }
}

/**
 * Whether a Run's status is certain: a running or completed Run's status needs its own read, and a
 * Run that closed any other way has the status its Workflow status names.
 */
function statusIsCertain(workflowStatus: string, reading: RunReading): boolean {
  return reading.answered || (workflowStatus !== 'RUNNING' && workflowStatus !== 'COMPLETED');
}

/**
 * The origin of a goal's attempt, as Weft records one: the goal and the attempt, which the
 * attempt's command names (`goal/<goal>/<index>`). Any other Run records none.
 */
function originOf(identity: SessionIdentity): TaskOrigin | null {
  const { goalId, commandId } = identity;
  if (goalId === undefined) return null;
  const prefix = `goal/${goalId}/`;
  const index = commandId.startsWith(prefix) ? commandId.slice(prefix.length) : '';
  if (!/^\d+$/.test(index)) return null;
  return { kind: 'goal', goalRunId: goalId, attemptId: goalAttemptId(goalId, Number(index)) };
}

/** A task view, and whether its status is certain. */
interface ReadView {
  readonly view: TaskView;
  readonly certain: boolean;
}

/**
 * A Run as a task view. Temporal reports no usage, stall, loop or retry, and a Run records no actor,
 * so those read as on a Weft task that has none. A failed Run carries its failure and its message,
 * as Weft's settlement does; a Run whose status is uncertain says so in its status message.
 */
function viewOf(
  info: Pick<WorkflowExecutionInfo, 'workflowId' | 'runId' | 'status' | 'startTime' | 'closeTime'>,
  identity: SessionIdentity,
  reading: RunReading,
): ReadView {
  const { status, finishReason } = outcomeOf(info.status.name, reading);
  const certain = statusIsCertain(info.status.name, reading);
  const statusMessage = !certain
    ? UNREAD_RUN_STATUS_MESSAGE
    : status === 'failed'
      ? (reading.message ?? null)
      : null;
  const view: TaskView = {
    id: `${info.workflowId}@${info.runId}`,
    contextId: sessionIdOf(identity, info.workflowId),
    agentName: identity.agentName ?? null,
    owner: identity.principal,
    actor: null,
    kind: identity.scheduleId === undefined ? 'chat' : 'schedule-fire',
    origin: originOf(identity),
    status,
    finishReason,
    statusMessage,
    createdAt: info.startTime.toISOString(),
    updatedAt: (info.closeTime ?? info.startTime).toISOString(),
    cleanup: status === 'canceled' ? 'canceled' : null,
    openWaits: status === 'input-required' ? reading.openWaits : [],
    wakeAt: null,
    workflow: {
      type: RUN_ENGINE_WORKFLOW_TYPE.agentRun,
      scheduleId: identity.scheduleId ?? null,
      scheduleName: null,
      tick: null,
      steps: null,
      awaitingSignal: null,
    },
    usage: null,
    attention: [],
    stalledSince: null,
    // Weft keeps a failure only on a failed task, and drops it when the task is canceled.
    failure: status === 'failed' ? failureViewOf(reading.failure) : null,
    retrying: null,
  };
  return { view, certain };
}

/** Whether a Run of `identity` may match `filter` by what its memo says. */
function mayMatch(
  identity: SessionIdentity,
  workflowId: string,
  filter: TaskExecutionRunFilter,
): boolean {
  return (
    (filter.owner === undefined || identity.principal === filter.owner) &&
    (filter.contextId === undefined || sessionIdOf(identity, workflowId) === filter.contextId) &&
    (filter.agentName === undefined || identity.agentName === filter.agentName)
  );
}

/** `map` over `items`, at most `limit` at once, in order. */
async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const work = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await map(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  return results;
}

export function createTemporalTasks(dependencies: TemporalTasksDependencies): AgentExecutionTasks {
  const {
    scope,
    client,
    ownsRun,
    run,
    cancel,
    result,
    readTimeoutMilliseconds = READ_TIMEOUT_MILLISECONDS,
  } = dependencies;
  const workflows = client.workflow;

  /** `call` under a client deadline of `readTimeoutMilliseconds` from now. */
  const withinDeadline = <R>(call: () => Promise<R>): Promise<R> =>
    workflows.withDeadline(Date.now() + readTimeoutMilliseconds, call);

  /**
   * What the Run itself adds to its view, read under a client deadline of its own: a running Run's
   * waits from its state Query, a completed Run's finish reason from its result, and a failed,
   * timed-out or terminated Run's failure from the error its result throws. A Run that does not
   * answer in time, such as one no Worker serves, or whose read fails, reads as not answered.
   */
  async function readingOf(
    info: Pick<WorkflowExecutionInfo, 'workflowId' | 'runId' | 'status'>,
  ): Promise<RunReading> {
    const name = info.status.name;
    if (name === 'CANCELLED') return { answered: true, openWaits: [] };
    const handle = workflows.getHandle(info.workflowId, info.runId, { followRuns: false });
    try {
      return await withinDeadline(async (): Promise<RunReading> => {
        if (name === 'RUNNING') {
          const state = await handle.query<SessionState>(sessionStateQuery);
          return { answered: true, openWaits: openWaitsOf(state, Date.now()) };
        }
        if (name === 'COMPLETED') {
          const stored: StoredRunResult | undefined = await handle.result();
          return {
            answered: true,
            openWaits: [],
            finishReason: stored?.finishReason ?? null,
            ...(stored?.error === undefined
              ? {}
              : { message: stored.error.slice(0, STATUS_MESSAGE_LIMIT) }),
          };
        }
        try {
          await handle.result();
        } catch (error) {
          return failureReadingOf(error);
        }
        return { answered: true, openWaits: [] };
      });
    } catch {
      return UNANSWERED;
    }
  }

  /** The reference and owner of a Run this Bureau holds, read from the Run. */
  async function owned(
    id: string,
  ): Promise<{ reference: AgentExecutionReference; owner: string } | undefined> {
    if (typeof id !== 'string' || !ownsRun(id)) return undefined;
    const found = await run(id);
    return found === undefined
      ? undefined
      : { reference: found.reference, owner: found.identity.principal };
  }

  /**
   * Whether the Run reports itself canceled within `waitMilliseconds`: its result is awaited under
   * that deadline, which a canceled Run answers as soon as it closes, then its status read again.
   */
  async function canceledWithin(
    found: TemporalReviewRun,
    waitMilliseconds: number,
  ): Promise<boolean> {
    try {
      await workflows.withDeadline(Date.now() + waitMilliseconds, () => found.handle.result());
    } catch {
      // A canceled Run's result throws; any other end, or none in time, is read below.
    }
    try {
      const now = await found.handle.describe();
      return now.status.name === 'CANCELLED';
    } catch {
      return false;
    }
  }

  return {
    owns: (id) => typeof id === 'string' && ownsRun(id),

    async owner(id) {
      const found = await owned(id);
      return found?.owner;
    },

    /**
     * Whether this Bureau still holds the Run, read under the deadline: only a Run the server says
     * is gone is not held, and one that does not answer is.
     */
    async holds(id) {
      if (typeof id !== 'string' || !ownsRun(id)) return false;
      try {
        return (await withinDeadline(() => run(id))) !== undefined;
      } catch {
        return true;
      }
    },

    async get(id) {
      if (typeof id !== 'string' || !ownsRun(id)) return undefined;
      const found = await run(id);
      if (found === undefined) return undefined;
      return viewOf(found.description, found.identity, await readingOf(found.description)).view;
    },

    /**
     * Every session Run of this Bureau whose memo may match `filter`. Visibility lists them under
     * the deadline, and a listing that has not finished by then answers the Runs it reached. Each
     * Run is read under a deadline of its own, a few at a time. A running or completed Run that does
     * not answer is left out, as the review list leaves it out: visibility's status is not the
     * task's, and a listing's pages are stored, so it would keep a status the Run may not have.
     */
    async list(filter) {
      const listed: { readonly info: WorkflowExecutionInfo; readonly identity: SessionIdentity }[] =
        [];
      try {
        await withinDeadline(async () => {
          for await (const info of workflows.list({ query: sessionRunsQuery })) {
            const identity = sessionIdentityOf(info);
            if (identity?.scope !== scope || !mayMatch(identity, info.workflowId, filter)) continue;
            listed.push({ info, identity });
          }
        });
      } catch (error) {
        if (!isGrpcDeadlineError(error)) throw error;
      }
      const views = await mapBounded(listed, TASK_READ_CONCURRENCY, async ({ info, identity }) =>
        viewOf(info, identity, await readingOf(info)),
      );
      return views.filter(({ certain }) => certain).map(({ view }) => view);
    },

    /**
     * Cancels a Run as its owner, through the driver's own cancel. A goal's attempt is the goal's
     * to stop, as on Weft, so its cancel is rejected and reaches no Run. With `waitMilliseconds`
     * above zero, a requested cancel waits that long for the Run to report itself canceled.
     */
    async cancel(id, waitMilliseconds = 0): Promise<TaskCancelOutcome | undefined> {
      if (typeof id !== 'string' || !ownsRun(id)) return undefined;
      const found = await run(id);
      if (found === undefined) return undefined;
      if (found.identity.goalId !== undefined) {
        return { receipt: 'rejected', reason: 'owned-by-goal' };
      }
      const outcome = await cancel(found.reference, found.identity.principal);
      if (outcome.status === 'recorded') {
        if (outcome.receipt.receipt === 'cancel-requested' && waitMilliseconds > 0) {
          return (await canceledWithin(found, waitMilliseconds))
            ? { receipt: 'canceled' }
            : outcome.receipt;
        }
        return outcome.receipt;
      }
      if (outcome.status === 'not-found') return undefined;
      // The request may or may not have reached the Run, as Weft's `unknown-outcome` says.
      return { receipt: 'unknown-outcome' };
    },

    /**
     * The result of a Run once it has ended, as a Weft task this process does not run settles: the
     * result of one that completed, and a `CONFLICT` naming how any other ended.
     */
    async result(id): Promise<RunResult> {
      const found = await owned(id);
      if (found === undefined) throw new BureauError(`Task "${id}" not found`, 'NOT_FOUND');
      const [workflowId, runId] = id.split('@');
      // The Run's own failure is read below, as its status; waiting is all this is for.
      await workflows
        .getHandle(workflowId ?? '', runId, { followRuns: false })
        .result()
        .catch(() => undefined);
      const reading = await result(found.reference, found.owner);
      if (reading.status === 'completed') return reading.result;
      if (reading.status === 'ended') {
        throw new BureauError(`Task "${id}" ended ${reading.workflowStatus}`, 'CONFLICT');
      }
      if (reading.status === 'not-found') {
        throw new BureauError(`Task "${id}" not found`, 'NOT_FOUND');
      }
      throw new BureauError(`Task "${id}" result cannot be read (${reading.status})`, 'CONFLICT');
    },
  };
}
