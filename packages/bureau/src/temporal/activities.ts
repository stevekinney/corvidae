import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import {
  createAgent,
  executeValidator,
  projectValidatorResult,
  stopWhen,
  toJsonSafe,
  type RunResult,
  type Validator,
} from '@lostgradient/operative';
import { Context } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/client';
import { Conversation } from 'conversationalist';

import type {
  GoalValidationRequest,
  SessionActivities,
  SessionSeed,
  StepRequest,
  StoredRunResult,
} from './contract';

type AgentOptions = Parameters<typeof createAgent>[0];
type StepAgentOptions = Pick<AgentOptions, 'generate' | 'instructions' | 'toolbox'>;

export interface TemporalSessionActivityOptions {
  /** Load the named, pinned definition in the specified scope, or refuse the step. */
  readonly resolveAgent: (
    request: StepRequest,
    signal: AbortSignal,
  ) => StepAgentOptions | undefined | Promise<StepAgentOptions | undefined>;
  /** Load the exact validator revision in the attempt's authorized scope. */
  readonly resolveValidator?: (
    request: GoalValidationRequest,
    signal: AbortSignal,
  ) => Validator | undefined | Promise<Validator | undefined>;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function storeResult(result: RunResult, request: StepRequest): StoredRunResult {
  const { conversation, steps, error, schemaValidation, ...data } = result;
  return {
    ...data,
    conversation: conversation.current,
    steps: steps.map(({ conversation: _conversation, ...step }) => ({
      ...step,
      step: request.step,
      runId: request.executionId,
      results: step.results.map(({ result: rawValue, stream: _stream, ...settled }) => ({
        ...settled,
        result: toJsonSafe(rawValue),
      })),
    })),
    ...(error === undefined ? {} : { error: errorMessage(error) }),
    ...(schemaValidation === undefined
      ? {}
      : {
          schemaValidation: {
            success: schemaValidation.success,
            ...(schemaValidation.error === undefined
              ? {}
              : { error: errorMessage(schemaValidation.error) }),
          },
        }),
  };
}

function addPendingInput(request: StepRequest, instructions: StepAgentOptions['instructions']) {
  const { seed, pending } = request;
  if (pending.length === 0) return seed;
  const history =
    typeof seed === 'object' && 'conversation' in seed ? seed.conversation : undefined;
  const conversation = new Conversation(history);
  const append = (payload: Exclude<SessionSeed, { conversation: unknown }>) => {
    conversation.appendMessages({
      role: 'user',
      content:
        typeof payload === 'string'
          ? payload
          : payload.map((part) =>
              part.type === 'text' ? { type: 'text', text: part.text } : part,
            ),
    });
  };
  if (history === undefined) {
    if (typeof instructions === 'string') {
      conversation.appendMessages({ role: 'system', content: instructions });
    }
    if (typeof seed === 'string' || !('conversation' in seed)) append(seed);
  }
  for (const payload of pending) append(payload);
  return { conversation: conversation.current };
}

/** Register the certified single Operative step and its cancellation with a Temporal Worker. */
export function createTemporalSessionActivities({
  resolveAgent,
  resolveValidator,
}: TemporalSessionActivityOptions): SessionActivities {
  return {
    async bureauValidateGoalAttempt(request) {
      return runCancellableActivity(async (signal) => {
        const validator = await resolveValidator?.(request, signal);
        const { validator: pinned, goalId, attemptIndex } = request.attempt;
        if (
          validator?.identity.name !== pinned.name ||
          validator.identity.version !== pinned.version
        ) {
          throw ApplicationFailure.nonRetryable(
            'The pinned Bureau goal validator is unavailable.',
            'BUREAU_VALIDATOR_UNAVAILABLE',
          );
        }
        const conversation = new Conversation(request.result.conversation);
        const execution = await executeValidator(
          validator,
          {
            goalRunId: goalId,
            attemptId: request.attemptId,
            attemptIndex,
            principal: request.principal,
            history: [],
            result: {
              ...request.result,
              conversation,
              steps: request.result.steps.map((step) => ({ ...step, conversation })),
            },
          },
          signal,
          { runtime: createDefaultRuntimeServices() },
        );
        signal.throwIfAborted();
        return projectValidatorResult({ identity: pinned, ...execution });
      });
    },
    async bureauAgentStep(request) {
      return runCancellableActivity(async (signal) => {
        const definition = await resolveAgent(request, signal);
        if (definition === undefined) {
          throw ApplicationFailure.nonRetryable(
            'The pinned Bureau agent definition is unavailable.',
            'BUREAU_DEFINITION_UNAVAILABLE',
          );
        }
        const { generate } = definition;
        const agent = createAgent({
          ...definition,
          generate: (context) => generate({ ...context, step: request.step - 1 }),
          maximumSteps: 1,
          stopWhen: stopWhen.maximumSteps(1),
        });
        const input = addPendingInput(request, definition.instructions);
        const result = await agent
          .run(input, {
            agentName: request.agentName,
            signal,
          })
          .result();
        signal.throwIfAborted();
        const stored = storeResult(result, request);
        const last = stored.steps.at(-1);
        return {
          result: stored,
          finished: stored.error !== undefined || last === undefined || last.toolCalls.length === 0,
        };
      });
    },
  };
}

async function runCancellableActivity<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const context = Context.current();
  context.heartbeat();
  const pulse = setInterval(() => context.heartbeat(), 1000);
  try {
    return await run(context.cancellationSignal);
  } finally {
    clearInterval(pulse);
  }
}
