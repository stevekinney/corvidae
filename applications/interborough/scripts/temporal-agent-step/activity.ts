import { createAgent, stopWhen } from '@lostgradient/operative';
import { activityInfo } from '@temporalio/activity';
import { createTool, createToolbox } from 'armorer';
import type { ConversationHistory } from 'conversationalist';
import { z } from 'zod';

export const LOST_STEP_RESULT = 'Fixture lost the Activity result after the tool executed.';

interface StepSnapshot {
  readonly version: 1;
  readonly conversation: ConversationHistory;
}

export interface StepRequest {
  readonly snapshot?: StepSnapshot;
  readonly failAfterFirstToolCall?: boolean;
  readonly value?: string;
}

export interface StepResult {
  readonly snapshot: StepSnapshot;
  readonly text: string;
}

/** Runs one ordinary Operative step on the Activity host and returns a JSON checkpoint. */
export async function agentStep(
  request: StepRequest,
  recordEffect: (info: ReturnType<typeof activityInfo>) => void,
): Promise<StepResult> {
  const info = activityInfo();
  const store = createTool({
    name: 'store_fixture',
    description: 'Store the synthetic fixture value.',
    input: z.object({ value: z.string() }),
    execute: async ({ value }) => {
      recordEffect(info);
      return `stored:${value}`;
    },
  });
  const agent = createAgent({
    maximumSteps: 1,
    stopWhen: stopWhen.maximumSteps(1),
    toolbox: createToolbox([store]),
    generate: async ({ conversation }) => {
      const result = conversation.getMessages().find((message) => message.role === 'tool-result');
      if (result === undefined) {
        return {
          content: '',
          toolCalls: [{ name: store.name, arguments: { value: request.value ?? 'fixture' } }],
        };
      }
      const value = result.toolResult?.content;
      if (typeof value !== 'string')
        throw new Error('The checkpoint lost the synthetic tool result.');
      return { content: `Resumed with ${value}`, toolCalls: [] };
    },
  });
  const input =
    request.snapshot === undefined
      ? 'Store the fixture value.'
      : { conversation: request.snapshot.conversation };
  const result = await agent.run(input).result();
  if (result.steps.length !== 1 || result.error !== undefined) {
    throw new Error('The agent did not complete exactly one step.', { cause: result.error });
  }
  if (request.failAfterFirstToolCall && info.attempt === 1) {
    throw new Error(LOST_STEP_RESULT);
  }
  return {
    snapshot: { version: 1, conversation: result.conversation.current },
    text: result.content,
  };
}
