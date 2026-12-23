import type { TokenUsage } from 'conversationalist';

/**
 * `TokenUsage.unstated` for counts read off a provider response, where an adapter fills a missing one
 * with a placeholder. `total` is missing when the provider gave none and a part it would be added up
 * from is missing too. A response with nothing missing gets no member at all.
 */
export function unstatedCounts(
  prompt: unknown,
  completion: unknown,
  total?: unknown,
): Pick<TokenUsage, 'unstated'> {
  const missing = (value: unknown): boolean => value === undefined || value === null;
  const unstated = (
    [
      ['prompt', missing(prompt)],
      ['completion', missing(completion)],
      ['total', missing(total) && (missing(prompt) || missing(completion))],
    ] as const
  )
    .filter(([, isMissing]) => isMissing)
    .map(([count]) => count);
  return unstated.length === 0 ? {} : { unstated };
}

/** The `unstated` member of a sum: a count either side left unstated stays unstated. */
export function mergeUnstated(
  left: TokenUsage['unstated'],
  right: TokenUsage['unstated'],
): Pick<TokenUsage, 'unstated'> {
  if (left === undefined && right === undefined) return {};
  return { unstated: [...new Set([...(left ?? []), ...(right ?? [])])] };
}
