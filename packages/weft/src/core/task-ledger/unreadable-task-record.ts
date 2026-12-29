import { decodeRemoteTaskRecord, type RemoteTaskRecord } from './task-ledger.ts';

/** What the bytes at a task's key hold: a record, or bytes that nothing can read as one. */
type StoredTask =
  | Readonly<{ readable: true; record: RemoteTaskRecord }>
  | Readonly<{ readable: false; cause?: unknown }>;

/**
 * Read stored bytes as a task record. `decodeRemoteTaskRecord` answers damage in two ways: a value of
 * the wrong shape gives `null`, as an absent record does, and bytes that are not MessagePack throw.
 */
export function readStoredTask(bytes: Uint8Array): StoredTask {
  try {
    const record = decodeRemoteTaskRecord(bytes);
    return record === null ? { readable: false } : { readable: true, record };
  } catch (cause) {
    return { readable: false, cause };
  }
}

/** The unreadable records already reported, by store: every purge that shares a prefix meets them. */
const reported = new WeakMap<object, Set<string>>();

/** Report the unreadable record at `key` once for each open store, whoever meets it first. */
export function reportUnreadableTask(
  storage: object,
  key: string,
  consequence: string,
  cause: unknown,
): void {
  const keys = reported.get(storage) ?? new Set<string>();
  reported.set(storage, keys);
  if (keys.has(key)) return;
  keys.add(key);
  console.error(
    `[weft] The task ledger record at "${key}" cannot be read. ${consequence}`,
    ...(cause === undefined ? [] : [cause]),
  );
}
