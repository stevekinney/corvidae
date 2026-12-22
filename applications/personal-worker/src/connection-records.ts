/**
 * The Worker's own stored formats, each versioned and strict: what it holds about its model
 * connections, one provider API key, and the key its records are sealed under. The first two are
 * stored only inside sealed records. A record of a newer version is refused and left as it is.
 */
import { CommandFailure } from './failure.ts';

export type ProviderName = 'chatgpt' | 'openai';

export const providerNames: readonly ProviderName[] = ['chatgpt', 'openai'];

export function isProviderName(value: unknown): value is ProviderName {
  return value === 'chatgpt' || value === 'openai';
}

export type ConnectionEntry = {
  readonly provider: ProviderName;
  /** The account the connection was made with. It never leaves a sealed record. */
  readonly account: string;
  /** The billing revision: a new one for every connect, reauthorization and replaced key. */
  readonly revision: number;
};

export type ConnectionsState = {
  readonly version: 1;
  /** The highest billing revision ever used, so none is used twice. */
  readonly revision: number;
  readonly connections: readonly ConnectionEntry[];
  /** Sign-in registrations that may hold a credential, so a sign-out finds every one. */
  readonly clients: readonly string[];
  /** The owner's opt-in to export a capability summary, with the policy it was given under. */
  readonly summary: { readonly policy: string } | null;
};

export const emptyConnectionsState: ConnectionsState = {
  version: 1,
  revision: 0,
  connections: [],
  clients: [],
  summary: null,
};

/** One provider API key, or `null` after a disconnect. */
export type ApiKeyRecord = { readonly version: 1; readonly apiKey: string | null };

/** The key the sealed records are encrypted under, as `exportEncryptionKey` writes it. */
export type SealingKeyRecord = { readonly version: 1; readonly key: string };

function invalid(what: string, newer = false): CommandFailure {
  return new CommandFailure(
    newer
      ? `The stored ${what} was written by a newer version of corvidae-worker. It was left as it is.`
      : `The stored ${what} is not valid. It was left as it is.`,
  );
}

/** The own fields of a version 1 object holding exactly `names`, or a refusal. */
function versionOne(value: unknown, names: readonly string[], what: string): Map<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(what);
  const own = new Map<string, unknown>(Object.entries(value));
  const version = own.get('version');
  if (typeof version === 'number' && Number.isInteger(version) && version > 1)
    throw invalid(what, true);
  if (version !== 1 || own.size !== names.length + 1 || !names.every((name) => own.has(name)))
    throw invalid(what);
  return own;
}

const isRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

function fieldsOf(value: unknown, names: readonly string[], what: string): Map<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(what);
  const own = new Map<string, unknown>(Object.entries(value));
  if (own.size !== names.length || !names.every((name) => own.has(name))) throw invalid(what);
  return own;
}

export function parseConnectionsState(value: unknown): ConnectionsState {
  const what = 'connection state';
  const own = versionOne(value, ['revision', 'connections', 'clients', 'summary'], what);
  const revision = own.get('revision');
  const listed = own.get('connections');
  const clients = own.get('clients');
  const summary = own.get('summary');
  if (
    !(revision === 0 || isRevision(revision)) ||
    !Array.isArray(listed) ||
    !Array.isArray(clients) ||
    !clients.every(isText)
  )
    throw invalid(what);
  const connections = (listed as unknown[]).map((entry) => {
    const fields = fieldsOf(entry, ['provider', 'account', 'revision'], what);
    const provider = fields.get('provider');
    const account = fields.get('account');
    const used = fields.get('revision');
    if (!isProviderName(provider) || !isText(account) || !isRevision(used) || used > revision)
      throw invalid(what);
    return { provider, account, revision: used };
  });
  if (new Set(connections.map(({ provider }) => provider)).size !== connections.length)
    throw invalid(what);
  let consent: ConnectionsState['summary'] = null;
  if (summary !== null) {
    const policy = fieldsOf(summary, ['policy'], what).get('policy');
    if (!isText(policy)) throw invalid(what);
    consent = { policy };
  }
  return { version: 1, revision, connections, clients: [...clients], summary: consent };
}

export function parseApiKeyRecord(value: unknown): ApiKeyRecord {
  const apiKey = versionOne(value, ['apiKey'], 'API key record').get('apiKey');
  if (!(apiKey === null || isText(apiKey))) throw invalid('API key record');
  return { version: 1, apiKey };
}

export function parseSealingKeyRecord(text: string): SealingKeyRecord {
  const what = 'sealing key';
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's message quotes the file, which holds the key.
    throw invalid(what);
  }
  const key = versionOne(value, ['key'], what).get('key');
  if (!isText(key)) throw invalid(what);
  return { version: 1, key };
}
