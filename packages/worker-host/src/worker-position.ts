/**
 * Where this home stands: one stored row whose count moves on, with a new random marker, before each
 * paid call. The controller keeps the last one it accepted, so a home restored from an older copy is
 * refused before it repeats a call it has forgotten.
 *
 * - **The home writes first.** The call's record and the next position are one batch, then the
 *   position is presented, then the call is made. After a crash anywhere the home is at or ahead of
 *   the controller, which accepts any higher count.
 * - **The home never passes a position that was not accepted.** Its count could otherwise pass a
 *   copy's, and both would be accepted.
 * - **It misses a controller and a home restored from one backup.** They agree. A power cut can also
 *   lose the last writes of either side.
 *
 * The row is a persisted format on people's machines, version 1: a released field never changes
 * meaning, and a change needs a new version.
 *
 * @module worker-position
 */
import {
  storageConditionalBatch,
  type BatchOperation,
  type ConditionalBatchCondition,
  type Storage,
} from '@lostgradient/storage';
import { z } from 'zod';

import { ownData } from './enrollment-record.ts';
import { port, Refusal } from './enrollment-store.ts';

/** The one storage key of a home's position. */
export const WORKER_POSITION_STORAGE_KEY = 'worker-host:position';

const POSITION_VERSION = 1;

const rowSchema = z.strictObject({
  version: z.literal(POSITION_VERSION),
  count: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  marker: z.uuid(),
});

/** A home's position as it is stored. */
export type WorkerPosition = z.infer<typeof rowSchema>;

function encodeWorkerPosition(position: WorkerPosition): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(rowSchema.parse(position)));
}

export type DecodedWorkerPosition =
  | Readonly<{ ok: true; position: WorkerPosition }>
  | Readonly<{ ok: false; code: 'unsupported_version' | 'invalid_record' }>;

const invalid = { ok: false, code: 'invalid_record' } as const;

/** Strictly reads stored bytes, accepting only what this module writes. */
export function decodeWorkerPosition(bytes: Uint8Array): DecodedWorkerPosition {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = ownData(JSON.parse(text));
  } catch {
    return invalid;
  }
  if (value === null || typeof value !== 'object') return invalid;
  const version = Object.getOwnPropertyDescriptor(value, 'version')?.value as unknown;
  if (typeof version === 'number' && version > POSITION_VERSION) {
    return { ok: false, code: 'unsupported_version' };
  }
  const parsed = rowSchema.safeParse(value);
  if (!parsed.success || JSON.stringify(parsed.data) !== text) return invalid;
  return { ok: true, position: parsed.data };
}

type Held = Readonly<{ bytes: Uint8Array; position: WorkerPosition }>;

/** Presents a position. It returns only when the controller accepted it, and otherwise refuses. */
type Take = (position: WorkerPosition) => Promise<void>;

/**
 * The position over one home's storage. Neither `settle` nor `advance` may overlap another of
 * either: the caller runs them one at a time.
 */
export function createWorkerPosition(storage: Storage, randomId: () => string) {
  /** The marker the controller last accepted from this process. A stored one that differs is owed. */
  let accepted: string | undefined;

  async function read(): Promise<Held | undefined> {
    const bytes = await port('storage_unavailable', () => storage.get(WORKER_POSITION_STORAGE_KEY));
    if (bytes === null) return undefined;
    const decoded = decodeWorkerPosition(bytes);
    if (!decoded.ok) throw new Refusal(decoded.code);
    return { bytes, position: decoded.position };
  }

  /** Writes the next row over `previous`, with `operations`, only if every condition still holds. */
  async function write(
    previous: Held | undefined,
    conditions: readonly ConditionalBatchCondition[],
    operations: readonly BatchOperation[],
  ): Promise<Held | undefined> {
    const count = previous?.position.count ?? 0;
    if (count === Number.MAX_SAFE_INTEGER) throw new Refusal('invalid_record');
    const position = { version: POSITION_VERSION, count: count + 1, marker: randomId() } as const;
    const bytes = encodeWorkerPosition(position);
    const written = await port('storage_unavailable', () =>
      storageConditionalBatch(
        storage,
        [
          ...conditions,
          { key: WORKER_POSITION_STORAGE_KEY, expectedValue: previous?.bytes ?? null },
        ],
        [...operations, { type: 'put', key: WORKER_POSITION_STORAGE_KEY, value: bytes }],
      ),
    );
    return written ? { bytes, position } : undefined;
  }

  /**
   * Presents the stored position unless this process has seen it accepted, making the first one if
   * there is none and `binding` still holds.
   */
  async function settle(binding: ConditionalBatchCondition, take: Take): Promise<Held> {
    const held = (await read()) ?? (await write(undefined, [binding], []));
    // Another process made the row, or replaced the binding, in between.
    if (held === undefined) throw new Refusal('conflict');
    if (held.position.marker !== accepted) {
      await take(held.position);
      accepted = held.position.marker;
    }
    return held;
  }

  /**
   * Writes `operations` with the next position and presents it. `conflict` is one of `conditions`
   * no longer holding, with nothing written.
   */
  async function advance(
    binding: ConditionalBatchCondition,
    conditions: readonly ConditionalBatchCondition[],
    operations: readonly BatchOperation[],
    take: Take,
  ): Promise<void> {
    // Here `conflict` is about the call alone. Another process that changes the row is no answer.
    const held = await settle(binding, take).catch((error: unknown) => {
      const raced = error instanceof Refusal && error.code === 'conflict';
      throw raced ? new Refusal('storage_unavailable') : error;
    });
    const next = await write(held, conditions, operations);
    if (next === undefined) {
      const now = await read();
      const moved = now?.position.marker !== held.position.marker;
      throw new Refusal(moved ? 'storage_unavailable' : 'conflict');
    }
    await take(next.position);
    accepted = next.position.marker;
  }

  return { read, settle, advance };
}
