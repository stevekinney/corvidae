/** Admission fences for workflow writes that name saved file agents. */

import { BureauError } from './bureau-errors.ts';
import type { AgentIdRenameStore } from './agent-id-rename-store.ts';
import type { HookScope } from './hooks/hook-types.ts';
import type { WorkflowFileDefinition } from './workflow-file.ts';

function referencedAgents(definition: WorkflowFileDefinition): Set<string> {
  const agents = new Set<string>();
  if (definition['agent'] !== undefined) agents.add(definition['agent']);
  for (const step of definition['steps']) {
    if (step['kind'] !== 'activity' || step['handler'] !== 'agent') continue;
    const input = step['input'];
    if (typeof input !== 'object' || input === null || Array.isArray(input)) continue;
    const agent = (input as Record<string, unknown>)['agent'];
    if (typeof agent === 'string') agents.add(agent);
  }
  return agents;
}

/** Acquires and releases every source-write fence a workflow definition needs. */
export async function admitSavedAgentWorkflowWrites(
  store: AgentIdRenameStore,
  definition: WorkflowFileDefinition,
  nextScheduleId: () => string,
): Promise<() => Promise<void>> {
  const admissions: Array<() => Promise<void>> = [];
  try {
    for (const agentName of referencedAgents(definition)) {
      const write = { agentName, scheduleId: nextScheduleId() };
      await store.beginSourceWrite(write);
      admissions.push(async () => {
        await store.finishSourceWrite(write);
      });
    }
    return async () => {
      for (const release of admissions.toReversed()) await release();
    };
  } catch (error) {
    for (const release of admissions.toReversed()) await release();
    throw new BureauError(
      'An agent identifier is changing. Retry the workflow write after it completes.',
      'CONFLICT',
    );
  }
}

/** Acquires the source-write fence for an agent-scoped hook. */
export async function admitSavedAgentHookWrite(
  store: AgentIdRenameStore,
  scope: HookScope | undefined,
  nextScheduleId: () => string,
): Promise<() => Promise<void>> {
  if (scope?.kind !== 'agent') return async () => undefined;
  const write = { agentName: scope.id, scheduleId: nextScheduleId() };
  try {
    await store.beginSourceWrite(write);
  } catch {
    throw new BureauError(
      'An agent identifier is changing. Retry the hook write after it completes.',
      'CONFLICT',
    );
  }
  return async () => {
    await store.finishSourceWrite(write);
  };
}
