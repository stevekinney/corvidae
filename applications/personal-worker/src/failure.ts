/** The command's exit codes. They are a published contract; the README documents them. */
export const exitCodes = {
  ok: 0,
  /** `status`, `pair`, `pairing status` or `unpair` found no installation. */
  notInstalled: 1,
  /** `status` found a guard whose process is gone. */
  stale: 2,
  /** The command refused or failed: an unsafe home, unreadable or unsupported data, a held guard. */
  failure: 3,
  /**
   * `unpair` removed the local binding, or `pairing status` reports that it did, and the controller
   * never confirmed the revocation.
   */
  revocationUnconfirmed: 4,
  /** The provider has no connection here. */
  notConnected: 5,
  /** The credential expired, was revoked or was only half saved: connect again. */
  reauthorizationRequired: 6,
  /** The account's own limit is used up. No other connection is tried. */
  quotaExhausted: 7,
  /** The provider could not be reached or gave no usable answer. */
  providerUnavailable: 8,
  /** This machine, this account or this mode is not permitted. */
  ineligible: 9,
  /** The arguments were wrong, or a value the command needs could not be chosen. */
  usage: 64,
} as const;

export type ExitCode = (typeof exitCodes)[keyof typeof exitCodes];

/**
 * A refusal the command reports. Its message is written to standard error. It may name paths,
 * including a home given by `--home` or `CORVIDAE_WORKER_HOME`, reasons, and the name of an
 * unrecognized flag. It never quotes a file's contents, a flag's value or a positional argument.
 */
export class CommandFailure extends Error {
  readonly exitCode: ExitCode;

  constructor(message: string, exitCode: ExitCode = exitCodes.failure) {
    super(message);
    this.name = 'CommandFailure';
    this.exitCode = exitCode;
  }
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}
