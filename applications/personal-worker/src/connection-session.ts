/**
 * One command's view of its installation's connections: the shared ChatGPT account workflow over
 * sealed records, and what each provider holds. The host profile is read again wherever it matters,
 * so it is checked before every network call and after every await that precedes a secret write.
 */
import {
  createChatgptAccount,
  createChatgptSignIn,
  hostRecordKey,
  parseAccountPointer,
  type AccountCallbackListener,
  type ChatgptAccount,
  type CredentialStore,
  type FetchImplementation,
} from '@lostgradient/chatgpt-sign-in';
import { sha256HexSync } from '@lostgradient/cryptography';
import { SIGN_IN_FIXED_SLOTS } from '@lostgradient/model-connections/sign-in-store';

import { conditionOf, type ConnectionHome, type RecordCondition } from './connection-home.ts';
import { connectionIdOfProvider, eligibilityOf } from './connection-policy.ts';
import type { ConnectionEntry, ProviderName } from './connection-records.ts';
import { ConnectionRefusal } from './connection-refusal.ts';
import { detectHostProfile, type HostProbes } from './host-profile.ts';
import type { IssuerExchanges } from './issuer-exchanges.ts';

const applicationName = 'Corvidae personal Worker';

/** The store key of the account pointer: the shared workflow's default. */
export const accountPointerKey = 'chatgpt-account';

export type ConnectionPorts = {
  /** Reaches the issuer and the provider. */
  readonly fetch: FetchImplementation;
  /** Sends a browser on this machine to a local page. */
  readonly openPage: (path: string) => Promise<void>;
  readonly probes: HostProbes;
  readonly now?: (() => number) | undefined;
  /** How a failed revocation waits before it is tried again. For tests, which do not. */
  readonly wait?: ((milliseconds: number) => Promise<void>) | undefined;
  /** Runs after each durable write. For tests, which end the process there. */
  readonly afterWrite?: (() => void) | undefined;
  /** Runs before each record write. For tests, which make one fail there. */
  readonly beforeWrite?: (() => void) | undefined;
};

export type HeldState =
  'not_connected' | 'connected' | 'reauthorize_required' | 'unreadable' | 'newer_version';

export function isPermitted(ports: ConnectionPorts): boolean {
  return detectHostProfile(ports.probes) === 'personal-machine';
}

export function requirePermitted(ports: ConnectionPorts, provider?: ProviderName): void {
  if (!isPermitted(ports)) throw new ConnectionRefusal(provider, 'ineligible');
}

/** Refuses the request itself on a profile that is not permitted, whoever asks for it. */
export function guardedFetch(ports: ConnectionPorts): FetchImplementation {
  return async (input, init) => {
    requirePermitted(ports);
    return ports.fetch(input, init);
  };
}

export const accountDigest = (apiKey: string): string =>
  sha256HexSync(JSON.stringify(['corvidae-worker.api-key-account.v1', apiKey]));

export function entryOf(home: ConnectionHome, provider: ProviderName): ConnectionEntry | undefined {
  return home.state().connections.find((entry) => entry.provider === provider);
}

/** A stored value that does not say which token it holds, if any. */
const untold = Symbol('untold');

/** The refresh token a stored credential value holds. */
function tokenHeldBy(value: unknown): string | typeof untold | undefined {
  if (typeof value !== 'object' || value === null) return untold;
  const record = value as { removed?: unknown; tokens?: { refreshToken?: unknown } | null };
  if (record.removed === true || record.tokens === null) return undefined;
  const token = record.tokens?.refreshToken;
  return typeof token === 'string' ? token : untold;
}

/**
 * Before a registration's record is written. A write that would drop a token the issuer has not
 * confirmed dead is noted first, so the token is never forgotten. A sign-in's credential also
 * unbinds the connection, so nothing calls it connected until the sign-in finishes and binds it.
 * The revision stays: the sign-in was admitted under it.
 */
async function beforeCredentialWrite(
  home: ConnectionHome,
  client: string,
  next: unknown,
  exchanges: IssuerExchanges | undefined,
): Promise<{ drops: boolean }> {
  const cause = exchanges?.awaiting(client);
  const stored = await home.signInStore.read(client);
  const held = stored === undefined ? undefined : tokenHeldBy(stored.value);
  // A renewal's answer retires the token it was asked with.
  const drops =
    held !== undefined &&
    // Two records that cannot be read say nothing about holding the same token.
    (held === untold || held !== tokenHeldBy(next)) &&
    cause !== 'renewal' &&
    !(typeof held === 'string' && exchanges?.dead(held) === true);
  const state = home.state();
  const noted = drops && !state.unsettled.includes('dropped');
  if (drops) exchanges?.dropping(typeof held === 'string' ? held : undefined, noted);
  const bound = cause === 'sign-in' && state.connections.some((e) => e.provider === 'chatgpt');
  if (!noted && !bound) return { drops };
  await home.save({
    ...state,
    unsettled: noted ? [...state.unsettled, 'dropped'] : state.unsettled,
    ...(bound
      ? {
          connections: state.connections.filter((entry) => entry.provider !== 'chatgpt'),
          rejected: state.rejected.filter((each) => each.provider !== 'chatgpt'),
          summary: null,
        }
      : {}),
  });
  if (bound) exchanges?.drop();
  return { drops };
}

