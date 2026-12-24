/**
 * The sealed store behind the ChatGPT sign-in account workflow (COR-3248). `@lostgradient/chatgpt-sign-in`
 * keeps four families of record under raw store keys of its own; the sealed credential store accepts
 * only connection keys. This adapter is the one fixed mapping between them, so a host seals the
 * sign-in package's own records, byte-for-value, without a store of its own.
 *
 * The mapping is persisted, so it is fixed and never computed from anything but the raw key:
 *
 * | raw key                | sealed connection (`connectionId`) | provider           |
 * | ---------------------- | ---------------------------------- | ------------------ |
 * | `chatgpt-account`      | `pointer`                          | `chatgpt-sign-in`  |
 * | `chatgpt-sign-in-host` | `host`                             | `chatgpt-sign-in`  |
 * | `eligibility-state`    | `eligibility`                      | `chatgpt-sign-in`  |
 * | `chatgpt-plan-catalog` | `catalog`                          | `chatgpt-sign-in`  |
 * | any other key (a client identifier) | `account-<raw key>`   | `chatgpt-sign-in`  |
 *
 * The four fixed names never start with `account-`, so no client identifier can name one. Each
 * record is the sealed record of `credential-store.ts` under `outbound-credentials:<owner>:<workspace>:chatgpt-sign-in:<connectionId>`.
 *
 * Every slot has its own legacy source: the application's older record under the same raw key, which
 * is read while the slot has no record of its own and preserved, untouched, until a write the host
 * has attested is fenced (`writerQuiesced`); once that write is durable the older record is removed. A slot never seen before (the client identifier the
 * pointer names) gets its legacy lookup when it is first read, so nothing is read ahead of need.
 * Each slot is its own compare-and-set, so an interrupted run leaves every slot either on its old
 * record or on its new one, never half of either.
 *
 * @module sign-in-store
 */

import type { CredentialBinding, CredentialKeys } from './credential-store-format.ts';
import { credentialKeyOf } from './credential-store-format.ts';
import {
  createSealedCredentialStore,
  CredentialStoreError,
  type CredentialWriteResult,
  type SealedCredentialStore,
  type SealedRecordStore,
  type StoredCredential,
} from './credential-store.ts';

/** The provider every sign-in record is bound under. */
export const SIGN_IN_PROVIDER = 'chatgpt-sign-in';

/**
 * The sign-in package's `hostRecordKey`, named here so that the published package does not depend on
 * it at run time. A test holds the two together.
 */
const HOST_RECORD_KEY = 'chatgpt-sign-in-host';

/** The raw keys the sign-in workflow and the host fix, and the connection each one is sealed under. */
export const SIGN_IN_FIXED_SLOTS = {
  'chatgpt-account': 'pointer',
  [HOST_RECORD_KEY]: 'host',
  'eligibility-state': 'eligibility',
  'chatgpt-plan-catalog': 'catalog',
} as const satisfies Readonly<Record<string, string>>;

/** The prefix of the connection of a client identifier. No fixed slot starts with it. */
const ACCOUNT_SLOT_PREFIX = 'account-';

/** The longest raw key the store accepts; a client identifier is far shorter. */
const MAXIMUM_RAW_KEY_CHARACTERS = 512;

/** The connection a raw store key is sealed under. A key that is not usable text is refused. */
export function signInSlotOf(rawKey: string): string {
  if (typeof rawKey !== 'string' || rawKey === '' || rawKey.length > MAXIMUM_RAW_KEY_CHARACTERS)
    throw new CredentialStoreError('invalid-key');
  return Object.hasOwn(SIGN_IN_FIXED_SLOTS, rawKey)
    ? SIGN_IN_FIXED_SLOTS[rawKey as keyof typeof SIGN_IN_FIXED_SLOTS]
    : `${ACCOUNT_SLOT_PREFIX}${rawKey}`;
}

/** The sealed credential binding of a raw store key in one home. */
export function signInBindingOf(
  ownerId: string,
  workspaceId: string,
  rawKey: string,
): CredentialBinding {
  return { ownerId, workspaceId, provider: SIGN_IN_PROVIDER, connectionId: signInSlotOf(rawKey) };
}

