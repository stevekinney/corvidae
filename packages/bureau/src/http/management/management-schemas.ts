/**
 * The wire schemas the management operations share, and the conventions they all
 * follow (`documentation/external-control-plane.md`, "Management operations").
 *
 * Every management operation is declared `authenticated`, with the owner predicate
 * applied inside `invoke` through the handler's host (`owner-predicate.ts`), so a
 * denial is decided in one place and writes no audit entry. A caller who may not
 * see a resource is answered with the same fault as for one that does not exist.
 *
 * @module management-schemas
 */

import type { OperationFault } from '@lostgradient/backchannel';
import { z } from 'zod';

import { BILLING_SOURCES } from '@lostgradient/operative';
import { TASK_PERSON_SURFACES } from '../../task-origin.ts';
import { RUN_WAIT_REASONS } from '../../run-worker.ts';
import { TASK_COST_BASES, TASK_RUNTIMES } from '../../task-usage.ts';

/** Unary management operations are served over JSON-RPC HTTP only. */
export const unaryTransports = {
  http: false,
  jsonRpcHttp: true,
  jsonRpcWebSocket: false,
  jsonRpcStdio: false,
} as const;

/** A payload key that is not declared is `InvalidParams`, so a client cannot name a `principal`. */
export const unknownKeyPolicy = { http: 'reject', jsonRpc: 'reject' } as const;

/** A task's state. `rejected` and `auth-required` cannot arise in v1 and are left out. */
export const taskStateSchema = z.enum([
  'submitted',
  'working',
  'input-required',
  'completed',
  'failed',
  'canceled',
]);

/** Where a task's cancellation and cleanup stand. */
export const taskCleanupSchema = z.enum([
  'cancel-requested',
  'canceled',
  'cleanup-pending',
  'cleaned-up',
  'cleanup-failed',
  'cleanup-unresolved',
  'unknown-outcome',
]);

/** Where a task came from. Mirrors `TaskOrigin` (`task-origin.ts`). */
export const taskOriginSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('chat'),
    contextId: z.string(),
    agentName: z.string(),
    principal: z.string(),
  }),
  z.object({
    kind: z.literal('person'),
    principal: z.string(),
    surface: z.enum(TASK_PERSON_SURFACES),
  }),
  z.object({
    kind: z.literal('schedule'),
    scheduleId: z.string(),
    fireId: z.string(),
    manual: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal('api') }),
  z.object({
    kind: z.literal('agent'),
    parentRunId: z.string(),
    parentContextId: z.string().optional(),
    agentName: z.string(),
    toolCallId: z.string().optional(),
  }),
  z.object({ kind: z.literal('agent-run'), runId: z.string(), agentId: z.string() }),
  z.object({ kind: z.literal('goal'), goalRunId: z.string(), attemptId: z.string() }),
  z.object({ kind: z.literal('parent'), parentRunId: z.string() }),
  z.object({ kind: z.literal('system') }),
  z.object({ kind: z.literal('trigger'), plugin: z.string(), workflowId: z.string() }),
]);

/**
 * The workflow a task ran on (COR-2423). Mirrors `TaskWorkflow` (`task-workflow.ts`): the type
 * `bureau.tasks.list` filters by, the schedule the run belongs to, what a schedule tick recorded,
 * and how far an instance of a workflow file got.
 */
export const taskWorkflowSchema = z.object({
  /**
   * The engine workflow type: `agentRun` (a chat's, a fire's or a child's run, and a step of a
   * workflow instance), `goalRun` (an attempt of a goal), `scheduleTick` (the Bureau's own record
   * of what its scheduler did), or the identifier of a workflow file for one of its instances.
   */
  type: z.string(),
  /** The schedule the run belongs to: a fire's, an instance a schedule started, or the one a tick records. */
  scheduleId: z.string().nullable(),
  /** The schedule's name as a tick recorded it, or `null`. */
  scheduleName: z.string().nullable(),
  /** What a `scheduleTick` recorded, or `null` for any other run. */
  tick: z
    .object({
      event: z.enum(['came-due', 'missed-runs']),
      missedRuns: z.number().int().nullable(),
      whileStopped: z.boolean(),
    })
    .nullable(),
  /**
   * How far an instance of a workflow file got, or `null` for any other run: how many steps the
   * workflow has, and the step (counted from one) the instance is at, failed at or finished on.
   */
  steps: z.object({ total: z.number().int(), at: z.number().int().nullable() }).nullable(),
  /** The signal an instance waits for at an `await-signal` step that is not a review, or `null`. */
  awaitingSignal: z.string().nullable(),
});

