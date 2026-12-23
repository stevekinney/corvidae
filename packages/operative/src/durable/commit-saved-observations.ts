import type { SemanticObservation } from '../semantic-events';
import type { CheckpointStore } from './checkpoint-store';

/**
 * COR-3232 — once a durable run has settled, commits the observations of the steps its checkpoint
 * store holds. Only a step record read back from the store is known to be saved. Never awaited: the
 * run is over and telemetry decides nothing about it. The exporter's `flush` waits for it, and a read
 * that fails is counted there.
 */
export function commitSavedObservations(
  observation: SemanticObservation | undefined,
  checkpointStore: Pick<CheckpointStore, 'loadSteps'>,
  runId: string,
): void {
  observation?.commit(async () => {
    const records = await checkpointStore.loadSteps(runId);
    return records.map((record) => record.step);
  });
}
