import { AgentRunError } from '@lostgradient/operative';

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
