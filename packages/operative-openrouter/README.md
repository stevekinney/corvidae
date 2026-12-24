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

## Model connections

`@lostgradient/operative-openrouter/connection` binds this provider to one host-authorized [model connection](../model-connections/README.md). `createOpenRouterConnection({ admission, connection, request, fetch })` returns `generate(model)` and `stream(model)`. Only `auth: 'api-key'` with `billing: 'api-key'` is accepted; every request is admitted again immediately before it is sent, goes only to `https://openrouter.ai/api/v1` through your `fetch`, and carries only the key that admission read. OpenRouter meters an API key: neither sign-in below is a consumer subscription, and a price or cost OpenRouter does not report stays absent.

## Sign-in

`@lostgradient/operative-openrouter/sign-in` obtains that key, either through OpenRouter's [OAuth PKCE flow](https://openrouter.ai/docs/use-cases/oauth-pkce) or from a key the person pastes. `createOpenRouterSignIn({ pending, credentials, fetch })` takes:

- `pending`: `savePending` and `takePending`, which the credential store of `@lostgradient/model-connections/credential-store` has. `takePending` must return an entry at most once.
- `credentials`: `save`, `revoke` and `status`, which `createOutboundCredentials` of `@lostgradient/credentials/outbound` has. `save` must refuse over a revoked connection.

`begin({ ownerId, workspaceId, redirectUri })` returns the `authorizationUrl` to open and a new `connectionId`. `complete({ ownerId, workspaceId, callbackUrl })` finishes it. `connectWithKey({ ownerId, workspaceId, key })` saves a pasted key under a new `connectionId`. `disconnect({ ownerId, workspaceId, connectionId })` revokes it, during a sign-in or after. Register the connection only on `ok: true`. No result holds a key, code or verifier, and no method throws for a failed sign-in.

A `cleanup-failed` result, from `complete` or `connectWithKey`, means the save and the revoke that follows it both failed, so the key may still be stored. Keep its `connectionId` and `disconnect` it once the store answers.

