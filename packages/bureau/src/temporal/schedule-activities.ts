/**
 * COR-3185: the Activities of a repeating schedule's controller Workflow, which a Worker given
 * `schedules` registers through `createTemporalSessionActivities`.
 *
 * `bureauAdvanceSchedule` takes a step of the schedule with Weft's own schedule code, from the
 * record and the Workflow's time it is given. `bureauScheduledRunEnded` reads whether a Run has
 * ended, and `bureauAwaitScheduledRun` waits for one to end and answers how. A start is
 * `bureauStartScheduledRun`'s, as `bureau.execution.start` starts a Run, through the Worker's own
 * Temporal client, with the agent definition read at the start or the one the schedule pinned; an
 * occurrence its agent or its context refuses starts a Run that fails with Weft's reason. And
 * `bureauRecordScheduleOccurrence` hands what happened to an occurrence to the Bureau, through the
 * recorder the host gave the Worker.
 *
 * @module temporal/schedule-activities
 */

import { isFailureFinishReason } from '@lostgradient/operative';
import { Context } from '@temporalio/activity';
import { WorkflowFailedError, WorkflowNotFoundError } from '@temporalio/client';

import type { TemporalAgentDefinition } from './contract';
import { createTemporalBureauExecution, startScheduledRun } from './driver';
import type {
  ScheduleActivities,
  ScheduleOccurrenceRecord,
  ScheduledRunEnd,
} from './schedule-contract';
import { advanceSchedule } from './schedule-record';

/** A Run's reference, `<Workflow ID>@<Run ID>`. */
const runReferencePattern = /^(.+)@([0-9a-f-]{36})$/;

/** How often a wait for a Run's end tells the service it is still waiting. */
const AWAIT_HEARTBEAT_MILLISECONDS = 10_000;

/** The schedule options of a Worker (`createTemporalSessionActivities({ schedules })`). */
export interface TemporalScheduleWorkerOptions {
  /**
   * Hands the Bureau each thing that happened to an occurrence: an attempt, a skip, a miss, a fire
   * and how its Run ended, which the Bureau announces and records as Weft's engine does. Give it
   * `temporalScheduleRecorder(execution)` for the execution a Bureau in this process was built
   * with, or a function that reaches the Bureau. Each record names a key the Bureau records it
   * under once, so a record retried or replayed is recorded once.
   */
  readonly record: (record: ScheduleOccurrenceRecord) => Promise<void>;
  /**
   * The agent definition each occurrence runs, read when the occurrence starts, as a Weft-backed
   * Bureau reads its catalog at each fire: give it the host's `resolveAgent`. An occurrence of an
   * agent it does not know fails as Weft's fire fails. Left out, each occurrence runs the
   * definition the host pinned when the schedule named the agent.
   */
  readonly resolveAgent?: (
    name: string,
  ) => TemporalAgentDefinition | undefined | Promise<TemporalAgentDefinition | undefined>;
}

/** Refuses schedule options a Worker could not run every schedule Activity with. */
export function checkScheduleWorkerOptions(options: TemporalScheduleWorkerOptions | undefined) {
  if (options === undefined) return;
  // Weft announces every occurrence, so a Worker that would announce none is refused.
  if (typeof (options as Partial<TemporalScheduleWorkerOptions>).record !== 'function') {
    throw new TypeError("Repeating schedules need a recorder for Weft's occurrence notices.");
  }
}

/** How a Run that ended with `error` thrown by its result ended. */
async function endOfFailure(
  error: unknown,
  status: () => Promise<string | undefined>,
): Promise<ScheduledRunEnd> {
  if (error instanceof WorkflowFailedError || error instanceof WorkflowNotFoundError) {
    return (await status()) === 'CANCELLED' ? 'canceled' : 'failed';
  }
  throw error;
}

/** The Activities of a schedule controller. */
export function createScheduleActivities(
  options: TemporalScheduleWorkerOptions,
): ScheduleActivities {
  const { record, resolveAgent } = options;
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
    async bureauAwaitScheduledRun({ runId }) {
      const reference = runReferencePattern.exec(runId);
      const workflowId = reference?.[1];
      const executionRunId = reference?.[2];
      if (workflowId === undefined || executionRunId === undefined) return 'failed';
      const context = Context.current();
      const handle = context.client.workflow.getHandle(workflowId, executionRunId);
      context.heartbeat();
      const beat = setInterval(() => context.heartbeat(), AWAIT_HEARTBEAT_MILLISECONDS);
      try {
        // The wait ends with the Run, or when the service cancels this attempt.
        const result: unknown = await Promise.race([handle.result(), context.cancelled]);
        const finishReason =
          typeof result === 'object' && result !== null && 'finishReason' in result
            ? result.finishReason
            : undefined;
        // As Weft reads a fire's terminal event: a failing finish reason is a failed fire.
        return isFailureFinishReason(finishReason) ? 'failed' : 'completed';
      } catch (error) {
        return await endOfFailure(error, async () => {
          try {
            const description = await handle.describe();
            return description.status.name;
          } catch {
            return undefined;
          }
        });
      } finally {
        clearInterval(beat);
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
      const started = await startScheduledRun(driver, {
        scheduleId: start.scheduleId,
        agentName: run.agentName,
        input: run.input,
        principal: start.principal,
        commandId: start.commandId,
        manual: start.occurrence === undefined,
        ...(run.renamedSessionAgentName === undefined
          ? {}
          : { renamedSessionAgentName: run.renamedSessionAgentName }),
        ...(run.sessionId === undefined ? {} : { contextId: run.sessionId }),
        ...(run.continueChat === true && run.chatCommandId !== undefined
          ? { chatCommandId: run.chatCommandId }
          : {}),
      });
      if (started.status === 'unknown') {
        // The start may have happened; the retry finds it by its command.
        throw new Error('The scheduled start was not confirmed', { cause: started.cause });
      }
      return {
        outcome: 'started',
        runId: started.runId,
        sessionId: started.sessionId,
        unstartable: started.unstartable,
      };
    },
    bureauRecordScheduleOccurrence: (occurrence) => record(occurrence),
  };
}
