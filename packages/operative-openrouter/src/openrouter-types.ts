import type {
  OpenAIChatCompletion,
  OpenAIChatCompletionChunk,
  OpenAIChatCompletionCreateRequest,
  OpenAIClient,
  OpenAIStreamingClient,
} from '@lostgradient/operative-openai';
import type {
  BackendDescriptor,
  BaseProviderOptions,
  ProviderConfigurationBase,
} from '@lostgradient/operative/provider-kit';

/** OpenRouter's OpenAI-compatible API root. Every request goes to `${OPENROUTER_BASE_URL}/chat/completions`. */
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

/** The `fetch` a provider or a catalog read uses: the platform's, or any function with its call shape. */
export type OpenRouterFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Whether OpenRouter may route a request to an endpoint that logs or trains on prompts. */
export type OpenRouterDataCollection = 'allow' | 'deny';

/**
 * Whether a caller's `zdr` requires zero data retention. Only an absent value or `false` turns it
 * off: a malformed one, such as `'true'` or `1` from untyped configuration, turns it on, so a
 * request is never sent without the flag because a value was not the expected type.
 */
export function requiresZeroDataRetention(zdr: unknown): boolean {
  return zdr !== undefined && zdr !== false;
}

/** A named OpenRouter upstream to use without silently falling back to another endpoint. */
export interface OpenRouterProviderRoute {
  /** The exact OpenRouter upstream name, for example `Together` or `Google AI Studio`. */
  readonly name: string;
  /** When true, OpenRouter must select an endpoint that supports every request parameter. */
  readonly requireParameters?: boolean | undefined;
}

/**
 * The plugin-level configuration of the OpenRouter definition, the second argument of its
 * `generate` and `stream`.
 */
export interface OpenRouterPluginConfiguration {
  /**
   * `'allow'` lets OpenRouter route to endpoints that collect data. Any other value, or none,
   * sends `deny`: the privacy-preserving default.
   */
  readonly dataCollection?: OpenRouterDataCollection | undefined;
  /**
   * Requires zero data retention, as {@link OpenRouterProviderOptions.zdr} does. It is required when
   * either this or the configuration's `zdr` asks for it.
   */
  readonly zdr?: boolean | undefined;
}

/** Options for {@link createOpenRouterProvider} and {@link createOpenRouterProviderStream}. */
export interface OpenRouterProviderOptions extends BaseProviderOptions {
  /** An injected client. When absent the provider loads the OpenAI SDK on first call and aims it at OpenRouter. */
  client?: OpenAIClient | undefined;
  /**
   * The OpenRouter API key, sent as a bearer token. Required when no `client` is injected: the
   * provider never falls back to `OPENAI_API_KEY`, which would send an OpenAI key to OpenRouter.
   */
  apiKey?: string | undefined;
  /** The `fetch` the SDK uses when the provider builds its own client. Defaults to the global one. */
  fetch?: OpenRouterFetch | undefined;
  /** The data-collection policy sent with every request. Defaults to `'deny'`. */
  dataCollection?: OpenRouterDataCollection | undefined;
  /**
   * Requires zero data retention. Every request then carries `zdr: true` and
   * `data_collection: 'deny'`, whatever `dataCollection` says, turns the web search plugin off,
   * and with a response format also carries `require_parameters: true`. A model, document or tool
   * name that could send the prompt elsewhere throws {@link OpenRouterUnsentRequestError} instead.
   * Off by default. Any value but `false` or none turns it on.
   *
   * OpenRouter's `zdr` also reaches Safety Retention endpoints, which may keep prompts, unless the
   * account or a guardrail is set to "ZDR only". No request field excludes them.
   */
  zdr?: boolean | undefined;
  /** An explicit upstream route. When set, OpenRouter fallback is disabled. */
  providerRoute?: OpenRouterProviderRoute | undefined;
  /**
   * The catalog rows the provider reads. A model with a row that lists native effort takes
   * `reasoning: { effort }`; a model with no row, or a row without it, never does. Defaults to none.
   */
  rows?: readonly BackendDescriptor[] | undefined;
}

/**
 * The configuration the OpenRouter definition accepts: the shared base plus every factory option
 * except the ones the definition supplies itself. An injected `client` has to serve both the whole
 * and the streamed path.
 */
export type OpenRouterProviderConfiguration = ProviderConfigurationBase &
  Omit<OpenRouterProviderOptions, 'client' | 'rows' | 'dataCollection'> & {
    client?: (OpenAIClient & OpenAIStreamingClient) | undefined;
  };

/** The request body: OpenAI's Chat Completions body plus OpenRouter's `provider` and `reasoning`. */
export type OpenRouterChatCompletionCreateRequest = OpenAIChatCompletionCreateRequest & {
  /** OpenRouter routing preferences. An explicit route never permits fallback. */
  provider: {
    data_collection: OpenRouterDataCollection;
    zdr?: boolean;
    order?: readonly string[];
    allow_fallbacks?: boolean;
    require_parameters?: boolean;
  };
  /** Turns off an account's default web search. Sent only with zero data retention. */
  plugins?: ReadonlyArray<{ id: 'web'; enabled: false }>;
  /** The reasoning controls; only `effort` is set. */
  reasoning?: { effort: string } | undefined;
};

/** The usage OpenRouter reports, a superset of OpenAI's. */
export interface OpenRouterUsage {
  /** Input tokens, cached and cache-write tokens included. */
  prompt_tokens?: number | undefined;
  /** Output tokens, reasoning tokens included. */
  completion_tokens?: number | undefined;
  /** Input plus output tokens. */
  total_tokens?: number | undefined;
  /** What the request cost, in US dollars. */
  cost?: number | undefined;
  /** The input-token breakdown. */
  prompt_tokens_details?:
    | {
        /** Tokens served from the prompt cache. */
        cached_tokens?: number | undefined;
        /** Tokens written to the prompt cache. */
        cache_write_tokens?: number | undefined;
      }
    | null
    | undefined;
}

/** An error OpenRouter reports inside a body that may still have an HTTP 200 status. */
export interface OpenRouterBodyError {
  /** The HTTP-like status OpenRouter attributes to the failure. */
  code?: number | string | undefined;
  /** OpenRouter's description of the failure. */
  message?: string | undefined;
}

/** A whole response, as OpenRouter may return it: a completion, or an `error` with no `choices`. */
export type OpenRouterChatCompletion = Omit<OpenAIChatCompletion, 'choices' | 'usage'> & {
  /** OpenRouter's generation identifier. */
  id?: string | undefined;
  choices?: OpenAIChatCompletion['choices'] | undefined;
  usage?: OpenRouterUsage | undefined;
  error?: OpenRouterBodyError | undefined;
  /** The upstream provider that served the request, when OpenRouter reports it. */
  provider?: string | undefined;
  /** The model that served the request, when OpenRouter reports it. */
  model?: string | undefined;
};

/** One streamed chunk, as OpenRouter may send it: a delta, a usage-bearing chunk, or an `error`. */
export type OpenRouterChatCompletionChunk = Omit<OpenAIChatCompletionChunk, 'choices' | 'usage'> & {
  /** OpenRouter's generation identifier, repeated on streamed chunks when available. */
  id?: string | undefined;
  choices?: OpenAIChatCompletionChunk['choices'] | undefined;
  usage?: OpenRouterUsage | null | undefined;
  error?: OpenRouterBodyError | undefined;
  provider?: string | undefined;
  model?: string | undefined;
};
