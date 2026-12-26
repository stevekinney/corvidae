/**
 * One supervised turn: one query, the prompt held until the binary reports the host's key, and
 * every tool call judged before it runs.
 *
 * @module claude-turn
 */

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { ProviderFailure, type ProviderFailureCode } from '@lostgradient/model-connections';
import type { ExternalTurnEvent, ExternalTurnInput } from '@lostgradient/operative';
import type { ToolCall } from 'armorer/protocol';

import type { ClaudeBindingAccess } from './claude-connection-binding';
import {
  credentialReportOf,
  deliversTextAsWritten,
  failureOf,
  parseClaudeMessage,
  sessionIdentifierOf,
  type ClaudeFailure,
  type ClaudeMessage,
} from './claude-messages';
import type { ClaudeQuery, ClaudeQueryHandle } from './claude-query';
import { inspectToolCall, type ClaudeTool, type InspectedCall } from './claude-tools';
import type { ClaudeRefusalReason } from './errors';
import { fieldOf, textOf } from './unknown-values';
import { visible } from './visible-text';

/** What every turn of one runner shares. */
export interface ClaudeTurnConfiguration {
  readonly query: ClaudeQuery;
  readonly model: string;
  /** The directory as the host named it. */
  readonly directory: string;
  /** Its real path when the runner was made. */
  readonly root: string;
  readonly stateRoot: string;
  readonly tools: readonly ClaudeTool[];
  readonly instructions?: string | undefined;
  readonly pathToClaudeCodeExecutable?: string | undefined;
}

/** Why a turn ended other than by completing or being canceled. */
export interface ClaudeTurnRefusal {
  readonly reason: ClaudeRefusalReason;
  readonly failure?: ProviderFailureCode;
}

export interface ClaudeTurn {
  readonly configuration: ClaudeTurnConfiguration;
  readonly access: ClaudeBindingAccess;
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
  failed(reason: ClaudeRefusalReason): void;
  state(sessionId: string): ExternalTurnEvent;
}

const halted: unique symbol = Symbol('halted');

const unavailable: ClaudeTurnRefusal = {
  reason: 'runtime-unavailable',
  failure: 'runtime-unavailable',
};

/**
 * Runs the turn with the key. Returns a refusal the host must not record, or `undefined` for a
 * completed or canceled turn, and throws a `ProviderFailure` for one it must.
 */
