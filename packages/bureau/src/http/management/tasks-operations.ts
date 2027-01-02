/**
 * `bureau.tasks.list`, `bureau.tasks.get`, and `bureau.tasks.cancel`: the task
 * lifecycle over the task registry (`task-registry.ts`).
 *
 * A task belongs to the principal that started it. A caller sees and cancels its
 * own tasks without any scope; `bureau.tasks:read` grants every owner's tasks to
 * `list` and `get`, and `bureau.tasks:write` grants `cancel`, and neither implies
 * the other. A task the caller may not see is answered exactly as a missing one.
 *
 * @module tasks-operations
 */

import { defineOperation, type OperationFault, type Principal } from '@lostgradient/backchannel';
import type { RuntimeClock } from '@lostgradient/lifecycle';
import { z } from 'zod';

import { shownTime } from '../../display-clock.ts';
import { TaskListingTokenError } from '../../task-list-snapshots.ts';
import { TASK_ORIGIN_KINDS } from '../../task-origin.ts';
import {
  TASK_ATTENTION_KINDS,
  type TaskAttention,
  type TaskRegistry,
} from '../../task-registry.ts';
import { RUN_REFUSALS, type RunRefusal } from '../../run-refusal.ts';
import type { BureauScope } from '../bureau-scopes.ts';
import {
  mayUseCrossOwnerScope,
  type BureauOwnershipHost,
  ownerOfPrincipal,
} from '../owner-predicate.ts';
import {
  DEFAULT_PAGE_LIMIT,
  resourceNotFound,
  taskStateSchema,
  taskViewSchema,
  unaryTransports as transports,
  unknownKeyPolicy,
  waitMillisecondsField,
} from './management-schemas.ts';
import { type TaskReaderHost, servedTaskView, servedTaskViews } from '../served-task-usage.ts';
import { authorizeWorkspaceOperation } from '../workspace-authorization.ts';
import { dryRunField, dryRunResult, effect, LIVE_TASK_STATUSES, orDryRun } from './dry-run.ts';
import { mayAccessWorkflows } from './workflows-operations.ts';

/** What the task operations read from the handler's `host`. */
export type BureauTasksOperationHost = BureauOwnershipHost &
  TaskReaderHost & {
    readonly tasks: Pick<TaskRegistry, 'list' | 'get' | 'cancel' | 'ownerOf'>;
    /** `BureauOptions.displayClock`, when the Bureau has one: see {@link chatTaskUpdatedAt}. */
    readonly displayClock?: RuntimeClock | undefined;
  };

/** What a read of one run's refusal asks of the handler's `host` (COR-3502). */
export type BureauRunRefusalHost = {
  readonly tasks: Pick<TaskRegistry, 'refusalOf'>;
  /** `BureauHandlerOptions.readsRunRefusals`, which answers `false` when it cannot say. */
  readonly readsRunRefusals: (principal: Principal) => Promise<boolean>;
};

/**
 * Why the host refused `task`, when `principal` may be told at this moment. Asked only after the
 * caller has been let in to the run. To everyone else a refused run reads as any failed one does.
 */
export async function readableRefusal(
  host: BureauRunRefusalHost,
  principal: Principal,
  task: { readonly id: string; readonly status: string },
): Promise<RunRefusal | undefined> {
  if (task.status !== 'failed') return undefined;
  const refusal = await host.tasks.refusalOf(task.id);
  if (refusal === undefined) return undefined;
  return (await host.readsRunRefusals(principal)) ? refusal : undefined;
}

/**
 * COR-3319 — when one chat's run last changed, as the chat reads it. A run's record is written on the
 * runtime's clock and its messages on the display clock, so a chat that counts an interrupted call
 * from its message to its run's end would subtract one clock from the other. The end is put on the
 * display clock for that read alone: the record, the listing's order, filters and page tokens, and
 * every listing that names no chat keep the runtime's. So does `createdAt`, which a chat only
 * compares with another run's to tell which is the later, and a held clock would make them equal.
 */
