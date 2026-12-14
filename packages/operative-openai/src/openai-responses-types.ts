import type { BaseProviderOptions } from '@lostgradient/operative/provider-kit';

/**
 * The subset of the `openai` SDK's per-request `RequestOptions` the Responses provider passes as
 * `responses.create`'s second argument.
 *
 * `signal` lives here and never in the body, as it does for Chat Completions. `headers` carries the
 * ChatGPT plan's bearer token for one request: the SDK lets a request's `Authorization` header
 * replace the client's own, so an injected client that holds an API key still sends the plan token.
 */
export interface OpenAIResponsesRequestOptions {
  /** Aborts the in-flight HTTP request, closing a streaming response early. */
  signal?: AbortSignal | undefined;
  /** Headers for this request only; the plan mode's `Authorization` goes here. */
  headers?: Record<string, string> | undefined;
  /** Retries the SDK may make for this request; plan mode sets 0, so a client's default never resends. */
  maxRetries?: number;
}

/**
 * Minimal shape of an OpenAI `responses.create` request body.
 *
 * Mirrors `ResponseCreateParamsBase` in the installed `openai` SDK (7.15.0): only `model` is
 * required, and every other field is `unknown` so the SDK's interface-typed parameters stay
 * assignable without a cast. `openai-responses-client-assignability.test-d.ts` asserts every SDK
 * field is named.
 */
export interface OpenAIResponsesCreateRequest {
  /** Provider-native model id; optional in the SDK, always set by Operative. */
  model?: string | undefined;
  /** Run the response in the background; never set by Operative. */
  background?: unknown;
  /** Server-side context management; never set by Operative. */
  context_management?: unknown;
  /** A stored conversation to continue; never set by Operative, which keeps its own history. */
  conversation?: unknown;
  /** Extra output to include; Operative asks for `reasoning.encrypted_content`. */
  include?: unknown;
  /** The history as input items, from `toOpenAIResponsesInput`. */
  input?: unknown;
  /** System and developer content, joined in order. */
  instructions?: unknown;
  /** Upper bound on generated tokens, reasoning tokens included. */
  max_output_tokens?: unknown;
  /** Caller-supplied key-value metadata attached to the request. */
  metadata?: unknown;
  /** Moderation settings applied to the request. */
  moderation?: unknown;
  /** Whether the model may call several tools in one turn. */
  parallel_tool_calls?: unknown;
  /** A stored response to continue; never set by Operative, which keeps its own history. */
  previous_response_id?: unknown;
  /** A stored prompt template. */
  prompt?: unknown;
  /** A stable key that groups requests sharing a prompt prefix for caching. */
  prompt_cache_key?: unknown;
  /** Options that tune how the prompt cache is used. */
  prompt_cache_options?: unknown;
  /** How long a cached prompt prefix is retained. */
  prompt_cache_retention?: unknown;
  /** How much reasoning a reasoning model spends; set from Operative's `effort`. */
  reasoning?: unknown;
  /** A stable identifier for the end user, for abuse detection. */
  safety_identifier?: unknown;
  /** The processing tier the request asks for. */
  service_tier?: unknown;
  /** Whether OpenAI stores the response; Operative sends `false`. */
  store?: unknown;
  /** Whether the response streams; `unknown` because both client shapes share this request type. */
  stream?: unknown;
  /** Streaming options. */
  stream_options?: unknown;
  /** Sampling temperature. */
  temperature?: unknown;
  /** The output format, under `text.format`. */
  text?: unknown;
  /** Which tool, if any, the model must call; set from Operative's `toolChoice`. */
  tool_choice?: unknown;
  /** The tool definitions the model may call. */
  tools?: unknown;
  /** How many of the most likely tokens to return log probabilities for. */
  top_logprobs?: unknown;
  /** Nucleus-sampling probability mass. */
  top_p?: unknown;
  /** What to do when the input outgrows the context window. */
  truncation?: unknown;
  /** The deprecated end-user identifier. */
  user?: unknown;
}

/** The token counts a Responses response reports. */
export interface OpenAIResponsesUsage {
  /** Input tokens, cached ones included. */
  input_tokens?: number | undefined;
  /** Output tokens, reasoning ones included. */
  output_tokens?: number | undefined;
  /** Input and output tokens together. */
  total_tokens?: number | undefined;
  /** The breakdown of the input tokens. */
  input_tokens_details?: { cached_tokens?: number | undefined } | undefined;
}

