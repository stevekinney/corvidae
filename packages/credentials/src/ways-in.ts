/**
 * The record of every way a person can sign in, one for each person in shared storage. It decides
 * whether a way in may be removed. The record outlives a release: a change needs a new version,
 * and a reader of it released before any writer.
 */
import { storageConditionalBatch, type Storage } from '@lostgradient/storage';

import { personSegment, requirePersonId } from './encoding.ts';

/** One way a person can sign in. */
export type WayIn = {
  /** What kind of way it is. */
  kind: 'passkey' | 'email' | 'oauth';
  /** An opaque id. A passkey's is its `PasskeySummary` id. */
  id: string;
  /** How a person reads it, such as an email address or a passkey's name. */
  label: string;
};

/** What became of a removal. */
type Removal = { status: 'ok' } | { error: 'last-way-in' };

/** A way in as the record keeps it. A removed one stays, marked, so that it can't come back. */
type RecordedWayIn = WayIn & { removed: boolean };
type WaysInRecord = { version: 1; waysIn: RecordedWayIn[] };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const kinds = new Set<unknown>(['passkey', 'email', 'oauth']);
/** Each lost write means another one landed; the bound stops a store that always refuses. */
const attempts = 8;

const recordKey = (personId: string) => `ways-in:${personSegment(personId)}`;
const same = (left: Pick<WayIn, 'kind' | 'id'>, right: Pick<WayIn, 'kind' | 'id'>) =>
  left.kind === right.kind && left.id === right.id;

function isRecorded(value: unknown): value is RecordedWayIn {
  if (typeof value !== 'object' || value === null) return false;
  const { kind, id, label, removed } = value as Partial<RecordedWayIn>;
  return (
    kinds.has(kind) &&
    typeof id === 'string' &&
    typeof label === 'string' &&
    typeof removed === 'boolean'
  );
}

/** Throws for a record this release can't read, since it may say that a way in was removed. */
function parseRecord(bytes: Uint8Array | null): RecordedWayIn[] {
  if (bytes === null) return [];
  const record = JSON.parse(decoder.decode(bytes)) as Partial<WaysInRecord> | null;
  if (record?.version !== 1 || !Array.isArray(record.waysIn) || !record.waysIn.every(isRecorded))
    throw new Error('This release cannot read the record of ways in');
  return record.waysIn;
}

/** Throws a `TypeError` unless the storage can decide between two writers. */
export function requireAtomicStorage(storage: Storage): void {
  const capabilities = storage.capabilities();
  if (
    !storage.conditionalBatch ||
    !capabilities.conditionalBatch ||
    !capabilities.atomicBatch ||
    capabilities.readAfterWrite !== 'linearizable'
  )
    throw new TypeError(
      'Passkeys and ways in need storage with atomic conditional batches and linearizable reads',
    );
}

/**
 * Reads the record, lets `decide` answer and name the entries to keep, and writes them only over
 * the record it read. `next` left out writes nothing. An empty list deletes the record.
 */
async function change<Answer>(
  storage: Storage,
  personId: string,
  decide: (waysIn: readonly RecordedWayIn[]) => { answer: Answer; next?: RecordedWayIn[] },
): Promise<Answer> {
  requireAtomicStorage(storage);
  const key = recordKey(personId);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const bytes = await storage.get(key);
    const { answer, next } = decide(parseRecord(bytes));
    if (!next) return answer;
    const record: WaysInRecord = { version: 1, waysIn: next };
    const written = await storageConditionalBatch(
      storage,
      [{ key, expectedValue: bytes }],
      [
        next.length === 0
          ? { type: 'delete', key }
          : { type: 'put', key, value: encoder.encode(JSON.stringify(record)) },
      ],
    );
    if (written) return answer;
  }
  throw new Error('The record of ways in was changed too often at once');
}

/** Copies a caller's way in, throwing a `TypeError` for one that can't be stored. */
function copyWayIn(wayIn: Pick<WayIn, 'kind' | 'id'>): Pick<WayIn, 'kind' | 'id'> {
  const { kind, id } = wayIn;
  if (!kinds.has(kind) || typeof id !== 'string' || id === '')
    throw new TypeError('A way in needs a kind and an id');
  return { kind, id };
}

/**
 * Adds a way in to a person's record, or gives the one it holds a new label. `false`, writing
 * nothing, for a passkey that was removed: a removed passkey never comes back. An email address or
 * an OAuth identity may be added again.
 */
export async function addWayIn(storage: Storage, personId: string, wayIn: WayIn): Promise<boolean> {
  requirePersonId(personId);
  const { label } = wayIn;
  if (typeof label !== 'string') throw new TypeError('A way in needs a label');
  const added: RecordedWayIn = { ...copyWayIn(wayIn), label, removed: false };
  return change(storage, personId, (waysIn) => {
    const current = waysIn.find((entry) => same(entry, added));
    if (!current) return { answer: true, next: [...waysIn, added] };
    if (current.removed && current.kind === 'passkey') return { answer: false };
    if (!current.removed && current.label === label) return { answer: true };
    return {
      answer: true,
      next: waysIn.map((entry) => (same(entry, added) ? added : entry)),
    };
  });
}

