import type { OpenAIClient, OpenAIStreamingClient } from '@lostgradient/operative-openai';
import type {
  BackendDescriptor,
  GenerateFunction,
  ProviderDefinition,
  StreamingGenerateFunction,
} from '@lostgradient/operative/provider-kit';

import { openRouterSeedRows } from './openrouter-catalog.ts';
import {
  requiresZeroDataRetention,
  type OpenRouterPluginConfiguration,
  type OpenRouterProviderConfiguration,
} from './openrouter-types.ts';
import { createOpenRouterProvider, createOpenRouterProviderStream } from './openrouter.ts';

/** What {@link createOpenRouterDefinition} is built over. */
export interface OpenRouterDefinitionOptions {
  /**
   * The catalog rows the definition reads. A model with a row that lists native effort takes
   * `reasoning: { effort }`; a model with no row never does.
   */
  readonly rows: readonly BackendDescriptor[];
  /**
   * A client every call uses unless its configuration injects its own. Absent, each call builds an
   * OpenAI SDK client aimed at OpenRouter. A test passes a stub here.
   */
  readonly client?: (OpenAIClient & OpenAIStreamingClient) | undefined;
}

/** The OpenRouter provider definition: both capabilities, named `openrouter`. */
export type OpenRouterDefinition = ProviderDefinition<
  'openrouter',
  OpenRouterProviderConfiguration,
  OpenRouterPluginConfiguration | undefined
> & {
  /** Builds a generate function that returns each response whole. */
  generate(
    configuration: OpenRouterProviderConfiguration,
    pluginConfiguration: OpenRouterPluginConfiguration | undefined,
  ): GenerateFunction;
  /** Builds a generate function that reports the response while it arrives. */
  stream(
    configuration: OpenRouterProviderConfiguration,
    pluginConfiguration: OpenRouterPluginConfiguration | undefined,
  ): StreamingGenerateFunction;
};

/**
 * Builds the OpenRouter provider definition over `rows`.
 *
 * `generate` and `stream` hand the configuration to the matching factory with the definition's
 * rows, and the plugin configuration's `dataCollection`: `'allow'` lets OpenRouter route to
 * endpoints that collect data, and anything else sends `deny`. A `zdr` in either configuration
 * requires zero data retention, which the other cannot turn off. A `client` in the configuration
 * wins over the definition's.
 */
export function createOpenRouterDefinition(
  options: OpenRouterDefinitionOptions,
): OpenRouterDefinition {
  const resolve = (
    configuration: OpenRouterProviderConfiguration,
    plugin: OpenRouterPluginConfiguration | undefined,
  ) => ({
    ...configuration,
    client: configuration.client ?? options.client,
    rows: options.rows,
    dataCollection: plugin?.dataCollection,
    // Both read by property, so a prototype getter the spread above drops still counts.
    zdr: requiresZeroDataRetention(configuration.zdr) || requiresZeroDataRetention(plugin?.zdr),
  });
  return {
    name: 'openrouter',
    generate: (configuration, plugin) => createOpenRouterProvider(resolve(configuration, plugin)),
    stream: (configuration, plugin) =>
      createOpenRouterProviderStream(resolve(configuration, plugin)),
  };
}

/** The OpenRouter provider definition over the seed rows, ready to register with a host. */
export const openrouterProvider = createOpenRouterDefinition({ rows: openRouterSeedRows() });
