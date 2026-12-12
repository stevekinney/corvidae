/**
 * The in-process half of a worker-version pin (COR-3120).
 *
 * A run bound to a deployment build routes its remote activities to that build, but under
 * `workflowExecutionMode: 'inline'` its body runs the definition this engine has registered. This
 * guard refuses a run whose registered revision differs from the revision its bound build declares,
 * before any workflow code runs. It reads only the engine's own state and the run's binding: no
 * write, and awaits only a queued catalog install, so a refusal leaves the run exactly as it was.
 *
 * @module core/engine/pinned-revision-guard
 */

import type { WorkflowWorkerBinding } from '../../worker/versioning-policy.ts';
import type { WorkflowState } from '../types.ts';
import { ensureWorkflowCatalogReady } from './catalog-readiness.ts';
import type { Engine } from './index.ts';
import type { EngineInternals } from './internals.ts';
import { PinnedWorkflowRevisionDivergedError } from './revision-errors.ts';

/**
 * Throw {@link PinnedWorkflowRevisionDivergedError} when this engine runs workflow bodies in
 * process and `binding` names a revision other than `registeredRevision`. A run with no binding, an
 * engine that does not run bodies in process (`'worker'`, `'realm'`) pass. The revision is always a
 * known one: a caller that has none yet waits for it first (see
 * {@link assertResumedRunMatchesWorkerBinding}), since an unknown revision is not a match.
 */
export function assertRegisteredRevisionMatchesWorkerBinding(
  internals: EngineInternals,
  workflowId: string,
  binding: WorkflowWorkerBinding | undefined,
  registeredRevision: string,
): void {
  if (internals.inlineStrategy === null || binding === undefined) return;
  if (registeredRevision === binding.workflowRevision) return;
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
 * The revision this engine will run for `type`, never an unpopulated one. The cache is empty for a
 * type registered after construction until the queued catalog install drains, so an empty entry
 * means "not known yet", not "matches": wait for the install, then read it again.
 */
async function registeredRevisionOf(internals: EngineInternals, type: string): Promise<string> {
  const cached = internals.registeredCatalogRevisions.get(type);
  if (cached !== undefined) return cached;
  await ensureWorkflowCatalogReady(internals.engine as unknown as Engine);
  const installed = internals.registeredCatalogRevisions.get(type);
  if (installed !== undefined) return installed;
  throw new Error(
    `Cannot compare the pinned revision of a "${type}" run: no catalog revision is registered ` +
      'for the type, even after the catalog install drained.',
  );
}

/**
 * {@link assertRegisteredRevisionMatchesWorkerBinding} for a stored run about to be resumed. The
 * revision this engine will run is the one the resolver resolved for a dynamic source, and for an
 * eager type (which the resolver resolves to no revision) the revision this process registered,
 * waiting for its catalog install when that is still queued. Called before anything is written, so
 * a refusal is not a failure of the run.
 */
export async function assertResumedRunMatchesWorkerBinding(
  internals: EngineInternals,
  state: WorkflowState,
  resolvedRevision: string | undefined,
): Promise<void> {
  const binding = state.workerBinding?.current;
  if (binding === undefined || internals.inlineStrategy === null) return;
  assertRegisteredRevisionMatchesWorkerBinding(
    internals,
    state.id,
    binding,
    resolvedRevision ?? (await registeredRevisionOf(internals, state.type)),
  );
}

/**
 * Whether {@link assertResumedRunMatchesWorkerBinding} would refuse `state`, for a caller that
 * stands aside instead of throwing, as a delayed-start timer fire does.
 */
export async function resumedRunDivergesFromWorkerBinding(
  internals: EngineInternals,
  state: WorkflowState,
): Promise<boolean> {
  try {
    await assertResumedRunMatchesWorkerBinding(internals, state, undefined);
    return false;
  } catch (error) {
    if (error instanceof PinnedWorkflowRevisionDivergedError) return true;
    throw error;
  }
}
