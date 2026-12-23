import { unstatedCounts, type TokenUsage } from '@lostgradient/operative/provider-kit';
import type { OpenRouterUsage } from './openrouter-types.ts';

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Builds a provider-neutral {@link TokenUsage} from OpenRouter's `usage`.
 *
 * `prompt_tokens` includes both cached and cache-written tokens, so both are subtracted: `prompt`
 * is the input in neither cache bucket, clamped at `0` so an inconsistent response never reports a
 * negative count. `cacheReadTokens`
 * comes from `cached_tokens`, `cacheCreationTokens` from `cache_write_tokens`, and `reportedCost`
 * from `cost`. A field the response omits stays absent and is never fabricated as `0`; a `cost`
 * that is negative or not finite is dropped, because a reported cost is a finite, non-negative
 * amount.
 */
export function buildOpenRouterUsage(usage: OpenRouterUsage): TokenUsage {
  const promptTokens = count(usage.prompt_tokens) ?? 0;
  const completionTokens = count(usage.completion_tokens) ?? 0;
  const cachedTokens = count(usage.prompt_tokens_details?.cached_tokens);
  const cacheWriteTokens = count(usage.prompt_tokens_details?.cache_write_tokens);
  const cost = count(usage.cost);
  return {
    prompt: Math.max(promptTokens - (cachedTokens ?? 0) - (cacheWriteTokens ?? 0), 0),
    completion: completionTokens,
    total: count(usage.total_tokens) ?? promptTokens + completionTokens,
    ...unstatedCounts(
      count(usage.prompt_tokens),
      count(usage.completion_tokens),
      count(usage.total_tokens),
    ),
    ...(cachedTokens === undefined ? {} : { cacheReadTokens: cachedTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheCreationTokens: cacheWriteTokens }),
    ...(cost === undefined || cost < 0 ? {} : { reportedCost: cost }),
  };
}
