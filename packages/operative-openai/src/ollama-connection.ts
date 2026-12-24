/**
 * Local inference through one Ollama server, bound to one host-authorized model connection. The
 * connection is local, takes no credential and is billed to nothing.
 *
 * It sends only to the endpoint the host configured, follows no redirect, and before each call reads
 * the server's model list: a model that is not installed is refused (nothing is pulled and nothing
 * falls back to a paid provider), and so is one the server would forward to another host.
 *
 * @module operative-openai/ollama-connection
 */
import {
  createModelConnectionBinding,
  ModelConnectionError,
  snapshotConnectionModelOptions,
  type GenerateContext,
  type GenerateFunction,
  type ModelConnectionBindingOptions,
  type ModelConnectionDescriptor,
  type ModelConnectionDiscoveryProvider,
  type ModelConnectionFetch,
  type ModelConnectionRequest,
  type StreamingGenerateFunction,
  type StreamingHandle,
} from '@lostgradient/operative/provider-kit';

import { resolveOpenAIModel } from './openai-catalog.ts';
import { isOpenAIOutputLimitError } from './openai-errors.ts';
import type { OpenAIClient, OpenAIProviderOptions, OpenAIStreamingClient } from './openai-types.ts';
import { createOpenAIProvider, createOpenAIProviderStream } from './openai.ts';

/** What the connection owns, so a model call cannot set it. */
const OWNED_OPTIONS = ['client', 'apiKey', 'baseURL'] as const;

/** What a model call may set: the chat provider's options, minus the client and the endpoint. */
export type OllamaConnectionModelOptions = Omit<
  OpenAIProviderOptions,
  (typeof OWNED_OPTIONS)[number]
>;

/** What a host binds: the connection and the one endpoint it configured. */
export interface OllamaConnectionOptions<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
> extends ModelConnectionBindingOptions<Connection, Request> {
  /** The server, such as `http://127.0.0.1:11434`. There is no default. */
  readonly endpoint: string;
}

/** The connection a host binds: one server, no credential, no bill. */
export interface OllamaConnection<Connection extends ModelConnectionDescriptor> {
  /** The whole-response generate function for a model. Each call is one admitted request. */
  generate(model: OllamaConnectionModelOptions): GenerateFunction;
  /** The streaming generate function for a model. */
  stream(model: OllamaConnectionModelOptions): StreamingGenerateFunction;
  /** Lists the models installed on the server that it runs itself. */
  discoveryProvider(): ModelConnectionDiscoveryProvider<Connection>;
}

/** A model Ollama's cloud runs, by its name: `name:cloud` or `name:size-cloud`. */
const isCloudName = (name: string) => name.endsWith(':cloud') || name.endsWith('-cloud');

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;

/** Whether the server says it would send this model's requests somewhere else. */
function isRemote(entry: unknown): boolean {
  const name = fieldOf(entry, 'name');
  return (
    ['remote_model', 'remote_host'].some((field) => {
      const value = fieldOf(entry, field);
      return value !== undefined && value !== null && value !== '';
    }) ||
    (typeof name === 'string' && isCloudName(name))
  );
}

const refuse = (reason: string) => new ModelConnectionError({ provider: 'ollama', reason });

/**
 * Binds local inference to the connection a host selected and the endpoint it configured.
 * @throws {ModelConnectionError} for a connection that is not local, unauthenticated and unbilled.
 * @throws {TypeError} for an endpoint that is not a plain http or https URL.
 */
