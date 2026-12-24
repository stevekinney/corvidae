/**
 * The home's sealed credentials (COR-3248): the sign-in store of the ChatGPT account and the
 * registry of connection identifiers, over one record store with the one write serializer of the
 * home. The shared pieces live in `@lostgradient/model-connections`; this module only binds them to
 * an open home and states what the host attests.
 *
 * The host attests two facts, and both are about this process:
 *
 * - `exclusiveHomeLock`: a local home is opened with its single-instance lock held, so no other
 *   process holds a writable handle to the same root. A home that is remote, shared between
 *   instances or not on a personal machine is not versioned, and the store refuses every write.
 * - `writerQuiesced`: the older writer of the ChatGPT records (the application's own
 *   `chatgpt-credential-store.ts`, which published managed secret versions) no longer exists in
 *   this build, so nothing in this process writes under `chatgpt-sign-in-*` again. Another build
 *   cannot write meanwhile, because it would need the lock this process holds.
 *
 * An older record stays as it is until a sealed record supersedes it. Then it is removed, so an
 * older build reads neither a retired refresh token nor a signed-out account. Removing means what
 * the older store meant by it: the unbound secret file is emptied, and a bound secret is published
 * empty. Bungalow has no way to delete a published version, so a bound home keeps the old sealed
 * text in `.managed-secrets/versions/`, which no build reads.
 *
 * @module home-credentials
 */

import type { AnswerEncryptionKeys } from '@lostgradient/bureau';
import {
  createBungalowLegacyTextReader,
  createBungalowRecordStore,
  createSealedCredentialStore,
  createWriteSerializer,
  type BungalowCredentialHome,
  type SealedCredentialStore,
} from '@lostgradient/model-connections/credential-store';
import {
  createConnectionRegistry,
  createSignInCredentialStore,
  withoutRenewalClaims,
  type ConnectionRegistry,
  type ConnectionSource,
  type RegisteredConnection,
} from '@lostgradient/model-connections/sign-in-store';

import { createWorkspaceSecrets, type SecretHome } from './workspace-secrets.ts';

/** The raw keys an older record of this home can be under, beside the signed-in client's. */
const ACCOUNT_POINTER_KEY = 'chatgpt-account';

/** The ChatGPT plan as a source of the connection registry. */
export const PLAN_CONNECTION_SOURCE = {
  provider: 'chatgpt',
  kind: 'plan',
  reference: ACCOUNT_POINTER_KEY,
} as const satisfies ConnectionSource;

/** A provider that may hold a key of the home, as the provider catalog names it. */
type KeyedProvider = { readonly name: string; readonly secretKey: string | undefined };
const OLDER_RECORD_KEYS = [ACCOUNT_POINTER_KEY, 'chatgpt-sign-in-host', 'eligibility-state'];

/** How many times a removal that lost the configuration to another write is tried. */
const REMOVAL_ATTEMPTS = 3;

/** What {@link createHomeCredentials} reads. */
export type HomeCredentialsOptions = {
  /** The open home. */
  readonly bungalow: BungalowCredentialHome & SecretHome;
  /** The installation's answer keys: the current one seals, a retired one only opens. */
  readonly keys: AnswerEncryptionKeys;
  /** The home's one owner: every record is bound to it. */
  readonly ownerId: string;
  /** The deployment every descriptor names as its audience. */
  readonly audience: string;
  /** Milliseconds since the epoch, to expire a pending sign-in. Defaults to `Date.now`. */
  readonly now?: () => number;
};

/** What the home's sealed credentials give the host. */
export type HomeCredentials = {
  /** The store of the ChatGPT account workflow, with the older records readable through it. */
  readonly signInStore: SealedCredentialStore;
  /** The registry of the home's stable connection identifiers. */
  readonly registry: ConnectionRegistry;
  /** The store of the home's connection ownership and grant record (`connection-access.ts`). */
  readonly sharingStore: SealedCredentialStore;
  /**
   * Removes every older record a sealed one supersedes, the pointer's client included. It repairs
   * a removal that was interrupted, and rejects when an older record is still readable.
   */
  removeSupersededRecords(): Promise<void>;
  /**
   * Makes the registry name what the home holds now: the plan once an account has signed in, and
   * each provider key that is stored. A source the home does not hold loses its entry. It answers
   * the connections held, and the providers whose entry could not be read or written.
   */
  reconcileConnections(providers: readonly KeyedProvider[]): Promise<{
    readonly connections: readonly RegisteredConnection[];
    readonly failed: readonly string[];
  }>;
};