/**
 * Marks a way in as removed, unless no other would remain. Mark it first and then delete what it
 * stands for, so that a process that stops between the two leaves something that can't sign in. A
 * way in that isn't in the record, or is marked already, counts as removed.
 *
 * It decides between calls of this package only. An application that deletes a way in through a
 * transaction of its own can still leave a person with none.
 */
export async function removeWayIn(
  storage: Storage,
  personId: string,
  wayIn: Pick<WayIn, 'kind' | 'id'>,
): Promise<Removal> {
  requirePersonId(personId);
  const removed = copyWayIn(wayIn);
  return change(storage, personId, (waysIn) => markRemoved(waysIn, removed, () => true));
}

function markRemoved(
  waysIn: readonly RecordedWayIn[],
  removed: Pick<WayIn, 'kind' | 'id'>,
  works: (wayIn: WayIn) => boolean,
): { answer: Removal; next?: RecordedWayIn[] } {
  const current = waysIn.find((entry) => same(entry, removed));
  if (!current || current.removed) return { answer: { status: 'ok' } };
  const others = waysIn.filter((entry) => !entry.removed && !same(entry, removed) && works(entry));
  if (others.length === 0) return { answer: { error: 'last-way-in' } };
  return {
    answer: { status: 'ok' },
    next: waysIn.map((entry) => (same(entry, removed) ? { ...entry, removed: true } : entry)),
  };
}

/**
 * Marks a stored passkey as removed, adding its entry first when the record lacks it. `stored`
 * holds the ids of the person's passkeys: an entry whose passkey is gone lets nobody in, so it
 * doesn't count as another way.
 */
export async function removePasskeyEntry(
  storage: Storage,
  personId: string,
  passkey: { id: string; label: string },
  stored: ReadonlySet<string>,
): Promise<Removal> {
  const entry: RecordedWayIn = { kind: 'passkey', ...passkey, removed: false };
  return change(storage, personId, (waysIn) =>
    markRemoved(
      waysIn.some((other) => same(other, entry)) ? waysIn : [...waysIn, entry],
      entry,
      (other) => other.kind !== 'passkey' || stored.has(other.id),
    ),
  );
}

/** What the record says about one passkey. */
export async function passkeyEntry(
  storage: Storage,
  personId: string,
  id: string,
): Promise<'present' | 'removed' | 'missing'> {
  const waysIn = parseRecord(await storage.get(recordKey(personId)));
  const entry = waysIn.find((other) => same(other, { kind: 'passkey', id }));
  if (!entry) return 'missing';
  return entry.removed ? 'removed' : 'present';
}

/**
 * Marks a passkey that was just added as removed, because its addition is undone. `false`, changing
 * nothing, when every other way in was removed: that was allowed because this one counted, so it
 * stays. Without any other entry the person was deleted, or their first passkey has no entry yet.
 */
export async function withdrawPasskeyEntry(
  storage: Storage,
  personId: string,
  id: string,
): Promise<boolean> {
  return change(storage, personId, (waysIn) => {
    const own = waysIn.find((entry) => same(entry, { kind: 'passkey', id }));
    if (!own || own.removed) return { answer: true };
    const others = waysIn.filter((entry) => entry !== own);
    if (others.length > 0 && others.every(({ removed }) => removed)) return { answer: false };
    return {
      answer: true,
      next: waysIn.map((entry) => (entry === own ? { ...own, removed: true } : entry)),
    };
  });
}

/**
 * Erases the mark of an undone passkey when no way in remains, as after a deletion, so that nothing
 * of a deleted person stays. Beside another way in the mark stays, as after any removal: a sign-in
 * that read the passkey before it went could otherwise write its entry back, and a removal at that
 * moment would count it.
 */
export async function eraseLoneMark(storage: Storage, personId: string, id: string): Promise<void> {
  await change(storage, personId, (waysIn) => {
    const next = waysIn.filter((entry) => !same(entry, { kind: 'passkey', id }));
    const isLone = next.length < waysIn.length && next.every(({ removed }) => removed);
    return { answer: undefined, ...(isLone ? { next } : {}) };
  });
}

/**
 * Erases a person's passkey entries and every mark of a removed way in, or with `id` the one entry
 * of a passkey that was deleted while it was being added. Without marks, {@link withdrawPasskeyEntry}
 * keeps no passkey of a deleted person.
 */
export async function erasePasskeyEntries(
  storage: Storage,
  personId: string,
  id?: string,
): Promise<void> {
  await change(storage, personId, (waysIn) => {
    const next = waysIn.filter((entry) =>
      id === undefined
        ? entry.kind !== 'passkey' && !entry.removed
        : entry.removed || !same(entry, { kind: 'passkey', id }),
    );
    return { answer: undefined, ...(next.length === waysIn.length ? {} : { next }) };
  });
}
