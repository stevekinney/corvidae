/** Why a connection could not be used: a stable reason and its exit code, never provider text. */
import type { ProviderName } from './connection-records.ts';
import { CommandFailure, exitCodes, type ExitCode } from './failure.ts';

const reasons = {
  not_connected: [exitCodes.notConnected, 'Not connected. Run connect.'],
  reauthorize_required: [
    exitCodes.reauthorizationRequired,
    'The credential cannot be used as it is. Run connect again, or disconnect.',
  ],
  quota_exhausted: [
    exitCodes.quotaExhausted,
    'The account has used up its limit. Nothing else is billed instead; try after it resets.',
  ],
  provider_unavailable: [
    exitCodes.providerUnavailable,
    'The provider could not be reached or gave no usable answer. Try again.',
  ],
  ineligible: [
    exitCodes.ineligible,
    'This connection is not permitted here: it needs one person’s own macOS or Linux machine, outside a container, and an account that allows it.',
  ],
} as const satisfies Record<string, readonly [ExitCode, string]>;

export type ConnectionReason = keyof typeof reasons;

export class ConnectionRefusal extends CommandFailure {
  constructor(
    readonly provider: ProviderName | undefined,
    readonly reason: ConnectionReason,
    /** What else the person needs to know. */
    readonly detail: string = '',
  ) {
    const [exitCode, message] = reasons[reason];
    super(`${provider ?? 'connections'}: ${message}${detail} (reason: ${reason})`, exitCode);
    this.name = 'ConnectionRefusal';
  }
}
