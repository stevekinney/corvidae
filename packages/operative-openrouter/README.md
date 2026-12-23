# Operative OpenRouter

This package runs on Cloudflare Workers with `nodejs_compat`. Supply an OpenRouter API key, or an OpenAI-shaped client, through the provider configuration.

`@lostgradient/operative-openrouter` is the OpenRouter model provider for [`@lostgradient/operative`](../operative/README.md). It calls OpenRouter's Chat Completions endpoint (`https://openrouter.ai/api/v1`) with any model OpenRouter lists, sending the model ID verbatim, such as `anthropic/claude-sonnet-4.5` or `meta-llama/llama-3.3-70b-instruct:free`. It builds its generate functions from the exported mappers of [`@lostgradient/operative-openai`](../operative-openai/README.md), so it adds only what is OpenRouter's own: the routing policy, the reasoning parameter, the usage and cost mapping, and the catalog.

## Workspace usage

Declare `"@lostgradient/operative-openrouter": "workspace:*"` in the consuming workspace's dependencies. The private package exports TypeScript source from `@lostgradient/operative-openrouter`; the consumer compiles it. It loads `openai` on the first call, so a host that never reaches this provider never loads the SDK. Its source imports Operative only through `@lostgradient/operative/provider-kit`.

## What It Exports

- `createOpenRouterProvider(options)` returns a `GenerateFunction`; `createOpenRouterProviderStream(options)` returns the streaming counterpart. Both take the shared base options plus `apiKey`, `client`, `fetch`, `dataCollection`, `zdr` and `rows`.
- `createOpenRouterDefinition({ rows, client })` returns the `ProviderDefinition` named `openrouter`, built over `rows`. `client` is optional and has the type `OpenAIClient & OpenAIStreamingClient`, so a test can inject a stub. `openrouterProvider` is that definition over the seed rows.
- `openRouterRowsFromModels(response)` turns the body of `GET /api/v1/models` into `{ rows, skipped }`: frozen catalog rows, and the count of records it left out.
- `fetchOpenRouterRows({ fetch, signal })` fetches that list without a key and returns its rows, or `openRouterSeedRows()` when the request fails, the signal aborts, or the body is not a model list. With `zdr` it throws instead: see [Zero data retention](#zero-data-retention).
- `openRouterSeedRows()` returns the curated seed's rows, stamped `source: 'static'`.
- `buildOpenRouterUsage(usage)` maps OpenRouter's `usage` to Operative's `TokenUsage`.

## Behavior

- Every request carries `provider: { data_collection: "deny" }`. The plugin configuration's `dataCollection: 'allow'` is the only way to send `"allow"`, and [`zdr`](#zero-data-retention) overrides it. Set `providerRoute: { name, requireParameters: true }` to send the named upstream in `order`, set `allow_fallbacks: false`, and require the selected endpoint to support all request parameters.
- An effort, steered or configured, goes as `reasoning: { effort }` with the same tier name, and only when the row for the model lists native effort. `reasoning_effort` is never sent, and `effectiveEffort` reports the tier sent or `none`.
- No `stream_options` is sent: OpenRouter always reports usage. `prompt` excludes cached and cache-written tokens, `cacheReadTokens` comes from `cached_tokens`, `cacheCreationTokens` from `cache_write_tokens`, and `reportedCost` from `usage.cost`. An absent field stays absent.
- Whole and streamed responses expose `metadata.providerResponse` with OpenRouter's `id`, serving `model`, and serving `provider`; each value is `null` when OpenRouter omits it.
- Every error is a `ProviderError` for `openrouter`. OpenRouter's own message is kept, so a refusal such as "No endpoints found matching your data policy" reaches the caller. A 429 is retryable; a 400, 401, 402 or 404 is not.
- No attribution header is sent, and the provider never falls back to `OPENAI_API_KEY`: without a key it fails as a 401 before any request.
- A response that stops at `finish_reason: "length"`, whole or streamed, throws `OpenRouterOutputLimitError`: its text is cut short and its tool calls may be, so nothing in it is returned or executed. It is a non-retryable `ProviderContractError` carrying the billed `usage`, the upstream `nativeFinishReason` (such as `max_tokens`) and the `responseId`. An agent run over this provider ends with `finishReason: 'error'`, and the run's `AgentRunError` holds it as `cause`; `isOpenRouterOutputLimitError` recognizes it from another package copy.

## Zero data retention

Set `zdr: true` in a factory's options, or in either of the definition's configurations, to require [zero data retention](https://openrouter.ai/docs/guides/features/zdr). It is off by default, and any value but `false` or none turns it on.

- Every request, whole or streamed and on each SDK retry, carries `provider: { data_collection: "deny", zdr: true }`, whatever `dataCollection` says. One with a response format also carries [`require_parameters: true`](https://openrouter.ai/docs/guides/routing/provider-selection).
- When no endpoint of the model qualifies, the call throws `OpenRouterNoEligibleEndpointError`, which names the model and is never retryable. It is recognized by OpenRouter's "No endpoints found" and "No endpoints available" refusals; any other error arrives as before.
- `fetchOpenRouterRows({ zdr: true })` lists only models on [OpenRouter's zero-data-retention endpoint list](https://openrouter.ai/api/v1/endpoints/zdr), and reads tool and structured-output support from those endpoints alone. If either list cannot be read it throws `OpenRouterCatalogError`, with a `reason`, and never returns the seed rows. `openrouterProvider` and `openRouterSeedRows()` are not filtered.

Three limits are OpenRouter's, and a request field cannot close them:

- `zdr: true` also reaches Safety Retention endpoints, which may keep prompts, unless the account or a guardrail is set to "ZDR only". Set that for a strict promise. The catalog leaves those endpoints out either way, so it lists fewer models than an account that allows them can reach.
- It does not cover plugins or tool backends, such as the web search that an `:online` model suffix or an account default turns on.
- An endpoint you declare zero-data-retention on your own provider key is OpenRouter's to trust.

A client you inject receives the same request body, and its own retry settings apply.

## Rows

A row exists for each model that outputs text, with its context window, maximum output, per-million-token prices (cache read when listed; cache write as listed, or the prompt price when it is not, on the assumption that OpenRouter then bills writes as input), and whether it takes tools, structured output and native effort. Rows advertise text, image and document input only, which is what the Chat Completions request mapping can send. No row declares native decision kinds, so the plugin identity digest does not change with the fetched list. Router models priced `-1` have no row.

`src/openrouter-seed.ts` holds the raw `/models` records of the seed models. To refresh one, copy its record unedited from a fresh `GET /api/v1/models` response; a test checks each record against the recorded response under `src/test/`.
