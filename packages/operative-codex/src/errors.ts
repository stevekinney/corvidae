import type { ProviderFailureCode } from '@lostgradient/model-connections';

import type { CodexRefusalReason } from './codex-connection-binding.ts';

/** Codex ended its turn `failed`, or `interrupted` when this call did not ask for it. */
export class CodexTurnFailedError extends Error {
  /** The turn's final status: `failed` or `interrupted`. */
  readonly status: string;
  /** Codex's message about the failure, when it gave one. */
  readonly turnMessage: string | undefined;

  constructor(status: string, turnMessage: string | undefined) {
    super(
      turnMessage === undefined || turnMessage === ''
        ? `The Codex turn ended ${status}.`
        : `The Codex turn ended ${status}: ${turnMessage}`,
    );
    this.name = 'CodexTurnFailedError';
    this.status = status;
    this.turnMessage = turnMessage;
  }
}

/**
 * A replayed call found the Codex thread its first attempt started. The process that ran the turn
 * is gone and Codex is never resumed or sent the task again, so the call reports the failure: what
 * the turn did before it ended is not known.
 */
export class CodexDelegationInterruptedError extends Error {
  /** Code surfaced in the tool execution result. */
  readonly code = 'CODEX_DELEGATION_INTERRUPTED';
  /** The Codex thread the first attempt started. */
  readonly threadId: string;

  constructor(threadId: string) {
    super(
      `The Codex delegation was interrupted: its first attempt started thread "${threadId}" and the process that ran it is gone, so it was neither resumed nor sent again. The directory may hold changes.`,
    );
    this.name = 'CodexDelegationInterruptedError';
    this.threadId = threadId;
  }
}

/**
 * A replayed call found a Codex thread recorded for its operation key, but it is not making the
 * request that thread was started for. The recorded thread belongs to another call, so nothing was
 * reported from it and nothing was started.
 */
export class CodexDelegationMismatchError extends Error {
  /** The thread recorded for the operation key, which this call did not start. */
  readonly recordedThreadId: string;

  constructor(recordedThreadId: string) {
    super(
      `The operation key of this Codex delegation already records thread "${recordedThreadId}" for a different request, so nothing was started.`,
    );
    this.name = 'CodexDelegationMismatchError';
    this.recordedThreadId = recordedThreadId;
  }
}

/** The Codex thread started but could not be recorded for restart, so no turn was started. */
export class CodexDelegationJournalError extends Error {
  /** The thread that was started and left unused. */
  readonly threadId: string;

  constructor(threadId: string, cause: unknown) {
    super(
      `The Codex delegation could not be recorded for restart (thread "${threadId}"), so no turn was started.`,
      { cause },
    );
    this.name = 'CodexDelegationJournalError';
    this.threadId = threadId;
  }
}

/**
 * The host no longer authorizes the connection a Codex call began under, or the call could not
 * start under it. It carries a stable code and never a provider's message, which can repeat a
 * credential.
 */
export class CodexConnectionRefusedError extends Error {
  /** Why the call was refused. */
  readonly reason: CodexRefusalReason;
  /** The provider failure the host recorded, when the call failed rather than was refused. */
  readonly failure: ProviderFailureCode | undefined;

  constructor(reason: CodexRefusalReason, failure?: ProviderFailureCode) {
    super(
      failure === undefined
        ? `The Codex connection was refused: ${reason}.`
        : `The Codex call failed and the host recorded ${failure}.`,
    );
    this.name = 'CodexConnectionRefusedError';
    this.reason = reason;
    this.failure = failure;
  }
}
