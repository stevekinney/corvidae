# Operative OpenAI

This package runs on Cloudflare Workers with `nodejs_compat`. Supply an OpenAI client through the provider configuration.

`@lostgradient/operative-openai` is the OpenAI model provider for [`@lostgradient/operative`](../operative/README.md). It holds the Chat Completions generate function and its streaming sibling, the batch client, the embedder, the stream normalizer, and the structural client types a test double or a proxy can satisfy. Because the factories speak the Chat Completions shape, they also work against any OpenAI-compatible endpoint (LM Studio, Ollama, Groq, and the like) through `baseURL`. Operative's loop is provider-neutral; the shared model, effort, and catalog tables this package resolves against stay in Operative and reach it through `@lostgradient/operative/provider-kit`.

## Workspace usage

Declare `"@lostgradient/operative-openai": "workspace:*"` in the consuming workspace's dependencies. The private package exports TypeScript source from `@lostgradient/operative-openai` and its test doubles from `@lostgradient/operative-openai/testing`; the consumer compiles it. It loads `openai` on the first call, so a host that never reaches this provider never loads the SDK.

Its source imports Operative only through `@lostgradient/operative/provider-kit`. Its tests also use `@lostgradient/operative` and `@lostgradient/operative/provider-testing`.

## What It Exports

- `createOpenAIProvider(options)` returns a `GenerateFunction` backed by the Chat Completions API. `createOpenAIProviderStream(options)` returns the streaming counterpart.
- `OpenAIOutputLimitError` is what both factories throw when a response stops at `finish_reason: "length"`. Its text is cut short and its tool calls may be, so nothing in it is returned or executed. It is a non-retryable `ProviderContractError` carrying the billed `usage` and the `responseId`. An agent run over this provider ends with `finishReason: 'error'`, and the run's `AgentRunError` holds it as `cause`. `isOpenAIOutputLimitError` recognizes it from another package copy.
- `openaiProvider` is the `ProviderDefinition` a host registers by name. Its `OpenAIProviderConfiguration` is the shared `ProviderConfigurationBase` plus every factory option.
- `createOpenAIResponsesProvider(options)` and `createOpenAIResponsesProviderStream(options)` are the same for the Responses API, with an API key. The provider is stateless: each request sets `store: false`, asks for encrypted reasoning, and carries the whole history in `input`, and a reasoning item replays ahead of the call or text it came with. `openaiResponsesProvider` is its `ProviderDefinition`, named `openai-responses` because a catalog refuses two rows with one provider and model; `openAIResponsesRows(options?)` is its rows, one per model of `openAIRows`. `stopSequences` has no Responses field, so it is dropped and named in `metadata.droppedParameters`. Errors keep the provider `openai`.
- A `token` function in place of `apiKey` runs the Responses provider on a ChatGPT plan. The provider calls it once before every request and sends the result as that request's bearer token; signing in, storing and renewing the credential belong to the host. A plan request always streams (the whole call collects the stream), sends no token cap, temperature, `topP` or request metadata (each one set is dropped and named in `metadata.droppedParameters`), and sends the configured model name unchanged. `token` together with `apiKey` is a `TypeError`. A failure the plan endpoint explains is an `OpenAIPlanError` (`isOpenAIPlanError`) with a `kind`, `code`, `statusCode`, `requestId`, `param` and `retryable`, and a usage limit is never retried or sent anywhere else. `listOpenAIPlanModels({ token, fetch, baseURL, signal })` lists the models the plan offers. Which billing source a host may use, and that a failed plan call never falls back to a key, is the host's admission decision: `@lostgradient/model-connections` (`createProviderAdmission`) judges it before the provider is called, and this package neither chooses nor switches a billing source.
- `openAIRows(options?)` is the provider's catalog rows, one per model and frozen. `options.freshness` stamps every row. `options.baseURL`, or an `OPENAI_BASE_URL` in the environment, makes the endpoint ambiguous: the rows then report `endpointAmbiguous`, no batch inference and an `unknown` availability, because the request may reach a server that is not OpenAI's. The OpenAI plugin passes them as its provider's `rows`.
- `openAIPricingTable` is the list prices by model (`ModelPricing`), the source of each row's `pricing`; a host that prices a run passes it as `customPricing`.
- `resolveOpenAIModel(model)` resolves an alias in `OPENAI_MODEL_ALIASES` to its model and passes any other name through. `resolveOpenAIEffort(tier, model)` clamps an effort tier to `high` on a reasoning model (`OPENAI_REASONING_MODELS`) and returns `undefined` for any other.
- `createOpenAIBatchClient(options)` wraps `client.batches`.
- `createOpenAIEmbedder(options)` returns an `Embedder` backed by the Embeddings API.
- `normalizeOpenAIStream` turns a stream of Chat Completions chunks into Operative stream events.
- The structural client types (`OpenAIClient`, `OpenAIStreamingClient`, `OpenAIBatchClient`, `OpenAIEmbeddingClient`) and the request, response, and chunk types they use.
- The response-format and tool-choice mappers (`toOpenAIResponseFormat`, `toOpenAIToolChoice`) and the message mapper (`mapOpenAIMessage`) the factories are made of.
- From `@lostgradient/operative-openai/testing`: canned responses and stream chunks, and `createMockOpenAIClient` and `createMockOpenAIStreamingClient`, which record the requests they receive.

