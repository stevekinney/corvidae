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
 * Words that join a plain-language question and name no token. They count only when a search
 * falls back to the words a token matches, where a word every description holds would otherwise
 * rank a token above the ones that match the words that matter.
 */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'between',
  'for',
  'in',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

type Match = {
  /** How many of the query's words appear in the token. */
  readonly matched: number;
  /** The weights of those words' best fields, and a bonus for the exact name. */
  readonly score: number;
};

/**
 * How well one token answers a query: each word of the query counts when it appears in the
 * token's name, namespace, category, component or description, and a word in the name counts most.
 */
function match(token: TokenRecord, queryWords: readonly string[], rawQuery: string): Match {
  const name = token.name.toLowerCase();
  const fields: ReadonlyArray<readonly [number, string]> = [
    [200, name],
    [100, token.namespace],
    [60, token.category ?? ''],
    [60, token.component ?? ''],
    [20, token.description.toLowerCase()],
  ];
  let matched = 0;
  let score = rawQuery.trim().toLowerCase() === name ? 10_000 : 0;
  for (const word of queryWords) {
    const best = Math.max(
      0,
      ...fields.map(([weight, field]) => (field.includes(word) ? weight : 0)),
    );
    if (best > 0) matched += 1;
    score += best;
  }
  return { matched, score };
}

/** The tokens that match at least `minimum` of `queryWords`, the most words and the best fields first. */
function rank(
  tokens: readonly TokenRecord[],
  queryWords: readonly string[],
  rawQuery: string,
  minimum: number,
): Array<{ token: TokenRecord; matched: number; score: number }> {
  return tokens
    .map((token) => ({ token, ...match(token, queryWords, rawQuery) }))
    .filter((hit) => hit.matched >= minimum && hit.matched > 0)
    .toSorted(
      (left, right) =>
        right.matched - left.matched ||
        right.score - left.score ||
        left.token.name.localeCompare(right.token.name),
    );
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

  /**
   * The tokens that answer `query`, best first, in `options.namespace` when it is given. A token
   * answers when it matches every word. When none does (a plain-language question such as
   * "spacing between page sections"), the tokens that match some of its words answer instead,
   * those matching the most words first, and filler words such as "between" count for nothing.
   */
  search(query: string, options: TokenSearchOptions = {}): TokenSearchResult {
    const queryWords = words(query);
    if (queryWords.length === 0) return { tokens: [], total: 0 };
    const candidates = this.#tokens.filter(
      (token) => options.namespace === undefined || token.namespace === options.namespace,
    );
    const everyWord = rank(candidates, queryWords, query, queryWords.length);
    const significantWords = queryWords.filter((word) => !FILLER_WORDS.has(word));
    const matches =
      everyWord.length > 0 || significantWords.length === 0
        ? everyWord
        : rank(candidates, significantWords, query, 1);
    return {
      tokens: matches.slice(0, options.limit ?? DEFAULT_TOKEN_LIMIT).map((hit) => hit.token),
      total: matches.length,
    };
  }
}
