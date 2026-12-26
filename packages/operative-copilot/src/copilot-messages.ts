/**
 * Reading the runtime's auth status, session events and model list. All of it is unknown until it
 * is checked here.
 *
 * @module copilot-messages
 */

import type { DiscoveredModel, ProviderFailureCode } from '@lostgradient/model-connections';

import { fieldOf, recordOf, textOf } from './unknown-values';

const sessionIdentifier = /^[A-Za-z0-9_-]{1,128}$/;

/** A session identifier safe to store and resume, or `undefined`. */
export function sessionIdentifierOf(value: unknown): string | undefined {
  return typeof value === 'string' && sessionIdentifier.test(value) ? value : undefined;
}

export type CopilotIdentity = 'confirmed' | 'unauthenticated' | 'mismatch' | 'unreadable';

/** The sources that would mean the runtime found a sign-in on the machine. */
const machineSources = new Set(['user', 'gh-cli']);

/**
 * Whether the runtime is signed in as `login` from a token. A client token's `authType` could not
 * be recorded without an account, so any source but the machine's own is accepted.
 */
export function identityOf(status: unknown, login: string): CopilotIdentity {
  const authenticated = fieldOf(status, 'isAuthenticated');
  const reported = fieldOf(status, 'login');
  const authType = fieldOf(status, 'authType');
  if (typeof authenticated !== 'boolean') return 'unreadable';
  if (authType !== undefined && typeof authType !== 'string') return 'unreadable';
  if (!authenticated) return reported === undefined ? 'unauthenticated' : 'unreadable';
  if (typeof reported !== 'string' || reported === '') return 'unreadable';
  if (authType !== undefined && machineSources.has(authType)) return 'mismatch';
  // GitHub logins ignore case.
  return reported.toLowerCase() === login.toLowerCase() ? 'confirmed' : 'mismatch';
}

export interface CopilotFailure {
  readonly code: ProviderFailureCode;
  /** Whether the host's failure recorder hears of it. */
  readonly recorded: boolean;
}

const failures: ReadonlyMap<string, ProviderFailureCode> = new Map([
  ['authentication', 'reauthorize'],
  ['quota', 'quota-exhausted'],
  ['rate_limit', 'transient'],
  ['capacity', 'transient'],
  ['authorization', 'operation-denied'],
  ['policy', 'operation-denied'],
]);

export function failureOf(errorType: string | undefined): CopilotFailure {
  const code = errorType === undefined ? undefined : failures.get(errorType);
  return code === undefined
    ? { code: 'uncertain-completion', recorded: false }
    : { code, recorded: true };
}

export type CopilotEvent =
  | { readonly kind: 'delta'; readonly text: string }
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'done'; readonly aborted: boolean }
  | { readonly kind: 'error'; readonly errorType: string | undefined }
  | { readonly kind: 'ignored' };

const ignored: CopilotEvent = { kind: 'ignored' };

export function parseCopilotEvent(event: unknown): CopilotEvent {
  const type = textOf(event, 'type');
  const data = fieldOf(event, 'data');
  if (type === 'session.error') return { kind: 'error', errorType: textOf(data, 'errorType') };
  // A sub-agent's output is not the answer, and no tool here starts one.
  if (fieldOf(event, 'agentId') !== undefined) return ignored;
  if (type === 'session.idle') return { kind: 'done', aborted: fieldOf(data, 'aborted') === true };
  if (type === 'assistant.message_delta') {
    const text = textOf(data, 'deltaContent');
    return text ? { kind: 'delta', text } : ignored;
  }
  if (type === 'assistant.message') {
    const text = textOf(data, 'content');
    return text ? { kind: 'message', text } : ignored;
  }
  return ignored;
}

/** The capability names a model's `capabilities.supports` turns on. */
function capabilitiesOf(model: unknown): string[] {
  const supports = recordOf(fieldOf(fieldOf(model, 'capabilities'), 'supports'));
  if (supports === undefined) return [];
  return Object.keys(supports).filter((name) => fieldOf(supports, name) === true);
}

/** The models of the runtime's list, or `undefined` when any part of it cannot be read. */
export function modelsOf(list: unknown): DiscoveredModel[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const models: DiscoveredModel[] = [];
  for (const model of list) {
    const id = textOf(model, 'id');
    if (id === undefined) return undefined;
    models.push({ id, capabilities: capabilitiesOf(model) });
  }
  return models;
}