## Registering the provider

A host that picks a model provider by name holds a `ProviderDefinition`: a `name` and two methods, `generate(configuration, pluginConfiguration)` and `stream(configuration, pluginConfiguration)`. The second argument is the validated plugin configuration; pass `{}` when the provider has no plugin-level configuration. `openaiProvider` passes both objects to `createOpenAIProvider` and `createOpenAIProviderStream`, so a field the shared `ProviderConfigurationBase` does not name, such as an injected `client`, still reaches the factory:

```typescript
import type { ProviderDefinition } from '@lostgradient/operative';
import { openaiProvider } from '@lostgradient/operative-openai';

// A host registers one definition per provider package it uses.
const definitions: ProviderDefinition[] = [openaiProvider];

const generate = definitions
  .find((definition) => definition.name === 'openai')
  ?.generate?.({ provider: 'openai', model: 'gpt-4o' }, {});
```

`stream` returns a streaming generate function, which a host wraps with `withEnhancedStreaming` to get an ordinary one. An injected `client` has to serve both methods, because one configuration feeds both; to inject a client that serves only one, call the factory directly.

## Calling the factory directly

```typescript
import { createOpenAIProvider } from '@lostgradient/operative-openai';

const generate = createOpenAIProvider({ model: 'gpt-4o' });
```

`apiKey` is optional: the SDK falls back to the `OPENAI_API_KEY` environment variable. The model name goes through Operative's alias registry, so a short alias resolves to the model it names.

## Providers behind a proxy

`createOpenAIProvider` and `createOpenAIProviderStream` accept a `baseURL` override and an arbitrary `apiKey` string with no shape validation—both pass straight to the SDK client, so a credential-injecting proxy can sit in front of OpenAI and swap in the real key server-side. The same override points the factories at an OpenAI-compatible local server:

```typescript
import { createOpenAIProvider } from '@lostgradient/operative-openai';

const generate = createOpenAIProvider({
  model: 'gpt-4o',
  apiKey: 'placeholder-token', // never a real key—the proxy injects it
  baseURL: 'https://llm-proxy.internal.example.com/v1',
});
```

Each generate call issues one `POST` to `/chat/completions` (streaming uses the same path), authenticated with an `authorization: Bearer <token>` header. `test/proxy-contract.test.ts` runs both factories through a real SDK client against a local `Bun.serve` mock and asserts that exact `(method, path)` set over a multi-step run. Use it to build a proxy allowlist. The provider issues no token-counting, models-list, or beta/experimental endpoint call as part of a normal generate step.

## Per-run request metadata

