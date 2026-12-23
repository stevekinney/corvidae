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
  /**
   * Why a token issued to this home may still be live and named by no record. Each is noted before
   * what could cause it, so no interruption loses it; empty means no such token is known.
   */
  readonly unsettled: readonly Unsettled[];
  /** Credentials the provider refused. Each names one generation, so a newer one is unaffected. */
  readonly rejected: readonly RejectedCredential[];
};

/**
 * `renewal` and `sign-in` cover a token request whose answer may not have been saved, and go when
 * that operation finishes with it saved. `dropped` covers a stored token that left the records with
 * no confirmed revocation. It goes when the command that added it sees every such token revoked,
 * or when a `disconnect` has reported it.
 */
const unsettledCauses = ['renewal', 'sign-in', 'dropped'] as const;

export type Unsettled = (typeof unsettledCauses)[number];

const isUnsettled = (value: unknown): value is Unsettled =>
  (unsettledCauses as readonly unknown[]).includes(value);

type RejectedCredential = { readonly provider: ProviderName; readonly generation: string };

export const emptyConnectionsState: ConnectionsState = {
  version: 1,
  revision: 0,
  connections: [],
  clients: [],
  summary: null,
  unsettled: [],
  rejected: [],
};

/** One provider API key, or `null` after a disconnect. */
export type ApiKeyRecord = { readonly version: 1; readonly apiKey: string | null };

/** The key the sealed records are encrypted under, as `exportEncryptionKey` writes it. */
export type SealingKeyRecord = { readonly version: 1; readonly key: string };

/** A record written by a newer version, which only that version may replace or remove. */
export class NewerRecord extends CommandFailure {
  constructor(what: string) {
    super(
      `The stored ${what} was written by a newer version of corvidae-worker. It was left as it is. Use that version.`,
    );
    this.name = 'NewerRecord';
  }
}

/** Whether a stored value says it has a version above 1. */
export function isNewerVersion(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'version')) return false;
  const version = (value as { version: unknown }).version;
  return typeof version === 'number' && Number.isInteger(version) && version > 1;
}

function invalid(what: string): CommandFailure {
  return new CommandFailure(`The stored ${what} is not valid. It was left as it is.`);
}

/** The own fields of a version 1 object holding exactly `names`, or a refusal. */
function versionOne(value: unknown, names: readonly string[], what: string): Map<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(what);
  const own = new Map<string, unknown>(Object.entries(value));
  if (isNewerVersion(value)) throw new NewerRecord(what);
  const version = own.get('version');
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
  const own = versionOne(
    value,
    ['revision', 'connections', 'clients', 'summary', 'unsettled', 'rejected'],
    what,
  );
  const revision = own.get('revision');
  const listed = own.get('connections');
  const clients = own.get('clients');
  const summary = own.get('summary');
  const unsettled = own.get('unsettled');
  const refused = own.get('rejected');
  if (
    !(revision === 0 || isRevision(revision)) ||
    !Array.isArray(listed) ||
    !Array.isArray(clients) ||
    !clients.every(isText) ||
    !Array.isArray(unsettled) ||
    !unsettled.every(isUnsettled) ||
    new Set(unsettled).size !== unsettled.length ||
    !Array.isArray(refused)
  )
    throw invalid(what);
  const rejected = (refused as unknown[]).map((entry) => {
    const fields = fieldsOf(entry, ['provider', 'generation'], what);
    const provider = fields.get('provider');
    const generation = fields.get('generation');
    if (!isProviderName(provider) || !isText(generation)) throw invalid(what);
    return { provider, generation };
  });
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
  return {
    version: 1,
    revision,
    connections,
    clients: [...clients],
    summary: consent,
    unsettled: [...unsettled],
    rejected,
  };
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
