import {
  SESSION_RECORD_VERSION,
  SessionRecordError,
  deriveSessionFate,
  holdsQuarantine,
  parseCleanupAttestation,
  parseExecutionKey,
  parseSessionClosed,
  parseSessionStarted,
  sameContent,
  type CleanupAttestation,
  type ExecutionKey,
  type SessionClosed,
  type SessionFate,
  type SessionRecord,
  type SessionStarted,
} from './session-record.ts';

/** What `begin` answered: the record is durable, or the key already has one (IDN-6). */
export type BeginResult =
  | {
      /** The `started` record is durable; the backend may start. */
      readonly ok: true;
    }
  | {
      /** Nothing was written. */
      readonly ok: false;
      /** A record already exists under the key, so the session identity is not fresh. */
      readonly reason: 'exists';
    };

/** What `finish` answered: the `closed` record stands, or it was refused and nothing changed. */
export type FinishResult =
  | {
      /** The `closed` record is durable; an identical repeat also answers this. */
      readonly ok: true;
    }
  | {
      /** Nothing was written. */
      readonly ok: false;
      /** `conflict`: a different `closed` record stands. `not-found`: no `started` record exists. */
      readonly reason: 'conflict' | 'not-found';
    };

/** What `attest` answered: the clearance is recorded, or it was refused and nothing changed. */
export type AttestResult =
  | {
      /** The attestation is recorded; an identical repeat also answers this. */
      readonly ok: true;
    }
  | {
      /** Nothing was written. */
      readonly ok: false;
      /**
       * The record is missing, the attestation names another session (`mismatch`) or a generation a
       * record with no `closed` phase cannot hold (`generation-mismatch`), or the list is full.
       */
      readonly reason: 'not-found' | 'mismatch' | 'generation-mismatch' | 'full';
    };

/**
 * The durable store behind the records (PER-4, PER-8), which the host supplies. Every method
 * validates its input and rejects with a `SessionRecordError` when it is malformed, changing
 * nothing. A rejection from storage is an outage: no caller may read it as `not-found`.
 *
 * A host's store must be durable before each method resolves and have one writer for each key. It
 * applies retention of its own; `MemorySessionRecordStore` is the reference.
 */
export interface SessionRecordStore {
  /**
   * Write the `started` record, durably, before the backend starts. An existing key refuses with
   * `exists` and is never overwritten.
   */
  begin(key: ExecutionKey, started: SessionStarted): Promise<BeginResult>;
  /**
   * Write the `closed` record once. An identical repeat is accepted, different content is a
   * `conflict` and the first record stands, and a key with no `started` record is `not-found`.
   */
  finish(key: ExecutionKey, closed: SessionClosed): Promise<FinishResult>;
  /**
   * Append a clearance to the record, never changing what was recorded. A started-only record can
   * be attested: a host that crashed left no `closed` record to extend, and the attestation is how
   * its quarantine ends.
   *
   * An attestation lifts the quarantine a restart restores, so the store refuses one that cannot
   * belong to the record: another session is `mismatch`, and a generation other than `null` on a
   * record with no `closed` phase is `generation-mismatch`, because a crashed or restored session
   * holds none. The record does not persist the attachment generation of a session that closed
   * live, so the store cannot check a numeric one on a `closed` record: the host calls
   * `SessionSlot.clear` first, which does, and attests only a clearance the slot accepted. Such an
   * entry is kept, but a restart reads only an attestation naming `null` as a clearance
   * (`holdsQuarantine`), so a numeric one never lifts the quarantine a restart restores.
   */
  attest(key: ExecutionKey, attestation: CleanupAttestation): Promise<AttestResult>;
  /** Compute the fate the key's record holds. A key that has no record reads `not-found`. */
  readFate(key: ExecutionKey): Promise<SessionFate>;
}

/** Options of `MemorySessionRecordStore`. */
export type MemorySessionRecordStoreOptions = {
  /**
   * How many records to keep for each subject within a workspace: the latest N, by the order
   * `begin` admitted them. Defaults to 16. An evicted key reads `not-found`, like one never
   * admitted. A record a restart would read as a quarantine (`holdsQuarantine`) is never evicted,
   * and neither is the newest, so a subject can hold more than N while one awaits its final
   * record or attestation: evicting it would silently lift the quarantine a restart restores.
   */
  readonly retainPerSubject?: number;
};

const DEFAULT_RETAIN_PER_SUBJECT = 16;
const MAXIMUM_RETAIN_PER_SUBJECT = 100_000;
const MAXIMUM_ATTESTATIONS = 16;
const PLACEHOLDER_SESSION = '00000000-0000-4000-8000-000000000000';

/**
 * A reference `SessionRecordStore` that keeps records in memory, for tests, local hosts and as the
 * conformance baseline. Records are nested by workspace, subject and session so that no spelling of
 * one tuple can reach another's; retention is per subject, and one subject's eviction never touches
 * another's. It survives nothing: a host that needs the records after a restart supplies a durable
 * store with the same behavior.
 */
export class MemorySessionRecordStore implements SessionRecordStore {
  readonly #retain: number;
  readonly #workspaces = new Map<string, Map<string, Map<string, SessionRecord>>>();