`requestMetadata` (a `Record<string, string>`) attaches to every generate request of a run and is mapped to the Chat Completions `metadata` field, a native string-keyed map of up to 16 keys:

```typescript
import { createOpenAIProvider } from '@lostgradient/operative-openai';

const generate = createOpenAIProvider({
  model: 'gpt-4o',
  requestMetadata: { requestId: 'run-42', tenant: 'acme' },
});
```

## Live tool-call streaming

By default a host reconstructs tool-call events from the resolved `GenerateResponse`, so they land after the provider response has closed. `withEnhancedStreaming`'s `liveToolCalls` option changes that. The OpenAI streaming adapter pushes through `StreamingHandle.report` as the provider emits, from `delta.tool_calls`, so `stream:tool-call-start` and `stream:tool-call-delta` reach a host while the response is still open:

```typescript
import { TypedEventTarget } from '@lostgradient/lifecycle';
import { withEnhancedStreaming } from '@lostgradient/operative';
import type { StreamEventMap } from '@lostgradient/operative';
import { createOpenAIProviderStream } from '@lostgradient/operative-openai';

const eventTarget = new TypedEventTarget<StreamEventMap>();
const provider = createOpenAIProviderStream({ model: 'gpt-4o', apiKey: '...' });

const generate = withEnhancedStreaming(provider, {
  eventTarget,
  liveToolCalls: true,
});
```

Operative's README lists the rest of what to know before turning it on.

## Batches

`createOpenAIBatchClient` wraps `client.batches` with a lazily constructed client and `ProviderError` normalization. OpenAI takes no inline requests: upload a JSONL file with purpose `batch` through `client.files`, then name it by `input_file_id`. Results come back as an uploaded file, so a caller reads `output_file_id` through `client.files` rather than off the batch:

```typescript
import { createOpenAIBatchClient } from '@lostgradient/operative-openai';

const batches = createOpenAIBatchClient();

const batch = await batches.create({
  completion_window: '24h',
  endpoint: '/v1/chat/completions',
  input_file_id: 'file-abc123',
});
const latest = await batches.retrieve(batch.id);
```

The client has no `baseURL` option: it constructs the SDK client without one, so the SDK honors `OPENAI_BASE_URL`. `openAIRows()` reads the same variable, so `getProviderCapabilities('openai', { descriptors: openAIRows() })` in Operative reports no batch inference while it is set, and what the rows advertise and where a request lands agree.

## Embeddings

`createOpenAIEmbedder` returns an `Embedder` backed by the Embeddings API. `model` defaults to `text-embedding-3-small`:

```typescript
import { createOpenAIEmbedder } from '@lostgradient/operative-openai';

const embedder = createOpenAIEmbedder({ model: 'text-embedding-3-small' });
```

## OpenTelemetry

`instrumentGenerate` from `@lostgradient/operative` wraps any `GenerateFunction`, this one included, with a single CLIENT span per call that carries the model, provider, and token usage:

```typescript
import { instrumentGenerate } from '@lostgradient/operative';
import { createOpenAIProvider } from '@lostgradient/operative-openai';

declare const tracer: Parameters<typeof instrumentGenerate>[1]['tracer'];

const rawGenerate = createOpenAIProvider({ model: 'gpt-4o' });
const generate = instrumentGenerate(rawGenerate, {
  provider: 'openai',
  model: 'gpt-4o',
  tracer,
});
```

## Dispatching through a selected connection

`@lostgradient/operative-openai/connection` is an optional entry for a host that has authorized a model connection (`@lostgradient/model-connections`). It binds the Responses provider to that one connection and never changes its payer: a ChatGPT plan connection talks to the plan endpoint with the plan's token, an API-key connection talks to its own endpoint with its key, and no failure sends a request to the other. The root entry does not import it.

The host supplies three things and nothing is a singleton: an admission (its own authority, its own credential operation and its own failure record, as `createProviderAdmission` builds one), the descriptor and admission request of the selection, and a `fetch`. The entry's ports are structural, so it depends on no application, engine or `@lostgradient/model-connections` module.

