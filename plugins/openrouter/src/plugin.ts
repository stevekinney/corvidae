import { definePlugin } from '@lostgradient/interborough-plugin';
import {
  createOpenRouterDefinition,
  fetchOpenRouterRows,
  openRouterSeedRows,
  type OpenRouterDefinitionOptions,
  type OpenRouterFetch,
} from '@lostgradient/operative-openrouter';
import type { BackendDescriptor } from '@lostgradient/operative/provider-kit';
import { z } from 'zod';

/** The Bungalow secret that holds the OpenRouter API key. */
export const OPENROUTER_API_KEY_SECRET = 'openrouter-api-key';

/**
 * How long startup waits for OpenRouter's live model list before it settles for the seed rows, in
 * milliseconds. The plugin loads once, at startup, so this bounds how long a slow network delays it.
 */
export const OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS = 5_000;

/**
 * The plugin's configuration, `plugins.openrouter.configuration` in Bungalow's `configuration.json`:
 * an optional allowlist of model IDs, and whether OpenRouter may route to endpoints that collect
 * data (`'deny'` unless the owner allows it).
 */
export const openRouterConfiguration = z
  .object({
    models: z.array(z.string().min(1)).min(1).optional(),
    dataCollection: z.enum(['deny', 'allow']).default('deny'),
  })
  .strict();

/** What {@link createOpenRouterPlugin} injects, for a test. */
export interface OpenRouterPluginOptions {
  /** The `fetch` the startup catalog read uses. Defaults to the global one. */
  readonly fetch?: OpenRouterFetch | undefined;
  /** A client every OpenRouter call uses. Defaults to none: each call builds its own. */
  readonly client?: OpenRouterDefinitionOptions['client'];
}

/** Seed models first, in seed order, then the rest of `live` in its own order. */
function seedFirst(live: readonly BackendDescriptor[]): readonly BackendDescriptor[] {
  const byModel = new Map(live.map((row) => [row.model, row]));
  const seeded = new Set<string>();
  const leading: BackendDescriptor[] = [];
  for (const seed of openRouterSeedRows()) {
    const row = byModel.get(seed.model);
    if (row === undefined) continue;
    seeded.add(row.model);
    leading.push(row);
  }
  return [...leading, ...live.filter((row) => !seeded.has(row.model))];
}

/** Whether `row` is named by an allowlist entry: its model, or one of its aliases. */
function allowed(row: BackendDescriptor, models: readonly string[]): boolean {
  return models.some(
    (entry) => row.model === entry || row.aliases.some((alias) => alias.alias === entry),
  );
}

/**
 * Builds the OpenRouter plugin. It contributes the OpenRouter provider. When `openrouter-api-key` is
 * set at startup the rows are OpenRouter's live model list, read once under
 * {@link OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS}; without a key, or when the read fails, they are
 * the seed rows and nothing is requested. A key saved later is used for calls at once, and the live
 * list follows at the next restart.
 */
export function createOpenRouterPlugin(options: OpenRouterPluginOptions = {}) {
  // Read now: `setup` runs after an `await`, and the caller owns `options`.
  const { fetch, client } = options;
  return definePlugin({
    name: 'openrouter',
    title: 'OpenRouter',
    version: '0.1.0',
    description: 'Models from many providers, through OpenRouter.',
    configuration: openRouterConfiguration,
    secrets: [OPENROUTER_API_KEY_SECRET],
    setup: async ({ configuration, secrets }) => {
      const apiKey = await secrets.get(OPENROUTER_API_KEY_SECRET);
      const hasKey = apiKey !== undefined && apiKey !== '';
      const rows = hasKey
        ? seedFirst(
            await fetchOpenRouterRows({
              fetch,
              signal: AbortSignal.timeout(OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS),
            }),
          )
        : openRouterSeedRows();
      const listed = configuration.models;
      const offered = listed === undefined ? rows : rows.filter((row) => allowed(row, listed));
      const definition = createOpenRouterDefinition({ rows: offered, client });
      return { providers: [{ ...definition, rows: offered }] };
    },
  });
}

/** The OpenRouter plugin Interborough loads: the global `fetch`, and no injected client. */
export default createOpenRouterPlugin();
