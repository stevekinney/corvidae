import type { AdmissionReason, ProviderFailureCode } from '@lostgradient/model-connections';

/** Why a turn did not start or could not go on. A code only: never a provider's message. */
export type ClaudeRefusalReason =
  | AdmissionReason
  | 'epoch-changed'
  | 'credential-format'
  | 'credential-source-mismatch'
  | 'runtime-unavailable'
  | 'session-busy'
  | 'state-mismatch'
  | 'provider-failure';

/**
 * The turn was refused or failed. It carries stable codes and never a message from the SDK or the
 * provider, which can repeat a key or a prompt.
 */
export class ClaudeConnectionRefusedError extends Error {
  /** Why the turn was refused. */
  readonly reason: ClaudeRefusalReason;
  /** The provider failure the turn ended with, when it failed rather than was refused. */
  readonly failure: ProviderFailureCode | undefined;

  constructor(reason: ClaudeRefusalReason, failure?: ProviderFailureCode) {
    super(
      failure === undefined
        ? `The Claude connection was refused: ${reason}.`
        : `The Claude turn failed: ${reason} (${failure}).`,
    );
    this.name = 'ClaudeConnectionRefusedError';
    this.reason = reason;
    this.failure = failure;
  }
}