function chatTaskUpdatedAt(updatedAt: string, displayClock: RuntimeClock | undefined): string {
  if (displayClock === undefined) return updatedAt;
  return new Date(shownTime(Date.parse(updatedAt), displayClock)).toISOString();
}

/** Whether `principal` holds an operator scope (an unauthenticated principal holds none). */
export function holdsScope(principal: Principal, scope: BureauScope): boolean {
  return principal.method !== 'unauthenticated' && principal.hasScope(scope);
}

/**
 * Whether `principal` may act on the task `taskId` with `operatorScope`: it owns
 * it, or holds the scope. The owner is the one the task's record was written with,
 * which outlives the run store and a restart; a task with no record (an id that is
 * not a task at all, such as a workflow-file instance) has no owner, so only
 * the scope reaches it, and the operation then finds no task to act on.
 */
export async function mayAccessTask(
  host: BureauOwnershipHost & { readonly tasks: Pick<TaskRegistry, 'ownerOf'> },
  principal: Principal,
  taskId: string,
  operatorScope: BureauScope,
): Promise<boolean> {
  const resourceOwner = mayUseCrossOwnerScope(principal, operatorScope)
    ? undefined
    : await host.tasks.ownerOf(taskId);
  return host.ownership.mayAccess({ principal, resourceOwner, operatorScope });
}

const tasksListInput = z.object({
  contextId: z
    .string()
    .min(1)
    .optional()
    .describe('Only the tasks in this context’s current incarnation.'),
  agentName: z.string().min(1).optional().describe('Only the tasks run by this agent.'),
  status: taskStateSchema.optional().describe('Only the tasks in this state.'),
  origin: z
    .enum(TASK_ORIGIN_KINDS)
    .optional()
    .describe(
      'Only the tasks recorded with an origin of this kind. A task recorded before origins were kept has none and matches no kind.',
    ),
  parentRunId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only the subordinate tasks of this run: the children an agent run started, the attempts of a goal run, or the steps of a workflow instance.',
    ),
  parentContextId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only the child runs started from a run in this context: the tasks of origin `agent` whose parent ran in this session, whichever run of the context started them. Tasks of other kinds, and children whose parent had no session, match nothing.',
    ),
  siblingsOf: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only the tasks that share a parent run with this task, this task excluded. A task that does not exist, that is not yours to read, or that has no parent run matches nothing.',
    ),
  workflow: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Only the tasks that ran on this workflow type: `agentRun`, `goalRun`, `scheduleTick`, or the identifier of a workflow file for its instances. A task’s `workflow.type` says which.',
    ),
  attention: z
    .enum(TASK_ATTENTION_KINDS as [TaskAttention, ...TaskAttention[]])
    .optional()
    .describe(
      'Only the tasks whose `attention` lists this kind: `stalled` for a run that is alive but making no progress outside a declared wait, `looping` for a run whose toolbox reported a loop, `overspending` for a run a step found over the spend threshold (it stays after the run settles). A task that has ended lists neither of the first two, and the schedule tick’s runs and the instances of workflow files, which have no record to hold one, match nothing.',
    ),
  failedStep: z
    .string()
    .min(1)
    // Only the first 200 characters are compared, and the value is bound into the page token:
    // a label past 1,000 is refused rather than carried.
    .max(1000)
    .optional()
    .describe(
      'Only the tasks that failed at the step with this label (`failure.step.label`): a tool’s name, `model` for a model step, or for a workflow run the engine’s `failedStep.label`. A label longer than 200 characters is compared as its first 200.',
    ),
  retrying: z
    .boolean()
    .optional()
    .describe(
      '`true`: only the tasks with a step on a second or later try (`retrying` on the task is set). `false`: only the tasks with none.',
    ),
  engineRuns: z
    .boolean()
    .optional()
    .describe(
      'Whether the schedule tick’s runs and the instances of workflow files, which the engine holds and no task record describes, are listed beside the tasks. Defaults to true for a caller that may read the deployment’s workflows; `false` lists only the tasks that have records, so a reader that wants an agent’s or a goal’s runs is not given its page slots to the engine’s. It never lists them for a caller that may not read them.',
    ),
  statusTimestampAfter: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      'Only tasks whose status timestamp is strictly after this instant, as an ISO 8601 date-time with an offset.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('The most tasks to return in one page, from 1 to 100. Defaults to 50.'),
  pageToken: z
    .string()
    .min(1)
    .optional()
    .describe(
      'The `nextPageToken` of the previous page, to continue that listing. An opaque token, valid for 15 minutes from the first page and only with the filters it was issued for.',
    ),
});
const tasksListOutput = z.object({
  tasks: z.array(taskViewSchema),
  nextPageToken: z.string().nullable(),
});

