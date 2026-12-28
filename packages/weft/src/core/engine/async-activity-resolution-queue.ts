/**
 * The in-memory queue of async-activity resolutions that wait for a recovered workflow's replay to
 * reach their activity. What is stored lives in `async-activity-records.ts`.
 */
import type {
  PendingAsyncActivity,
  PendingAsyncActivityResolution,
} from './async-activity-records.ts';
import type { EngineInternals } from './internals.ts';

/**
 * True when a resolution cannot be delivered yet because inline replay has not
 * adopted the workflow generator (the post-recovery window).
 */
export function shouldBufferPendingAsyncActivityResolution(
  internals: EngineInternals,
  workflowId: string,
): boolean {
  return internals.inlineStrategy !== null && !internals.inlineStrategy.hasGenerator(workflowId);
}

/** Queue a resolution for delivery when replay reaches its token again. */
export function queuePendingAsyncActivityResolution(
  internals: EngineInternals,
  workflowId: string,
  resolution: PendingAsyncActivityResolution,
): void {
  internals.pendingAsyncActivityResolutions ??= new Map();
  const queued = internals.pendingAsyncActivityResolutions.get(workflowId) ?? [];
  queued.push(resolution);
  internals.pendingAsyncActivityResolutions.set(workflowId, queued);
}

/** Whether a resolution for this run of the activity already waits for replay to reach it. */
export function isAsyncActivityResolutionQueued(
  internals: EngineInternals,
  { workflowId, token, workflowExecutionToken }: PendingAsyncActivity,
): boolean {
  const queued = internals.pendingAsyncActivityResolutions?.get(workflowId) ?? [];
  return queued.some(
    (resolution) =>
      resolution.token === token && resolution.workflowExecutionToken === workflowExecutionToken,
  );
}

/** Take the queued resolution for `token`, if one is waiting. */
export function takePendingAsyncActivityResolution(
  internals: EngineInternals,
  workflowId: string,
  token: string,
): PendingAsyncActivityResolution | undefined {
  internals.pendingAsyncActivityResolutions ??= new Map();
  const queued = internals.pendingAsyncActivityResolutions.get(workflowId);
  if (queued === undefined) return undefined;
  const index = queued.findIndex((resolution) => resolution.token === token);
  if (index === -1) return undefined;
  const resolution = queued[index];
  if (resolution === undefined) return undefined;
  queued.splice(index, 1);
  if (queued.length === 0) {
    internals.pendingAsyncActivityResolutions.delete(workflowId);
  }
  return resolution;
}
