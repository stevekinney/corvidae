/**
 * Proof that a remote Activity is being enqueued for the first time (COR-3676).
 *
 * A record that cannot be read may be the task of the very run that enqueues now: it was enqueued,
 * perhaps run, and then damaged. Replacing it would run the Activity twice (COR-219), so an enqueue
 * replaces such a record only with this proof. There is one when all of these hold:
 *
 * - this engine created the run and has driven it since, so no earlier execution, here or in another
 *   process, can have reached the call;
 * - storing the call's pending token found none stored, so nothing reached it before;
 * - the token is still the one that was stored then, checked in the batch that replaces the record,
 *   so nothing took the run over or answered the call in between.
 *
 * The second says nothing once an answer has taken the token, so the proof also needs that no call
 * reaches the same operation ID twice in one attempt. Top-level steps only go up, and every resume
 * begins a new attempt. A speculative branch does hand its steps back when it rolls back, but a call
 * inside one enqueues nothing: only a top-level call does.
 *
 * It is kept beside the request, which is a public type that a host's own broker receives. A request
 * without proof, a copied one included, replaces nothing.
 *
 * @module core/engine/first-enqueue
 */

import type { ConditionalBatchCondition } from '@lostgradient/storage';
import type { RemoteActivityTaskRequest } from '../remote-activity-broker.ts';

/**
 * What a deferral runs once its token is stored. `firstStored` is the condition that the token is
 * still the one just stored, and is absent when something may have stored one before.
 */
export type AfterRegister = (firstStored?: ConditionalBatchCondition) => Promise<void>;

const firstEnqueues = new WeakMap<RemoteActivityTaskRequest, ConditionalBatchCondition>();

/** Note that `request` is a first enqueue for as long as `pendingToken` holds. */
export function markFirstEnqueue(
  request: RemoteActivityTaskRequest,
  pendingToken: ConditionalBatchCondition | undefined,
): RemoteActivityTaskRequest {
  if (pendingToken !== undefined) firstEnqueues.set(request, pendingToken);
  return request;
}

/** What must still hold for `request` to be a first enqueue, or `undefined` when it may not be one. */
export function firstEnqueueCondition(
  request: RemoteActivityTaskRequest,
): ConditionalBatchCondition | undefined {
  return firstEnqueues.get(request);
}
