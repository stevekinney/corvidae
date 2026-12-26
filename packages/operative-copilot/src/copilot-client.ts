/**
 * The part of `@microsoft/copilot-sdk` this package uses, and the options one client is built with.
 * The host installs the SDK and passes a client factory in; nothing here depends on it.
 *
 * @module copilot-client
 */

import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { JSONValue } from '@lostgradient/operative';

/** A tool the host offers the session. Its code is trusted and runs in the host process. */
export interface CopilotHostTool {
  /** Letters, digits, `_` and `-`. */
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the arguments. */
  readonly parameters: Record<string, unknown>;
  readonly execute: (
    input: unknown,
    context: { readonly signal: AbortSignal },
  ) => Promise<JSONValue>;
}

/** The session methods the runner calls. */
export interface CopilotSessionPort {
  readonly sessionId: string;
  send(options: { readonly prompt: string }): Promise<string>;
  /**
   * The SDK's `sendAndWait`, which the runner sends the prompt with: its rejection is the only
   * sign the SDK gives that the runtime was lost in the middle of a turn.
   */
  sendAndWait(options: { readonly prompt: string }, timeout: number): Promise<unknown>;
  on(handler: (event: unknown) => void): () => void;
  disconnect(): Promise<void>;
}

/** The client methods the runner calls, which the SDK's `CopilotClient` has. */
export interface CopilotClientPort {
  start(): Promise<void>;
  getAuthStatus(): Promise<unknown>;
  listModels(): Promise<unknown>;
  createSession(configuration: Record<string, unknown>): Promise<CopilotSessionPort>;
  resumeSession(
    sessionId: string,
    configuration: Record<string, unknown>,
  ): Promise<CopilotSessionPort>;
  forceStop(): Promise<void>;
}

/** The directories of one connection and account under the host's state root. */
export interface CopilotDirectories {
  readonly home: string;
  readonly work: string;
  readonly copilot: string;
}

/** Hashed, so no identifier can name a path outside the root or meet another's directory. */
export function directoriesOf(
  stateRoot: string,
  connectionId: string,
  account: string,
): CopilotDirectories {
  const name = createHash('sha256')
    .update(JSON.stringify([connectionId, account]))
    .digest('hex');
  const state = join(stateRoot, name);
  return { home: join(state, 'home'), work: join(state, 'work'), copilot: join(state, 'copilot') };
}

export async function createDirectoriesFor(directories: CopilotDirectories): Promise<void> {
  for (const path of [directories.home, directories.work, directories.copilot]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
}

/**
 * Exactly the options of one client: a child process whose environment holds only `HOME`, and the
 * one token, with the runtime's own sign-in turned off.
 */
export function clientOptions(
  token: string,
  directories: CopilotDirectories,
): Record<string, unknown> {
  return {
    mode: 'empty',
    runtime: {
      kind: 'spawned-stdio',
      env: { HOME: directories.home },
      workingDirectory: directories.work,
      baseDirectory: directories.copilot,
    },
    github: { token, useLoggedInUser: false },
  };
}
