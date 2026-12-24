/**
 * The Anthropic Messages provider bound to one host-authorized model connection.
 *
 * A connection is an Anthropic Developer API key billed to that key, and nothing else: a Claude
 * consumer plan, a signed-in command-line session and any other OAuth token are refused before a
 * request is sent. The SDK is built with every credential, endpoint and logging option stated, so
 * it reads none of them from the environment or a profile.
 *
 * @module operative-anthropic/connection
 */
import {
  createModelConnectionBinding,
  snapshotConnectionModelOptions,
  withBackendDescriptors,
  type GenerateContext,
  type GenerateFunction,
  type ModelConnectionBindingOptions,
  type ModelConnectionDescriptor,
  type ModelConnectionFetch,
  type ModelConnectionRequest,
  type StreamingGenerateFunction,
  type StreamingHandle,
} from '@lostgradient/operative/provider-kit';

import { resolveAnthropicModel } from './anthropic-catalog.ts';
import { createAnthropicSdkClient, isAnthropicStreamingClient } from './anthropic-sdk.ts';
import { anthropicDescriptorsFor } from './anthropic-shared.ts';
import { createAnthropicProviderStream } from './anthropic-stream.ts';
import type {
  AnthropicClient,
  AnthropicProviderOptions,
  AnthropicStreamingClient,
} from './anthropic-types.ts';
import { createAnthropicProvider } from './anthropic.ts';

/** The only endpoint a connection sends to. */
const ANTHROPIC_CONNECTION_BASE_URL = 'https://api.anthropic.com';

/**
 * The headers the connection forwards that the SDK would otherwise take from
 * `ANTHROPIC_CUSTOM_HEADERS`. The version is the pinned SDK's own, which a test compares.
 */
const CONNECTION_HEADERS = { accept: 'application/json', 'anthropic-version': '2026-10-21' };

/** A Developer API key from the Claude Console. OAuth and plan tokens start otherwise. */
const DEVELOPER_API_KEY_PREFIX = 'sk-ant-api';

/** What a model call may set: the provider's options, minus anything about credentials or endpoints. */
export type AnthropicConnectionModelOptions = Omit<
  AnthropicProviderOptions,
  'client' | 'apiKey' | 'baseURL'
>;

/** The connection a host binds: one descriptor, one payer, one endpoint. */
export interface AnthropicConnection {
  /** The whole-response generate function for a model. Each call is one admitted request. */
  generate(model: AnthropicConnectionModelOptions): GenerateFunction;
  /** The streaming generate function for a model. */
  stream(model: AnthropicConnectionModelOptions): StreamingGenerateFunction;
}

/**
 * Binds the Messages provider to the connection a host selected.
 * @throws {ModelConnectionError} for a connection that is not an API key billed to the key and used
 * for model inference. Nothing is sent.
 */
export function createAnthropicConnection<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
>(options: ModelConnectionBindingOptions<Connection, Request>): AnthropicConnection {
  const binding = createModelConnectionBinding(options, {
    provider: 'anthropic',
    baseURL: ANTHROPIC_CONNECTION_BASE_URL,
    accepts: ['api-key/api-key'],
    forwardHeaders: ['content-type', 'accept', 'anthropic-version'],
    authorize: (headers, credential) => headers.set('x-api-key', credential),
    acceptsCredential: (credential) => credential.startsWith(DEVELOPER_API_KEY_PREFIX),
  });

  // Built for each call: no client, and so no credential or connection state, outlives it.
  function createClient(fetch: ModelConnectionFetch): AnthropicClient & AnthropicStreamingClient {
    return createAnthropicSdkClient(
      {
        // A placeholder: the connection puts the admitted key on each request.
        apiKey: 'connection-managed',
        authToken: null,
        webhookKey: null,
        baseURL: ANTHROPIC_CONNECTION_BASE_URL,
        maxRetries: 0,
        logLevel: 'off',
        // Given, so the four ANTHROPIC_OPEN_TELEMETRY variables are ignored. A span can carry the
        // prompt, the answer or a vendor's error text, so the connection starts none.
        openTelemetry: { propagation: false, traces: false },
        // A `Headers` is applied after the environment's custom headers, whatever their casing.
        // Any other header they add is not forwarded.
        defaultHeaders: new Headers(CONNECTION_HEADERS),
        fetch,
      },
      isAnthropicStreamingClient,
    ) as AnthropicClient & AnthropicStreamingClient;
  }

  function snapshot(model: AnthropicConnectionModelOptions) {
    return snapshotConnectionModelOptions(model, ['client', 'apiKey', 'baseURL']);
  }

  return {
    generate(modelOptions) {
      const model = snapshot(modelOptions);
      const generate: GenerateFunction = (context: GenerateContext) =>
        binding.call(context.signal, (fetch) =>
          createAnthropicProvider({ ...model, client: createClient(fetch) })(context),
        );
      return withBackendDescriptors(
        generate,
        anthropicDescriptorsFor(resolveAnthropicModel(model.model)),
      );
    },
    stream(modelOptions) {
      const model = snapshot(modelOptions);
      const generate: StreamingGenerateFunction = (
        context: GenerateContext & { streaming: StreamingHandle },
      ) =>
        binding.call(context.signal, (fetch) =>
          createAnthropicProviderStream({ ...model, client: createClient(fetch) })(context),
        );
      return withBackendDescriptors(
        generate,
        anthropicDescriptorsFor(resolveAnthropicModel(model.model)),
      );
    },
  };
}
