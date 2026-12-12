/**
 * The in-process half of a worker-version pin (COR-3120).
 *
 * A run bound to a deployment build routes its remote activities to that build, but under
 * `workflowExecutionMode: 'inline'` its body runs the definition this engine has registered. This
 * guard refuses a run whose registered revision differs from the revision its bound build declares,
 * before any workflow code runs. It reads only the engine's own state and the run's binding: no
 * `await`, no write, so a refusal leaves the run exactly as it was.
 *
 * @module core/engine/pinned-revision-guard
 */

import type { WorkflowWorkerBinding } from '../../worker/versioning-policy.ts';
import type { WorkflowState } from '../types.ts';
import type { EngineInternals } from './internals.ts';
import { PinnedWorkflowRevisionDivergedError } from './revision-errors.ts';

/**
 * Throw {@link PinnedWorkflowRevisionDivergedError} when this engine runs workflow bodies in
 * process and `binding` names a revision other than `registeredRevision`. A run with no binding, an
 * engine that does not run bodies in process (`'worker'`, `'realm'`), and a registered revision
 * that is not known yet (the eager recovery check refuses that one) pass.
 */
export function assertRegisteredRevisionMatchesWorkerBinding(
  internals: EngineInternals,
  workflowId: string,
  binding: WorkflowWorkerBinding | undefined,
  registeredRevision: string | undefined,
): void {
  if (internals.inlineStrategy === null || binding === undefined) return;
  if (registeredRevision === undefined || registeredRevision === binding.workflowRevision) return;
  throw new PinnedWorkflowRevisionDivergedError({
    workflowId,
    workflowType: binding.workflowType,
    boundRevision: binding.workflowRevision,
    registeredRevision,
    deploymentName: binding.deploymentName,
    buildId: binding.buildId,
  });
}

/**
 * {@link assertRegisteredRevisionMatchesWorkerBinding} for a stored run about to be resumed. The
 * revision this engine will run is the one the resolver resolved for a dynamic source, and for an
 * eager type (which the resolver resolves to no revision) the revision this process registered.
 * Called before anything is written, so a refusal is not a failure of the run.
 */
export function assertResumedRunMatchesWorkerBinding(
  internals: EngineInternals,
  state: WorkflowState,
  resolvedRevision: string | undefined,
): void {
  const binding = state.workerBinding?.current;
  if (binding === undefined) return;
  assertRegisteredRevisionMatchesWorkerBinding(
    internals,
    state.id,
    binding,
    resolvedRevision ?? internals.registeredCatalogRevisions.get(state.type),
  );
}

/**
 * Whether {@link assertResumedRunMatchesWorkerBinding} would refuse `state`, for a caller that
 * stands aside instead of throwing, as a delayed-start timer fire does.
 */
export function resumedRunDivergesFromWorkerBinding(
  internals: EngineInternals,
  state: WorkflowState,
): boolean {
  try {
    assertResumedRunMatchesWorkerBinding(internals, state, undefined);
    return false;
  } catch (error) {
    if (error instanceof PinnedWorkflowRevisionDivergedError) return true;
    throw error;
  }
}
