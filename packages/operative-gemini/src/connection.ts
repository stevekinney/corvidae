/**
 * The Gemini provider bound to one host-authorized model connection.
 *
 * A connection is one of two things. An API key billed to the key calls the Gemini Developer API.
 * A workload identity billed to the platform calls Gemini Enterprise Agent Platform (Vertex AI) in
 * the one project and location the host names, with an access token the host's credential operation
 * returns. A personal sign-in, a subscription, a signed-in command line or a partner grant is
 * neither, and is refused before a request is sent.
 *
 * `@google/genai` takes no `fetch`, so the client's own transport method is replaced: every request
 * the SDK builds goes through the connection, and no environment variable or application default
 * credential is read into one.
 *
 * @module operative-gemini/connection
 */
import {
  createModelConnectionBinding,
  ModelConnectionError,
  snapshotConnectionModelOptions,
  withBackendDescriptors,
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

import { geminiRows, resolveGeminiModel } from './gemini-catalog.ts';
import type {
  GeminiGenerativeModel,
  GeminiProviderOptions,
  GeminiStreamingModel,
} from './gemini-types.ts';
import { createGeminiProvider, createGeminiProviderStream } from './gemini.ts';

/** The only Developer API endpoint a connection sends to. */
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com';
const GEMINI_API_VERSION = 'v1beta';
const PLATFORM_API_VERSION = 'v1beta1';
/** The most pages one listing reads. */
const MAXIMUM_PAGES = 20;

/** The Google Cloud project and location a workload connection is authorized to use. */
export interface GeminiWorkloadTarget {
  /** The project that serves and is billed for every request. */
  readonly project: string;
  /** `global`, `us`, `eu` or a region such as `us-central1`. */
  readonly location: string;
}

/** What a host binds: the connection, and for a workload identity the project it may use. */
export interface GeminiConnectionOptions<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
> extends ModelConnectionBindingOptions<Connection, Request> {
  /** Required for a workload identity, and refused for an API key. */
  readonly workload?: GeminiWorkloadTarget | undefined;
}

/** What the connection owns, so a model call cannot set it. */
const OWNED_OPTIONS = [
  'client',
  'apiKey',
  'baseURL',
  'cachedContent',
  'cacheClient',
  'cacheTtl',
  'assembler',
  'contextBudget',
  'pinnedMessages',
] as const;

/**
 * What a model call may set. Explicit context caching is not offered: a cached resource belongs to
 * one account's project, and a connection keeps no state between calls.
 */
export type GeminiConnectionModelOptions = Omit<
  GeminiProviderOptions,
  (typeof OWNED_OPTIONS)[number]
>;

/** The connection a host binds: one descriptor, one payer, one endpoint. */
export interface GeminiConnection<Connection extends ModelConnectionDescriptor> {
  /** The whole-response generate function for a model. Each call is one admitted request. */
  generate(model: GeminiConnectionModelOptions): GenerateFunction;
  /** The streaming generate function for a model. */
  stream(model: GeminiConnectionModelOptions): StreamingGenerateFunction;
  /**
   * Lists the Developer API's models through the same admission. A workload connection reports
   * `deployment-unavailable`: the platform has no per-project model list.
   */
  discoveryProvider(): ModelConnectionDiscoveryProvider<Connection>;
}

function platformOrigin(location: string): string {
  if (location === 'global') return 'https://aiplatform.googleapis.com';
  if (location === 'us' || location === 'eu') {
    return `https://aiplatform.${location}.rep.googleapis.com`;
  }
  return `https://${location}-aiplatform.googleapis.com`;
}

/** Both values go into a host name or a path, so only their documented shapes are accepted. */
function checkTarget(target: GeminiWorkloadTarget): GeminiWorkloadTarget {
  const { project, location } = target;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) {
    throw new TypeError('A Gemini workload connection needs a Google Cloud project ID.');
  }
  if (!/^(global|us|eu|[a-z]+-[a-z]+[0-9]+)$/.test(location)) {
    throw new TypeError('A Gemini workload connection needs a location.');
  }
  return { project, location };
}

