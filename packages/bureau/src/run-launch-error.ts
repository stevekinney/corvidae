import { AgentRunError } from '@lostgradient/operative';

/**
 * Why nothing was decided about a run whose workflow refuses a cancel though nothing that is read of
 * it has changed: what its store says of who holds it does not decode, so no cancel can name it.
 */
export function claimUnreadableError(runId: string): Error {
  return new Error(
    `Run "${runId}" was not canceled, because the claim record of its workflow cannot be read.`,
  );
}

/**
 * How a run whose launch failed ends. Its message is written for whoever reads the run's end, and it
 * has no cause: what the engine or the store said of the launch goes to the host's log alone.
 */
export class RunLaunchFailedError extends AgentRunError {
  constructor(message: string) {
    super(message, { kind: 'generate', code: 'UNKNOWN' });
    this.name = 'RunLaunchFailedError';
  }
}
