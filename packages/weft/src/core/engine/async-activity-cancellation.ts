/**
 * The failure of a deferred activity whose task the server cancelled, because someone asked it to.
 * Passed to `failAsyncActivity`, it is recorded as a cancellation, as the durable record of the
 * same task says, rather than as the failure of the application's own code, and no retry policy
 * runs the activity again.
 *
 * A worker that answers `cancelled` unasked, and an in-process activity that throws an
 * `AbortError`, are not this: they stay retryable.
 *
 * @module core/engine/async-activity-cancellation
 */
import type { OperationOutcome } from '../types.ts';

export class AsyncActivityCancelledError extends Error {}

export function asyncActivityFailureCategory(error: unknown): 'application' | 'cancellation' {
  return error instanceof AsyncActivityCancelledError ? 'cancellation' : 'application';
}

/**
 * The thrown reason of a recorded outcome, which keeps only its message and category. A deferred
 * activity is recorded as cancelled only when it failed with {@link AsyncActivityCancelledError},
 * so a recovered workflow is thrown the same class as a running one.
 */
export function recordedCancellationReason(outcome: OperationOutcome): {
  originalReason?: { value: AsyncActivityCancelledError };
} {
  return outcome.status === 'failed' && outcome.failureCategory === 'cancellation'
    ? { originalReason: { value: new AsyncActivityCancelledError(outcome.error) } }
    : {};
}