/** Empties one older secret the way the older store removed it, and confirms it reads as gone. */
function olderRecordRemover(bungalow: HomeCredentialsOptions['bungalow']) {
  const secrets = createWorkspaceSecrets(bungalow);
  return async (name: string): Promise<void> => {
    const file = await bungalow.deploymentSecrets.read(name);
    if (file !== undefined && file !== '') await bungalow.deploymentSecrets.write(name, '');
    let failure: unknown;
    for (let attempt = 0; attempt <= REMOVAL_ATTEMPTS; attempt += 1) {
      const published = await secrets.read(name);
      if (published === undefined || published === '') return;
      if (attempt === REMOVAL_ATTEMPTS) break;
      try {
        await secrets.write(name, '');
      } catch (error) {
        // The configuration moved under the publication: read it again.
        failure = error;
      }
    }
    throw failure ?? new Error('An older sign-in record is still published.');
  };
}

/** Binds the sealed credentials to an open home. */
export function createHomeCredentials(options: HomeCredentialsOptions): HomeCredentials {
  const { bungalow, keys, ownerId, audience } = options;
  const workspaceId = bungalow.workspaceId;
  // A home on one personal machine is the one writer of its directory; a shared one is not.
  const exclusiveHomeLock = bungalow.capabilities.personalMachine;
  // One serializer per open home: two do not exclude each other.
  const records = createBungalowRecordStore(bungalow, {
    serializer: createWriteSerializer(),
    exclusiveHomeLock,
  });
  const now = options.now === undefined ? {} : { now: options.now };
  const sealedSignIns = createSignInCredentialStore({
    records,
    keys,
    workspaceId,
    ownerId,
    legacy: {
      read: createBungalowLegacyTextReader(bungalow),
      writerQuiesced: true,
      remove: olderRecordRemover(bungalow),
    },
    ...now,
  });
  // Under the lock, no other process renews (`ChatgptAccount.close` waits out this one's).
  const signInStore = exclusiveHomeLock ? withoutRenewalClaims(sealedSignIns) : sealedSignIns;
  const sealed = createSealedCredentialStore({ records, keys, workspaceId, ...now });
  const registry = createConnectionRegistry({
    store: sealed,
    workspaceId,
    ownerId,
    audience,
  });
  const secrets = createWorkspaceSecrets(bungalow);
  return {
    signInStore,
    registry,
    sharingStore: sealed,
    async reconcileConnections(providers) {
      const sources = [
        {
          source: PLAN_CONNECTION_SOURCE,
          held: async () => (await signInStore.read(ACCOUNT_POINTER_KEY)) !== undefined,
        },
        ...providers.flatMap(({ name, secretKey }) =>
          secretKey === undefined
            ? []
            : [
                {
                  source: { provider: name, kind: 'api-key', reference: secretKey } as const,
                  // An empty secret is how a key is removed.
                  held: async () => ((await secrets.read(secretKey)) ?? '') !== '',
                },
              ],
        ),
      ];
      const connections: RegisteredConnection[] = [];
      const failed: string[] = [];
      for (const { source, held } of sources) {
        let holds = false;
        try {
          holds = await held();
          if (holds) {
            const ensured = await registry.ensure(source);
            connections.push(ensured.connection);
          } else await registry.remove(source);
        } catch {
          // The error may name a secret's value: only the provider is reported.
          failed.push(source.provider);
          // The identifier is derived, so a held source has it whether or not it was written.
          if (holds) connections.push({ ...source, id: registry.idOf(source) });
        }
      }
      return { connections, failed };
    },
    async removeSupersededRecords() {
      const stored = await signInStore.read(ACCOUNT_POINTER_KEY);
      const pointer = stored?.value;
      const client: unknown =
        typeof pointer === 'object' && pointer !== null && Object.hasOwn(pointer, 'clientId')
          ? Reflect.get(pointer, 'clientId')
          : undefined;
      // The tokens first: an interrupted run leaves the pointer to find them by again.
      const keysToRemove =
        typeof client === 'string' && client !== ''
          ? [client, ...OLDER_RECORD_KEYS]
          : OLDER_RECORD_KEYS;
      for (const key of keysToRemove) await signInStore.removeSupersededLegacy(key);
    },
  };
}
