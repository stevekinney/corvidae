/**
 * The OpenRouter model provider for Operative — `@lostgradient/operative-openrouter`.
 *
 * {@link openrouterProvider} is the definition a host registers with Operative's provider
 * machinery, over the seed rows; {@link createOpenRouterDefinition} builds one over rows of the
 * host's own, such as those {@link fetchOpenRouterRows} reads from OpenRouter's live model list.
 * {@link createOpenRouterProvider} and {@link createOpenRouterProviderStream} are the factories
 * they wrap. They call OpenRouter's Chat Completions endpoint with any model it lists, send a
 * data-collection policy that defaults to deny, and map reasoning effort, usage, cache tokens and
 * the cost OpenRouter reports. The OpenAI SDK loads on first call.
 *
 * @module operative-openrouter
 */

export { fetchOpenRouterRows, openRouterSeedRows } from './openrouter-catalog.ts';
export type { FetchOpenRouterRowsOptions } from './openrouter-catalog.ts';
export { createOpenRouterDefinition, openrouterProvider } from './openrouter-definition.ts';
export type { OpenRouterDefinition, OpenRouterDefinitionOptions } from './openrouter-definition.ts';
export {
  OpenRouterNoEligibleEndpointError,
  OpenRouterOutputLimitError,
  OpenRouterUnsentRequestError,
  isOpenRouterOutputLimitError,
} from './openrouter-errors.ts';
export type { OpenRouterUnsentReason } from './openrouter-errors.ts';
export { openRouterRowsFromModels } from './openrouter-rows.ts';
export type { OpenRouterRowsOptions, OpenRouterRowsResult } from './openrouter-rows.ts';
export { OPENROUTER_BASE_URL } from './openrouter-types.ts';
export type {
  OpenRouterChatCompletionCreateRequest,
  OpenRouterDataCollection,
  OpenRouterFetch,
  OpenRouterPluginConfiguration,
  OpenRouterProviderConfiguration,
  OpenRouterProviderOptions,
  OpenRouterProviderRoute,
  OpenRouterUsage,
} from './openrouter-types.ts';
export { buildOpenRouterUsage } from './openrouter-usage.ts';
export { OpenRouterCatalogError } from './openrouter-zero-data-retention.ts';
export type { OpenRouterCatalogFailure } from './openrouter-zero-data-retention.ts';
export { createOpenRouterProvider, createOpenRouterProviderStream } from './openrouter.ts';