  constructor(options: MemorySessionRecordStoreOptions = {}) {
    const retain = options.retainPerSubject ?? DEFAULT_RETAIN_PER_SUBJECT;
    if (!Number.isSafeInteger(retain) || retain < 1 || retain > MAXIMUM_RETAIN_PER_SUBJECT) {
      throw new RangeError(
        `retainPerSubject must be a whole number from 1 to ${MAXIMUM_RETAIN_PER_SUBJECT}`,
      );
    }
    this.#retain = retain;
  }

  #subjectRecords(key: ExecutionKey, create: boolean): Map<string, SessionRecord> | undefined {
    let subjects = this.#workspaces.get(key.workspaceId);
    if (subjects === undefined) {
      if (!create) return undefined;
      subjects = new Map();
      this.#workspaces.set(key.workspaceId, subjects);
    }
    let records = subjects.get(key.subject);
    if (records === undefined && create) {
      records = new Map();
      subjects.set(key.subject, records);
    }
    return records;
  }

  #record(key: ExecutionKey): SessionRecord | undefined {
    return this.#subjectRecords(key, false)?.get(key.sessionId);
  }

  /**
   * Evict the oldest records beyond the limit, never the newest one and never one that still holds
   * a quarantine: a record kept for a restart must not cost the session that just ended its place.
   */
  #trim(records: Map<string, SessionRecord>): void {
    if (records.size <= this.#retain) return;
    let excess = records.size - this.#retain;
    const newest = [...records.keys()].at(-1);
    for (const [sessionId, record] of records) {
      if (excess === 0) return;
      if (sessionId === newest || holdsQuarantine(record)) continue;
      records.delete(sessionId);
      excess -= 1;
    }
  }

  begin(key: ExecutionKey, started: SessionStarted): Promise<BeginResult> {
    try {
      const checkedKey = parseExecutionKey(key);
      const checkedStarted = parseSessionStarted(started);
      if (this.#record(checkedKey) !== undefined) {
        return Promise.resolve({ ok: false, reason: 'exists' });
      }
      const records = this.#subjectRecords(checkedKey, true) as Map<string, SessionRecord>;
      records.set(
        checkedKey.sessionId,
        Object.freeze({
          version: SESSION_RECORD_VERSION,
          key: checkedKey,
          started: checkedStarted,
        }),
      );
      this.#trim(records);
      return Promise.resolve({ ok: true });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  finish(key: ExecutionKey, closed: SessionClosed): Promise<FinishResult> {
    try {
      const checkedKey = parseExecutionKey(key);
      const checkedClosed = parseSessionClosed(closed);
      const record = this.#record(checkedKey);
      if (record === undefined) return Promise.resolve({ ok: false, reason: 'not-found' });
      if (record.started.environmentRef !== checkedClosed.environmentRef) {
        throw new SessionRecordError(
          'invalid-record',
          'closed.environmentRef',
          'differs from the started phase',
        );
      }
      if (record.closed !== undefined) {
        return Promise.resolve(
          sameContent(record.closed, checkedClosed)
            ? { ok: true }
            : { ok: false, reason: 'conflict' },
        );
      }
      const records = this.#subjectRecords(checkedKey, false) as Map<string, SessionRecord>;
      records.set(checkedKey.sessionId, Object.freeze({ ...record, closed: checkedClosed }));
      this.#trim(records);
      return Promise.resolve({ ok: true });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  attest(key: ExecutionKey, attestation: CleanupAttestation): Promise<AttestResult> {
    try {
      const checkedKey = parseExecutionKey(key);
      const checkedAttestation = parseCleanupAttestation(attestation);
      const record = this.#record(checkedKey);
      if (record === undefined) return Promise.resolve({ ok: false, reason: 'not-found' });
      if (checkedAttestation.sessionId !== checkedKey.sessionId) {
        return Promise.resolve({ ok: false, reason: 'mismatch' });
      }
      if (record.closed === undefined && checkedAttestation.attachmentGeneration !== null) {
        return Promise.resolve({ ok: false, reason: 'generation-mismatch' });
      }
      const existing = record.attested ?? [];
      if (existing.some((entry) => sameContent(entry, checkedAttestation))) {
        return Promise.resolve({ ok: true });
      }
      if (existing.length >= MAXIMUM_ATTESTATIONS) {
        return Promise.resolve({ ok: false, reason: 'full' });
      }
      const records = this.#subjectRecords(checkedKey, false) as Map<string, SessionRecord>;
      records.set(
        checkedKey.sessionId,
        Object.freeze({ ...record, attested: Object.freeze([...existing, checkedAttestation]) }),
      );
      this.#trim(records);
      return Promise.resolve({ ok: true });
    } catch (error) {
      return Promise.reject(error);
    }
  }

  readFate(key: ExecutionKey): Promise<SessionFate> {
    try {
      return Promise.resolve(deriveSessionFate(this.#record(parseExecutionKey(key))));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * The retained records of one subject within a workspace, oldest first. A host reads them at start
   * to seed a `SessionSlot`. A malformed key rejects, like every other method.
   */
  list(workspaceId: string, subject: string): Promise<readonly SessionRecord[]> {
    try {
      // The lookup is by subject; the placeholder only lets the key's other two parts be validated.
      const key = parseExecutionKey({ workspaceId, subject, sessionId: PLACEHOLDER_SESSION });
      const records = this.#subjectRecords(key, false);
      return Promise.resolve(Object.freeze([...(records?.values() ?? [])]));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