`disconnect` removes the key from your store only. It does not revoke the key at OpenRouter, where it can still spend the person's credits. The person deletes it themselves on their [OpenRouter API keys page](https://openrouter.ai/settings/keys), which OpenRouter's [authentication documentation](https://openrouter.ai/docs/api_reference/authentication) names (checked 2026-12-24).

| Case | Result `code` | Exchange requests | Credential writes | Usable credential | Pending entry |
| --- | --- | --- | --- | --- | --- |
| begin | (authorization URL) | 0 | 0 | none | saved for ten minutes |
| begin, pending store fails | `save-failed` | 0 | 0 | none | none |
| callback | success | 1 | 1 | the new one | consumed |
| duplicate or racing callback | `unknown-state` for all but one | 1 in all | 1 in all | one | consumed once |
| denied (no `code`, or `error`) | `denied` | 0 | 0 | none | consumed when the callback carries `state` |
| expired | `unknown-state` or `expired` | 0 | 0 | none | gone |
| wrong owner or workspace | `unknown-state` | 0 | 0 | none | left for its owner |
| wrong redirect | `wrong-redirect` | 0 | 0 | none | consumed |
| exchange answers an error or a redirect | `exchange-refused` | 1 | 0 | none | consumed |
| exchange unreachable | `exchange-unavailable` | 1 | 0 | none | consumed |
| exchange answer malformed | `malformed-response` | 1 | 0 | none | consumed |
| disconnected before the callback | `disconnected` | 0 | 0 | none | consumed |
| disconnected during the exchange | `disconnected` | 1 | refused | none | consumed |
| save fails | `save-failed` | 1 | 1 | none: the connection is revoked | consumed |
| save fails and so does the revoke | `cleanup-failed`, with the `connectionId` | 1 | 1 | the key may be stored and usable; `disconnect` that `connectionId` once the store answers | consumed |

OpenRouter sends no `state` when the person denies, so any callback without a `code` is read as a denial; that reading is this package's, not documented behavior. Codes are single-use and expire after ten minutes. Checked 2026-12-24 against the flow above and OpenRouter's [OpenAPI description](https://openrouter.ai/openapi.json) of `POST /api/v1/auth/keys`, with `openai` 7.15.0.

## Zero data retention

Set `zdr: true` in a factory's options, or in either of the definition's configurations, to require [zero data retention](https://openrouter.ai/docs/guides/features/zdr). It is off by default, and any value but `false` or none turns it on.

**The promise:** with `zdr: true`, your prompt goes only to model endpoints OpenRouter lists as zero-retention, plus [Safety Retention](https://openrouter.ai/docs/guides/features/zdr) endpoints that may keep prompts to check for abuse unless your OpenRouter account or guardrail is set to "ZDR only", and OpenRouter may still keep content its child-safety screening flags. The account setting is in your [privacy settings](https://openrouter.ai/settings/privacy) or a [guardrail](https://openrouter.ai/docs/guides/features/guardrails); no request field excludes Safety Retention.

`zdr` does not cover plugins. This package turns off only web search, so turn off any other plugin your account enables by default, and any "Prevent overrides" on web search, before sending private notes. [Armor](https://openrouter.ai/docs/guides/features/plugins/armor) and [Alignment](https://openrouter.ai/docs/guides/features/plugins/alignment) are covered: their evaluators run with zero retention. OpenRouter's [data collection page](https://openrouter.ai/docs/guides/privacy/data-collection) also says it samples a small number of prompts for categorization, done by a model with a zero-data-retention policy.

The promise is about the request this package sends. Account features that you turn on still copy prompts: [Input & Output Logging](https://openrouter.ai/docs/guides/features/input-output-logging) stores them and [Broadcast](https://openrouter.ai/docs/guides/features/broadcast) sends them on. An endpoint you declare zero-retention on your own provider key is OpenRouter's to trust.

- Every request, whole or streamed and on each SDK retry, carries `provider: { data_collection: "deny", zdr: true }`, whatever `dataCollection` says. One with a response format also carries [`require_parameters: true`](https://openrouter.ai/docs/guides/routing/provider-selection).
- Every request carries `plugins: [{ id: "web", enabled: false }]`, which [turns off a web search your account enables by default](https://openrouter.ai/docs/guides/features/plugins). The exception: an account that sets "Prevent overrides" for web search keeps it on.
- Perplexity Sonar models are allowed. They search the web, and their endpoints are on the zero-retention list.
- When no endpoint qualifies, the call throws `OpenRouterNoEligibleEndpointError`, which names the model and is never retryable. It is recognized by OpenRouter's "No endpoints found matching your data policy", "No endpoints found that can handle the requested parameters" and [routing 503](https://openrouter.ai/docs/api_reference/errors-and-debugging) sentences; its `error_type` is used only to rule a refusal out. Any other 404 says it may be an unknown model or one with no zero-retention endpoint.

Some requests could send the prompt somewhere `zdr` does not reach, so they throw `OpenRouterUnsentRequestError`, with a `reason`, and nothing is sent:

| `reason` | Refused |
| --- | --- |
| `model` | Anything but `author/name` in ASCII letters, digits, `.`, `_` and `-`, with an optional leading `~` and a suffix below, so no `@` ([presets](https://openrouter.ai/docs/guides/features/presets)) or percent-encoding; any `openrouter/` model, `typesafe/jev-router`, `nvidia/switchyard` and `~unbiased/pareto-latest` ([routers](https://openrouter.ai/docs/guides/routing/routers/overview)), and any [suffix](https://openrouter.ai/docs/guides/routing/model-variants/overview) but `:free`, `:nitro`, `:floor`, `:exacto`, `:thinking` and `:extended`, so never `:online` |
| `document` | A document part: OpenRouter reads a [PDF](https://openrouter.ai/docs/guides/overview/multimodal/pdfs) for a model without file input with its own OCR key. Send the text instead |
| `tool-name` | A tool named `web_search…` or `openrouter:…`, which OpenRouter may [run itself](https://openrouter.ai/docs/guides/routing/model-variants/online). Rename it |

`fetchOpenRouterRows({ zdr: true })` lists only models on [OpenRouter's zero-data-retention endpoint list](https://openrouter.ai/api/v1/endpoints/zdr) that a request accepts, without Safety Retention endpoints, so it lists fewer models than an account that allows them can reach. Each row's tool and structured-output support is what any qualifying endpoint has. Its context window and output limit are the smallest among them, so a request routed to any of them fits. Its prices are the cheapest qualifying tier, those of the endpoint whose prompt and completion prices sum lowest, so an ordinary request can cost more. No row takes a document. If either list cannot be read, or yields nothing well formed, it throws `OpenRouterCatalogError`, with a `reason`, and never returns the seed rows. `openrouterProvider` and `openRouterSeedRows()` are not filtered.

A client you inject receives the same request body, and its own retry settings apply. The setting is this provider's alone: an Operative fallover chain can move a failed call to a provider without it.

## Rows

A row exists for each model that outputs text, with its context window, maximum output, per-million-token prices (cache read when listed; cache write as listed, or the prompt price when it is not, on the assumption that OpenRouter then bills writes as input), and whether it takes tools, structured output and native effort. Rows advertise text, image and document input only, which is what the Chat Completions request mapping can send. No row declares native decision kinds, so the plugin identity digest does not change with the fetched list. Router models priced `-1` have no row.

`src/openrouter-seed.ts` holds the raw `/models` records of the seed models. To refresh one, copy its record unedited from a fresh `GET /api/v1/models` response; a test checks each record against the recorded response under `src/test/`.
