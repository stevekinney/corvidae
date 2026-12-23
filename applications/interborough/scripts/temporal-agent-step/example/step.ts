import type { CreateAgentOptions } from '@lostgradient/operative';
import { ApplicationFailure } from '@temporalio/client';
import { resolveToolResult } from 'conversationalist';

import type { ExampleStep } from './deployment';
import { runOperativeStep } from './whole-step';

/** The step Activity for one pinned definition. */
export function createStep(revision: string, define: () => CreateAgentOptions): ExampleStep {
  return async ({ definition, input }) => {
    if (definition !== revision) {
      throw ApplicationFailure.nonRetryable(
        'The pinned agent definition is unavailable.',
        'UnknownDefinition',
      );
    }
    if ('prompt' in input) return runOperativeStep(define(), input.prompt);
    const { snapshot, toolResult } = input;
    if (snapshot.version !== 1) {
      throw ApplicationFailure.nonRetryable(
        'The agent checkpoint version is unsupported.',
        'UnknownCheckpointVersion',
      );
    }
    const conversation =
      toolResult === undefined
        ? snapshot.conversation
        : resolveToolResult(snapshot.conversation, toolResult.callId, {
            ...toolResult,
            outcome: 'success',
          });
    return runOperativeStep(define(), { conversation });
  };
}
