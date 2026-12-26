/**
 * One supervised turn: one client, no session until the runtime reports the host's user, and every
 * tool call approved and rechecked before it runs.
 *
 * @module copilot-turn
 */

import { ProviderFailure, type ProviderFailureCode } from '@lostgradient/model-connections';
import type { ExternalTurnEvent, ExternalTurnInput, JSONValue } from '@lostgradient/operative';
import type { ToolCall } from 'armorer/protocol';

import {
  clientOptions,
  createDirectoriesFor,
  type CopilotClientPort,
  type CopilotHostTool,
  type CopilotSessionPort,
} from './copilot-client';
import type { CopilotBindingAccess } from './copilot-connection-binding';
import {
  failureOf,
  identityOf,
  parseCopilotEvent,
  sessionIdentifierOf,
  type CopilotFailure,
} from './copilot-messages';
import type { CopilotRefusalReason } from './errors';
import { createEventQueue } from './event-queue';
import { textOf } from './unknown-values';
import { visible } from './visible-text';

/** What every turn of one runner shares. */
export interface CopilotTurnConfiguration {
  readonly model: string;
  readonly tools: readonly CopilotHostTool[];
  readonly instructions?: string | undefined;
}

/** Why a turn ended other than by completing or being canceled. */
export interface CopilotTurnRefusal {
  readonly reason: CopilotRefusalReason;
  readonly failure?: ProviderFailureCode;
}

export interface CopilotTurn {
  readonly configuration: CopilotTurnConfiguration;
  readonly access: CopilotBindingAccess;
  readonly account: string;
  /** The prompt and the approval gate, copied before the turn's first await. */
  readonly message: string;
  readonly approvals: ExternalTurnInput['approvals'];
  /** Aborted by cancellation, detaching, or the consumer no longer reading. */
  readonly signal: AbortSignal;
  readonly resume: string | undefined;
  emit(event: ExternalTurnEvent): void;
  /** Takes the session for this turn. `false` when another live turn holds it. */
  claim(sessionId: string): boolean;
  /** Called with the reason before a failure is thrown for the host to record. */
  failed(reason: CopilotRefusalReason): void;
  state(sessionId: string): ExternalTurnEvent;
}

const halted: unique symbol = Symbol('halted');
const lost: unique symbol = Symbol('lost');

const unavailable: CopilotTurnRefusal = {
  reason: 'runtime-unavailable',
  failure: 'runtime-unavailable',
};

/** The SDK stops waiting after a minute unless told otherwise; only the turn's signal ends it. */
const noClientTimeout = 2_147_483_647;

/** The arguments as JSON, or `undefined` when they cannot be shown whole. */
function serializedOf(input: unknown): string | undefined {
  try {
    return JSON.stringify(input ?? {});
  } catch {
    return undefined;
  }
}

/**
 * Runs the turn with the token. Returns a refusal the host must not record, or `undefined` for a
 * completed or canceled turn, and throws a `ProviderFailure` for one it must.
 */
