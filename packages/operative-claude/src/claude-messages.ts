/**
 * Reads the SDK's messages as unknown values. A message this does not recognize, or a block that is
 * malformed, is dropped: it never becomes a result.
 *
 * @module claude-messages
 */

import type { ProviderFailureCode } from '@lostgradient/model-connections';
import type { JSONValue } from '@lostgradient/operative';
import type { ToolCall } from 'armorer/protocol';

import { fieldOf, recordOf, textOf } from './unknown-values';

interface ClaudeToolResult {
  readonly id: string;
  readonly outcome: 'success' | 'error';
  readonly output: JSONValue;
}

export type ClaudeMessage =
  | { readonly kind: 'delta'; readonly text: string }
  | { readonly kind: 'assistant'; readonly text: string; readonly calls: readonly ToolCall[] }
  | { readonly kind: 'error'; readonly error: string }
  | { readonly kind: 'results'; readonly results: readonly ClaudeToolResult[] }
  | { readonly kind: 'done'; readonly succeeded: boolean }
  | { readonly kind: 'other' };

const other: ClaudeMessage = { kind: 'other' };

const sessionPattern = /^[A-Za-z0-9_-]{1,128}$/;

/** A session identifier that is safe to hand back as `resume`, or `undefined`. */
export function sessionIdentifierOf(value: unknown): string | undefined {
  return typeof value === 'string' && sessionPattern.test(value) ? value : undefined;
}

/** A detached JSON copy, or `undefined` for a value that is not JSON. */
function jsonOf(value: unknown): JSONValue | undefined {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? undefined : (JSON.parse(text) as JSONValue);
  } catch {
    return undefined;
  }
}

function blocksOf(message: unknown): readonly unknown[] {
  const content = fieldOf(fieldOf(message, 'message'), 'content');
  return Array.isArray(content) ? content : [];
}

function assistantOf(message: unknown): ClaudeMessage {
  const error = fieldOf(message, 'error');
  // An error message's text is the provider's: it is never yielded.
  if (error !== undefined) {
    return { kind: 'error', error: typeof error === 'string' ? error : 'unknown' };
  }
  const texts: string[] = [];
  const calls: ToolCall[] = [];
  for (const block of blocksOf(message)) {
    const type = textOf(block, 'type');
    if (type === 'text') texts.push(textOf(block, 'text') ?? '');
    if (type !== 'tool_use') continue;
    const id = textOf(block, 'id');
    const name = textOf(block, 'name');
    const input = fieldOf(block, 'input');
    const parsed = recordOf(input) === undefined ? undefined : jsonOf(input);
    if (id && name && parsed !== undefined) calls.push({ id, name, arguments: parsed });
  }
  return { kind: 'assistant', text: texts.join(''), calls };
}

function resultsOf(message: unknown): ClaudeMessage {
  const results: ClaudeToolResult[] = [];
  for (const block of blocksOf(message)) {
    if (textOf(block, 'type') !== 'tool_result') continue;
    const id = textOf(block, 'tool_use_id');
    const output = jsonOf(fieldOf(block, 'content') ?? '');
    if (!id || output === undefined) continue;
    results.push({
      id,
      outcome: fieldOf(block, 'is_error') === true ? 'error' : 'success',
      output,
    });
  }
  return { kind: 'results', results };
}

function deltaOf(message: unknown): ClaudeMessage {
  const event = fieldOf(message, 'event');
  if (textOf(event, 'type') !== 'content_block_delta') return other;
  const delta = fieldOf(event, 'delta');
  const text = textOf(delta, 'text');
  return textOf(delta, 'type') === 'text_delta' && text !== undefined
    ? { kind: 'delta', text }
    : other;
}

export function parseClaudeMessage(message: unknown): ClaudeMessage {
  // Only the session's own messages: this adapter grants no tool that starts a subagent.
  if (typeof fieldOf(message, 'parent_tool_use_id') === 'string') return other;
  switch (textOf(message, 'type')) {
    case 'stream_event':
      return deltaOf(message);
    case 'assistant':
      return assistantOf(message);
    case 'user':
      return resultsOf(message);
    case 'result':
      return {
        kind: 'done',
        succeeded:
          textOf(message, 'subtype') === 'success' && fieldOf(message, 'is_error') !== true,
      };
    default:
      return other;
  }
}

/** A provider failure, and whether the host records it against the selection. */
export interface ClaudeFailure {
  readonly code: ProviderFailureCode;
  readonly recorded: boolean;
}

const failures: ReadonlyMap<string, ProviderFailureCode> = new Map([
  ['authentication_failed', 'reauthorize'],
  ['rate_limit', 'transient'],
  ['overloaded', 'transient'],
  ['server_error', 'transient'],
  ['billing_error', 'quota-exhausted'],
  ['oauth_org_not_allowed', 'operation-denied'],
  ['account_on_hold', 'operation-denied'],
  ['verification_required', 'operation-denied'],
]);

/** Maps an `SDKAssistantMessageError`. Any other value is an uncertain completion, not recorded. */
export function failureOf(error: string): ClaudeFailure {
  const code = failures.get(error);
  return code === undefined
    ? { code: 'uncertain-completion', recorded: false }
    : { code, recorded: true };
}

/** What the initialization says about the credential the binary will use. */
export type ClaudeCredentialReport = 'expected' | 'another' | 'unreadable';

export function deliversTextAsWritten(initialization: unknown): boolean {
  const found = /^(\d+)\.(\d+)\.(\d+)/.exec(textOf(initialization, 'claude_code_version') ?? '');
  if (found === null) return false;
  const [major, minor, patch] = [Number(found[1]), Number(found[2]), Number(found[3])];
  // `client_composed` arrived in Claude Code 2.1.248.
  return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 248)));
}

export function credentialReportOf(initialization: unknown): ClaudeCredentialReport {
  const account = fieldOf(initialization, 'account');
  const source = textOf(account, 'apiKeySource');
  const provider = textOf(account, 'apiProvider');
  if (source === 'ANTHROPIC_API_KEY' && provider === 'firstParty') return 'expected';
  const another =
    (source !== undefined && source !== 'ANTHROPIC_API_KEY') ||
    (provider !== undefined && provider !== 'firstParty');
  return another ? 'another' : 'unreadable';
}
