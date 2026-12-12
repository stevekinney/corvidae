import type { SessionRecordStore } from '../session/session-record-store.ts';
import {
  SessionRecordError,
  parseExecutionKey,
  parseSessionClosed,
  parseSessionStarted,
  type ExecutionKey,
  type SessionClosed,
  type SessionFate,
  type SessionStarted,
} from '../session/session-record.ts';
import type { RecordHold, SessionSlot } from '../session/session-slot.ts';
import type { SessionClosedSummary } from '../session/session-types.ts';
import type { Session } from '../session/session.ts';

/**
 * What the server hands the recorder: the store, how a subject maps to a workspace, and the host's hooks.
 * `onRecordError` receives the same `{ key, error }` report the server's `RecordErrorReport` names;
 * the shape is spelled out here so this file imports no Bun-only module, which keeps it in the
 * platform-neutral program.
 */
export type SessionRecorderOptions = {
  readonly records: SessionRecordStore;
  readonly workspaceIdFor: (subject: string) => string;
  readonly onRecordError:
    ((report: { readonly key: ExecutionKey; readonly error: unknown }) => void) | undefined;
  readonly hostIncarnation: string | undefined;
  readonly recordedAt: () => Date;
};

/** The launch facts a `started` record keeps: names and sizes only, never the profile's contents. */
export type StartedFacts = Pick<SessionStarted, 'mode' | 'profileId' | 'dimensions' | 'grant'> & {
  /** The launch's environment reference, or `undefined` when it declared none. */
  readonly environmentRef: string | undefined;
};

/** How `begin` ended: the record is durable, the key was taken, or the store failed. */
export type BeginOutcome = 'recorded' | 'exists' | 'failed';

const PLACEHOLDER_SESSION = '00000000-0000-4000-8000-000000000000';

type PendingFinish = {
  readonly key: ExecutionKey;
  readonly summary: SessionClosedSummary;
  readonly startFailureCode: Session['startFailureCode'];
  readonly hold: RecordHold;
  /** The `started` phase's environment reference, copied to the final phase. */
  readonly environmentRef: string | undefined;
  /** Built once, so a retry replays exactly the content the first attempt carried. */
  closed: SessionClosed | undefined;
  running: Promise<boolean> | undefined;
};

/**
 * One session's write order: `begin` before anything starts, then `finish` once the session has
 * closed. It holds the slot from admission until the final record is durable, so the slot is never
 * free between the session's close and its record (PER-4).
 */
export class Recording {
  readonly #recorder: SessionRecorder;
  readonly #key: ExecutionKey;
  readonly #hold: RecordHold;

  readonly #session: Session;
  #environmentRef: string | undefined;

  constructor(recorder: SessionRecorder, key: ExecutionKey, hold: RecordHold, session: Session) {
    this.#recorder = recorder;
    this.#key = key;
    this.#hold = hold;
    this.#session = session;
  }

  /**
   * Write the `started` record. Only `recorded` lets the backend start: an existing key (IDN-6) and
   * a store failure both release the hold and leave the session to be disposed, with no `closed`
   * record, because a `closed` write would falsify the record that exists or never existed. A
   * failure is reported to the host, as a `finish` failure is, even when the store committed first.
   * The write is in flight from the call, so `close()` waits for it; once it recorded, the `closed`
   * record is already watched before the outcome is returned, so no gap separates the two.
   */
  begin(facts: StartedFacts): Promise<BeginOutcome> {
    const attempt = this.#begin(facts);
    this.#recorder.trackWrite(attempt);
    return attempt;
  }

  async #begin(facts: StartedFacts): Promise<BeginOutcome> {
    try {
      const started = parseSessionStarted(this.#recorder.startedFrom(facts));
      // What the final phase copies is what the store was asked to keep, read once.
      this.#environmentRef = started.environmentRef;
      const result = await this.#recorder.store.begin(this.#key, started);
      if (result.ok) {
        // Whatever ends the session from here on, its final record is written.
        this.#watch();
        return 'recorded';
      }
      this.#hold.release();
      return 'exists';
    } catch (error) {
      this.#hold.release();
      this.#recorder.report(this.#key, error);
      return 'failed';
    }
  }

  #watch(): void {
    const session = this.#session;
    this.#recorder.trackWatcher(
      session.closed.then((summary) =>
        this.#recorder.finish(
          this.#key,
          summary,
          session.startFailureCode,
          this.#hold,
          this.#environmentRef,
        ),
      ),
    );
  }
}

/**
 * The server's record keeping: it maps a subject to a workspace, opens a `Recording` for each
 * admitted session, and keeps a final record that could not be written, so a retry replays the same
 * content (PER-4). A failed write is reported to the host and quarantines the slot until a retry
 * succeeds; it never changes the session's outcome.
 */
export class SessionRecorder {
  readonly store: SessionRecordStore;
  readonly #workspaceIdFor: (subject: string) => string;
  readonly #onRecordError: SessionRecorderOptions['onRecordError'];
  readonly #hostIncarnation: string | undefined;
  readonly #recordedAt: () => Date;
  readonly #pending = new Map<string, PendingFinish>();
  /** Writes that are running now: a `started` write, or a final record write. */
  readonly #inFlight = new Set<Promise<unknown>>();
  /** Waits for a recorded session to close and then write its final record: pending for its whole life. */
  readonly #watchers = new Set<Promise<unknown>>();

  constructor(options: SessionRecorderOptions) {
    this.store = options.records;
    this.#workspaceIdFor = options.workspaceIdFor;
    this.#onRecordError = options.onRecordError;
    this.#hostIncarnation = options.hostIncarnation;
    this.#recordedAt = options.recordedAt;
  }

