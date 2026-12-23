import {
  createAgent,
  stopWhen,
  type AgentInput,
  type CreateAgentOptions,
} from '@lostgradient/operative';
import type { ConversationHistory } from 'conversationalist';

import type { ToolArguments } from './approval-contract';

export interface StepSnapshot {
  readonly version: 1;
  readonly conversation: ConversationHistory;
}

export interface PendingCall {
  readonly callId: string;
  readonly toolName: string;
  readonly arguments: ToolArguments;
}

export interface StepResult {
  readonly snapshot: StepSnapshot;
  readonly text: string;
  /** A call the step proposed and did not run, because it needs approval. */
  readonly pending?: PendingCall;
}

/** Commit a single Operative generate-and-tools step through the Temporal Activity result. */
export async function runOperativeStep(
  options: CreateAgentOptions,
  input: AgentInput,
): Promise<StepResult> {
  const agent = createAgent({
    ...options,
    maximumSteps: 1,
    stopWhen: [stopWhen.pendingApproval(), stopWhen.maximumSteps(1)],
  });
  const result = await agent.run(input).result();
  if (result.steps.length !== 1 || result.error !== undefined) {
    throw new Error('The agent did not complete exactly one step.', { cause: result.error });
  }
  const pending = result.steps[0]?.results.find((outcome) => outcome.pendingApproval);
  const call = pending?.pendingApproval;
  return {
    snapshot: { version: 1, conversation: result.conversation.current },
    text: result.content,
    ...(call === undefined
      ? {}
      : {
          pending: {
            callId: call.callId,
            toolName: call.toolName,
            // The tool's own input schema already validated these arguments.
            arguments: call.arguments as unknown as ToolArguments,
          },
        }),
  };
}
