/**
 * Type-level regression test: in plan mode the injected client is typed as a streaming one, because
 * the plan endpoint answers only a stream; a client that can only answer a whole response is refused.
 */
import type {
  OpenAIResponsesClient,
  OpenAIResponsesStreamingClient,
} from './openai-responses-types.ts';
import { createOpenAIResponsesProvider } from './openai-responses.ts';

export const planClientIsStreaming = (client: OpenAIResponsesStreamingClient) =>
  createOpenAIResponsesProvider({ model: 'gpt-5', token: () => 'token', client });

export const planRefusesAWholeOnlyClient = (client: OpenAIResponsesClient) =>
  // @ts-expect-error a plan request always streams
  createOpenAIResponsesProvider({ model: 'gpt-5', token: () => 'token', client });
