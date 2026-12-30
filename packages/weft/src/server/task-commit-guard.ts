/**
 * The operator's say over each claim and each answer, in the same write (COR-3679).
 *
 * `authorizeTaskQueue` is asked once, when a Worker's socket opens. What it answered can stop being
 * true while the socket stays open, and another server on the same storage can be where it changed.
 * This is asked again at every claim and every answer, and what it depends on is a condition of the
 * write itself, so a change that lands between the question and the write defeats the write.
 *
 * @module server/task-commit-guard
 */

import { principalFromUnauthenticatedLocal, type Principal } from '@lostgradient/backchannel';
import type { ConditionalBatchCondition } from '@lostgradient/storage';

import { WEFT_SCOPE_VOCABULARY } from '../authorization-scopes.ts';
import type {
  GuardedTask,
  TaskLedgerCommitGuard,
} from '../core/task-ledger/task-ledger-runtime.ts';

/**
 * One Worker about to take a task, or to have its answer to one accepted.
 *
 * @example
 * ```ts
 * import type { TaskCommitRequest } from '@lostgradient/weft';
 *
 * const describeRequest = ({ operation, queue }: TaskCommitRequest): string =>
 *   `${operation} on ${queue}`;
 * ```
 */
export type TaskCommitRequest = {
  /** `claim` gives the Worker the task. `answer` accepts its result, whatever the result says. */
  readonly operation: 'claim' | 'answer';
  /** Who authenticated. With authentication off, the shared local caller. */
  readonly principal: Principal;
  /** The task's own queue. */
  readonly queue: string;
  /** The workflow whose Activity it is. Absent for a task its host dispatched by itself. */
  readonly workflowId?: string;
  /** Absent when a long-poll answer states none. */
  readonly workerId?: string;
  /** How the Worker is connected. */
  readonly transport: 'websocket' | 'long-poll';
};

/**
 * Whether the write may happen. `conditions` must hold in that write, or it does not happen.
 *
 * @example
 * ```ts
 * import type { TaskCommitDecision } from '@lostgradient/weft';
 *
 * const onlyWhile = (key: string, expectedValue: Uint8Array): TaskCommitDecision => ({
 *   status: 'accepted',
 *   conditions: [{ key, expectedValue }],
 * });
 * ```
 */
export type TaskCommitDecision =
  | { readonly status: 'accepted'; readonly conditions?: readonly ConditionalBatchCondition[] }
  | { readonly status: 'refused' };

/**
 * Decide on one claim or answer. It is asked again for each attempt of the write, so read whatever
 * it depends on each time. Throw when that cannot be read: a throw is neither answer.
 *
 * - Refused: nothing is written. A WebSocket worker's socket closes, and a long-poll worker gets
 *   403. A task it was about to take stays queued, and one it answered stays leased until the lease
 *   ends.
 * - Thrown: nothing is written, and the socket stays open. A worker that answered hears nothing over
 *   WebSocket, and 503 by long-poll, so it keeps its answer.
 *
 * An answer is asked about where it is accepted. A repeat of an accepted one is not, and neither is a
 * `cancelled` answer to a task whose cancellation is recorded.
 *
 * @example
 * ```ts
 * import type { TaskCommitGuard } from '@lostgradient/weft';
 * import type { Storage } from '@lostgradient/storage';
 *
 * const whileListed =
 *   (storage: Storage): TaskCommitGuard =>
 *   async ({ workerId }) => {
 *     const key = `workers:${workerId}`;
 *     const expectedValue = await storage.get(key);
 *     return expectedValue === null
 *       ? { status: 'refused' }
 *       : { status: 'accepted', conditions: [{ key, expectedValue }] };
 *   };
 * ```
 */
export type TaskCommitGuard = (
  request: TaskCommitRequest,
) => TaskCommitDecision | Promise<TaskCommitDecision>;

/**
 * What a long-poll worker hears when the guard kept its claim or answer out. An `unavailable` one is
 * worth another try, so it says so, and it names no task: the worker keeps its answer.
 */
export function respondToGuardedTask(
  outcome: GuardedTask['outcome'],
  operation: TaskCommitRequest['operation'],
): Response {
  return outcome === 'refused'
    ? Response.json(
        { error: `This worker may not ${operation} tasks on this queue`, code: 'access_refused' },
        { status: 403 },
      )
    : Response.json(
        { error: 'Could not check whether this worker may do that', code: 'access_unavailable' },
        { status: 503, headers: { 'Retry-After': '1' } },
      );
}

/** The guard of one Worker's claim or answer, or `undefined` for a server that has none. */
export function taskLedgerGuard(
  options: { readonly taskCommitGuard?: TaskCommitGuard },
  caller: {
    readonly operation: TaskCommitRequest['operation'];
    readonly principal: Principal | undefined;
    readonly workerId: string | undefined;
    readonly transport: TaskCommitRequest['transport'];
  },
): TaskLedgerCommitGuard | undefined {
  const { taskCommitGuard } = options;
  if (taskCommitGuard === undefined) return undefined;
  const { operation, workerId, transport } = caller;
  const principal = caller.principal ?? principalFromUnauthenticatedLocal(WEFT_SCOPE_VOCABULARY);
  return ({ queue, workflowId }) =>
    taskCommitGuard({
      operation,
      principal,
      queue,
      ...(workflowId === undefined ? {} : { workflowId }),
      ...(workerId === undefined ? {} : { workerId }),
      transport,
    });
}
