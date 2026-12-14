/**
 * Type-level regression test: a real `openai` SDK `OpenAI` instance must satisfy the structural
 * {@link OpenAIResponsesClient} and {@link OpenAIResponsesStreamingClient} interfaces with no cast
 * at either construction site, and every SDK request field is named.
 */
import type { OpenAI } from 'openai';
import type { ResponseCreateParamsBase } from 'openai/resources/responses/responses';

import type { OpenAIResponsesProviderConfiguration } from './openai-definition.ts';
import type {
  OpenAIResponsesClient,
  OpenAIResponsesCreateRequest,
  OpenAIResponsesStreamingClient,
} from './openai-responses-types.ts';

/** Fails to compile unless `T` resolves to exactly `true`. */
type Assert<T extends true> = T;

export type OpenAISatisfiesResponsesClient = Assert<
  OpenAI extends OpenAIResponsesClient ? true : false
>;

export type OpenAISatisfiesResponsesStreamingClient = Assert<
  OpenAI extends OpenAIResponsesStreamingClient ? true : false
>;

/** Every SDK request field is named on {@link OpenAIResponsesCreateRequest}. */
export type ResponsesRequestNamesEverySdkField = Assert<
  keyof ResponseCreateParamsBase extends keyof OpenAIResponsesCreateRequest ? true : false
>;

/** A real client fits the definition's configuration, whose client serves both calls. */
export type OpenAIFitsResponsesConfiguration = Assert<
  OpenAI extends NonNullable<OpenAIResponsesProviderConfiguration['client']> ? true : false
>;
