/** One accepted key, held as its digest, with what the host attaches to it. */
export type ConstantTimeApiKeyEntry<T> = {
  /** SHA-256 of the key. */
  readonly digest: Uint8Array;
  /** What the host gets back when this key is presented. */
  readonly value: T;
};

/** A fixed set of accepted keys. */
export type ConstantTimeApiKeyMatcher<T> = {
  /** The accepted keys. */
  readonly entries: ReadonlyArray<ConstantTimeApiKeyEntry<T>>;
  /** Whether `presentedKey` is one of them, comparing every digest in full. */
  matches(presentedKey: string): Promise<boolean>;
};

const encoder = new TextEncoder();

/** SHA-256 of the key's UTF-8 bytes, which is 32 bytes whatever the key's length. */
export async function digestApiKey(key: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(key)));
}

/** Digests a key into an entry. */
export async function createConstantTimeApiKeyEntry<T>(
  key: string,
  value: T,
): Promise<ConstantTimeApiKeyEntry<T>> {
  return { digest: await digestApiKey(key), value };
}

/** A matcher over bare keys, whose entries carry no value. */
export async function createConstantTimeApiKeyMatcher(
  keys: ReadonlyArray<string>,
): Promise<ConstantTimeApiKeyMatcher<undefined>>;
/** A matcher over keys that each carry a value. */
export async function createConstantTimeApiKeyMatcher<T>(
  keys: ReadonlyArray<{ readonly key: string; readonly value: T }>,
): Promise<ConstantTimeApiKeyMatcher<T>>;
export async function createConstantTimeApiKeyMatcher<T>(
  keys: ReadonlyArray<string | { readonly key: string; readonly value: T }>,
): Promise<ConstantTimeApiKeyMatcher<T | undefined>> {
  const entries = await Promise.all(
    keys.map((entry) =>
      typeof entry === 'string'
        ? createConstantTimeApiKeyEntry(entry, undefined)
        : createConstantTimeApiKeyEntry(entry.key, entry.value),
    ),
  );

  return {
    entries,
    async matches(presentedKey) {
      return (await findConstantTimeApiKeyMatch(presentedKey, entries)) !== null;
    },
  };
}

/**
 * Compare a presented digest with every entry. Each entry's digest is read byte
 * by byte, in full, whichever entry matches, so the number of reads never
 * reveals which entry (if any) matched. A byte difference is folded into an
 * accumulator rather than ending the scan; the last matching entry wins.
 */
export function findConstantTimeDigestMatch<T>(
  presentedDigest: Uint8Array,
  entries: ReadonlyArray<ConstantTimeApiKeyEntry<T>>,
): ConstantTimeApiKeyEntry<T> | null {
  let matchedIndex = -1;

  for (let index = 0; index < entries.length; index += 1) {
    const storedDigest = entries[index]!.digest;
    let difference = presentedDigest.length ^ storedDigest.length;
    for (let byte = 0; byte < presentedDigest.length; byte += 1) {
      difference |= presentedDigest[byte]! ^ (storedDigest[byte] ?? 0);
    }
    if (difference === 0) matchedIndex = index;
  }

  return matchedIndex === -1 ? null : entries[matchedIndex]!;
}

/** The entry a presented key matches, or `null`, without revealing which by timing. */
export async function findConstantTimeApiKeyMatch<T>(
  presentedKey: string,
  entries: ReadonlyArray<ConstantTimeApiKeyEntry<T>>,
): Promise<ConstantTimeApiKeyEntry<T> | null> {
  // Hashing both sides first gives the comparison equal-length inputs for every
  // entry. Always scan every stored digest; never return on the first match.
  return findConstantTimeDigestMatch(await digestApiKey(presentedKey), entries);
}
