import type { BackendDescriptor } from '@lostgradient/operative/provider-kit';

import { isModelList, openRouterRowsFromModels } from './openrouter-rows.ts';
import { OPENROUTER_SEED_RECORDS } from './openrouter-seed.ts';
import {
  OPENROUTER_BASE_URL,
  requiresZeroDataRetention,
  type OpenRouterFetch,
} from './openrouter-types.ts';
import { fetchZeroDataRetentionRows } from './openrouter-zero-data-retention.ts';

/** The options of {@link fetchOpenRouterRows}. */
export interface FetchOpenRouterRowsOptions {
  /** The `fetch` to use. Defaults to the global one; a test or a proxy injects its own. */
  readonly fetch?: OpenRouterFetch | undefined;
  /**
   * Bounds the request. When it aborts, before or during the fetch, the seed rows come back. This
   * is the only bound: the function sets no timer of its own.
   */
  readonly signal?: AbortSignal | undefined;
  /**
   * Lists only models with a zero-data-retention endpoint, leaving out endpoints that use Safety
   * Retention, with tool and structured-output support read from those endpoints. A list that
   * cannot be read then throws {@link OpenRouterCatalogError} instead of returning the seed rows.
   * Off by default. Any value but `false` or none turns it on.
   */
  readonly zdr?: boolean | undefined;
}

/**
 * The catalog rows of the curated seed models, frozen and stamped `source: 'static'`.
 *
 * They are built by {@link openRouterRowsFromModels} from `OPENROUTER_SEED_RECORDS`, the raw
 * `/models` records of a handful of popular models, so the seed and the live list go through one
 * code path. It is the catalog a host starts with, and the one {@link fetchOpenRouterRows} falls
 * back to when OpenRouter's list cannot be read.
 */
export function openRouterSeedRows(): readonly BackendDescriptor[] {
  return openRouterRowsFromModels({ data: OPENROUTER_SEED_RECORDS }, { source: 'static' }).rows;
}

const ABORTED = Symbol('aborted');

/**
 * Fetches OpenRouter's live model list and returns its catalog rows, stamped
 * `source: 'provider-reported'`.
 *
 * `GET /api/v1/models` needs no key, so none is sent. Whenever the list cannot be had, the
 * function returns {@link openRouterSeedRows} instead of throwing: the request fails, the status
 * is not a success, the signal aborts (an injected `fetch` that ignores the signal is raced
 * against it, so a request that never settles still ends), or the body is not a model list.
 * With `zdr` it never returns the seed rows: see {@link FetchOpenRouterRowsOptions.zdr}.
 */
export async function fetchOpenRouterRows(
  options: FetchOpenRouterRowsOptions = {},
): Promise<readonly BackendDescriptor[]> {
  const { signal } = options;
  const fetchModels = options.fetch ?? globalThis.fetch;
  if (requiresZeroDataRetention(options.zdr)) {
    return fetchZeroDataRetentionRows(fetchModels, signal);
  }
  if (signal?.aborted) return openRouterSeedRows();

  let onAbort: (() => void) | undefined;
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    onAbort = () => resolve(ABORTED);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const request = (async (): Promise<unknown> => {
      const response = await fetchModels(`${OPENROUTER_BASE_URL}/models`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) return undefined;
      return (await response.json()) as unknown;
    })();
    const body = await Promise.race([request, aborted]);
    if (body === ABORTED || !isModelList(body)) return openRouterSeedRows();
    return openRouterRowsFromModels(body).rows;
  } catch {
    return openRouterSeedRows();
  } finally {
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
  }
}
