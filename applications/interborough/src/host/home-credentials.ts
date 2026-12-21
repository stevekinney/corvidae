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
  type ConnectionRegistry,
} from '@lostgradient/model-connections/sign-in-store';

/** What {@link createHomeCredentials} reads. */
export type HomeCredentialsOptions = {
  /** The open home. */
  readonly bungalow: BungalowCredentialHome & { readonly workspaceId: string };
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
};

/** Binds the sealed credentials to an open home. */
export function createHomeCredentials(options: HomeCredentialsOptions): HomeCredentials {
  const { bungalow, keys, ownerId, audience } = options;
  const workspaceId = bungalow.workspaceId;
  // One serializer per open home: two do not exclude each other.
  const records = createBungalowRecordStore(bungalow, {
    serializer: createWriteSerializer(),
    // A home on one personal machine is the one writer of its directory; a shared one is not.
    exclusiveHomeLock: bungalow.capabilities.personalMachine,
  });
  const now = options.now === undefined ? {} : { now: options.now };
  return {
    signInStore: createSignInCredentialStore({
      records,
      keys,
      workspaceId,
      ownerId,
      legacy: { read: createBungalowLegacyTextReader(bungalow), writerQuiesced: true },
      ...now,
    }),
    registry: createConnectionRegistry({
      store: createSealedCredentialStore({ records, keys, workspaceId, ...now }),
      workspaceId,
      ownerId,
      audience,
    }),
  };
}
