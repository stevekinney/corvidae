/**
 * `bureau.tasks` for the Runs of a Temporal-backed Bureau (COR-3188): every session Run of the
 * Bureau as a task view, read from visibility and from each Run; one Run read by its ID; a cancel
 * routed to the driver's own; and a Run's result once it ends. Temporal is the source of truth and
 * nothing here keeps an index: a listing reads visibility each time. Nothing here authorizes a
 * caller: as on Weft, the management operations check each task's owner, which `owner` reads from
 * the Run's memo.
 */
import { RUN_ENGINE_WORKFLOW_TYPE, type RunResult } from '@lostgradient/operative';
import type { Client, WorkflowExecutionInfo } from '@temporalio/client';

import { BureauError } from '../bureau-errors';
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
   * How long a read waits for each Run to answer the Query or result that completes its view, in
   * milliseconds, before it answers with what visibility says of the Run; 5 seconds when left out.
   */
  readonly readTimeoutMilliseconds?: number;
}

/** How long a read waits for each Run by default. */
const READ_TIMEOUT_MILLISECONDS = 5_000;

/** The session Workflow types, whose Runs are tasks. */
const SESSION_TYPES = [sessionWorkflowName, contextSessionWorkflowName, goalAttemptWorkflowName]
  .map((name) => `'${name}'`)
  .join(', ');

/** The visibility query that lists every session Run of the namespace, running or closed. */
const sessionRunsQuery = `WorkflowType IN (${SESSION_TYPES})`;

/** What a Run's own reads add to what visibility says of it. */
interface RunReading {
  /** The reviews a running Run holds, as `wait` names them. */
  readonly openWaits: readonly TaskOpenWait[];
  /** The finish reason a completed Run's result records, or `undefined` when it was not read. */
  readonly finishReason?: string | null | undefined;
}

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
 * A Run as a task view. Temporal reports no usage, stall, loop or retry, and a Run records no
 * origin, actor or failure detail, so those read as on a Weft task that has none.
 */
function viewOf(
  info: Pick<WorkflowExecutionInfo, 'workflowId' | 'runId' | 'status' | 'startTime' | 'closeTime'>,
  identity: SessionIdentity,
  reading: RunReading,
): TaskView {
  const { status, finishReason } = outcomeOf(info.status.name, reading);
  return {
    id: `${info.workflowId}@${info.runId}`,
    contextId: sessionIdOf(identity, info.workflowId),
    agentName: identity.agentName ?? null,
    owner: identity.principal,
    actor: null,
    kind: identity.scheduleId === undefined ? 'chat' : 'schedule-fire',
    origin: null,
    status,
    finishReason,
    statusMessage: null,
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
    failure: null,
    retrying: null,
  };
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

  /**
   * What the Run itself adds to its view, read under a client deadline of its own: a running Run's
   * waits from its state Query, and a completed Run's finish reason from its result. A Run that
   * does not answer in time, such as one no Worker serves, or whose read fails, reads as
   * visibility describes it: running with no wait, or completed with no finish reason.
   */
  async function readingOf(
    info: Pick<WorkflowExecutionInfo, 'workflowId' | 'runId' | 'status'>,
  ): Promise<RunReading> {
    const name = info.status.name;
    if (name !== 'RUNNING' && name !== 'COMPLETED') return { openWaits: [] };
    const handle = workflows.getHandle(info.workflowId, info.runId, { followRuns: false });
    try {
      return await workflows.withDeadline(Date.now() + readTimeoutMilliseconds, async () => {
        if (name === 'RUNNING') {
          const state = await handle.query<SessionState>(sessionStateQuery);
          return { openWaits: openWaitsOf(state, Date.now()) };
        }
        const stored: StoredRunResult | undefined = await handle.result();
        return { openWaits: [], finishReason: stored?.finishReason ?? null };
      });
    } catch {
      return { openWaits: [] };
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

  return {
    owns: (id) => typeof id === 'string' && ownsRun(id),

    async owner(id) {
      const found = await owned(id);
      return found?.owner;
    },

    async get(id) {
      if (typeof id !== 'string' || !ownsRun(id)) return undefined;
      const found = await run(id);
      if (found === undefined) return undefined;
      return viewOf(found.description, found.identity, await readingOf(found.description));
    },

    /**
     * Every session Run of this Bureau whose memo may match `filter`: visibility lists them, and
     * each is read under its own deadline, so a Run that does not answer is still listed, with what
     * visibility says of it. A Run visibility does not list yet is left out until it does.
     */
    async list(filter) {
      const listed: WorkflowExecutionInfo[] = [];
      const identities = new Map<WorkflowExecutionInfo, SessionIdentity>();
      for await (const info of workflows.list({ query: sessionRunsQuery })) {
        const identity = sessionIdentityOf(info);
        if (identity?.scope !== scope || !mayMatch(identity, info.workflowId, filter)) continue;
        listed.push(info);
        identities.set(info, identity);
      }
      return Promise.all(
        listed.map(async (info) => {
          const identity = identities.get(info);
          if (identity === undefined) throw new Error('A listed Run lost its identity.');
          return viewOf(info, identity, await readingOf(info));
        }),
      );
    },

    /**
     * Cancels a Run as its owner, through the driver's own cancel. A goal's attempt is the goal's
     * to stop, as on Weft, so its cancel is rejected and reaches no Run.
     */
    async cancel(id): Promise<TaskCancelOutcome | undefined> {
      if (typeof id !== 'string' || !ownsRun(id)) return undefined;
      const found = await run(id);
      if (found === undefined) return undefined;
      if (found.identity.goalId !== undefined) {
        return { receipt: 'rejected', reason: 'owned-by-goal' };
      }
      const outcome = await cancel(found.reference, found.identity.principal);
      if (outcome.status === 'recorded') return outcome.receipt;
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
