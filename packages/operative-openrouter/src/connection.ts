/**
 * The OpenRouter provider bound to one host-authorized model connection: an API key, metered and
 * billed to the key. The SDK is built with every credential, endpoint and logging option stated,
 * and the key it sends is the one the host's admission read for that request.
 *
 * @module operative-openrouter/connection
 */
import type { OpenAIClient, OpenAIStreamingClient } from '@lostgradient/operative-openai';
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

import { isOpenRouterOutputLimitError, OpenRouterUnsentRequestError } from './openrouter-errors.ts';
import { OPENROUTER_BASE_URL, type OpenRouterProviderOptions } from './openrouter-types.ts';
import { createOpenRouterProvider, createOpenRouterProviderStream } from './openrouter.ts';

/** What the connection owns, so a model call cannot set it. */
const OWNED_OPTIONS = ['client', 'apiKey', 'fetch'] as const;

/** What a model call may set: the provider's options, minus anything about credentials. */
export type OpenRouterConnectionModelOptions = Omit<
  OpenRouterProviderOptions,
  (typeof OWNED_OPTIONS)[number]
>;

/** The connection a host binds: one descriptor, one payer, one endpoint. */
export interface OpenRouterConnection {
  /** The whole-response generate function for a model. Each call is one admitted request. */
  generate(model: OpenRouterConnectionModelOptions): GenerateFunction;
  /** The streaming generate function for a model. */
  stream(model: OpenRouterConnectionModelOptions): StreamingGenerateFunction;
}

/**
 * The output cap and a request never sent are this provider's own errors and are passed on as they
 * are: neither holds any of the response's text, a prompt or a credential.
 */
function rebuild(error: unknown): Error | undefined {
  if (error instanceof OpenRouterUnsentRequestError) return error;
  return isOpenRouterOutputLimitError(error) ? error : undefined;
}

/**
 * Binds the OpenRouter provider to the connection a host selected.
 * @throws {ModelConnectionError} for a connection that is not an API key billed to the key and used
 * for model inference. Nothing is sent.
 */
export function createOpenRouterConnection<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
>(options: ModelConnectionBindingOptions<Connection, Request>): OpenRouterConnection {
  const binding = createModelConnectionBinding(options, {
    provider: 'openrouter',
    baseURL: OPENROUTER_BASE_URL,
    accepts: ['api-key/api-key'],
    forwardHeaders: ['content-type', 'accept'],
    authorize: (headers, credential) => headers.set('authorization', `Bearer ${credential}`),
  });

  // Built for each call, so no client or credential outlives it.
  async function createClient(
    fetch: ModelConnectionFetch,
  ): Promise<OpenAIClient & OpenAIStreamingClient> {
    const module = await import('openai');
    const OpenAI = module.default ?? module.OpenAI;
    return new OpenAI({
      // A placeholder: the connection puts the admitted key on each request.
      apiKey: 'connection-managed',
      adminAPIKey: null,
      organization: null,
      project: null,
      webhookSecret: null,
      baseURL: OPENROUTER_BASE_URL,
      maxRetries: 0,
      logLevel: 'off',
      // Applied after the environment's custom headers. The gate forwards no other custom header.
      defaultHeaders: new Headers({ accept: 'application/json' }),
      // The SDK always calls it with a string URL.
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
  }

  function snapshot(model: OpenRouterConnectionModelOptions): OpenRouterConnectionModelOptions {
    // Read by property: a copy drops an inherited `zdr` or a prototype getter, and the request would
    // then go without the flag. The route's two fields are read the same way, now: the provider is
    // built only after admission, and the caller may have changed the object by then.
    const { zdr, providerRoute } = model;
    return {
      ...snapshotConnectionModelOptions(model, OWNED_OPTIONS),
      ...(zdr === undefined ? {} : { zdr }),
      ...(providerRoute === undefined
        ? {}
        : {
            providerRoute: {
              name: providerRoute.name,
              requireParameters: providerRoute.requireParameters,
            },
          }),
    };
  }

  function descriptorsOf(model: OpenRouterConnectionModelOptions) {
    return (model.rows ?? []).filter(
      (row) => row.provider === 'openrouter' && row.model === model.model,
    );
  }

  return {
    generate(modelOptions) {
      const model = snapshot(modelOptions);
      const generate: GenerateFunction = (context: GenerateContext) =>
        binding.call(
          context.signal,
          async (fetch) =>
            createOpenRouterProvider({ ...model, client: await createClient(fetch) })(context),
          rebuild,
        );
      return withBackendDescriptors(generate, descriptorsOf(model));
    },
    stream(modelOptions) {
      const model = snapshot(modelOptions);
      const generate: StreamingGenerateFunction = (
        context: GenerateContext & { streaming: StreamingHandle },
      ) =>
        binding.call(
          context.signal,
          async (fetch) =>
            createOpenRouterProviderStream({ ...model, client: await createClient(fetch) })(
              context,
            ),
          rebuild,
        );
      return withBackendDescriptors(generate, descriptorsOf(model));
    },
  };
}