export async function superviseCopilotTurn(
  turn: CopilotTurn,
  token: string,
): Promise<CopilotTurnRefusal | undefined> {
  const { configuration, access, message: prompt, signal } = turn;
  const abortController = new AbortController();
  const halt = Promise.withResolvers<typeof halted>();
  const incoming = createEventQueue<unknown>();
  let live = true;
  let client: CopilotClientPort | undefined;
  let starting: Promise<void> | undefined;
  let started = false;
  let stopped: Promise<void> | undefined;
  let sessionId: string | undefined;
  let refusal: CopilotTurnRefusal | undefined;

  function stopClient(): void {
    const running = client;
    if (running === undefined || stopped !== undefined) return;
    const stop = (): Promise<void> => running.forceStop().catch(() => undefined);
    // At once: a start that never settles must not leave a process holding the token.
    stopped = stop();
    // And again when a start settles, for a process it spawned after the first stop.
    if (!started) void starting?.then(stop, stop);
  }

  function close(): void {
    if (!live) return;
    live = false;
    halt.resolve(halted);
    abortController.abort();
    incoming.close();
    stopClient();
  }

  /** `work`, or `halted` once the turn has ended. */
  const until = <Value>(work: Promise<Value>): Promise<Value | typeof halted> =>
    Promise.race([work, halt.promise]);

  /** Whether the host still authorizes this turn. A refusal ends it. */
  async function authorized(): Promise<boolean> {
    if (!live) return false;
    const checked = await until(access.checkToken(token));
    if (checked === halted || !live) return false;
    if (checked.ok) return true;
    refusal = { reason: checked.reason };
    close();
    return false;
  }

  const asked = new Set<string>();

  async function callTool(
    tool: CopilotHostTool,
    rawArguments: unknown,
    invocation: unknown,
  ): Promise<unknown> {
    const rejected = { resultType: 'rejected', textResultForLlm: 'This call was not allowed.' };
    const failed = { resultType: 'failure', textResultForLlm: 'The tool failed.' };
    let call: ToolCall | undefined;
    try {
      const callId = textOf(invocation, 'toolCallId');
      if (
        !callId ||
        sessionId === undefined ||
        textOf(invocation, 'sessionId') !== sessionId ||
        textOf(invocation, 'toolName') !== tool.name
      ) {
        return rejected;
      }
      // One approval per call: a repeated id never reuses or replaces an answer.
      if (asked.has(callId)) return rejected;
      asked.add(callId);
      // The arguments as they are now: what is shown is what runs.
      const serialized = serializedOf(rawArguments);
      if (serialized === undefined || !(await authorized())) return rejected;
      call = { id: callId, name: tool.name, arguments: JSON.parse(serialized) as JSONValue };
      turn.emit({ type: 'tool-start', call });
      const sdkSignal = (invocation as { readonly signal?: unknown }).signal;
      const waiting = [abortController.signal];
      if (sdkSignal instanceof AbortSignal) waiting.push(sdkSignal);
      const combined = AbortSignal.any(waiting);
      const outcome = await until(
        turn.approvals.request({
          requestId: callId,
          protocol: 'copilot',
          action: 'command',
          command: visible(`${tool.name} ${serialized}`),
          prompt: `Copilot asks to run ${tool.name}`,
          signal: combined,
        }),
      );
      if (outcome !== 'approve' || !(await authorized()) || combined.aborted) {
        turn.emit({ type: 'tool', call, outcome: 'error', output: rejected.textResultForLlm });
        return rejected;
      }
      const output = await until(
        tool.execute(JSON.parse(serialized) as unknown, { signal: combined }),
      );
      if (output === halted) return rejected;
      const text = JSON.stringify(output) ?? 'null';
      turn.emit({ type: 'tool', call, outcome: 'success', output });
      return { resultType: 'success', textResultForLlm: text };
    } catch {
      // Nothing the tool threw is passed on.
      if (call !== undefined) {
        turn.emit({ type: 'tool', call, outcome: 'error', output: failed.textResultForLlm });
      }
      return failed;
    }
  }

  function sessionConfiguration(): Record<string, unknown> {
    const { model, tools, instructions } = configuration;
    return {
      model,
      workingDirectory: access.directories.work,
      github: { token },
      events: { streaming: true },
      tools: {
        availableTools: tools.map((tool) => `custom:${tool.name}`),
        definitions: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          skipPermission: true,
          handler: (input: unknown, invocation: unknown) => callTool(tool, input, invocation),
        })),
      },
      // Every permission the runtime asks for belongs to something this package did not grant.
      permissions: { onRequest: () => ({ kind: 'reject' }) },
      ...(instructions === undefined
        ? {}
        : { systemMessage: { mode: 'append', content: instructions } }),
    };
  }

  function fail(failure: CopilotFailure, reason: CopilotRefusalReason): CopilotTurnRefusal {
    if (!failure.recorded) return { reason, failure: failure.code };
    turn.failed(reason);
    throw new ProviderFailure(failure.code);
  }

  async function open(running: CopilotClientPort): Promise<CopilotSessionPort | typeof halted> {
    const options = sessionConfiguration();
    return until(
      turn.resume === undefined
        ? running.createSession(options)
        : running.resumeSession(turn.resume, options),
    );
  }

  async function drive(): Promise<CopilotTurnRefusal | undefined> {
    let session: CopilotSessionPort;
    try {
      await createDirectoriesFor(access.directories);
      // The last wait before a client is started with the token.
      if (!(await authorized())) return refusal;
      client = access.createClient(clientOptions(token, access.directories));
      starting = client.start();
      if ((await until(starting)) === halted) return refusal;
      started = true;
      const status = await until(client.getAuthStatus());
      if (status === halted) return refusal;
      const identity = identityOf(status, turn.account);
      if (identity === 'unauthenticated') {
        return fail({ code: 'reauthorize', recorded: true }, 'provider-failure');
      }
      if (identity === 'mismatch') {
        return fail({ code: 'account-changed', recorded: true }, 'identity-mismatch');
      }
      if (identity === 'unreadable') return unavailable;
      // Revoked while the runtime answered: no session is made.
      if (!(await authorized())) return refusal;
    } catch (error) {
      if (error instanceof ProviderFailure) throw error;
      return live ? unavailable : refusal;
    }

    try {
      const opened = await open(client);
      if (opened === halted) return refusal;
      session = opened;
    } catch {
      // The runtime answered and then would not open a session: what GitHub did is not known.
      return live ? fail(failureOf(undefined), 'provider-failure') : refusal;
    }

    const found = sessionIdentifierOf(session.sessionId);
    if (found === undefined) return unavailable;
    if (turn.resume === undefined && !turn.claim(found)) return { reason: 'session-busy' };
    if (turn.resume !== undefined && turn.resume !== found) return unavailable;
    sessionId = found;
    turn.emit(turn.state(found));
    if (!(await authorized())) return refusal;

    try {
      session.on((event) => incoming.push(event));
      session.sendAndWait({ prompt }, noClientTimeout).catch(() => incoming.push(lost));
      for await (const event of incoming) {
        if (event === lost) return live ? unavailable : refusal;
        if (!(await authorized())) return refusal;
        const parsed = parseCopilotEvent(event);
        if (parsed.kind === 'delta') turn.emit({ type: 'text-delta', delta: parsed.text });
        if (parsed.kind === 'message') turn.emit({ type: 'message', text: parsed.text });
        if (parsed.kind === 'error') return fail(failureOf(parsed.errorType), 'provider-failure');
        if (parsed.kind === 'done') {
          if (parsed.aborted) return fail(failureOf(undefined), 'provider-failure');
          // Keeps the session on disk for a later turn; stopping alone does not promise that.
          await until(session.disconnect().catch(() => undefined));
          return undefined;
        }
      }
      return refusal;
    } catch (error) {
      if (error instanceof ProviderFailure) throw error;
      return live ? unavailable : refusal;
    }
  }

  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  try {
    if (!live) return undefined;
    const ended = await drive();
    // A cancel is not a failure, whatever the stopping runtime said on its way out.
    return signal.aborted ? undefined : ended;
  } catch (error) {
    if (signal.aborted) return undefined;
    if (error instanceof ProviderFailure) throw error;
    return { reason: 'provider-failure', failure: 'uncertain-completion' };
  } finally {
    signal.removeEventListener('abort', close);
    close();
    // Stopping a client that is still starting is not waited on: it could never end.
    if (started) await stopped;
  }
}
