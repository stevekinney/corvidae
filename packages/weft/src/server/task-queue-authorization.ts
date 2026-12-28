/**
 * The operator's say over who may use one task queue (COR-3273).
 *
 * `workers:write` admits a caller to every queue. A host that keeps a queue for one Worker names
 * that Worker here, and the check runs on every Worker route before a task is read or changed.
 *
 * @module server/task-queue-authorization
 */

import { principalFromUnauthenticatedLocal, type Principal } from '@lostgradient/backchannel';

import { WEFT_SCOPE_VOCABULARY } from '../authorization-scopes.ts';

/**
 * One caller asking to use one queue.
 *
 * @example
 * ```ts
 * import type { TaskQueueAuthorizationRequest } from '@lostgradient/weft';
 *
 * const describeRequest = ({ queue, transport }: TaskQueueAuthorizationRequest): string =>
 *   `${transport} on ${queue}`;
 * ```
 */
export type TaskQueueAuthorizationRequest = {
  /** Who authenticated. With authentication off, the shared local caller. */
  readonly principal: Principal;
  /** The queue the caller asked for. */
  readonly queue: string;
  /** Absent at a WebSocket upgrade, and when a long-poll request states none. */
  readonly workerId?: string;
  /** How the caller reaches the queue. */
  readonly transport: 'websocket' | 'long-poll';
};

/**
 * Decide whether a caller may use a queue. `false`, or a throw, answers 403.
 *
 * @example
 * ```ts
 * import type { TaskQueueAuthorizer } from '@lostgradient/weft';
 *
 * const onlyBilling: TaskQueueAuthorizer = ({ principal, queue }) =>
 *   queue !== 'billing' ||
 *   (principal.method !== 'unauthenticated' && principal.subject === 'billing-worker');
 * ```
 */
export type TaskQueueAuthorizer = (request: TaskQueueAuthorizationRequest) => boolean;

/** A 403 for a caller the host keeps off this queue, or `null` for one it admits. */
export function refuseTaskQueue(
  options: { readonly authorizeTaskQueue?: TaskQueueAuthorizer },
  caller: {
    readonly principal: Principal | undefined;
    readonly queue: string;
    readonly workerId?: unknown;
    readonly transport: TaskQueueAuthorizationRequest['transport'];
  },
): Response | null {
  const { authorizeTaskQueue } = options;
  if (authorizeTaskQueue === undefined) return null;
  const { principal, queue, workerId, transport } = caller;
  try {
    const admitted: unknown = authorizeTaskQueue({
      principal: principal ?? principalFromUnauthenticatedLocal(WEFT_SCOPE_VOCABULARY),
      queue,
      ...(typeof workerId === 'string' ? { workerId } : {}),
      transport,
    });
    // Anything else, such as the promise of an async function, is not an admission.
    if (admitted === true) return null;
  } catch (error) {
    console.error('[weft] authorizeTaskQueue threw, so the caller was refused', error);
  }
  return Response.json({ error: 'Forbidden' }, { status: 403 });
}