/**
 * A host record without the sign-in package's renewal claims. A writer holds this home's lock, so no
 * other process is renewing: a claim kept here could only be a finished command's, and would hide
 * from the next one that its token is spent.
 */
function withoutRenewalClaims(value: unknown): unknown {
  const { renewals: _claims, ...record } = value as { renewals?: unknown };
  return record;
}

/**
 * The sign-in store, which notes a registration before its credential is written, so a sign-out
 * finds a credential whose sign-in died before it was named. `removing` is a sign-out, which must
 * work on any profile. A credential the issuer just answered with is written again if the first
 * write fails, while it is still in memory.
 */
function journaledStore(
  home: ConnectionHome,
  ports: ConnectionPorts,
  removing: boolean,
  exchanges: IssuerExchanges | undefined,
): CredentialStore {
  const { signInStore } = home;
  return {
    read: (key) => signInStore.read(key),
    async write(key, value, expectedRevision) {
      const state = home.state();
      if (!Object.hasOwn(SIGN_IN_FIXED_SLOTS, key) && !state.clients.includes(key))
        await home.save({ ...state, clients: [...state.clients, key] });
      if (!removing) requirePermitted(ports, 'chatgpt');
      if (key === hostRecordKey)
        return signInStore.write(key, withoutRenewalClaims(value), expectedRevision);
      const issued = exchanges?.awaiting(key) !== undefined;
      const change = Object.hasOwn(SIGN_IN_FIXED_SLOTS, key)
        ? undefined
        : await beforeCredentialWrite(home, key, value, exchanges);
      let written;
      try {
        written = await signInStore.write(key, value, expectedRevision);
      } catch (error) {
        if (!issued) throw error;
        try {
          written = await signInStore.write(key, value, expectedRevision);
        } catch (again) {
          exchanges?.lose();
          throw again;
        }
      }
      if (written.ok && change?.drops === true) exchanges?.drop();
      if (written.ok) await exchanges?.saved(key, written.revision);
      return written;
    },
    savePending: (state, value, expiresAt) => signInStore.savePending(state, value, expiresAt),
    takePending: (state) => signInStore.takePending(state),
  };
}

export type AccountOptions = {
  readonly removing?: boolean;
  readonly listen?: (options: { signal: AbortSignal }) => Promise<AccountCallbackListener>;
  readonly renewalWindowMilliseconds?: number;
  /** What the command notes its token requests in. Required by anything that reaches the issuer. */
  readonly exchanges?: IssuerExchanges;
  /** Whether the host has stopped admitting this command's sign-in. */
  readonly refused?: () => boolean;
};

function issuerFetch(
  ports: ConnectionPorts,
  exchanges: IssuerExchanges | undefined,
): FetchImplementation {
  if (exchanges === undefined) return guardedFetch(ports);
  // The profile is read before the note is written and again as the request leaves.
  const guarded = guardedFetch(ports);
  const noted = exchanges.fetch(guarded);
  return async (input, init) => {
    requirePermitted(ports);
    return noted(input, init);
  };
}

export function chatgptAccount(
  home: ConnectionHome,
  ports: ConnectionPorts,
  options: AccountOptions = {},
): ChatgptAccount {
  const removing = options.removing === true;
  return createChatgptAccount({
    scope: { owner: home.owner, installation: home.owner },
    store: journaledStore(home, ports, removing, options.exchanges),
    fetch: issuerFetch(ports, options.exchanges),
    applicationName,
    ...waits(ports.wait),
    ...(ports.now === undefined ? {} : { now: ports.now }),
    ...(options.renewalWindowMilliseconds === undefined
      ? {}
      : { renewalWindowMilliseconds: options.renewalWindowMilliseconds }),
    authority: async () => ({
      owner: home.owner,
      installation: home.owner,
      epoch: `revision-${home.state().revision}`,
      // A refused sign-in can still be signed out: the workflow admits that for a revoked scope.
      revoked: options.refused?.() === true,
      deploymentAvailable: removing || isPermitted(ports),
    }),
    listen: options.listen ?? (() => Promise.reject(new Error('This command starts no sign-in.'))),
  });
}

