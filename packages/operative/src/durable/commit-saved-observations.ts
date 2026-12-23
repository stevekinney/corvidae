import type { SemanticObservation } from '../semantic-events';
import type { CheckpointStore } from './checkpoint-store';

/**
 * COR-3232 — once a durable run has settled, commits the observations of the steps its checkpoint
 * store holds. Only a step record read back from the store is known to be saved. Never awaited, and a
 * read that fails commits nothing: the run is over and telemetry decides nothing about it.
 */
export function commitSavedObservations(
  observation: SemanticObservation | undefined,
  checkpointStore: Pick<CheckpointStore, 'loadSteps'>,
  runId: string,
): void {
  if (observation === undefined) return;
  void (async () => {
    const records = await checkpointStore.loadSteps(runId);
    await observation.commit(records.map((record) => record.step));
  })().catch(() => {});
}
