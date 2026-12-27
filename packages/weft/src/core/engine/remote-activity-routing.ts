/**
 * Which workflows' Activities a remote-mode engine enqueues (COR-3668).
 *
 * `activityExecution: { mode: 'remote' }` enqueues every workflow type's Activities, unless its
 * `workflowTypes` names the ones it may. Everything that behaves differently for a remote Activity
 * asks {@link runsActivitiesRemotely}, so a type that is not named keeps the per-attempt timeout
 * and the completion receipts a host-run Activity has, and is not only dispatched on the host.
 */

import type { ActivityExecutionOptions } from '../types.ts';
import type { EngineInternals } from './internals.ts';

/**
 * The workflow types a remote-mode engine enqueues for, or `undefined` when it enqueues for all of
 * them. Throws on a list that names nothing: an empty list would run every Activity on the host
 * while the engine says it is remote, and an empty name can match no workflow.
 */
export function resolveRemoteActivityWorkflowTypes(
  activityExecution: ActivityExecutionOptions | undefined,
): ReadonlySet<string> | undefined {
  if (activityExecution?.mode !== 'remote' || activityExecution.workflowTypes === undefined) {
    return undefined;
  }
  const workflowTypes = new Set(activityExecution.workflowTypes);
  if (workflowTypes.size === 0) {
    throw new Error(
      'options.activityExecution.workflowTypes must name at least one workflow type when provided; ' +
        'leave it out to enqueue the Activities of every type',
    );
  }
  for (const workflowType of workflowTypes) {
    if (typeof workflowType !== 'string' || workflowType.trim() === '') {
      throw new Error('options.activityExecution.workflowTypes must not hold an empty name');
    }
  }
  return workflowTypes;
}

/**
 * Whether `ctx.run()` in this workflow enqueues its Activity. A workflow whose type this process
 * has not recorded counts as remote: its dispatch then fails and says so, where running it here
 * could run on the host an Activity that was meant for a Worker.
 */
export function runsActivitiesRemotely(internals: EngineInternals, workflowId: string): boolean {
  if (!internals.remoteActivityBroker) return false;
  const workflowTypes = internals.remoteActivityWorkflowTypes;
  if (workflowTypes === undefined) return true;
  const identity = internals.workflowTypeByWorkflowId.get(workflowId);
  return identity === undefined || workflowTypes.has(identity.type);
}