/** The sign-in package over the same records, for a registration the account pointer does not name. */
export function chatgptRegistrations(
  home: ConnectionHome,
  ports: ConnectionPorts,
  exchanges?: IssuerExchanges,
) {
  return createChatgptSignIn({
    store: journaledStore(home, ports, true, exchanges),
    fetch: issuerFetch(ports, exchanges),
    applicationName,
    ...waits(ports.wait),
    ...(ports.now === undefined ? {} : { now: ports.now }),
  });
}

const waits = (wait: ConnectionPorts['wait']) => (wait === undefined ? {} : { wait });

/** The registrations with a record to read. A removed or never written one holds no tokens. */
export async function readableClients(
  home: ConnectionHome,
  ports: ConnectionPorts,
): Promise<string[]> {
  const { clients } = await chatgptRecords(home, ports);
  return [...clients].flatMap(([client, condition]) => (condition === 'readable' ? [client] : []));
}

/** Whether any registration still holds tokens. */
export async function holdsTokens(home: ConnectionHome, ports: ConnectionPorts): Promise<boolean> {
  const signIn = chatgptRegistrations(home, ports);
  for (const client of await readableClients(home, ports)) {
    const session = await signIn.getSession(client);
    if (session?.signedIn === true) return true;
  }
  return false;
}

export type ChatgptRecords = {
  readonly pointer: RecordCondition;
  /** The account the pointer names, when it can be read. */
  readonly clients: ReadonlyMap<string, RecordCondition>;
  /** Whether any of them, or the host record, belongs to a newer version. */
  readonly newer: boolean;
};

/** The condition of every record a ChatGPT connection is made of. */
export async function chatgptRecords(
  home: ConnectionHome,
  ports: ConnectionPorts,
): Promise<ChatgptRecords> {
  const signIn = chatgptRegistrations(home, ports);
  const { signInStore } = home;
  const pointer = await conditionOf(
    signInStore,
    accountPointerKey,
    (value) => parseAccountPointer(value).ok,
  );
  const clients = new Map<string, RecordCondition>();
  for (const client of home.state().clients)
    clients.set(
      client,
      await conditionOf(signInStore, client, () =>
        signIn.getSession(client).then(
          () => true,
          () => false,
        ),
      ),
    );
  const host = await conditionOf(signInStore, hostRecordKey);
  return { pointer, clients, newer: [pointer, host, ...clients.values()].includes('newer') };
}

/** Whether the shared rules admit the connection as it is recorded: it has a current selection. */
async function isSelected(
  home: ConnectionHome,
  ports: ConnectionPorts,
  entry: ConnectionEntry,
): Promise<boolean> {
  const eligibility = eligibilityOf(home, entry.provider, {
    permitted: isPermitted(ports),
    account: entry.account,
    revision: entry.revision,
    readCredential: () => Promise.reject(new Error('A status reads no credential.')),
  });
  const decision = await eligibility.decide(connectionIdOfProvider(home, entry.provider), 'direct');
  return decision.eligible;
}

/** Whether the provider refused the credential that is stored now. */
async function isRejected(home: ConnectionHome, provider: ProviderName): Promise<boolean> {
  const refused = home.state().rejected.filter((each) => each.provider === provider);
  if (refused.length === 0) return false;
  const generation = await home.credentialRevision(provider);
  return refused.some((each) => each.generation === generation);
}

/**
 * What the installation holds for a provider, from its records alone. `renewing` asks whether the
 * credential can be renewed, which a refused one still can.
 */
export async function heldState(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
  renewing = false,
): Promise<HeldState> {
  // Judged first, so one record that cannot be read says so instead of failing the command.
  if (provider === 'openai') {
    const condition = await home.apiKeyCondition();
    if (condition === 'newer') return 'newer_version';
    if (condition === 'damaged') return 'unreadable';
  } else {
    const records = await chatgptRecords(home, ports);
    if (records.newer) return 'newer_version';
    if (records.pointer === 'damaged' || [...records.clients.values()].includes('damaged'))
      return 'unreadable';
  }
  const entry = entryOf(home, provider);
  let complete: boolean;
  let secret: boolean;
  if (provider === 'openai') {
    const apiKey = await home.readApiKey();
    secret = apiKey !== null;
    complete = apiKey !== null && entry?.account === accountDigest(apiKey);
  } else {
    const view = await chatgptAccount(home, ports).active();
    secret = view.state === 'signed-in' || (await holdsTokens(home, ports));
    complete = view.state === 'signed-in' && view.accountId === entry?.account;
  }
  if (entry === undefined) return secret ? 'reauthorize_required' : 'not_connected';
  if (!complete) return 'reauthorize_required';
  if (!renewing && (await isRejected(home, provider))) return 'reauthorize_required';
  return (await isSelected(home, ports, entry)) ? 'connected' : 'reauthorize_required';
}
