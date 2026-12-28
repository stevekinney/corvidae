import { storageConditionalBatch, type BatchOperation, type Storage } from '@lostgradient/storage';

import {
  decodeEnrollmentRecord,
  encodeEnrollmentRecord,
  ENROLLMENT_RECORD_VERSION,
  type EnrollmentRecord,
} from './enrollment-record.ts';
import type { WorkerBindingCode, WorkerSecretStore } from './types.ts';

/** The one storage key: an installation holds at most one binding. */
export const ENROLLMENT_STORAGE_KEY = 'worker-host:enrollment';

/** A refusal that carries a closed code and nothing a port said. */
export class Refusal extends Error {
  constructor(readonly code: WorkerBindingCode) {
    super('The Worker binding operation was refused.');
    this.name = 'Refusal';
  }
}

/** Calls a port and replaces whatever it throws, which may hold a secret, with a closed code. */
export async function port<Value>(
  code: WorkerBindingCode,
  call: () => Promise<Value>,
): Promise<Value> {
  try {
    return await call();
  } catch {
    throw new Refusal(code);
  }
}

/** The record as it was read, with the exact bytes the next write is conditional on. */
export type LoadedEnrollment =
  | Readonly<{ bytes: null; record: undefined }>
  | Readonly<{ bytes: Uint8Array; record: EnrollmentRecord }>;

export type EnrollmentContents = Omit<EnrollmentRecord, 'version' | 'revision'>;

/** `notice` hears every record this store reads or commits, before the caller acts on it. */
export function createEnrollmentStore(
  storage: Storage,
  secrets: WorkerSecretStore,
  notice: (loaded: LoadedEnrollment) => void = () => undefined,
) {
  async function load(): Promise<LoadedEnrollment> {
    const bytes = await port('storage_unavailable', () => storage.get(ENROLLMENT_STORAGE_KEY));
    if (bytes === null) return { bytes: null, record: undefined };
    const decoded = decodeEnrollmentRecord(bytes);
    if (!decoded.ok) throw new Refusal(decoded.code);
    const loaded = { bytes, record: decoded.record };
    notice(loaded);
    return loaded;
  }

  /**
   * Replaces exactly the record that was read, with `operations` in the same batch. A newer write
   * refuses this one.
   */
  async function write(
    previous: LoadedEnrollment,
    contents: EnrollmentContents,
    operations: readonly BatchOperation[] = [],
  ): Promise<LoadedEnrollment & { record: EnrollmentRecord }> {
    const record: EnrollmentRecord = {
      ...contents,
      version: ENROLLMENT_RECORD_VERSION,
      revision: (previous.record?.revision ?? 0) + 1,
    };
    const bytes = encodeEnrollmentRecord(record);
    const committed = await port('storage_unavailable', () =>
      storageConditionalBatch(
        storage,
        [{ key: ENROLLMENT_STORAGE_KEY, expectedValue: previous.bytes }],
        [{ type: 'put', key: ENROLLMENT_STORAGE_KEY, value: bytes }, ...operations],
      ),
    );
    if (!committed) throw new Refusal('conflict');
    notice({ bytes, record });
    return { bytes, record };
  }

  async function readSecret(reference: string): Promise<string | undefined> {
    const secret = await port('secret_unavailable', () => secrets.get(reference));
    if (secret !== undefined && typeof secret !== 'string') throw new Refusal('secret_unavailable');
    return secret;
  }

  async function putSecret(reference: string, secret: string): Promise<void> {
    await port('secret_unavailable', () => secrets.put(reference, secret));
  }

  /** Tries every reference and returns the ones that could not be deleted. */
  async function deleteSecrets(references: readonly string[]): Promise<string[]> {
    const failed: string[] = [];
    for (const reference of references) {
      try {
        await secrets.delete(reference);
      } catch {
        failed.push(reference);
      }
    }
    return failed;
  }

  /**
   * Deletes discarded secrets and forgets the ones that are gone. Operations call this first, so a
   * reference leaves the record only in a later operation than the one that discarded it, and a
   * secret written late by an interrupted writer is still named here.
   */
  async function sweep(loaded: LoadedEnrollment): Promise<LoadedEnrollment> {
    if (!loaded.record) return loaded;
    const failed = await deleteSecrets(loaded.record.discard);
    if (failed.length === loaded.record.discard.length) return loaded;
    return write(loaded, { ...loaded.record, discard: failed });
  }

  return { load, write, readSecret, putSecret, deleteSecrets, sweep };
}

export type EnrollmentStore = ReturnType<typeof createEnrollmentStore>;
