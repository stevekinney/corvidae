/** What `pair`, `unpair` and `connect` share when they read a secret or wait for the operator. */
import type { InputFailure } from '@lostgradient/terminal-prompt';

import type { ParsedArguments } from './arguments.ts';
import type { StartDeadline } from './credential-input.ts';
import { CommandFailure, exitCodes } from './failure.ts';

const defaultTimeoutSeconds = 120;
const maximumTimeoutSeconds = 600;

function usage(message: string): CommandFailure {
  return new CommandFailure(`${message} Run corvidae-worker --help.`, exitCodes.usage);
}

export function timeoutSeconds(parsed: ParsedArguments): number {
  if (parsed.timeout === undefined) return defaultTimeoutSeconds;
  const seconds = /^\d{1,3}$/.test(parsed.timeout) ? Number(parsed.timeout) : 0;
  if (seconds < 1 || seconds > maximumTimeoutSeconds)
    throw usage(`--timeout needs a whole number of seconds from 1 to ${maximumTimeoutSeconds}.`);
  return seconds;
}

/** Where a secret comes from without a terminal, or `undefined` for the prompt. */
export function protectedSource(
  standardInput: boolean,
  descriptorText: string | undefined,
  descriptorFlag: string,
): 'stdin' | number | undefined {
  if (standardInput) return 'stdin';
  if (descriptorText === undefined) return undefined;
  const descriptor = /^\d{1,4}$/.test(descriptorText) ? Number(descriptorText) : 0;
  if (descriptor < 3)
    throw usage(`${descriptorFlag} needs an inherited file descriptor, 3 or higher.`);
  return descriptor;
}

/** Runs one read under the deadline. */
export async function withinDeadline<Value>(
  startDeadline: StartDeadline,
  seconds: number,
  read: (signal: AbortSignal) => Promise<Value>,
): Promise<Value> {
  const deadline = startDeadline(seconds * 1000);
  try {
    return await read(deadline.signal);
  } finally {
    deadline.cancel();
  }
}

export function inputFailureText(reason: InputFailure['reason'], seconds: number): string {
  if (reason === 'timed_out') return `nothing arrived within ${seconds} seconds`;
  if (reason === 'interrupted') return 'it was interrupted';
  if (reason === 'too_long') return 'the input is too long';
  return 'the input could not be read, or is a terminal that would show it';
}
