/**
 * What the Cinder MCP server knows about tokens: the document the build wrote
 * (`guidance-asset.ts`), searched by words and filtered by namespace. It imports no Node or Bun
 * API, so the Worker bundles it.
 */

import type { TokenRecord, TokensDocument } from './guidance-asset.ts';

const DEFAULT_TOKEN_LIMIT = 10;

function words(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 0);
}

/** Whether `query` holds a word the search can match: one made of ASCII letters or digits. */
export function hasTokenWord(query: string): boolean {
  return words(query).length > 0;
}

export type TokenSearchOptions = {
  /** Only tokens in this namespace, which the caller has checked against `namespaces`. */
  readonly namespace?: string | undefined;
  readonly limit?: number | undefined;
};

export type TokenSearchResult = {
  /** The best match first, at most `limit`. */
  readonly tokens: readonly TokenRecord[];
  /** How many tokens matched, before the limit cut the list. */
  readonly total: number;
};

/**
 * How well one token answers a query: every word of the query must appear in the token's name,
 * namespace, category, component or description, and a word in the name counts most. A token that
 * misses a word scores 0.
 */
function score(token: TokenRecord, queryWords: readonly string[], rawQuery: string): number {
  const name = token.name.toLowerCase();
  const fields: ReadonlyArray<readonly [number, string]> = [
    [200, name],
    [100, token.namespace],
    [60, token.category ?? ''],
    [60, token.component ?? ''],
    [20, token.description.toLowerCase()],
  ];
  let total = rawQuery.trim().toLowerCase() === name ? 10_000 : 0;
  for (const word of queryWords) {
    const best = Math.max(
      0,
      ...fields.map(([weight, field]) => (field.includes(word) ? weight : 0)),
    );
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

/** The parsed token document, with the lookups the tool needs. */
export class TokenKnowledge {
  readonly namespaces: readonly string[];
  readonly #tokens: readonly TokenRecord[];

  constructor(document: TokensDocument) {
    this.namespaces = document.namespaces;
    this.#tokens = document.tokens;
  }

  hasNamespace(namespace: string): boolean {
    return this.namespaces.includes(namespace);
  }

  /** The tokens that answer `query`, best first, in `options.namespace` when it is given. */
  search(query: string, options: TokenSearchOptions = {}): TokenSearchResult {
    const queryWords = words(query);
    if (queryWords.length === 0) return { tokens: [], total: 0 };
    const matches = this.#tokens
      .filter((token) => options.namespace === undefined || token.namespace === options.namespace)
      .map((token) => ({ token, score: score(token, queryWords, query) }))
      .filter((hit) => hit.score > 0)
      .toSorted(
        (left, right) =>
          right.score - left.score || left.token.name.localeCompare(right.token.name),
      );
    return {
      tokens: matches.slice(0, options.limit ?? DEFAULT_TOKEN_LIMIT).map((hit) => hit.token),
      total: matches.length,
    };
  }
}
