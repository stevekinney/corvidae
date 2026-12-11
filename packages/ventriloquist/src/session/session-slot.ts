import {
  SessionRecordError,
  holdsQuarantine,
  parseCleanupAttestation,
  parseSessionRecord,
  type CleanupAttestation,
  type SessionRecord,
} from './session-record.ts';
import type { AttachRequest, AttachResult, SessionOptions } from './session-types.ts';
import { Session } from './session.ts';
import { SourceAcquisitionError } from './source-acquisition-error.ts';

export type SlotRefusal = 'occupied' | 'quarantined' | 'identity-reused';

export type SlotAdmission =
  | { readonly accepted: true; readonly session: Session }
  | { readonly accepted: false; readonly reason: SlotRefusal };

/** What `SessionSlot.clear` answered: the quarantine is lifted, or it stands and says why. */
export type ClearResult =
  | {
      /** The quarantine the attestation names is lifted. */
      readonly cleared: true;
    }
  | {
      /** The quarantine stands. */
      readonly cleared: false;
      /**
       * `not-quarantined`: the slot holds none. `session-mismatch`: the attestation names a session
       * the slot did not quarantine. `generation-mismatch`: it names the session but another
       * generation.
       */
      readonly reason: 'not-quarantined' | 'session-mismatch' | 'generation-mismatch';
    };

/**
 * A hold a record writer takes on the slot while a session's final record is not yet durable
 * (PER-4). It keeps the slot from admitting a replacement, and only its holder lifts it: an
 * attestation cannot, because the cleanup outcome and the record write are separate facts.
 */
export type RecordHold = {
  /** The final record is durable, or the session was never recorded: lift the hold. */
  release(): void;
  /** The final record could not be written: the hold becomes a quarantine until `release`. */
  fail(): void;
};

/**
 * The host-side ownership slot: at most one live session, replaced only by a session with a new
 * identity once the previous one has closed with a complete cleanup. An incomplete or unknown
 * cleanup leaves the slot quarantined, and only `clear` lifts it, given a host-authorized
 * attestation naming the quarantined session and generation, which the package cannot manufacture.
 * `restore` seeds a quarantine from durable records so a host restart keeps it. Generations are
 * issued from one counter, so no session ever receives a generation an earlier session held. A
 * session that cannot acquire its sources holds the slot while the sources it did acquire are
 * released, and quarantines it when that release is incomplete or unknown.
 */
export class SessionSlot {
  #current: Session | undefined;
  #generation: number;
  #pendingAcquisitionCleanups = 0;
  readonly #usedIdentities: Set<string>;
  /** Quarantines no live session carries: sessions that failed to acquire sources, and restored ones. */
  readonly #unattested = new Map<string, number | null>();
  /** Live sessions whose own quarantine an attestation lifted. */
  readonly #lifted = new WeakSet<Session>();
  /** Record holds, each `pending` until its final record is durable or `failed`. */
  readonly #holds = new Set<{ state: 'pending' | 'failed' }>();

  constructor() {
    this.#generation = 0;
    this.#usedIdentities = new Set();
  }

  get current(): Session | undefined {
    return this.#current;
  }

