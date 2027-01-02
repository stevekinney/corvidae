/**
 * The engine of a run that this host starts.
 *
 * A host that closes stops its runs, which cancels their workflows. Another host may have taken one
 * of them by then, when this one stalled past its claim and has not noticed: that run goes on there.
 */
import type { ConditionalCancelWorkflowResult, Engine } from '@lostgradient/weft';

/** Why a run was aborted whose host closes. */
export const HOST_CLOSES_REASON = 'Bureau disposed';

type AnyEngine = Pick<Engine, 'cancel' | 'claimHolder' | 'get'>;

/** Cancels a workflow, and leaves one that another live host has to it. */
async function cancelUnlessTaken(
  engine: AnyEngine,
  workflowId: string,
): Promise<ConditionalCancelWorkflowResult> {
  let refused: string | undefined;
  for (;;) {
    const claim = await engine.claimHolder(workflowId);
    // Without a claim that reads, no other host is known to have it.
    if (claim === undefined) return engine.cancel(workflowId);
    if (claim.heldByAnyProcess && !claim.heldByThisProcess)
      return { workflowId, status: 'changed' };
    const workflow = await engine.get(workflowId);
    if (workflow === null) return engine.cancel(workflowId);
    const expected = { status: workflow.status, claimEpoch: claim.epoch };
    const outcome = await engine.cancel(workflowId, { expected });
    const tried = JSON.stringify(expected);
    if (outcome.status !== 'changed' || tried === refused) return outcome;
    refused = tried;
  }
}

/** `engine`, whose `cancel` leaves a run to the host that took it once `closing` says so. */
export function engineForStartedRuns<Started extends AnyEngine>(
  engine: Started,
  closing: () => boolean,
): Started {
  return new Proxy(engine, {
    get(target, property) {
      if (property === 'cancel') {
        return (workflowId: string) =>
          closing() ? cancelUnlessTaken(target, workflowId) : target.cancel(workflowId);
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
}