/** The identity a listing's snapshot belongs to: the owner key, or the credential's own subject. */
function listingPrincipalOf(principal: Principal): string {
  const owner = ownerOfPrincipal(principal);
  if (owner !== undefined) return owner;
  return `${principal.method}:${'subject' in principal ? (principal.subject ?? '') : ''}`;
}

export const tasksListOperation = defineOperation<
  typeof tasksListInput,
  typeof tasksListOutput,
  BureauTasksOperationHost
>({
  name: 'bureau.tasks.list',
  authorize: authorizeWorkspaceOperation('bureau.tasks.list'),
  mcpExposable: true,
  summary: 'List tasks',
  description:
    'Lists the caller’s own tasks, most recently changed first (by status timestamp, then task id ascending); a caller holding `bureau.tasks:read` lists every owner’s. `contextId` returns only that context’s tasks in its current incarnation, `origin` only the tasks recorded with an origin of that kind (`chat`, `person`, `schedule`, `api`, `agent`, `goal`, or `parent`), `parentRunId` only the subordinate tasks of that run (the children it started, the attempts of a goal, the steps of a workflow instance), `parentContextId` only the child runs started from any run in that context (a reloaded chat lists the children of every run in its thread this way), `siblingsOf` only the tasks that share a parent run with the named task, that task excluded, `workflow` only the tasks that ran on that workflow type (`workflow.type` on each task says which), `attention` only the tasks whose `attention` lists that kind (`stalled` or `looping`), `failedStep` only the tasks that failed at the step with that label (`failure.step.label`), `retrying` only the tasks with a step on a second or later try (`true`) or with none (`false`), and `statusTimestampAfter` (ISO 8601) only tasks whose status timestamp is strictly later. Pages with `limit` (1 to 100, default 50, free to change between pages) and `pageToken`; `nextPageToken` is `null` when no entries remain. The first page of a listing with a next page records the listing, and every later page returns the tasks exactly as they matched then, so a task that changes mid-enumeration keeps its place and appears once; a task removed since is skipped, so a page can hold fewer than `limit` tasks. A token is opaque, valid for 15 minutes from the first page, and only with the principal, reach, wire projection (never the one of A2A `ListTasks`), and filters (`contextId`, `agentName`, `status`, `origin`, `parentRunId`, `parentContextId`, `siblingsOf`, `workflow`, `attention`, `failedStep`, `retrying`, `engineRuns`, `statusTimestampAfter`) it was issued for, and only while the context is the incarnation it was issued for; any other token is `InvalidParams`. The schedule tick’s runs and the instances of workflow files are listed too, read from the engine, for a caller that may read the deployment’s workflows. A principal holds at most 16 live listings, and starting another ends its oldest.',
  destructive: false,
  tags: ['Tasks'],
  inputSchema: tasksListInput,
  outputSchema: tasksListOutput,
  producibleFaults: ['InvalidParams'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const everyOwner = mayUseCrossOwnerScope(principal, 'bureau.tasks:read');
    const owner = everyOwner ? undefined : ownerOfPrincipal(principal);
    // A principal that can own nothing owns no task.
    if (!everyOwner && owner === undefined) return { tasks: [], nextPageToken: null };
    try {
      const page = await host.tasks.list({
        principal: listingPrincipalOf(principal),
        ...(owner === undefined ? {} : { owner }),
        ...(input.contextId === undefined ? {} : { contextId: input.contextId }),
        ...(input.agentName === undefined ? {} : { agentName: input.agentName }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
        ...(input.parentContextId === undefined ? {} : { parentContextId: input.parentContextId }),
        ...(input.siblingsOf === undefined ? {} : { siblingsOf: input.siblingsOf }),
        ...(input.workflow === undefined ? {} : { workflow: input.workflow }),
        ...(input.attention === undefined ? {} : { attention: input.attention }),
        ...(input.failedStep === undefined ? {} : { failedStep: input.failedStep }),
        ...(input.retrying === undefined ? {} : { retrying: input.retrying }),
        // The schedule tick and the instances of workflow files are the deployment's workflows' runs:
        // a caller lists them as it reads `bureau.workflows.runs.list`, and `bureau.tasks:read`
        // alone does not show them.
        engineRuns:
          input.engineRuns !== false &&
          mayAccessWorkflows(host, principal, 'bureau.workflows:read'),
        ...(input.statusTimestampAfter === undefined
          ? {}
          : { statusTimestampAfter: input.statusTimestampAfter }),
        ...(input.pageToken === undefined ? {} : { pageToken: input.pageToken }),
        limit: input.limit ?? DEFAULT_PAGE_LIMIT,
      });
      const views = await servedTaskViews(host, principal, page.tasks);
      return {
        tasks: views.map((task) => ({
          ...task,
          updatedAt: chatTaskUpdatedAt(
            task.updatedAt,
            input.contextId === undefined ? undefined : host.displayClock,
          ),
        })),
        nextPageToken: page.nextPageToken,
      };
    } catch (error) {
      if (!(error instanceof TaskListingTokenError)) throw error;
      throw {
        code: 'InvalidParams',
        message: error.message,
        data: {
          issues: [
            { path: ['pageToken'], message: error.message, code: `page-token-${error.reason}` },
          ],
        },
      } satisfies OperationFault;
    }
  },
});

const tasksGetInput = z.object({
  taskId: z.string().min(1).describe('The identifier of the task to read.'),
});

const tasksGetOutput = taskViewSchema.extend({
  refusal: z
    .enum(RUN_REFUSALS)
    .optional()
    .describe(
      'Why the host refused a failed task, present only for a caller who may be told: `plan-not-for-this-run` is a plan that may not serve the run because of who shaped it.',
    ),
});

export const tasksGetOperation = defineOperation<
  typeof tasksGetInput,
  typeof tasksGetOutput,
  BureauTasksOperationHost & BureauRunRefusalHost
>({
  name: 'bureau.tasks.get',
  authorize: authorizeWorkspaceOperation('bureau.tasks.get'),
  mcpExposable: true,
  summary: 'Read one task',
  description:
    'Returns one of the caller’s own tasks; a caller holding `bureau.tasks:read` reads any owner’s. Another owner’s task answers as a missing one does.',
  destructive: false,
  tags: ['Tasks'],
  inputSchema: tasksGetInput,
  outputSchema: tasksGetOutput,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    if (!(await mayAccessTask(host, principal, input.taskId, 'bureau.tasks:read'))) {
      throw resourceNotFound('task', input.taskId);
    }
    const task = await host.tasks.get(input.taskId, { refreshReviews: true });
    if (task === undefined) throw resourceNotFound('task', input.taskId);
    const refusal = await readableRefusal(host, principal, task);
    return {
      ...(await servedTaskView(host, principal, task)),
      ...(refusal === undefined ? {} : { refusal }),
    };
  },
});

