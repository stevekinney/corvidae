/**
 * The `ExternalRunner` for a Claude Agent session: one turn is one query on the host's API key, in
 * one named directory.
 *
 * @module claude-runner
 */

import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import type {
  ExternalRunner,
  ExternalTurnEvent,
  ExternalTurnInput,
  JSONValue,
} from '@lostgradient/operative';

import { accessOf, type ClaudeConnectionBinding } from './claude-connection-binding';
import { sessionIdentifierOf } from './claude-messages';
import { isWithin } from './claude-paths';
import type { ClaudeQuery } from './claude-query';
import { claudeTools, type ClaudeTool } from './claude-tools';
import { superviseClaudeTurn, type ClaudeTurnConfiguration } from './claude-turn';
import { ClaudeConnectionRefusedError, type ClaudeRefusalReason } from './errors';
import { createEventQueue } from './event-queue';
import { fieldOf } from './unknown-values';

/** What a Claude runner is made from. */
export interface ClaudeRunnerOptions {
  /** The authorized connection, from `createClaudeConnectionBinding`. */
  readonly binding: ClaudeConnectionBinding;
  /** The Claude Agent SDK's `query`, installed and passed in by the host. */
  readonly query: ClaudeQuery;
  /** The model every turn asks for. */
  readonly model: string;
  /** The one directory the session works in. Absolute, and it must exist. */
  readonly directory: string;
  /** Where the binary keeps its home, configuration and transcripts. Absolute, and it must exist. */
  readonly stateDirectory: string;
  /** The file tools granted: a non-empty subset of `Read`, `Glob`, `Grep`, `Edit` and `Write`. */
  readonly tools: readonly ClaudeTool[];
  /** Replaces the system prompt. */
  readonly instructions?: string;
  /** The Claude Code binary to start, when the host supplies one. */
  readonly pathToClaudeCodeExecutable?: string;
}

/** Sessions with a turn running in this process, by state directory and session identifier. */
const liveSessions = new Set<string>();

function directoryOf(value: unknown, field: string): string {
  if (typeof value === 'string' && isAbsolute(value)) {
    try {
      const real = realpathSync.native(value);
      if (statSync(real).isDirectory()) return real;
    } catch {
      // Reported below, without the path.
    }
  }
  throw new TypeError(`The Claude runner needs an absolute, existing "${field}".`);
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The Claude runner needs a "${field}".`);
  }
  return value;
}

interface SavedState {
  readonly sessionId: string;
  readonly connectionId: string;
  readonly account: string;
}

function savedStateOf(
  state: JSONValue | undefined,
  binding: ClaudeConnectionBinding,
): SavedState | undefined {
  if (state === undefined) return undefined;
  const sessionId = sessionIdentifierOf(fieldOf(state, 'sessionId'));
  if (
    sessionId === undefined ||
    fieldOf(state, 'connectionId') !== binding.connectionId ||
    fieldOf(state, 'account') !== binding.account
  ) {
    throw new ClaudeConnectionRefusedError('state-mismatch');
  }
  return { sessionId, connectionId: binding.connectionId, account: binding.account };
}

/** Creates the runner. Throws a `TypeError` naming a field, never a value, for a bad option. */
export function createClaudeRunner(options: ClaudeRunnerOptions): ExternalRunner {
  const { binding, query, tools, instructions, pathToClaudeCodeExecutable } = options;
  const access = accessOf(binding);
  if (access === undefined) throw new TypeError('The Claude runner needs a "binding".');
  if (typeof query !== 'function') throw new TypeError('The Claude runner needs a "query".');
  if (
    !Array.isArray(tools) ||
    tools.length === 0 ||
    new Set(tools).size !== tools.length ||
    !tools.every((tool) => claudeTools.includes(tool))
  ) {
    throw new TypeError('The Claude runner needs "tools" from Read, Glob, Grep, Edit and Write.');
  }
  const root = directoryOf(options.directory, 'directory');
  const stateRoot = directoryOf(options.stateDirectory, 'stateDirectory');
  if (isWithin(root, stateRoot) || isWithin(stateRoot, root)) {
    throw new TypeError('The "directory" and "stateDirectory" must not contain one another.');
  }
  const configuration: ClaudeTurnConfiguration = Object.freeze({
    query,
    model: text(options.model, 'model'),
    directory: options.directory,
    root,
    stateRoot,
    tools: Object.freeze([...tools]),
    instructions: instructions === undefined ? undefined : text(instructions, 'instructions'),
    pathToClaudeCodeExecutable:
      pathToClaudeCodeExecutable === undefined
        ? undefined
        : text(pathToClaudeCodeExecutable, 'pathToClaudeCodeExecutable'),
  });

  async function* runTurn(input: ExternalTurnInput): AsyncGenerator<ExternalTurnEvent> {
    if (input.signal.aborted) return;
    // Copied before the first await: the caller may change its own object mid-turn.
    const { message, approvals } = input;
    const saved = savedStateOf(input.state, binding);
    const held = new Set<string>();
    const claim = (sessionId: string): boolean => {
      const key = JSON.stringify([stateRoot, sessionId]);
      if (liveSessions.has(key)) return false;
      liveSessions.add(key);
      held.add(key);
      return true;
    };
    if (saved !== undefined && !claim(saved.sessionId)) {
      throw new ClaudeConnectionRefusedError('session-busy');
    }

    const stop = new AbortController();
    const signal = AbortSignal.any([
      input.signal,
      stop.signal,
      ...(input.detaching === undefined ? [] : [input.detaching]),
    ]);
    const events = createEventQueue<ExternalTurnEvent>();
    let failedReason: ClaudeRefusalReason | undefined;
    const running = access!
      .dispatch((key) =>
        superviseClaudeTurn(
          {
            configuration,
            access: access!,
            message,
            approvals,
            signal,
            resume: saved?.sessionId,
            emit: (event) => events.push(event),
            claim,
            failed: (reason) => void (failedReason = reason),
            state: (sessionId) => ({
              type: 'state',
              state: { sessionId, connectionId: binding.connectionId, account: binding.account },
            }),
          },
          key,
        ),
      )
      .finally(() => events.close());

    try {
      yield* events;
      const outcome = await running;
      if (signal.aborted) return;
      if (!outcome.ok) {
        throw new ClaudeConnectionRefusedError(failedReason ?? outcome.reason, outcome.failure);
      }
      if (outcome.value !== undefined) {
        throw new ClaudeConnectionRefusedError(outcome.value.reason, outcome.value.failure);
      }
    } finally {
      stop.abort();
      await running.catch(() => undefined);
      for (const key of held) liveSessions.delete(key);
    }
  }

  return { name: 'claude-agent', runTurn };
}