/** One task, as the management plane shows it. Message text is never part of it. */
export const taskViewSchema = z.object({
  id: z.string(),
  contextId: z.string(),
  agentName: z.string().nullable(),
  owner: z.string(),
  /** The service principal that started the task for its owner (a schedule's fire), or `null`. */
  actor: z.string().nullable(),
  /**
   * How the task's record was written: `schedule-fire` for a schedule's fire, `chat` when it
   * recorded the session incarnation it ran in, and `catalog` otherwise (a task in a Bureau without a session store, which records no
   * incarnation). Only `chat` says
   * `contextId` is a session; a `catalog` task's is its own handle unless the caller named a
   * session. A client that lists other owners' tasks and lists only its own sessions reads this
   * instead of asking the session store.
   */
  kind: z.enum(['chat', 'schedule-fire', 'catalog']),
  /**
   * Where the task came from, recorded when it was admitted (COR-1867), or `null` for a task
   * recorded before origins were kept. `chat`: a person's message in a chat. `person`: a person
   * who started the task directly, from a `surface`. `schedule`: one fire of a schedule, with
   * `manual` set when a person fired it by hand. `api`: a start with no Bureau context to name.
   * `agent`: a child run another run started (`parentRunId`, the parent's `agentName`, and the
   * parent's session and tool call when they are known). `goal`: one attempt of a goal run.
   * `parent`: a step of a workflow instance. The last three are subordinate tasks.
   */
  origin: taskOriginSchema.nullable(),
  status: taskStateSchema,
  finishReason: z.string().nullable(),
  statusMessage: z.string().max(1000).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  cleanup: taskCleanupSchema.nullable(),
  /** Open waits by identifier only; prompts and tool arguments stay with `bureau.reviews.*`. */
  openWaits: z.array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('human-wait'), reviewId: z.string(), signalName: z.string() }),
      z.object({ kind: z.literal('tool-approval'), reviewId: z.string(), callId: z.string() }),
    ]),
  ),
  /**
   * When the run is due to wake (COR-1987), as an ISO 8601 instant, while it is parked on a
   * `scheduleWakeup`: the task is `working`, the time is still ahead, and no human wait is open.
   * `null` otherwise, a settled task and a wakeup that has fired included. A reload reads this to
   * show a pending wakeup the live announcement can no longer carry. It never carries the note the
   * run left for itself: a task view holds no message text.
   */
  wakeAt: z.string().nullable(),
  /** The workflow the task ran on (COR-2423); see {@link taskWorkflowSchema}. */
  workflow: taskWorkflowSchema,
  /**
   * What the run has used and cost so far, or in total once it ended (COR-2524), or `null` for a
   * task whose run has recorded none (it has not taken a step, or its record predates the field).
   * `costUsd` is in US dollars, priced from the model catalog, and `null`, never `0`, when no
   * request was priced: an unpriced model is unknown, not free.
   *
   * COR-3643: each of the other fields is left out when it is not known to hold. `costBasis` says
   * whether `costUsd` is what the provider charged (`reported`), the catalog's price (`estimated`)
   * or both (`mixed`). `costIncomplete` is `true` when some of the run's cost is known to be missing
   * from `costUsd`: a call that could not be priced, or a child agent’s calls, which are not added
   * to its parent. `billing` lists who the run’s model calls and its child agents’ bill; a caller who
   * may not read a plan’s details reads `unknown` for `plan`. `tokensUnstated` is `true` when a count
   * is a placeholder for one the model did not state. `runtime` is where the run ran.
   */
  usage: z
    .object({
      promptTokens: z.number(),
      completionTokens: z.number(),
      totalTokens: z.number(),
      costUsd: z.number().nullable(),
      costBasis: z.enum(TASK_COST_BASES).optional(),
      costIncomplete: z.literal(true).optional(),
      billing: z.array(z.enum(BILLING_SOURCES)).min(1).optional(),
      tokensUnstated: z.literal(true).optional(),
      runtime: z.enum(TASK_RUNTIMES).optional(),
    })
    .nullable(),
  /**
   * What asks for attention (COR-2526): `stalled` while the run is alive but making no progress
   * outside a declared wait, which is Operative's own `alive-but-stalled` assessment recorded when
   * it changes, and `looping` once the run's toolbox reported a loop until the run settles. Neither
   * is listed for a task that has ended, and `stalled` is empty while a person is asked something.
   * `overspending` (COR-2527) is listed once a step found the run's cost over the workspace's spend
   * threshold (the `runs.spendThresholdUsd` setting), and stays after the run settles.
   */
  attention: z.array(z.enum(['stalled', 'looping', 'overspending'])),
  /** The instant, as ISO 8601 on the Bureau's clock, the run was seen to stall; `null` unless `attention` holds `stalled`. */
  stalledSince: z.string().nullable(),
  /**
   * Why a failed task failed (COR-2531), or `null` for a task that did not fail and for a failure
   * nothing described. The exception is a completed Temporal Run whose result was not read, which
   * carries `{ errorCode: 'RESULT_UNREAD' }` and `null` elsewhere, never a plain `null`. `step` is the step it failed at (its index and a label: the failing tool's
   * name, `model` for a model step, or for a workflow run the engine's `failedStep.label`),
   * `errorCode` and `errorKind` are the run's error identifiers, and `toolCall` names the tool and
   * the call that failed. It never holds a tool's arguments or error text: the text is
   * `statusMessage`.
   */
  failure: z
    .object({
      step: z.object({ index: z.number().int().min(0), label: z.string() }).nullable(),
      errorCode: z.string().nullable(),
      errorKind: z.string().nullable(),
      toolCall: z.object({ name: z.string(), callId: z.string() }).nullable(),
    })
    .nullable(),
  /**
   * The step the run is on a second or later try of, while it runs (COR-2531): `label` is `model`
   * for a model step, or for a workflow run the engine's retrying activity, and `attempt` is 2 or
   * later. `null` when no step is retrying, and for a task that has ended.
   */
  retrying: z.object({ label: z.string(), attempt: z.number().int().min(2) }).nullable(),
  /**
   * The paired Worker the run's model steps go to (COR-3671), by the name it has now. Present only
   * for the person who paired it: everybody else who may read the run reads only that its runtime is
   * the customer's.
   */
  worker: z
    .object({
      installationId: z.string(),
      label: z.string(),
      connection: z.string(),
      billing: z.enum(BILLING_SOURCES),
    })
    .optional(),
  /**
   * What a working run waits for its Worker for, at the time of the read (COR-3671): the Worker is
   * away, or is there and has other work. `message` says it in the reader's words, and whether
   * anything may have been sent. Absent when the run isn't waiting, and never stored.
   */
  waiting: z.object({ reason: z.enum(RUN_WAIT_REASONS), message: z.string() }).optional(),
});

/** The paging fields the list operations share. */
export const pageFields = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('The most entries to return in one page, from 1 to 100. Defaults to 50.'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('How many entries to skip before the page starts. Defaults to 0.'),
};

export const DEFAULT_PAGE_LIMIT = 50;

/** The longest a cancel or delete may wait for a cleanup acknowledgement. */
export const MAX_WAIT_MILLISECONDS = 60_000;

export const waitMillisecondsField = z
  .number()
  .int()
  .min(0)
  .max(MAX_WAIT_MILLISECONDS)
  .optional()
  .describe(
    'How long, in milliseconds, to wait for cleanup acknowledgements before answering, from 0 to 60000. Defaults to 0, which does not wait.',
  );

/** The fault a missing resource, and a resource the caller may not see, both answer with. */
export function resourceNotFound(
  resource:
    | 'task'
    | 'context'
    | 'input'
    | 'agent'
    | 'workflow'
    | 'run'
    | 'message'
    | 'schedule'
    | 'goal'
    | 'asset'
    | 'upload'
    | 'memory'
    | 'hook'
    | 'hook-delivery',
  identifier: string,
): OperationFault {
  return {
    code: 'NotFound',
    message: `No ${resource} with id "${identifier}"`,
    data: { resource, identifier },
  };
}
