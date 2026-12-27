/**
 * The `ExternalRunner` for a Copilot session: one turn is one runtime on one user's token.
 *
 * @module copilot-runner
 */

import type {
  ExternalRunner,
  ExternalTurnEvent,
  ExternalTurnInput,
  JSONValue,
} from '@lostgradient/operative';

import type { CopilotHostTool } from './copilot-client';
import { accessOf, type CopilotConnectionBinding } from './copilot-connection-binding';
import { sessionIdentifierOf } from './copilot-messages';
import { superviseCopilotTurn, type CopilotTurnConfiguration } from './copilot-turn';
import { CopilotConnectionRefusedError, type CopilotRefusalReason } from './errors';
import { createEventQueue } from './event-queue';
import { fieldOf, recordOf } from './unknown-values';

export interface CopilotRunnerOptions {
  /** The authorized connection, from `createCopilotConnectionBinding`. */
  readonly binding: CopilotConnectionBinding;
  /** The model every turn asks for. */
  readonly model: string;
  /** The only tools the session is offered. */
  readonly tools: readonly CopilotHostTool[];
  /** Added to the system message. */
  readonly instructions?: string;
}

/** Sessions with a turn running in this process, by state directory and session identifier. */
const liveSessions = new Set<string>();

const toolName = /^[a-zA-Z0-9_-]+$/;

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The Copilot runner needs a "${field}".`);
  }
  return value;
}

/** Copies the tools, so a change to the caller's array or objects reaches no turn. */
function toolsOf(input: unknown): readonly CopilotHostTool[] {
  // An empty list is refused: what the runtime makes of an empty allowlist was never observed.
  if (!Array.isArray(input) || input.length === 0) {
    throw new TypeError('The Copilot runner needs "tools".');
  }
  const names = new Set<string>();
  return Object.freeze(
    input.map((tool: CopilotHostTool) => {
      const name: unknown = tool?.name;
      if (typeof name !== 'string' || !toolName.test(name) || names.has(name)) {
        throw new TypeError('The Copilot runner needs each tool to have a distinct, valid "name".');
      }
      names.add(name);
      const { execute, parameters } = tool;
      if (typeof execute !== 'function') {
        throw new TypeError('The Copilot runner needs each tool to have an "execute" function.');
      }
      if (recordOf(parameters) === undefined) {
        throw new TypeError('The Copilot runner needs each tool to have "parameters".');
      }
      return Object.freeze({
        name,
        description: text(tool.description, 'description'),
        parameters: structuredClone(parameters),
        execute: execute.bind(tool),
      });
    }),
  );
}

function savedSessionOf(
  state: JSONValue | undefined,
  binding: CopilotConnectionBinding,
): string | undefined {
  if (state === undefined) return undefined;
  const sessionId = sessionIdentifierOf(fieldOf(state, 'sessionId'));
  if (
    sessionId === undefined ||
    fieldOf(state, 'connectionId') !== binding.connectionId ||
    fieldOf(state, 'account') !== binding.account
  ) {
    throw new CopilotConnectionRefusedError('state-mismatch');
  }
  return sessionId;
}

/** Creates the runner. Throws a `TypeError` naming a field, never a value, for a bad option. */
export function createCopilotRunner(options: CopilotRunnerOptions): ExternalRunner {
  const { binding, instructions } = options;
  const access = accessOf(binding);
  if (access === undefined) throw new TypeError('The Copilot runner needs a "binding".');
  const configuration: CopilotTurnConfiguration = Object.freeze({
    model: text(options.model, 'model'),
    tools: toolsOf(options.tools),
    instructions: instructions === undefined ? undefined : text(instructions, 'instructions'),
  });

  async function* runTurn(
    held: NonNullable<typeof access>,
    input: ExternalTurnInput,
  ): AsyncGenerator<ExternalTurnEvent> {
    if (input.signal.aborted) return;
    // Copied before the first await: the caller may change its own object mid-turn.
    const { message, approvals } = input;
    const saved = savedSessionOf(input.state, binding);
    const claimed = new Set<string>();
    const claim = (sessionId: string): boolean => {
      const key = JSON.stringify([held.directories.copilot, sessionId]);
      if (liveSessions.has(key)) return false;
      liveSessions.add(key);
      claimed.add(key);
      return true;
    };
    if (saved !== undefined && !claim(saved)) {
      throw new CopilotConnectionRefusedError('session-busy');
    }

    const stop = new AbortController();
    const signal = AbortSignal.any([
      input.signal,
      stop.signal,
      ...(input.detaching === undefined ? [] : [input.detaching]),
    ]);
    const events = createEventQueue<ExternalTurnEvent>();
    let failedReason: CopilotRefusalReason | undefined;
    const running = held
      .dispatch((token) =>
        superviseCopilotTurn(
          {
            configuration,
            access: held,
            account: binding.account,
            message,
            approvals,
            signal,
            resume: saved,
            emit: (event) => events.push(event),
            claim,
            failed: (reason) => void (failedReason = reason),
            state: (sessionId) => ({
              type: 'state',
              state: { sessionId, connectionId: binding.connectionId, account: binding.account },
            }),
          },
          token,
        ),
      )
      .finally(() => events.close());

    try {
      yield* events;
      const outcome = await running;
      if (signal.aborted) return;
      if (!outcome.ok) {
        throw new CopilotConnectionRefusedError(failedReason ?? outcome.reason, outcome.failure);
      }
      if (outcome.value !== undefined) {
        throw new CopilotConnectionRefusedError(outcome.value.reason, outcome.value.failure);
      }
    } finally {
      stop.abort();
      await running.catch(() => undefined);
      for (const key of claimed) liveSessions.delete(key);
    }
  }

  return { name: 'copilot', runTurn: (input) => runTurn(access, input) };
}