/**
 * Minimal shape of an OpenAI Responses response: what the provider reads. An output item is read
 * by its `type`, then by the fields that type documents.
 */
export interface OpenAIResponse {
  /** The response identifier. */
  id?: string | undefined;
  /** How the response ended: `completed`, `incomplete`, `failed`, or another value. */
  status?: string | undefined;
  /** What went wrong, for a `failed` response. */
  error?: { code?: string | null | undefined; message?: string | undefined } | null | undefined;
  /** Why an `incomplete` response stopped. */
  incomplete_details?: { reason?: string | undefined } | null | undefined;
  /** The output items, in order. */
  output?: ReadonlyArray<{ readonly type: string }> | undefined;
  /** Token counts, when the API reports them. */
  usage?: OpenAIResponsesUsage | null | undefined;
}

/** One server-sent event of a streamed response, read by its `type`. */
export interface OpenAIResponsesStreamEvent {
  /** The event type, such as `response.output_text.delta` or `response.completed`. */
  readonly type: string;
}

/** Structural interface for the OpenAI SDK client surface the whole-response provider uses. */
export interface OpenAIResponsesClient {
  /** The Responses resource; `responses.create` returns one whole response. */
  responses: {
    create(
      params: OpenAIResponsesCreateRequest,
      options?: OpenAIResponsesRequestOptions,
    ): Promise<OpenAIResponse>;
  };
}

/** Structural interface for an OpenAI client that supports streaming. */
export interface OpenAIResponsesStreamingClient {
  /** The Responses resource; `responses.create` returns the stream of events. */
  responses: {
    create(
      params: OpenAIResponsesCreateRequest,
      options?: OpenAIResponsesRequestOptions,
    ):
      | AsyncIterable<OpenAIResponsesStreamEvent>
      | Promise<AsyncIterable<OpenAIResponsesStreamEvent>>;
  };
}

/**
 * Supplies a ChatGPT plan's access token. The provider calls it once before every request and
 * keeps nothing: signing in, storing and renewing the credential belong to the host.
 */
export type OpenAIPlanTokenFunction = () => string | Promise<string>;

/** Options for {@link createOpenAIResponsesProvider} with an API key. */
export interface OpenAIResponsesProviderOptions extends BaseProviderOptions {
  /** An injected client; when absent the provider loads the OpenAI SDK on first call and builds one. */
  client?: OpenAIResponsesClient | undefined;
  /** The API key handed to the SDK; the SDK falls back to `OPENAI_API_KEY` when absent. */
  apiKey?: string | undefined;
  /**
   * Overrides the OpenAI SDK's default base URL. Accepts any string, with no shape validation.
   */
  baseURL?: string | undefined;
  /** Absent in API-key mode: a `token` function selects ChatGPT plan mode. */
  token?: undefined;
}

/**
 * Options for {@link createOpenAIResponsesProvider} on a ChatGPT plan. A `token` function selects
 * plan mode, whose requests always stream, so the injected client is a streaming one. A plan
 * request carries no API key: `apiKey` together with `token` is a `TypeError`.
 */
export interface OpenAIResponsesPlanProviderOptions extends BaseProviderOptions {
  /** An injected streaming client; when absent the provider builds one with a placeholder key. */
  client?: OpenAIResponsesStreamingClient | undefined;
  /** The plan's token function, called once before every request. */
  token: OpenAIPlanTokenFunction;
  /** Never set on a plan: the plan's token is the credential. */
  apiKey?: undefined;
  /**
   * Overrides the base URL, `https://api.openai.com/v1` by default. The environment's
   * `OPENAI_BASE_URL` is never read in plan mode, so a plan token goes only where it was pointed.
   */
  baseURL?: string | undefined;
}

/** Options for {@link createOpenAIResponsesProviderStream}, with an API key or on a plan. */
export type OpenAIResponsesStreamProviderOptions = Omit<
  OpenAIResponsesProviderOptions,
  'client' | 'token'
> & {
  /** An injected streaming client; when absent the provider loads the OpenAI SDK and builds one. */
  client?: OpenAIResponsesStreamingClient | undefined;
  /** The plan's token function; selects plan mode, and excludes `apiKey`. */
  token?: OpenAIPlanTokenFunction | undefined;
};
