import type { CleanupOutcome } from '../protocol/messages.ts';
import type { MountDeclaration } from '../session/mount-declaration.ts';
import type { ResourceLimits } from '../session/resource-limits.ts';
import type { SessionRecordStore } from '../session/session-record-store.ts';
import type { SessionRecord } from '../session/session-record.ts';
import type { OutputSource, ProcessBackend, TerminalDimensions } from '../session/session-types.ts';

/** What a host's store is asked for: how many records to keep for each subject. */
export type SessionRecordStoreOptions = {
  /** The retention N: the latest N records of one subject are kept, with the exemptions of PER-8. */
  readonly retainPerSubject: number;
};

/**
 * A store that can also hand back what it holds. A host needs this to seed a `SessionSlot` when it
 * starts (PER-7), so the rules read records back through it, and an attestation's clearance is
 * checked on what the store returns, never on a record the rule built itself;
 * `MemorySessionRecordStore` has the same method.
 */
export type ListableSessionRecordStore = SessionRecordStore & {
  /** The retained records of one subject within a workspace, oldest first. */
  list(workspaceId: string, subject: string): Promise<readonly SessionRecord[]>;
};

/** The host's store, made fresh and empty for each rule. */
export type SessionRecordStoreSubject = {
  /** Make a new, empty store that keeps `options.retainPerSubject` records for each subject. */
  create(
    options: SessionRecordStoreOptions,
  ): ListableSessionRecordStore | Promise<ListableSessionRecordStore>;
};

/** What a rule asks a process to do. */
export type ConformanceScenario = 'exit-after-output' | 'run-until-stopped';

/**
 * The launch a rule gives the host's backend factory. The host builds whatever process its seam
 * needs from it; the suite reads nothing back from it except through the session core.
 */
export type ConformanceLaunch = {
  /**
   * The known line the process writes, without its newline. `exit-after-output` writes it and exits
   * with code 0; `run-until-stopped` writes it and then keeps running until it is stopped.
   */
  readonly line: string;
  /** The launch environment, which holds a canary value no record, summary or fate may carry (CLN-9). */
  readonly environment: Readonly<Record<string, string>>;
  /** The size the session was created at. */
  readonly dimensions: TerminalDimensions;
  /** The mounts the session declares, when a rule declares any. */
  readonly mounts?: readonly MountDeclaration[];
  /** The limits the session declares, when a rule declares any. */
  readonly limits?: ResourceLimits;
};

/** What a backend's host reports an exit to: the `Session` core, or any object with these two methods. */
export type ConformanceExitReceiver = {
  /** Start the session's backend if it has not started. The same promise every time. */
  start(): Promise<void>;
  /** Report the process's exit. Returns whether it was recorded. */
  reportProcessExit(exitCode: number | null, signal: string | null): boolean;
};

/**
 * A process as the session core consumes it: its backend, the output sources it reads, and how the
 * host reports its exit. The helpers of `@lostgradient/ventriloquist/bun` return one (`HostedProcess`
 * has these three members), so a Bun host passes them through as they are.
 */
export type ConformanceProcess = {
  /** The backend the session starts, writes to and cleans up. */
  readonly backend: ProcessBackend;
  /** The output sources the session reads. */
  readonly sources: readonly OutputSource[];
  /**
   * Start the receiver if it has not started, wait for the process to end, and report its exit to
   * the receiver. It resolves without reporting when the process never started.
   */
  reportExitTo(receiver: ConformanceExitReceiver): Promise<void>;
};

/** The host's backend factory, called once for each process a rule runs. */
export type ConformanceProcessFactory = (
  scenario: ConformanceScenario,
  launch: ConformanceLaunch,
) => ConformanceProcess | Promise<ConformanceProcess>;

/** The host's process backend and, when it can say so, whether the backend still holds the launch environment. */
export type ProcessBackendSubject = {
  /** Make the process for `scenario` from the launch the session passes. */
  create: ConformanceProcessFactory;
  /**
   * Whether `backend` still holds a copy of the launch environment. Supply it when the backend
   * keeps one (CLN-9 leaves a host backend's own copy to the host); without it the profile-drop
   * rule is reported `not-applicable`.
   */
  heldEnvironment?(backend: ProcessBackend): boolean;
};

/** The host's store and backend together, for the interruption, cleanup and fate scenarios. */
export type InterruptionSubject = {
  /** Make a new, empty store. */
  createStore(
    options: SessionRecordStoreOptions,
  ): ListableSessionRecordStore | Promise<ListableSessionRecordStore>;
  /** Make the process for `scenario`. */
  createBackend: ConformanceProcessFactory;
};

/** The host's environment verifier and two references it answers for. */
export type EnvironmentVerifierSubject = {
  /** The host's verification: only an exact `true` accepts, and a throw or rejection refuses. */
  verify(environmentRef: string): boolean | Promise<boolean>;
  /** A reference `verify` accepts. */
  acceptedRef: string;
  /** A different reference `verify` does not accept. */
  rejectedRef: string;
};

/** The host's store for the compatibility rules, which read what they wrote back through `list`. */
export type CompatibilitySubject = {
  /** Make a new, empty store. */
  createStore(
    options: SessionRecordStoreOptions,
  ): ListableSessionRecordStore | Promise<ListableSessionRecordStore>;
};

/** The worse of two cleanup outcomes: unknown, then incomplete, then complete. */
export function worseOutcome(first: CleanupOutcome, second: CleanupOutcome): CleanupOutcome {
  if (first === 'unknown' || second === 'unknown') return 'unknown';
  return first === 'incomplete' || second === 'incomplete' ? 'incomplete' : 'complete';
}