export const taskCancelReceiptSchema = z.enum([
  'cancel-requested',
  'canceled',
  'cleanup-pending',
  'cleaned-up',
  'cleanup-failed',
  'cleanup-unresolved',
  'unknown-outcome',
  'rejected',
]);

const tasksCancelInput = z.object({
  taskId: z.string().min(1).describe('The identifier of the task to cancel.'),
  waitMilliseconds: waitMillisecondsField,
  dryRun: dryRunField,
});
const tasksCancelOutput = z.object({
  taskId: z.string(),
  receipt: taskCancelReceiptSchema,
  reason: z.enum(['already-terminal', 'owned-by-goal', 'owned-by-workflow']).optional(),
  /**
   * The task as it stands. Present only for a caller that may read it (its owner, or
   * `bureau.tasks:read`): a caller that can only write is given the receipt and nothing else.
   */
  task: taskViewSchema.optional(),
});

const tasksCancelAnswer = orDryRun(tasksCancelOutput);

export const tasksCancelOperation = defineOperation<
  typeof tasksCancelInput,
  typeof tasksCancelAnswer,
  BureauTasksOperationHost
>({
  name: 'bureau.tasks.cancel',
  authorize: authorizeWorkspaceOperation('bureau.tasks.cancel'),
  mcpExposable: true,
  supportsDryRun: true,
  summary: 'Cancel a task',
  description:
    'Cancels one of the caller’s own tasks; a caller holding `bureau.tasks:write` cancels any owner’s. The receipt says where the cancellation stands: `cancel-requested` (the run has not stopped), `canceled` (a durable run stopped with no cleanup evidence to report), `cleanup-pending`, `cleaned-up`, `cleanup-failed`, `cleanup-unresolved` (cleanup could not be confirmed and may still be running, so nothing is promised about external effects), `unknown-outcome` (an external effect may or may not have happened), or `rejected` (nothing is applied). A rejection carries a `reason`: `already-terminal` (the task had already finished without being canceled), `owned-by-goal` (the task is one attempt of a goal, which only cancelling the goal stops) or `owned-by-workflow` (the task is a step of a workflow instance, which is not cancelled on its own). Cancelling the task of a child run stops the child as `bureau.children.cancel` does. `waitMilliseconds` (default 0) waits that long for the cleanup acknowledgement; `bureau.tasks.get` carries the same state afterwards. A repeated cancel has the same effect. With `dryRun: true` nothing is cancelled: the answer is `{ dryRun: true, target, effects }`, whose `runs-in-progress` effect counts the run the cancel would stop (1 while the task is in progress, 0 once it has finished or when it belongs to a goal or a workflow instance, whose cancel is `rejected`), and a task the real call would not find is `NotFound` as well.',
  destructive: true,
  tags: ['Tasks'],
  inputSchema: tasksCancelInput,
  outputSchema: tasksCancelAnswer,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    if (!(await mayAccessTask(host, principal, input.taskId, 'bureau.tasks:write'))) {
      throw resourceNotFound('task', input.taskId);
    }
    if (input.dryRun === true) {
      const task = await host.tasks.get(input.taskId);
      if (task === undefined) throw resourceNotFound('task', input.taskId);
      // A goal's attempt and a workflow instance's step belong to what owns them: the real call
      // answers `rejected` and stops nothing, so the preview counts no run either.
      const ownedElsewhere = task.origin?.kind === 'goal' || task.origin?.kind === 'parent';
      return dryRunResult({ kind: 'task', id: input.taskId }, [
        effect('runs-in-progress', !ownedElsewhere && LIVE_TASK_STATUSES.has(task.status) ? 1 : 0),
      ]);
    }
    const outcome = await host.tasks.cancel(input.taskId, input.waitMilliseconds ?? 0);
    if (outcome === undefined) throw resourceNotFound('task', input.taskId);
    const receipt = {
      taskId: input.taskId,
      receipt: outcome.receipt,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
    // The write scope does not imply the read scope: the task view goes only to a caller that
    // could read it.
    if (!(await mayAccessTask(host, principal, input.taskId, 'bureau.tasks:read'))) return receipt;
    const task = await host.tasks.get(input.taskId);
    if (task === undefined) throw resourceNotFound('task', input.taskId);
    return { ...receipt, task: await servedTaskView(host, principal, task) };
  },
});