export async function superviseClaudeTurn(
  turn: ClaudeTurn,
  key: string,
): Promise<ClaudeTurnRefusal | undefined> {
  const { configuration, access, message: text, signal } = turn;
  const abortController = new AbortController();
  const halt = Promise.withResolvers<typeof halted>();
  const promptGate = Promise.withResolvers<boolean>();
  let live = true;
  let handle: ClaudeQueryHandle | undefined;
  let refusal: ClaudeTurnRefusal | undefined;

  function close(): void {
    if (!live) return;
    live = false;
    promptGate.resolve(false);
    halt.resolve(halted);
    abortController.abort();
    try {
      handle?.close();
    } catch {
      // The process is gone either way, and its message is never read.
    }
  }

  /** `work`, or `halted` once the turn has ended. */
  const until = <Value>(work: Promise<Value>): Promise<Value | typeof halted> =>
    Promise.race([work, halt.promise]);

  /** Whether the host still authorizes this turn. A refusal ends it. */
  async function authorized(): Promise<boolean> {
    if (!live) return false;
    const checked = await until(access.checkKey(key));
    if (checked === halted || !live) return false;
    if (checked.ok) return true;
    refusal = { reason: checked.reason };
    close();
    return false;
  }

  async function judge(name: unknown, toolInput: unknown): Promise<InspectedCall | undefined> {
    if (!(await authorized())) return undefined;
    // Judged after the await, so what was checked is what the file system holds now.
    return inspectToolCall(configuration, name, toolInput);
  }

  const asked = new Set<string>();

  async function canUseTool(name: unknown, rawInput: unknown, options: unknown): Promise<unknown> {
    const deny = { behavior: 'deny', message: 'This call was not allowed.' };
    try {
      const toolUseId = textOf(options, 'toolUseID');
      const sdkSignal = fieldOf(options, 'signal');
      const toolInput = structuredClone(rawInput) as Record<string, unknown>;
      const first = await judge(name, toolInput);
      if (first === undefined || !toolUseId) return deny;
      if (first.kind === 'read') return { behavior: 'allow', updatedInput: toolInput };
      // One approval per tool use: a repeated id never reuses or replaces an answer.
      if (asked.has(toolUseId)) return deny;
      asked.add(toolUseId);
      const { change } = first;
      const waiting = [abortController.signal];
      if (sdkSignal instanceof AbortSignal) waiting.push(sdkSignal);
      const outcome = await until(
        turn.approvals.request({
          requestId: toolUseId,
          protocol: 'claude-agent',
          action: 'file-change',
          cwd: visible(configuration.root),
          changes: [{ path: change.path, diff: change.diff }],
          fileCount: 1,
          prompt: change.prompt,
          signal: AbortSignal.any(waiting),
        }),
      );
      if (outcome !== 'approve') return deny;
      const second = await judge(name, toolInput);
      if (
        second?.kind !== 'change' ||
        second.change.target !== change.target ||
        second.change.identity !== change.identity ||
        !live ||
        (sdkSignal instanceof AbortSignal && sdkSignal.aborted)
      ) {
        return deny;
      }
      // The resolved path, so a link swapped from here on is not followed.
      return { behavior: 'allow', updatedInput: { ...toolInput, file_path: change.target } };
    } catch {
      return deny;
    }
  }

  async function preToolUse(hookInput: unknown): Promise<unknown> {
    const denied = {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'This call was not allowed.',
      },
    };
    // A hook that throws lets the call go on, so nothing may escape.
    try {
      const allowed = await judge(
        fieldOf(hookInput, 'tool_name'),
        fieldOf(hookInput, 'tool_input'),
      );
      return allowed === undefined ? denied : {};
    } catch {
      return denied;
    }
  }

  async function* prompt(): AsyncGenerator<unknown> {
    if (!(await promptGate.promise)) return;
    yield {
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      // Delivered as written: without it the binary reads `@path` mentions into the request and
      // runs slash commands, with no tool call, hook or approval.
      client_composed: true,
    };
    // The input stays open while the turn runs: permission answers travel on it.
    await halt.promise;
  }

  const calls = new Map<string, ToolCall>();
  let sessionId: string | undefined;

  function learn(message: unknown): ClaudeTurnRefusal | undefined {
    const found = sessionIdentifierOf(fieldOf(message, 'session_id'));
    if (found === undefined || found === sessionId) return undefined;
    // A turn has one session, and a resumed turn keeps the one it asked for.
    if (sessionId !== undefined || (turn.resume !== undefined && turn.resume !== found)) {
      return unavailable;
    }
    if (turn.resume === undefined && !turn.claim(found)) return { reason: 'session-busy' };
    sessionId = found;
    turn.emit(turn.state(found));
    return undefined;
  }

  function fail(failure: ClaudeFailure, reason: ClaudeRefusalReason): ClaudeTurnRefusal {
    if (!failure.recorded) return { reason, failure: failure.code };
    turn.failed(reason);
    throw new ProviderFailure(failure.code);
  }

  function publish(parsed: ClaudeMessage): void {
    if (parsed.kind === 'delta') turn.emit({ type: 'text-delta', delta: parsed.text });
    if (parsed.kind === 'assistant') {
      if (parsed.text !== '') turn.emit({ type: 'message', text: parsed.text });
      for (const call of parsed.calls) {
        calls.set(call.id, call);
        turn.emit({ type: 'tool-start', call });
      }
    }
    if (parsed.kind === 'results') {
      for (const result of parsed.results) {
        const call = calls.get(result.id);
        if (call === undefined) continue;
        calls.delete(result.id);
        turn.emit({ type: 'tool', call, outcome: result.outcome, output: result.output });
      }
    }
  }

  function queryOptions(): Record<string, unknown> {
    const { root, stateRoot, instructions, pathToClaudeCodeExecutable } = configuration;
    return {
      abortController,
      cwd: root,
      model: configuration.model,
      ...(pathToClaudeCodeExecutable === undefined ? {} : { pathToClaudeCodeExecutable }),
      ...(turn.resume === undefined ? {} : { resume: turn.resume }),
      includePartialMessages: true,
      persistSession: true,
      env: {
        ANTHROPIC_API_KEY: key,
        HOME: join(stateRoot, 'home'),
        CLAUDE_CONFIG_DIR: join(stateRoot, 'config'),
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
      tools: [...configuration.tools],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      skills: [],
      plugins: [],
      permissionMode: 'default',
      ...(instructions === undefined ? {} : { systemPrompt: instructions }),
      hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
      canUseTool,
    };
  }

  async function drive(): Promise<ClaudeTurnRefusal | undefined> {
    try {
      await mkdir(join(configuration.stateRoot, 'home'), { recursive: true, mode: 0o700 });
      await mkdir(join(configuration.stateRoot, 'config'), { recursive: true, mode: 0o700 });
      // The last wait before a process is started with the key: a sign-out since the credential
      // was read, or while the folders were made, starts none.
      if (!(await authorized())) return refusal;
      handle = configuration.query({ prompt: prompt(), options: queryOptions() });
    } catch {
      return unavailable;
    }
    // Canceled while the query was being made: it is closed as it arrives.
    if (!live) {
      handle.close();
      return refusal;
    }
    let initialization: unknown;
    try {
      initialization = await until(handle.initializationResult());
    } catch {
      return live ? unavailable : refusal;
    }
    if (initialization === halted) return refusal;
    const report = credentialReportOf(initialization);
    if (report === 'unreadable') return unavailable;
    if (report === 'another') {
      return fail({ code: 'account-changed', recorded: true }, 'credential-source-mismatch');
    }
    // An older binary ignores `client_composed` and reads the prompt's mentions and commands.
    if (!deliversTextAsWritten(initialization)) return unavailable;
    if (!(await authorized())) return refusal;
    promptGate.resolve(true);

    const iterator = handle[Symbol.asyncIterator]();
    for (;;) {
      let next: IteratorResult<unknown> | typeof halted;
      try {
        next = await until(iterator.next());
      } catch {
        return live ? unavailable : refusal;
      }
      if (next === halted) return refusal;
      // A stream that ends with no result lost its process.
      if (next.done === true) return unavailable;
      if (!(await authorized())) return refusal;
      const conflict = learn(next.value);
      if (conflict !== undefined) return conflict;
      const parsed = parseClaudeMessage(next.value);
      if (parsed.kind === 'error') return fail(failureOf(parsed.error), 'provider-failure');
      if (parsed.kind === 'done') {
        return parsed.succeeded ? undefined : fail(failureOf('unknown'), 'provider-failure');
      }
      publish(parsed);
    }
  }

  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  try {
    if (!live) return undefined;
    const ended = await drive();
    // A cancel is not a failure, whatever the closing process said on its way out.
    return signal.aborted ? undefined : ended;
  } catch (error) {
    if (signal.aborted) return undefined;
    if (error instanceof ProviderFailure) throw error;
    return { reason: 'provider-failure', failure: 'uncertain-completion' };
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
