import type { WorkflowStatus } from './core/types/identity.ts';

/** The statuses of a run that still needs the host's alarm to make progress. */
const OPEN_RUN_STATUSES: readonly WorkflowStatus[] = ['pending', 'running'];

/** Whether any run is still open: a pending run has not started yet and needs the alarm too. */
export async function hasOpenRuns(
  list: (filter: { status: WorkflowStatus[] }) => Promise<{ items: readonly unknown[] }>,
): Promise<boolean> {
  const open = await list({ status: [...OPEN_RUN_STATUSES] });
  return open.items.length > 0;
}
