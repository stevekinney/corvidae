import type { ClientOperationTypes } from './generated/operation-client.generated.ts';

type List = ClientOperationTypes['api.keys.list']['output'];
/** One key as the list operation answers it. */
export type ListedKey = List['keys'][number];
type Target = List['targets'][number];

/** Whether a key works, in the word a person reads. Retiring keys still work, until `endsAt`. */
export type KeyState = 'Active' | 'Retiring' | 'Expired' | 'Revoked';

/** When a key stops working, by its own expiry or by a rotation, whichever comes first. */
export function endsAt(key: ListedKey): number | undefined {
  if (key.expiresAt === undefined) return key.retiresAt;
  return key.retiresAt === undefined ? key.expiresAt : Math.min(key.expiresAt, key.retiresAt);
}

/** The state of `key` at `now`. A rotated key whose overlap has passed is `Expired`. */
export function keyState(key: ListedKey, now: number): KeyState {
  if (key.revokedAt !== undefined) return 'Revoked';
  const end = endsAt(key);
  if (end !== undefined && end <= now) return 'Expired';
  return key.retiresAt === undefined ? 'Active' : 'Retiring';
}

/** The next moment after `now` at which one of `keys` stops working. */
export function nextEnd(keys: readonly ListedKey[], now: number): number | undefined {
  const ends = keys.flatMap((key) => {
    const end = key.revokedAt === undefined ? endsAt(key) : undefined;
    return end !== undefined && end > now ? [end] : [];
  });
  return ends.length === 0 ? undefined : ends.reduce((first, end) => Math.min(first, end));
}

/** `keys` with the ones that still work first, each part by name. */
export function orderKeys(keys: readonly ListedKey[], now: number): ListedKey[] {
  const ended = (key: ListedKey) => ['Expired', 'Revoked'].includes(keyState(key, now));
  return keys.toSorted(
    (one, other) =>
      Number(ended(one)) - Number(ended(other)) || one.label.localeCompare(other.label, 'en'),
  );
}

/**
 * What to call each target, by its subject: the host's label, or the subject without one. Targets
 * that share a label carry their subject too, so a key is never issued for the wrong one.
 */
export function targetNames(targets: readonly Target[]): Map<string, string> {
  const uses = new Map<string, number>();
  for (const { label } of targets) if (label) uses.set(label, (uses.get(label) ?? 0) + 1);
  return new Map(
    targets.map(({ subject, label }) => {
      if (!label) return [subject, subject];
      return [subject, uses.get(label) === 1 ? label : `${label} (${subject})`];
    }),
  );
}

/** Whether a failed call was refused. A command wraps the server's answer, so causes are read too. */
export function isForbidden(error: unknown): boolean {
  let current = error;
  const seen = new Set<unknown>();
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const { data, cause } = current as { data?: unknown; cause?: unknown };
    if (
      typeof data === 'object' &&
      data !== null &&
      Object.hasOwn(data, 'weftCode') &&
      (data as { weftCode: unknown }).weftCode === 'Forbidden'
    )
      return true;
    current = cause;
  }
  return false;
}