```typescript
import { createAgent } from '@lostgradient/operative';
import {
  createMemoryDiscoveryCache,
  createModelDiscovery,
  createProviderAdmission,
  type AdmissionAuthority,
  type AdmissionRequest,
  type ConnectionAuthority,
  type CredentialReader,
  type DiscoveryAuthority,
  type FailureRecorder,
  type ModelConnection,
} from '@lostgradient/model-connections';
import {
  createOpenAIResponsesConnection,
  OpenAIConnectionError,
} from '@lostgradient/operative-openai/connection';

// The host's own records, credential operation and `fetch`: nothing here is a singleton.
declare const authority: ConnectionAuthority;
declare const policy: AdmissionAuthority;
declare const failures: FailureRecorder;
declare const readCredential: CredentialReader;
declare const hostFetch: (input: string, init?: RequestInit) => Promise<Response>;
declare const selected: ModelConnection;
declare const request: AdmissionRequest;

const admission = createProviderAdmission({
  authority,
  admission: policy,
  failures,
  readCredential,
});
const connection = createOpenAIResponsesConnection({
  admission,
  connection: selected,
  request,
  fetch: hostFetch,
});

// An agent over the connection: every model call is admitted again, and none changes the payer.
const agent = createAgent({ generate: connection.generate({ model: 'gpt-5' }) });
const result = await agent.run('Say hello.').result();
if (result.finishReason === 'error') {
  const cause = (result.error as { cause?: unknown }).cause;
  if (cause instanceof OpenAIConnectionError) {
    // `reason` says who refused, `failure` the code the host recorded, `detail` the sanitized facts.
    console.error(cause.reason, cause.failure, cause.detail);
  }
}

// The same connection lists its own models through the host's discovery.
declare const discoveryAuthority: DiscoveryAuthority;
const discovery = createModelDiscovery({
  authority: discoveryAuthority,
  provider: connection.discoveryProvider(),
  cache: createMemoryDiscoveryCache(),
  clock: { now: () => Date.now() },
  freshForMilliseconds: 60_000,
  quotaStaleAfterMilliseconds: 60_000,
});
const catalog = await discovery.read(selected, {
  principal: request.principal,
  workspace: request.workspace,
  operation: 'models.list',
  deployment: request.deployment,
});
```

`createOpenAIResponsesConnection({ admission, connection, request, fetch, planBaseURL?, apiKeyBaseURL? })` copies its inputs at once and throws a `TypeError`, with nothing sent, for a connection that is not a plan billed to the plan or an API key billed to the key, or not for model inference. It returns `{ mode, generate(model), stream(model), discoveryProvider() }`.

