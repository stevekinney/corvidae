# @lostgradient/plugin-openrouter

An Interborough plugin that contributes the OpenRouter model provider (`createOpenRouterDefinition` from `@lostgradient/operative-openrouter`) and its catalog rows. An agent names a model as `openrouter/<vendor>/<model>`, such as `openrouter/anthropic/claude-sonnet-4.5`; the reference splits on its first `/`, so the rest is the model. A run records the cost OpenRouter reports.

| Setting | Default | What it is |
| --- | --- | --- |
| `models` | every model the catalog holds | An optional allowlist of model IDs. The plugin contributes the whole catalog and the host applies the allowlist from `plugins.openrouter.configuration.models` on every catalog load, so a change to it applies without a restart. As for every provider, the host skips the plugin with a `configuration-invalid` problem that names the entry when an entry matches no row of the catalog the plugin contributed. That catalog is read once at startup, so an entry outside the seed rows needs the key set, and the read to succeed, at startup. |
| `dataCollection` | `deny` | `deny` or `allow`. `deny` asks OpenRouter to route only to endpoints that do not collect data; `allow` lets it route to any endpoint. |

The plugin declares the Bungalow secret `openrouter-api-key`. Until it is saved the plugin is `needs-setup`, and the host offers none of its models. A remote deployment supplies the key as `INTERBOROUGH_SECRET_OPENROUTER_API_KEY`.

The catalog is read once, at startup. When the key is set then, the rows are OpenRouter's live model list, fetched within `OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS` (5,000) and ordered with the seed models first, in seed order. Without a key, or when the read fails or times out, the rows are the seed rows, and no request is made without a key. A key saved later is used for calls at once; the live list follows at the next restart.

`createOpenRouterPlugin({ fetch, client })` builds the plugin over a `fetch` and a model client of a test's own. The default export uses the global `fetch` and no client. `src/plugin.test.ts` runs the plugin conformance suite. Refresh the committed identities after a schema change with `bun scripts/check-plugin-identities.ts --write plugins/openrouter`.
