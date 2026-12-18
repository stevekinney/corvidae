/**
 * COR-3185: the Activities of a repeating schedule's controller Workflow, which every Worker from
 * schedules registers through `createTemporalSessionActivities`.
 *
 * `bureauAdvanceSchedule` takes a step of the schedule with Weft's own schedule code, from the
 * record and the Workflow's time it is given. `bureauScheduledRunEnded` reads whether a Run has
 * ended, and `bureauStartScheduledRun` starts an occurrence's Run as `bureau.execution.start`
 * does, through the Worker's own Temporal client, with the agent definition read at the start or
 * the one the schedule pinned.
 *
 * @module temporal/schedule-activities
 */

import { Context } from '@temporalio/activity';
import { WorkflowNotFoundError } from '@temporalio/client';

import { BureauError } from '../bureau-errors';
import type { TemporalAgentDefinition } from './contract';
import { createTemporalBureauExecution, startScheduledRun } from './driver';
import type { ScheduleActivities } from './schedule-contract';
import { advanceSchedule } from './schedule-record';

/** A Run's reference, `<Workflow ID>@<Run ID>`. */
const runReferencePattern = /^(.+)@([0-9a-f-]{36})$/;

/** The Activities of a schedule controller; `resolveAgent` reads each occurrence's definition. */
export function createScheduleActivities(
  resolveAgent?: (
    name: string,
  ) => TemporalAgentDefinition | undefined | Promise<TemporalAgentDefinition | undefined>,
): ScheduleActivities {
  return {
    bureauAdvanceSchedule: (request) => Promise.resolve(advanceSchedule(request)),
    async bureauScheduledRunEnded({ runId }) {
      const reference = runReferencePattern.exec(runId);
      const workflowId = reference?.[1];
      const executionRunId = reference?.[2];
      if (workflowId === undefined || executionRunId === undefined) return true;
      const handle = Context.current().client.workflow.getHandle(workflowId, executionRunId, {
        followRuns: false,
      });
      try {
        const description = await handle.describe();
        return description.status.name !== 'RUNNING';
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return true;
        throw error;
      }
    },
    async bureauStartScheduledRun(start) {
      const { run } = start;
      const driver = createTemporalBureauExecution({
        client: Context.current().client,
        taskQueue: start.taskQueue,
        // The agent as it is now, as Weft's fire reads its catalog, or as the schedule pinned it.
        resolveAgent: (name) =>
          name !== run.agentName
            ? undefined
            : resolveAgent === undefined
              ? run.definition
              : resolveAgent(name),
      })(start.scope);
      try {
        const started = await startScheduledRun(
          driver,
          {
            agentName: run.agentName,
            input: run.input,
            principal: start.principal,
            commandId: start.commandId,
            ...(run.sessionId === undefined ? {} : { contextId: run.sessionId }),
          },
          start.scheduleId,
        );
        switch (started.status) {
          case 'admitted':
            return {
              outcome: 'started',
              runId: started.reference.run.id,
              sessionId: started.reference.session.id,
            };
          case 'unknown':
            // The start may have happened; the retry finds it by its command.
            throw new Error('The scheduled start was not confirmed', { cause: started.cause });
          default:
            return { outcome: 'not-started', reason: `The scheduled run is ${started.status}` };
        }
      } catch (error) {
        // A refusal Bureau raises, such as an archived context, holds on every retry.
        if (error instanceof BureauError) return { outcome: 'not-started', reason: error.message };
        throw error;
      }
    },
  };
}
