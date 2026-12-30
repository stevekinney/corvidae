/**
 * The names of a run's `model` workflows, and their removal with the run (COR-3669). A host that
 * sends a run's model step to a Worker starts the workflow of `BureauOptions.modelWorkflow` under
 * the ID and the tag given here, so a repeat of the step finds it, and so does the purge of the run.
 *
 * @module model-workflow
 */
import { sha256HexSync } from '@lostgradient/cryptography';
import type { RegistryAgnosticEngine } from '@lostgradient/weft';

/** The reserved workflow type `BureauOptions.modelWorkflow` is registered as. */
export const MODEL_WORKFLOW_TYPE = 'model';

/**
 * The ID of the `model` workflow of one step of a run. A run's own ID may hold a colon. The step
 * comes last and holds none, so no two steps of any runs share an ID.
 */
export function modelWorkflowId(runId: string, step: number): string {
  return `${MODEL_WORKFLOW_TYPE}:${runId}:${step}`;
}

/** The tag of every `model` workflow of a run: a hash, since a tag has a length limit. */
export function modelWorkflowTag(runId: string): string {
  return `model-run:${sha256HexSync(runId)}`;
}

/**
 * Removes every `model` workflow of a run, with its tasks and what was delivered of them. One that
 * has not ended is canceled first, since the run it answers is going. Rejects while any is still
 * stored, so that whoever purges the run tries again.
 */
export async function purgeModelWorkflows(
  engine: Pick<RegistryAgnosticEngine, 'list' | 'cancel' | 'purgeById' | 'get'> | undefined,
  runId: string,
): Promise<void> {
  if (engine === undefined) return;
  const filter = { type: MODEL_WORKFLOW_TYPE, tags: [modelWorkflowTag(runId)] };
  for (;;) {
    const { items } = await engine.list(filter);
    if (items.length === 0) return;
    for (const { id } of items) {
      await engine.cancel(id);
      if (!(await engine.purgeById(id)) && (await engine.get(id)) !== null)
        throw new Error(`The model workflow "${id}" was not purged and is still stored`);
    }
  }
}
