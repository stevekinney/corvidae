/**
 * One command's view of its installation's connections: the shared ChatGPT account workflow over
 * sealed records, and what each provider holds. The host profile is read again wherever it matters,
 * so it is checked before every network call and after every await that precedes a secret write.
 */
import {
  createChatgptAccount,
  createChatgptSignIn,
  type AccountCallbackListener,
  type ChatgptAccount,
  type CredentialStore,
  type FetchImplementation,
} from '@lostgradient/chatgpt-sign-in';
import { sha256HexSync } from '@lostgradient/cryptography';
import { SIGN_IN_FIXED_SLOTS } from '@lostgradient/model-connections/sign-in-store';

import type { ConnectionHome } from './connection-home.ts';
import { connectionIdOfProvider, eligibilityOf } from './connection-policy.ts';
import type { ConnectionEntry, ProviderName } from './connection-records.ts';
import { ConnectionRefusal } from './connection-refusal.ts';
import { detectHostProfile, type HostProbes } from './host-profile.ts';

const applicationName = 'Corvidae personal Worker';

export type ConnectionPorts = {
  /** Reaches the issuer and the provider. */
  readonly fetch: FetchImplementation;
  /** Sends a browser on this machine to a local page. */
  readonly openPage: (path: string) => Promise<void>;
  readonly probes: HostProbes;
  readonly now?: (() => number) | undefined;
  /** Runs after each durable write. For tests, which end the process there. */
  readonly afterWrite?: (() => void) | undefined;
};

export type HeldState = 'not_connected' | 'connected' | 'reauthorize_required';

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

/**
 * The sign-in store, which notes a registration before its credential is written, so a sign-out
 * finds a credential whose sign-in died before it was named. `removing` is a sign-out, which must
 * work on any profile.
 */
function journaledStore(
  home: ConnectionHome,
  ports: ConnectionPorts,
  removing: boolean,
): CredentialStore {
  const { signInStore } = home;
  return {
    read: (key) => signInStore.read(key),
    async write(key, value, expectedRevision) {
      const state = home.state();
      if (!Object.hasOwn(SIGN_IN_FIXED_SLOTS, key) && !state.clients.includes(key))
        await home.save({ ...state, clients: [...state.clients, key] });
      if (!removing) requirePermitted(ports, 'chatgpt');
      return signInStore.write(key, value, expectedRevision);
    },
    savePending: (state, value, expiresAt) => signInStore.savePending(state, value, expiresAt),
    takePending: (state) => signInStore.takePending(state),
  };
}

export type AccountOptions = {
  readonly removing?: boolean;
  readonly listen?: (options: { signal: AbortSignal }) => Promise<AccountCallbackListener>;
  readonly renewalWindowMilliseconds?: number;
};

export function chatgptAccount(
  home: ConnectionHome,
  ports: ConnectionPorts,
  options: AccountOptions = {},
): ChatgptAccount {
  const removing = options.removing === true;
  return createChatgptAccount({
    scope: { owner: home.owner, installation: home.owner },
    store: journaledStore(home, ports, removing),
    fetch: guardedFetch(ports),
    applicationName,
    ...(ports.now === undefined ? {} : { now: ports.now }),
    ...(options.renewalWindowMilliseconds === undefined
      ? {}
      : { renewalWindowMilliseconds: options.renewalWindowMilliseconds }),
    authority: async () => ({
      owner: home.owner,
      installation: home.owner,
      epoch: `revision-${home.state().revision}`,
      revoked: false,
      deploymentAvailable: removing || isPermitted(ports),
    }),
    listen: options.listen ?? (() => Promise.reject(new Error('This command starts no sign-in.'))),
  });
}

/** The sign-in package over the same records, for a registration the account pointer does not name. */
export function chatgptRegistrations(home: ConnectionHome, ports: ConnectionPorts) {
  return createChatgptSignIn({
    store: journaledStore(home, ports, true),
    fetch: guardedFetch(ports),
    applicationName,
    ...(ports.now === undefined ? {} : { now: ports.now }),
  });
}

/** Whether any registration still holds tokens. */
export async function holdsTokens(home: ConnectionHome, ports: ConnectionPorts): Promise<boolean> {
  const signIn = chatgptRegistrations(home, ports);
  for (const client of home.state().clients) {
    const session = await signIn.getSession(client);
    if (session?.signedIn === true) return true;
  }
  return false;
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

/** What the installation holds for a provider, from its records alone. */
export async function heldState(
  home: ConnectionHome,
  ports: ConnectionPorts,
  provider: ProviderName,
): Promise<HeldState> {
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
  return (await isSelected(home, ports, entry)) ? 'connected' : 'reauthorize_required';
}
