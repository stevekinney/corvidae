/**
 * What the SQL adapters' `getMany` shares: the blocks a list of keys is read in, and the values
 * put back in the order the caller asked for them.
 *
 * @module storage/sql/bulk-read
 */

/**
 * How many keys one bulk-read statement names. D1 and Durable Object SQLite accept at most 100
 * bound parameters in one statement, and a SQLite statement binds one per key. The Postgres
 * adapters, which bind one array, use the same block so that one answer stays small.
 */
export const KEYS_PER_BULK_READ = 100;

/** The distinct `keys` in the order first asked, in blocks of at most {@link KEYS_PER_BULK_READ}. */
export function bulkReadBlocks(keys: readonly string[]): string[][] {
  const distinct = [...new Set(keys)];
  const blocks: string[][] = [];
  for (let start = 0; start < distinct.length; start += KEYS_PER_BULK_READ) {
    blocks.push(distinct.slice(start, start + KEYS_PER_BULK_READ));
  }
  return blocks;
}

/**
 * One value per entry of `keys`, in that order: `null` for a key that `found` lacks, and a copy of
 * its own for each repeat of a key, as separate reads would give.
 *
 * SQLite, D1 and PostgreSQL drivers send a key as well-formed text, with U+FFFD for each lone
 * surrogate, and answer with the stored key, so that is the key a value is found by.
 */
export function valuesInKeyOrder(
  keys: readonly string[],
  found: ReadonlyMap<string, Uint8Array>,
): (Uint8Array | null)[] {
  const answered = new Set<string>();
  return keys.map((key) => {
    const stored = key.toWellFormed();
    const value = found.get(stored);
    if (value === undefined) return null;
    if (answered.has(stored)) return value.slice();
    answered.add(stored);
    return value;
  });
}
