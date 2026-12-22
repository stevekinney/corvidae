/**
 * Pair the getter and presence check from Svelte's createContext. A standalone control has
 * no provider, so avoid constructing an exception and stack for each ancestor it can use.
 * Let errors from a present provider or an invalid lifecycle call reach the caller.
 */
export function optionalContext<T>(get: () => T, has: () => boolean): () => T | undefined {
  return () => (has() ? get() : undefined);
}
