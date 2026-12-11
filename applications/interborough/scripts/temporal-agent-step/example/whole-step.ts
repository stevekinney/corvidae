import {
  createAgent,
  stopWhen,
  type AgentInput,
  type CreateAgentOptions,
} from '@lostgradient/operative';
import type { ConversationHistory } from 'conversationalist';

export interface StepSnapshot {
  readonly version: 1;
  readonly conversation: ConversationHistory;
}

export interface StepResult {
  readonly snapshot: StepSnapshot;
  readonly text: string;
}

/** Commit a single Operative generate-and-tools step through the Temporal Activity result. */
export async function runOperativeStep(
  options: CreateAgentOptions,
  input: AgentInput,
): Promise<StepResult> {
  const agent = createAgent({
    ...options,
    maximumSteps: 1,
    stopWhen: stopWhen.maximumSteps(1),
  });
  const result = await agent.run(input).result();
  if (result.steps.length !== 1 || result.error !== undefined) {
    throw new Error('The agent did not complete exactly one step.', { cause: result.error });
  }
  return {
    snapshot: { version: 1, conversation: result.conversation.current },
    text: result.content,
  };
}