export function createOllamaConnection<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
>(options: OllamaConnectionOptions<Connection, Request>): OllamaConnection<Connection> {
  const endpoint = options.endpoint;
  const binding = createModelConnectionBinding(options, {
    provider: 'ollama',
    baseURL: endpoint,
    accepts: ['none/none'],
    runtimes: ['local'],
    // No authorization header can survive: the headers are rebuilt from these.
    forwardHeaders: ['content-type', 'accept'],
  });
  const base = endpoint.replace(/\/+$/, '');

  /** The server's installed models, or a failure with its HTTP status. */
  async function installed(fetch: ModelConnectionFetch, signal?: AbortSignal): Promise<unknown> {
    const response = await fetch(`${base}/api/tags`, {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error('listing failed'), { status: response.status });
    }
    return fieldOf(await response.json().catch(() => undefined), 'models');
  }

  /** Refuses, before the prompt is sent, any model this server would not run itself. */
  async function assertLocalModel(
    model: string,
    fetch: ModelConnectionFetch,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (isCloudName(model)) throw refuse('remote-model-refused');
    let models: unknown;
    try {
      models = await installed(fetch, signal);
    } catch {
      throw refuse('runtime-unavailable');
    }
    if (!Array.isArray(models)) throw refuse('runtime-unavailable');
    const wanted = model.includes(':') ? model : `${model}:latest`;
    const matches = models.filter((entry) => {
      const name = fieldOf(entry, 'name');
      return name === model || name === wanted;
    });
    if (matches.length === 0) throw refuse('model-not-installed');
    if (matches.some(isRemote)) throw refuse('remote-model-refused');
  }

  async function createClient(
    fetch: ModelConnectionFetch,
  ): Promise<OpenAIClient & OpenAIStreamingClient> {
    const module = await import('openai');
    const OpenAI = module.default ?? module.OpenAI;
    return new OpenAI({
      // The SDK requires a key; the connection drops the header it becomes.
      apiKey: 'connection-managed',
      adminAPIKey: null,
      organization: null,
      project: null,
      webhookSecret: null,
      baseURL: `${base}/v1`,
      maxRetries: 0,
      logLevel: 'off',
      // Applied after the environment's custom headers. The gate forwards no other custom header.
      defaultHeaders: new Headers({ accept: 'application/json' }),
      // The SDK always calls it with a string URL.
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
  }

  /** A refusal made here keeps its reason and spends no selection: nothing was dispatched. */
  // A refusal of this module's, and an output limit, which is the model's ending and carries no
  // answer text.
  const rebuild = (error: unknown) =>
    error instanceof ModelConnectionError || isOpenAIOutputLimitError(error) ? error : undefined;

  function snapshot(model: OllamaConnectionModelOptions) {
    return snapshotConnectionModelOptions(model, OWNED_OPTIONS);
  }

  async function listModels(fetch: ModelConnectionFetch): Promise<unknown> {
    const models = await installed(fetch);
    // Not a list: hand the parser an answer it rejects.
    if (!Array.isArray(models)) return { models, health: 'healthy' };
    return {
      models: models
        .filter((entry) => !isRemote(entry))
        .map((entry: unknown) => {
          if (typeof entry !== 'object' || entry === null) return entry;
          const name = fieldOf(entry, 'name');
          return name === undefined ? {} : { id: name };
        }),
      health: 'healthy',
    };
  }

  // The base URL names no priced endpoint, so no call carries a catalog row or a price.
  return {
    generate(modelOptions) {
      const model = snapshot(modelOptions);
      return (context: GenerateContext) =>
        binding.call(
          context.signal,
          async (fetch) => {
            await assertLocalModel(resolveOpenAIModel(model.model), fetch, context.signal);
            return createOpenAIProvider({
              ...model,
              baseURL: `${base}/v1`,
              client: await createClient(fetch),
            })(context);
          },
          rebuild,
        );
    },
    stream(modelOptions) {
      const model = snapshot(modelOptions);
      return (context: GenerateContext & { streaming: StreamingHandle }) =>
        binding.call(
          context.signal,
          async (fetch) => {
            await assertLocalModel(resolveOpenAIModel(model.model), fetch, context.signal);
            return createOpenAIProviderStream({
              ...model,
              baseURL: `${base}/v1`,
              client: await createClient(fetch),
            })(context);
          },
          rebuild,
        );
    },
    discoveryProvider: () => ({
      discover: (asked) => binding.discover(asked, listModels),
    }),
  };
}