- Every call is admitted, and every HTTP request of the call is admitted again just before it is sent, with the credential that second admission read. Whatever the host's state was when the request was built, it is read again after the last `await`, so a withdrawn deployment, a changed account, a cancelled call or a credential the operation could not return sends nothing. The SDK client holds a placeholder key, reads no key, endpoint, organization, project or log level from the environment, and never resends a request. Each request carries only `authorization`, `content-type`, `accept` and, on the SDK's own calls, its `user-agent`, so `OPENAI_CUSTOM_HEADERS` adds and replaces nothing. The SDK's `x-stainless-*` headers are not sent.
- A call that fails is recorded under one of the stable `ProviderFailureCode`s, through the host's own failure record, and throws an `OpenAIConnectionError`: a fixed message, no `cause`, a `reason` (the admission's refusal, `provider-failure` or `cancelled`), a `failure` code, and a `detail` of allowlisted facts (the plan error `kind`, status, vendor code, request identifier, the offending `param`, the `stop`, billed usage). Each string in the detail is plain text that does not hold the token, and none is the model's or the vendor's own wording. A usage limit, a cut stream and a lost acknowledgment each cost the one request they sent: the host's record then refuses every selection that existed, so a retry or another payer needs a new explicit selection. A response that arrived and ended on the model's own terms (an output limit, a content filter, a refusal, tool arguments that do not parse) was served by the selected payer, so no failure is recorded and the selection stands. It is rethrown as the provider's own error (a `ProviderContractError` or `ToolCallParseError`), so an agent loop's retry guards still recognize it and send one request, not one per attempt; when that error itself held a credential, the same class is rebuilt without its text, so it is still one the loop never retries. The returned functions carry the selected model's backend descriptors, so an agent's media admission needs no custom estimator, and a response format is deep-copied when the model call is made. A call its caller cancels is not recorded either. `createOpenAIResponsesConnection` throws a `TypeError` for an `admission` without `admit` and `dispatch`.
- `generate(model)` and `stream(model)` take the Responses provider's options minus `client`, `token`, `apiKey` and `baseURL` (naming one is a `TypeError` and nothing is sent, because the connection owns its credential and endpoint), read once when the function is made, and return what the provider returns: tool calls with their arguments, usage, and `metadata.droppedParameters` for each setting a plan endpoint does not take.
- `discoveryProvider()` is the provider side of `createModelDiscovery`. It lists a plan's offered models or an API key's models through the same per-request admission, refuses a read for another connection, revision, billing source or scope before any request, and reports no quota, which discovery reads as `unknown`. A list the endpoint answered with a success but that cannot be read (no list, not an array, truncated, the other payer's shape, entries that name no model) is `malformed-response` for both a plan and an API key; a request with no answer, or a failure status, is `unreachable`.

## Local inference with Ollama

`@lostgradient/operative-openai/ollama-connection` binds the Chat Completions provider to one Ollama server and one host-authorized [model connection](../model-connections/README.md). `createOllamaConnection({ admission, connection, request, fetch, endpoint })` returns `generate(model)`, `stream(model)` and `discoveryProvider()`.

- The descriptor must be `runtime: 'local'`, `auth: 'none'`, `billing: 'none'`. No credential is read or sent, and no environment variable is read into a call. There is no price or catalog row, and quota is unknown.
- `endpoint` is the only destination, and has no default. A model call cannot set `baseURL` or `client`, and a redirect is refused without being followed.
- The host chooses the address, and the connection neither resolves nor restricts it. `runtime: 'local'` is what the descriptor declares, so "local only" is not enforced for host names: one that points at another machine is accepted, and the prompt goes there.
- Before each call the server's [model list](https://docs.ollama.com/api/tags) is read. A model that is not installed is refused (`model-not-installed`): nothing is pulled and nothing falls back to a paid provider. A model with `remote_model` or `remote_host`, or a [cloud](https://docs.ollama.com/cloud) name (`:cloud`, `-cloud`), is refused (`remote-model-refused`), and `discoveryProvider()` leaves it out. An unreachable server is `runtime-unavailable`.

The check trusts what the configured server says about itself, and a model replaced on the server between the check and the call is not seen; setting [`OLLAMA_NO_CLOUD=1`](https://docs.ollama.com/faq) on the server turns forwarding off at its source. Requests go to Ollama's [OpenAI-compatible API](https://docs.ollama.com/api/openai-compatibility). Checked 2026-12-24 with `openai` 7.15.0.

## Testing

`@lostgradient/operative-openai/testing` exports the doubles this package's own tests use. A mock client records every request and returns queued responses, so a test drives the factory without the SDK or a network:

```typescript
import { createOpenAIProvider } from '@lostgradient/operative-openai';
import { createMockOpenAIClient, openAITextResponse } from '@lostgradient/operative-openai/testing';

const client = createMockOpenAIClient([openAITextResponse]);
const generate = createOpenAIProvider({ model: 'gpt-4o', client });
```

After `generate` runs, `client._calls` holds each request body that was sent.

`test/contract.test.ts` runs `runProviderContract` from `@lostgradient/operative/provider-testing` against `openaiProvider`, which checks what every provider package shares: its name, handing the whole configuration and the injected `client` to both factories, the backend descriptor for the resolved model, and keeping unavailable tools out of the request.

## Commands

```bash
bunx turbo run lint typecheck test --filter=@lostgradient/operative-openai
```