  /** The workspace the host maps `subject` to, validated. Throws when the host's answer is unusable. */
  workspaceFor(subject: string): string {
    return parseExecutionKey({
      workspaceId: this.#workspaceIdFor(subject),
      subject,
      sessionId: PLACEHOLDER_SESSION,
    }).workspaceId;
  }

  keyFor(workspaceId: string, subject: string, sessionId: string): ExecutionKey {
    return parseExecutionKey({ workspaceId, subject, sessionId });
  }

  /** Take the hold on the slot and open the write order for a session the slot just admitted. */
  open(slot: SessionSlot, key: ExecutionKey, session: Session): Recording {
    return new Recording(this, key, slot.holdUntilRecorded(), session);
  }

  startedFrom(facts: StartedFacts): SessionStarted {
    return {
      mode: facts.mode,
      profileId: facts.profileId,
      dimensions: { columns: facts.dimensions.columns, rows: facts.dimensions.rows },
      grant: facts.grant,
      startedAt: this.#recordedAt().toISOString(),
      ...(this.#hostIncarnation === undefined ? {} : { hostIncarnation: this.#hostIncarnation }),
      ...(facts.environmentRef === undefined ? {} : { environmentRef: facts.environmentRef }),
    };
  }

  /** Count a write that is running, so a retry and a shutdown wait for it. */
  trackWrite(write: Promise<unknown>): void {
    const tracked = write.catch(() => undefined).finally(() => this.#inFlight.delete(tracked));
    this.#inFlight.add(tracked);
  }

  /** Count a session's wait for its close and the final write after it, so a shutdown waits for both. */
  trackWatcher(watcher: Promise<unknown>): void {
    const tracked = watcher.catch(() => undefined).finally(() => this.#watchers.delete(tracked));
    this.#watchers.add(tracked);
  }

  /** Write the final record once, keeping it for a retry when the write fails. */
  finish(
    key: ExecutionKey,
    summary: SessionClosedSummary,
    startFailureCode: Session['startFailureCode'],
    hold: RecordHold,
    environmentRef: string | undefined,
  ): Promise<boolean> {
    const pending: PendingFinish = {
      key,
      summary,
      startFailureCode,
      hold,
      environmentRef,
      closed: undefined,
      running: undefined,
    };
    return this.#run(pending);
  }

  #run(pending: PendingFinish): Promise<boolean> {
    const running = this.#attempt(pending).finally(() => {
      pending.running = undefined;
    });
    pending.running = running;
    this.#inFlight.add(running);
    void running.finally(() => this.#inFlight.delete(running));
    return running;
  }

  async #attempt(pending: PendingFinish): Promise<boolean> {
    const identifier = JSON.stringify([
      pending.key.workspaceId,
      pending.key.subject,
      pending.key.sessionId,
    ]);
    try {
      pending.closed ??= parseSessionClosed(this.#closedFrom(pending));
      const result = await this.store.finish(pending.key, pending.closed);
      if (!result.ok) {
        throw new SessionRecordError('write-refused', 'finish', `was refused as ${result.reason}`);
      }
      pending.hold.release();
      this.#pending.delete(identifier);
      return true;
    } catch (error) {
      pending.hold.fail();
      this.#pending.set(identifier, pending);
      this.report(pending.key, error);
      return false;
    }
  }

  /** The `closed` phase of a summary, field by field: nothing the schema does not name is copied. */
  #closedFrom(pending: PendingFinish): SessionClosed {
    const { summary, startFailureCode, environmentRef } = pending;
    return {
      cause: summary.cause,
      process: summary.process,
      cleanup: summary.cleanup,
      drain: summary.drain,
      quarantined: summary.quarantined,
      closedAt: this.#recordedAt().toISOString(),
      ...(startFailureCode === undefined ? {} : { startFailureCode }),
      ...(summary.processIdentity === undefined
        ? {}
        : { processIdentity: summary.processIdentity }),
      usage: summary.usage,
      ...(summary.steps === undefined ? {} : { steps: summary.steps }),
      ...(environmentRef === undefined ? {} : { environmentRef }),
    };
  }

  /** Tell the host a record write failed. A callback that throws never breaks teardown. */
  report(key: ExecutionKey, error: unknown): void {
    try {
      this.#onRecordError?.({ key, error });
    } catch {
      // A host callback that throws must not break teardown.
    }
  }

  /**
   * Retry every final record that could not be written, each with the content its first attempt
   * carried. A write that succeeds releases its slot. Returns how many are still unwritten.
   */
  async retry(): Promise<number> {
    // Only the writes: a session that is still attached keeps its watcher pending, and a retry for
    // one subject must not wait for another's session to end.
    while (this.#inFlight.size > 0) await Promise.allSettled(this.#inFlight);
    const due = [...this.#pending.values()].filter((pending) => pending.running === undefined);
    await Promise.all(due.map((pending) => this.#run(pending)));
    return this.#pending.size;
  }

  /**
   * Resolve once no record write is in flight and no recorded session still awaits its close and
   * its final write, so a shutdown that revoked every session persists what it can. A retry does
   * not use it: a session that stays attached keeps it pending.
   */
  async settled(): Promise<void> {
    while (this.#inFlight.size > 0 || this.#watchers.size > 0) {
      await Promise.allSettled([...this.#inFlight, ...this.#watchers]);
    }
  }

  /** What the key's record holds for this authenticated subject. A store failure rejects: it is never read as `not-found`. */
  readFate(subject: string, sessionId: string): Promise<SessionFate> {
    try {
      const key = this.keyFor(this.workspaceFor(subject), subject, sessionId);
      return this.store.readFate(key);
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