/** The sealed credential key of a raw store key in one home. */
export function signInStoreKeyOf(ownerId: string, workspaceId: string, rawKey: string): string {
  return credentialKeyOf(signInBindingOf(ownerId, workspaceId, rawKey));
}

/**
 * The store without the sign-in package's renewal claims in its host record, for a host whose lock
 * covers every write and token request (COR-3553). No other process can be renewing then, so a
 * claim read back could only be an exited process's: it would hold this one off, and hide from it
 * that its token is spent.
 */
export function withoutRenewalClaims(store: SealedCredentialStore): SealedCredentialStore {
  return {
    ...store,
    write(key, value, expectedRevision) {
      if (key !== HOST_RECORD_KEY) return store.write(key, value, expectedRevision);
      const { renewals: _claims, ...record } = value as { renewals?: unknown };
      return store.write(key, record, expectedRevision);
    },
  };
}

/** What {@link createSignInCredentialStore} reads. */
export type SignInCredentialStoreOptions = {
  readonly records: SealedRecordStore;
  readonly keys: CredentialKeys;
  readonly workspaceId: string;
  /** The one owner of the home. Every record is bound to it. */
  readonly ownerId: string;
  /**
   * The application's older store. `read` returns the text of an older secret by name (see
   * `createBungalowLegacyTextReader`). `writerQuiesced` is the host's attestation that the older
   * store no longer writes for this home; without it the first write over an older record is
   * refused with `legacy-writer-active` before anything is mutated.
   */
  readonly legacy?: {
    readonly read: (secretName: string) => Promise<string | undefined>;
    readonly writerQuiesced?: boolean;
    /** Removes the older record a committed one superseded. See `LegacyCredentialAccess`. */
    readonly remove?: (secretName: string) => Promise<void>;
  };
  readonly now?: () => number;
};

/**
 * The store of the sign-in workflow over sealed records. Its `read`, `write`, `savePending` and
 * `takePending` have the shape of the sign-in package's `CredentialStore`. A raw key the store does
 * not accept throws `invalid-key`.
 */
export function createSignInCredentialStore(
  options: SignInCredentialStoreOptions,
): SealedCredentialStore {
  const { records, keys, workspaceId, ownerId, legacy } = options;
  // Everything the caller passed is read once, here.
  const legacyRead = legacy?.read;
  const writerQuiesced = legacy?.writerQuiesced;
  const legacyRemove = legacy?.remove;
  const slots = new Map<string, SealedCredentialStore>();

  function slotStore(rawKey: string): SealedCredentialStore {
    const connectionId = signInSlotOf(rawKey);
    let store = slots.get(connectionId);
    if (store === undefined) {
      store = createSealedCredentialStore({
        records,
        keys,
        workspaceId,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(legacyRead === undefined
          ? {}
          : {
              legacy: {
                ownerId,
                provider: SIGN_IN_PROVIDER,
                connectionId,
                legacyKey: rawKey,
                ...(writerQuiesced === undefined ? {} : { writerQuiesced }),
                ...(legacyRemove === undefined ? {} : { remove: legacyRemove }),
                read: legacyRead,
              },
            }),
      });
      slots.set(connectionId, store);
    }
    return store;
  }

  function read(rawKey: string): Promise<StoredCredential | undefined> {
    return slotStore(rawKey).read(signInStoreKeyOf(ownerId, workspaceId, rawKey));
  }

  function write(
    rawKey: string,
    value: unknown,
    expectedRevision: string | undefined,
  ): Promise<CredentialWriteResult> {
    return slotStore(rawKey).write(
      signInStoreKeyOf(ownerId, workspaceId, rawKey),
      value,
      expectedRevision,
    );
  }

  return {
    read,
    write,
    removeSupersededLegacy: (rawKey) =>
      slotStore(rawKey).removeSupersededLegacy(signInStoreKeyOf(ownerId, workspaceId, rawKey)),
    // A pending sign-in is process memory in every slot store alike; one of them keeps them all.
    savePending: (state, value, expiresAt) =>
      slotStore('chatgpt-account').savePending(state, value, expiresAt),
    takePending: (state) => slotStore('chatgpt-account').takePending(state),
  };
}

/** The connection registry travels with the store: one optional entry for both. */
export * from './connection-registry.ts';
