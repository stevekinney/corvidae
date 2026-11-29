import type {
  OpenAIChatCompletion,
  OpenAIChatCompletionChunk,
  OpenAIClient,
  OpenAIStreamingClient,
} from '@lostgradient/operative-openai';
import type {
  MockOpenAIClient,
  MockOpenAIStreamingClient,
} from '@lostgradient/operative-openai/testing';
import {
  createMockOpenAIClient,
  createMockOpenAIStreamingClient,
} from '@lostgradient/operative-openai/testing';
import type { Effort } from '@lostgradient/operative/provider-kit';

import type {
  OpenRouterChatCompletion,
  OpenRouterChatCompletionChunk,
} from '../src/openrouter-types.ts';

/** A mock whose recorded request bodies are read as plain records, since OpenRouter adds fields to OpenAI's. */
type Recording<Mock> = Omit<Mock, '_calls'> & { _calls: Array<Record<string, unknown>> };

/** A mock client that returns the queued OpenRouter completions and records each request. */
export function createMockOpenRouterClient(
  responses: readonly OpenRouterChatCompletion[],
  errors: Error[] = [],
): Recording<MockOpenAIClient> {
  return createMockOpenAIClient(
    responses as unknown as OpenAIChatCompletion[],
    errors,
  ) as unknown as Recording<MockOpenAIClient>;
}

/** A mock streaming client that yields the queued OpenRouter chunk sequences and records each request. */
export function createMockOpenRouterStreamingClient(
  chunkSequences: readonly (readonly OpenRouterChatCompletionChunk[])[],
  errors: Error[] = [],
  options?: { errorAfterEvents?: number },
): Recording<MockOpenAIStreamingClient> {
  return createMockOpenAIStreamingClient(
    chunkSequences as unknown as OpenAIChatCompletionChunk[][],
    errors,
    options,
  ) as unknown as Recording<MockOpenAIStreamingClient>;
}

/** A steering state that asks for `effort` and nothing else. */
export function steeringFor(effort: Effort) {
  return { effort, paused: false, configVersion: 0 };
}

/** A mock typed as the client one definition configuration injects: it has to serve both paths. */
export function asBothClients(
  client:
    | ReturnType<typeof createMockOpenRouterClient>
    | ReturnType<typeof createMockOpenRouterStreamingClient>,
): OpenAIClient & OpenAIStreamingClient {
  return client as unknown as OpenAIClient & OpenAIStreamingClient;
}

/**
 * An error shaped as the OpenAI SDK throws it for an HTTP failure: `status`, and OpenRouter's
 * `error` body.
 */
export function statusError(status: number, message: string): Error {
  return Object.assign(new Error(`${status} ${message}`), {
    status,
    error: { code: status, message },
  });
}
