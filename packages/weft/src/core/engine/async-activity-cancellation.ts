/**
 * The failure of a deferred activity whose task the server cancelled. Passed to
 * `failAsyncActivity`, it is recorded as a cancellation, as the durable record of the same task
 * says, rather than as the failure of the application's own code.
 *
 * @module core/engine/async-activity-cancellation
 */
export class AsyncActivityCancelledError extends Error {}

export function asyncActivityFailureCategory(error: unknown): 'application' | 'cancellation' {
  return error instanceof AsyncActivityCancelledError ? 'cancellation' : 'application';
}