  /** Reserve the slot for a new session. Refused immediately, never queued, while it is not free. */
  create(options: Omit<SessionOptions, 'issueGeneration'>): SlotAdmission {
    const current = this.#current;
    const liveQuarantine = current?.snapshot.quarantined === true && !this.#lifted.has(current);
    if (
      this.#unattested.size > 0 ||
      liveQuarantine ||
      [...this.#holds].some((hold) => hold.state === 'failed')
    ) {
      return { accepted: false, reason: 'quarantined' };
    }
    if (
      this.#pendingAcquisitionCleanups > 0 ||
      this.#holds.size > 0 ||
      (current !== undefined && !current.snapshot.closed)
    ) {
      return { accepted: false, reason: 'occupied' };
    }
    if (this.#usedIdentities.has(options.sessionId)) {
      return { accepted: false, reason: 'identity-reused' };
    }
    let session: Session;
    try {
      session = new Session({ ...options, issueGeneration: () => ++this.#generation });
    } catch (error) {
      if (error instanceof SourceAcquisitionError) {
        this.#holdForAcquisitionCleanup(error.cleanup, options.sessionId);
      }
      throw error;
    }
    this.#usedIdentities.add(options.sessionId);
    this.#current = session;
    return { accepted: true, session };
  }

  /**
   * Keep the slot unavailable until the sources a failed construction had acquired are released,
   * then quarantine it unless that release was complete.
   */
  #holdForAcquisitionCleanup(cleanup: SourceAcquisitionError['cleanup'], sessionId: string): void {
    this.#pendingAcquisitionCleanups += 1;
    void cleanup.then((outcome) => {
      this.#pendingAcquisitionCleanups -= 1;
      if (outcome !== 'complete') this.#unattested.set(sessionId, null);
      return outcome;
    });
  }

  /** Attach to the session named by `sessionId`. Any other identity, including a retired one, is stale. */
  attach(sessionId: string, request: AttachRequest): AttachResult {
    const current = this.#current;
    if (current === undefined || current.sessionId !== sessionId) {
      return { accepted: false, reason: 'stale-session' };
    }
    return current.attach(request);
  }

  /**
   * Take a hold until the session's final record is durable. Call it as soon as the slot admits the
   * session, before the first await, so the slot is never free between the session's close and its
   * record. Until it is released the slot refuses a replacement.
   */
  holdUntilRecorded(): RecordHold {
    const hold: { state: 'pending' | 'failed' } = { state: 'pending' };
    this.#holds.add(hold);
    return {
      release: () => {
        this.#holds.delete(hold);
      },
      fail: () => {
        if (this.#holds.has(hold)) hold.state = 'failed';
      },
    };
  }

  /**
   * Seed the quarantine from durable records, so a host restart keeps it (PER-7). A record whose
   * session has no `closed` phase, or whose cleanup is not `complete`, quarantines the slot until an
   * attestation clears it; a record that is `complete`, or already attested, leaves it free. The
   * scope is this subject slot (OC-4): every record must name one workspace and one subject, and a
   * malformed record or a mixed set throws `SessionRecordError` with nothing changed. Returns the
   * session identities now quarantined by these records.
   */
  restore(records: readonly SessionRecord[]): readonly string[] {
    if (!Array.isArray(records)) {
      throw new SessionRecordError('invalid-record', 'records', 'must be an array');
    }
    const parsed = records.map((record) => parseSessionRecord(record));
    const [first] = parsed;
    for (const record of parsed) {
      if (
        record.key.workspaceId !== first?.key.workspaceId ||
        record.key.subject !== first.key.subject
      ) {
        throw new SessionRecordError(
          'invalid-record',
          'records',
          'must all belong to one subject in one workspace',
        );
      }
    }
    const quarantined = parsed.filter(holdsQuarantine).map((record) => record.key.sessionId);
    for (const sessionId of quarantined) this.#unattested.set(sessionId, null);
    return Object.freeze(quarantined);
  }

  /**
   * Lift the quarantine of the session the attestation names (CLN-7). It is lifted only when the
   * attestation names the quarantined session and its generation: a live session's attachment
   * generation, or `null` for one restored from a record, which holds none, or one that never
   * attached. The package checks the shape and the match, nothing more: whether the host really
   * observed what it attests is the host's. A malformed attestation throws `SessionRecordError`; a
   * mismatch is refused and the quarantine stands. The cleanup outcome of the session is never
   * changed, and a record hold is not lifted by it.
   */
  clear(attestation: CleanupAttestation): ClearResult {
    const checked = parseCleanupAttestation(attestation);
    const current = this.#current;
    const quarantined = new Map(this.#unattested);
    if (current?.snapshot.quarantined === true && !this.#lifted.has(current)) {
      const { connection } = current.snapshot;
      quarantined.set(
        current.sessionId,
        connection.kind === 'detached' ? null : connection.generation,
      );
    }
    if (quarantined.size === 0) return { cleared: false, reason: 'not-quarantined' };
    if (!quarantined.has(checked.sessionId)) return { cleared: false, reason: 'session-mismatch' };
    if (quarantined.get(checked.sessionId) !== checked.attachmentGeneration) {
      return { cleared: false, reason: 'generation-mismatch' };
    }
    if (this.#unattested.delete(checked.sessionId)) return { cleared: true };
    if (current !== undefined && current.sessionId === checked.sessionId) this.#lifted.add(current);
    return { cleared: true };
  }
}