/** The raw listing, in the shape discovery parses. A malformed entry is passed on to be rejected. */
function toCatalogEntry(entry: unknown): unknown {
  if (typeof entry !== 'object' || entry === null) return entry;
  const name: unknown = Reflect.get(entry, 'name');
  const actions: unknown = Reflect.get(entry, 'supportedGenerationMethods');
  return {
    ...(name === undefined
      ? {}
      : { id: typeof name === 'string' ? name.replace(/^models\//, '') : name }),
    ...(actions === undefined ? {} : { capabilities: actions }),
  };
}

/**
 * Binds the Gemini provider to the connection a host selected.
 * @throws {ModelConnectionError} for a connection that is not an API key billed to the key or a
 * workload identity billed to the platform, or for a project that does not match. Nothing is sent.
 */
export function createGeminiConnection<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
>(options: GeminiConnectionOptions<Connection, Request>): GeminiConnection<Connection> {
  const workload = options.connection.auth === 'workload-identity';
  if (workload && options.workload === undefined) {
    throw new ModelConnectionError({ provider: 'gemini', reason: 'project-not-authorized' });
  }
  if (!workload && options.workload !== undefined) {
    // A project on an API key would bill one payer while naming another.
    throw new ModelConnectionError({ provider: 'gemini', reason: 'billing-not-supported' });
  }
  const target = options.workload === undefined ? undefined : checkTarget(options.workload);
  const origin = target === undefined ? GEMINI_API_BASE_URL : platformOrigin(target.location);
  const scope =
    target === undefined
      ? GEMINI_API_VERSION
      : `${PLATFORM_API_VERSION}/projects/${target.project}/locations/${target.location}/publishers/google`;
  const baseURL = `${origin}/${scope}`;

  const binding = createModelConnectionBinding(options, {
    provider: 'gemini',
    baseURL,
    accepts: target === undefined ? ['api-key/api-key'] : ['workload-identity/platform'],
    forwardHeaders: ['content-type'],
    authorize(headers, credential) {
      if (target === undefined) headers.set('x-goog-api-key', credential);
      else headers.set('authorization', `Bearer ${credential}`);
    },
    // An API key is not an OAuth access token or a signed assertion, and a token is not a key.
    acceptsCredential: (credential) =>
      target === undefined
        ? !['ya29.', 'eyJ', 'Bearer '].some((prefix) => credential.startsWith(prefix))
        : !credential.startsWith('AIza'),
  });

  // Built for each call, so no client, cache or credential outlives it.
  async function createClient(
    fetch: ModelConnectionFetch,
  ): Promise<GeminiGenerativeModel & GeminiStreamingModel> {
    const { GoogleGenAI } = await import('@google/genai');
    const client = new GoogleGenAI(
      target === undefined
        ? {
            vertexai: false,
            // A placeholder: the connection puts the admitted key on each request.
            apiKey: 'connection-managed',
            apiVersion: GEMINI_API_VERSION,
            httpOptions: { baseUrl: origin },
          }
        : {
            vertexai: true,
            project: target.project,
            location: target.location,
            apiVersion: PLATFORM_API_VERSION,
            httpOptions: { baseUrl: origin },
            // Without this the SDK reads application default credentials from the machine.
            googleAuthOptions: {
              authClient: { getRequestHeaders: async () => new Headers() } as never,
            },
          },
    );
    const transport: unknown = Reflect.get(client, 'apiClient');
    if (
      typeof transport !== 'object' ||
      transport === null ||
      typeof Reflect.get(transport, 'apiCall') !== 'function'
    ) {
      // A release of the SDK that sends some other way must not send at all.
      throw new ModelConnectionError({ provider: 'gemini', reason: 'transport-unsupported' });
    }
    Reflect.set(
      transport,
      'apiCall',
      (
        url: string,
        init: RequestInit,
        _retry: unknown,
        _timeout: unknown,
        signal: AbortSignal | undefined,
      ) => fetch(url, signal === undefined ? init : { ...init, signal }),
    );
    return client;
  }

  function snapshot(model: GeminiConnectionModelOptions) {
    return snapshotConnectionModelOptions(model, OWNED_OPTIONS);
  }

  function descriptorsOf(model: string) {
    const resolved = resolveGeminiModel(model);
    return geminiRows().filter((row) => row.provider === 'gemini' && row.model === resolved);
  }

  async function listModels(fetch: ModelConnectionFetch): Promise<unknown> {
    const models: unknown[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAXIMUM_PAGES; page += 1) {
      const query = new URLSearchParams({ pageSize: '1000' });
      if (pageToken !== undefined) query.set('pageToken', pageToken);
      const response = await fetch(`${baseURL}/models?${query.toString()}`, { method: 'GET' });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw Object.assign(new Error('listing failed'), { status: response.status });
      }
      const body: unknown = await response.json().catch(() => undefined);
      const listed: unknown =
        typeof body === 'object' && body !== null ? Reflect.get(body, 'models') : undefined;
      // Not a list: hand the parser an answer it rejects.
      if (!Array.isArray(listed)) return { models: listed, health: 'healthy' };
      models.push(...listed.map(toCatalogEntry));
      const next: unknown = Reflect.get(body as object, 'nextPageToken');
      if (typeof next !== 'string' || next === '') return { models, health: 'healthy' };
      pageToken = next;
    }
    // A listing that never ends is not a catalog.
    return { health: 'healthy' };
  }

  return {
    generate(modelOptions) {
      const model = snapshot(modelOptions);
      const generate: GenerateFunction = (context: GenerateContext) =>
        binding.call(context.signal, async (fetch) =>
          createGeminiProvider({ ...model, client: await createClient(fetch) })(context),
        );
      return withBackendDescriptors(generate, descriptorsOf(model.model));
    },
    stream(modelOptions) {
      const model = snapshot(modelOptions);
      const generate: StreamingGenerateFunction = (
        context: GenerateContext & { streaming: StreamingHandle },
      ) =>
        binding.call(context.signal, async (fetch) =>
          createGeminiProviderStream({ ...model, client: await createClient(fetch) })(context),
        );
      return withBackendDescriptors(
        generate,
        descriptorsOf(model.model).map((row) => ({
          ...row,
          endpoint: 'generateContentStream' as const,
        })),
      );
    },
    discoveryProvider: () => ({
      discover: async (asked) => {
        if (target !== undefined) {
          throw Object.assign(new Error('deployment-unavailable'), {
            code: 'deployment-unavailable',
          });
        }
        return binding.discover(asked, listModels);
      },
    }),
  };
}
