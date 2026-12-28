import type { WorkflowCancelledEvent } from '../../core/events.ts';
import { getEndedRun } from '../../core/events/workflow-event-generation.ts';
import { getWorkflowIdFromEvent } from '../../core/events/workflow-event-id.ts';
import type { ServeOptions } from '../index.ts';
import type { ServerContext } from './context.ts';
import { cancelTask } from './task-dispatch.ts';
import { currentTaskHold, isOfAnotherRun } from './task-holds.ts';

/**
 * Cancel the tasks that Workers hold for a run that was canceled. The ID can be started again before
 * the event arrives, or before a cancellation reads the ledger: a task is then the new run's, and so
 * is its entry in the index.
 */
export function cancelTasksOfCancelledRun(
  context: ServerContext,
  options: ServeOptions,
  event: WorkflowCancelledEvent,
): void {
  const workflowId = getWorkflowIdFromEvent(event);
  if (!workflowId) return;

  const operationIds = context.workflowOperations.get(workflowId);
  if (operationIds === undefined) return;

  const endedRun = getEndedRun(event);
  for (const operationId of operationIds) {
    const hold = currentTaskHold(context, operationId);
    const ofRun = endedRun === undefined ? hold : { workflowExecutionToken: endedRun };
    if (ofRun !== undefined && hold !== undefined && isOfAnotherRun(hold, ofRun)) continue;
    operationIds.delete(operationId);
    context.operationToWorkflow.delete(operationId);
    void cancelTask(context, options, operationId, 'Workflow cancelled', ofRun).catch(
      (error: unknown) => {
        console.error(
          `[weft] Failed to propagate workflow cancellation to task "${operationId}":`,
          error,
        );
      },
    );
  }
  if (operationIds.size === 0) context.workflowOperations.delete(workflowId);
}
