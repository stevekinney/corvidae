/**
 * The workflow types `createRunEngine` reserves on a Bureau's engine: the durable agent run, the
 * heartbeat tick, the durable goal, the model call, and the schedule tick that records what the
 * Bureau's scheduler did. The goal and the model call are registered only when the host gives their
 * workflow, and stay reserved when it does not. Only the Bureau starts them, with the owner, agent,
 * and validator checks its own operations make, so a caller that starts one through the engine's
 * schedule operations skips those checks.
 *
 * This module imports nothing, so a browser can read the list through the package's
 * `./run-engine-workflow-types` export without taking in the rest of the package. The engine builds
 * its registry from {@link RUN_ENGINE_WORKFLOW_TYPE}, so a type added to it is reserved and has a
 * place in the registry by one edit, and a registered type left out of it does not compile.
 *
 * @module run-engine-workflow-types
 */

/** Each reserved workflow type, by the name the engine knows it by. */
export const RUN_ENGINE_WORKFLOW_TYPE = {
  agentRun: 'agentRun',
  durableHeartbeatTick: 'durableHeartbeatTick',
  goalRun: 'goalRun',
  model: 'model',
  scheduleTick: 'scheduleTick',
} as const;

/** One of the types `createRunEngine` reserves. */
export type RunEngineWorkflowType =
  (typeof RUN_ENGINE_WORKFLOW_TYPE)[keyof typeof RUN_ENGINE_WORKFLOW_TYPE];

/** Every type `createRunEngine` reserves, which a host that schedules by type keeps to itself. */
export const RUN_ENGINE_WORKFLOW_TYPES: readonly RunEngineWorkflowType[] =
  Object.values(RUN_ENGINE_WORKFLOW_TYPE);

/** Whether `workflowType` is one of {@link RUN_ENGINE_WORKFLOW_TYPES}. */
export function isRunEngineWorkflowType(
  workflowType: string,
): workflowType is RunEngineWorkflowType {
  return (RUN_ENGINE_WORKFLOW_TYPES as readonly string[]).includes(workflowType);
}
