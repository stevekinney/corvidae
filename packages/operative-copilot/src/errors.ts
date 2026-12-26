import type { AdmissionReason, ProviderFailureCode } from '@lostgradient/model-connections';

/** Why a call did not start or could not go on. A code only: never a provider's message. */
export type CopilotRefusalReason =
  | AdmissionReason
  | 'epoch-changed'
  | 'credential-format'
  | 'identity-mismatch'
  | 'runtime-unavailable'
  | 'session-busy'
  | 'state-mismatch'
  | 'provider-failure';

/**
 * The call was refused or failed. It carries stable codes and never a message from the SDK or
 * GitHub, which can repeat a token or a prompt.
 */
export class CopilotConnectionRefusedError extends Error {
  /** Why the call was refused. */
  readonly reason: CopilotRefusalReason;
  /** The provider failure the call ended with, when it failed rather than was refused. */
  readonly failure: ProviderFailureCode | undefined;

  constructor(reason: CopilotRefusalReason, failure?: ProviderFailureCode) {
    super(
      failure === undefined
        ? `The Copilot connection was refused: ${reason}.`
        : `The Copilot call failed: ${reason} (${failure}).`,
    );
    this.name = 'CopilotConnectionRefusedError';
    this.reason = reason;
    this.failure = failure;
  }
}
