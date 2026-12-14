import type {
  ProviderConfigurationBase,
  ProviderDefinition,
} from '@lostgradient/operative/provider-kit';
import type {
  OpenAIResponsesClient,
  OpenAIResponsesPlanProviderOptions,
  OpenAIResponsesProviderOptions,
  OpenAIResponsesStreamingClient,
} from './openai-responses-types.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from './openai-responses.ts';
import type { OpenAIClient, OpenAIProviderOptions, OpenAIStreamingClient } from './openai-types.ts';
import { createOpenAIProvider, createOpenAIProviderStream } from './openai.ts';

/**
 * The configuration {@link openaiProvider} accepts: the shared base plus every option
 * `createOpenAIProvider` takes.
 *
 * An injected `client` has to serve both calls, because one configuration feeds both
 * {@link ProviderDefinition.generate} and {@link ProviderDefinition.stream}; a real `OpenAI`
 * client does. To inject a client that serves only one, call the factory directly.
 */
export type OpenAIProviderConfiguration = ProviderConfigurationBase &
  Omit<OpenAIProviderOptions, 'client'> & {
    client?: (OpenAIClient & OpenAIStreamingClient) | undefined;
  };

/**
 * The OpenAI model provider, ready to register with a host.
 *
 * Each method hands the configuration object, whole, to `createOpenAIProvider` or
 * `createOpenAIProviderStream`.
 */
export type OpenAIPluginConfiguration = { readonly baseURL?: string | undefined };

/** The OpenAI provider definition, including optional plugin-level endpoint configuration. */
export const openaiProvider: ProviderDefinition<
  'openai',
  OpenAIProviderConfiguration,
  OpenAIPluginConfiguration
> = {
  name: 'openai',
  generate: (
    configuration: OpenAIProviderConfiguration,
    pluginConfiguration?: OpenAIPluginConfiguration,
  ) =>
    createOpenAIProvider({
      ...configuration,
      baseURL: pluginConfiguration?.baseURL ?? configuration.baseURL,
    }),
  stream: (
    configuration: OpenAIProviderConfiguration,
    pluginConfiguration?: OpenAIPluginConfiguration,
  ) =>
    createOpenAIProviderStream({
      ...configuration,
      baseURL: pluginConfiguration?.baseURL ?? configuration.baseURL,
    }),
};

/**
 * The configuration {@link openaiResponsesProvider} accepts: the shared base plus every option
 * `createOpenAIResponsesProvider` takes. An injected `client` has to serve both calls, as for
 * {@link OpenAIProviderConfiguration}.
 */
export type OpenAIResponsesProviderConfiguration = ProviderConfigurationBase &
  (
    | (Omit<OpenAIResponsesProviderOptions, 'client'> & {
        client?: (OpenAIResponsesClient & OpenAIResponsesStreamingClient) | undefined;
      })
    | (Omit<OpenAIResponsesPlanProviderOptions, 'client'> & {
        client?: (OpenAIResponsesClient & OpenAIResponsesStreamingClient) | undefined;
      })
  );

/**
 * The OpenAI Responses provider, ready to register with a host. It is named `openai-responses`,
 * because a catalog refuses two rows with one provider and model and the Chat Completions rows hold
 * `openai`; the errors it throws keep the provider `openai`.
 */
export const openaiResponsesProvider: ProviderDefinition<
  'openai-responses',
  OpenAIResponsesProviderConfiguration,
  OpenAIPluginConfiguration
> = {
  name: 'openai-responses',
  generate: (
    configuration: OpenAIResponsesProviderConfiguration,
    pluginConfiguration?: OpenAIPluginConfiguration,
  ) => {
    const baseURL = pluginConfiguration?.baseURL ?? configuration.baseURL;
    // A `token` selects plan mode, whose injected client is a streaming one.
    return configuration.token === undefined
      ? createOpenAIResponsesProvider({ ...configuration, baseURL })
      : createOpenAIResponsesProvider({ ...configuration, baseURL });
  },
  stream: (
    configuration: OpenAIResponsesProviderConfiguration,
    pluginConfiguration?: OpenAIPluginConfiguration,
  ) =>
    createOpenAIResponsesProviderStream({
      ...configuration,
      baseURL: pluginConfiguration?.baseURL ?? configuration.baseURL,
    }),
};
