import { proxyActivities } from '@temporalio/workflow';

import type { StepRequest, StepResult } from './activity';

export { runRecoverableOperation } from './failure-workflow';
export { runAgentLifecycle, runChildAgent, runScheduledInvocation } from './lifecycle-workflow';

export interface AgentStepScenario {
  readonly failAfterFirstToolCall: boolean;
  readonly maximumAttempts: 1 | 2;
}

/** The Workflow only coordinates steps and hands plain snapshots between Activities. */
export async function runAgentSteps(scenario: AgentStepScenario): Promise<string> {
  const { step } = proxyActivities<{ step(request: StepRequest): Promise<StepResult> }>({
    startToCloseTimeout: '5 minutes',
    retry: { maximumAttempts: scenario.maximumAttempts },
  });
  const first = await step({ failAfterFirstToolCall: scenario.failAfterFirstToolCall });
  const second = await step({ snapshot: first.snapshot });
  return second.text;
}
