/**
 * A sealed credential store for hosts that already open Bungalow (COR-3225). It is an optional
 * integration entry: nothing in the portable entry reaches it, and it imports no provider SDK.
 *
 * The store has the `read` and `write` shape of `@lostgradient/credentials/outbound`'s store, so it
 * can be passed to `createOutboundCredentials` as it is, and the `savePending` and `takePending` of a
 * sign-in's transient callback state. Its parts are injected:
 *
 * - `records`: where sealed text lives, and the one place that decides who wins a race. See
 *   {@link SealedRecordStore}. {@link createBungalowRecordStore} is the one over a local home.
 * - `keys`: the installation's {@link CredentialKeys}.
 * - `workspaceId`: the workspace of the home, bound into every record.
 * - `legacy`: optional read access to the application's older ChatGPT records, for the one trusted
 *   owner of an existing single-user home. See {@link LegacyCredentialAccess}.
 *
 * @module credential-store
 */

import {
  credentialSecretName,
  legacySecretName,
  MAXIMUM_RECORD_CHARACTERS,
  openLegacyRecord,
  openRecord,
  parseCredentialKey,
  parseRecord,
  sealRecord,
  textRevision,
  type CredentialBinding,
  type CredentialKeys,
} from './credential-store-format.ts';

export {
  createBungalowLegacyReader,
  createBungalowLegacyTextReader,
  createBungalowRecordStore,
  createWriteSerializer,
  type BungalowCredentialHome,
  type WriteSerializer,
} from './credential-store-bungalow.ts';
export {
  credentialKeyOf,
  credentialSecretName,
  legacySecretName,
  MAXIMUM_RECORD_CHARACTERS,
  openLegacyRecord,
  openRecord,
  parseCredentialKey,
  parseRecord,
  SEALED_CREDENTIAL_FORMAT,
  SEALED_CREDENTIAL_VERSION,
  sealRecord,
  textRevision,
  type CredentialBinding,
  type CredentialKeys,
  type RecordRejection,
} from './credential-store-format.ts';

/** The stable reason a store refused, never carrying a key, a value or a stored text. */
export type CredentialStoreErrorCode =
  | 'invalid-key'
  | 'invalid-value'
  | 'workspace-mismatch'
  | 'read-only'
  | 'unversioned'
  | 'unsupported-version'
  | 'record-too-large'
  | 'legacy-writer-active';

const MESSAGES: Record<CredentialStoreErrorCode, string> = {
  'invalid-key': 'The credential key is not a connection key.',
  'invalid-value': 'The credential value cannot be stored as JSON.',
  'workspace-mismatch': 'The credential belongs to another workspace.',
  'read-only': 'The credential store is read-only.',
  unversioned: 'The credential store has no conditional write.',
  'unsupported-version': 'The stored credential was written by a newer version.',
  'record-too-large': 'The credential is too large to store.',
  'legacy-writer-active': 'The older store may still write this credential.',
};

/** A refusal by the store. The message is fixed per code. */
export class CredentialStoreError extends Error {
  readonly code: CredentialStoreErrorCode;
  constructor(code: CredentialStoreErrorCode) {
    super(MESSAGES[code]);
    this.name = 'CredentialStoreError';
    this.code = code;
  }
}

/** What a record store returns for a name that exists. The revision is the store's own. */
export type SealedRecord = { readonly text: string; readonly revision: string };

/** The result of a conditional write. */
export type SealedRecordWrite =
  { readonly outcome: 'committed'; readonly revision: string } | { readonly outcome: 'conflict' };

/**
 * Where sealed text lives. It owns every authorization-bearing guarantee, so the credential store
 * keeps no flag of its own about them.
 *
 * - `writable` is false for a store that cannot write at all, such as a remote home whose secrets
 *   come from the environment.
 * - `versioned` is true only when `write` is conditional on the revision the store itself assigned,
 *   so that two writers holding one revision cannot both commit and a stale revision never replaces
 *   a newer record.
 *
 * The credential store refuses to write, before it reads, seals or calls `write`, unless both are
 * true.
 */
export type SealedRecordStore = {
  readonly writable: boolean;
  readonly versioned: boolean;
  /** The current record under `name`, or `undefined` when there is none. */
  read(name: string): Promise<SealedRecord | undefined>;
  /** Replaces the record only when its revision is `expectedRevision`, or there is none and it is `null`. */
  write(name: string, text: string, expectedRevision: string | null): Promise<SealedRecordWrite>;
};

/**
 * Access to an existing home's older ChatGPT records, for the one trusted installation. The store
 * consults it only for a connection owned by `ownerId` in the store's own workspace. Until the
 * first write for the connection the older record is left as it is. That write creates a new record,
 * which shadows the older one, so a sign-out or a renewal is never undone by the old record; only
 * then, with the new record durable, is the older one removed through `remove`.
 */
export type LegacyCredentialAccess = {
  /** The one owner of the existing single-user home. Every other owner gets no legacy lookup. */
  readonly ownerId: string;
  /** The one provider the older store held. Any other provider gets no legacy lookup. */
  readonly provider: string;
  /** The one connection the older store held. Any other connection gets no legacy lookup. */
  readonly connectionId: string;
  /** The store key the older store used for that connection. */
  readonly legacyKey: string;
  /**
   * The host's attestation that the older store no longer writes for this owner. The first write
   * over an older record cannot be fenced against that writer, so without this it is refused with
   * `legacy-writer-active` before anything is mutated. Reads of the older record always work.
   */
  readonly writerQuiesced?: boolean;
  /** The older record's text under its secret name, or `undefined`. It must not write. */
  read(secretName: string): Promise<string | undefined>;
  /**
   * Removes the older record, so no older build reads a credential a newer record superseded. It
   * must be idempotent and must throw when the record is still readable afterwards. Without it the
   * older record is left in place.
   */
  remove?(secretName: string): Promise<void>;
  /**
   * Turns what the older store held into the value the new store returns. Defaults to the value
   * itself; return `undefined` to say it cannot be used.
   */
  translate?(value: unknown, binding: CredentialBinding): unknown;
};

/** What {@link createSealedCredentialStore} reads. */
export type SealedCredentialStoreOptions = {
  readonly records: SealedRecordStore;
  readonly keys: CredentialKeys;
  /** The workspace of the home. A key naming another workspace is refused. */
  readonly workspaceId: string;
  readonly legacy?: LegacyCredentialAccess;
  /** Milliseconds since the epoch, to expire a pending sign-in. Defaults to `Date.now`. */
  readonly now?: () => number;
};

/** A stored credential: its value, or `null` when it cannot be opened, and its revision. */
export type StoredCredential = { readonly value: unknown; readonly revision: string };

/** The result of a conditional write, in the shape of the outbound store. */
export type CredentialWriteResult =
  | { readonly ok: true; readonly revision: string }
  | { readonly ok: false; readonly reason: 'conflict' };

/** The store {@link createSealedCredentialStore} returns. */
export type SealedCredentialStore = {
  /** The value under a connection key and its revision, or `undefined` when there is none. */
  read(key: string): Promise<StoredCredential | undefined>;
  /**
   * Compare-and-set. `expectedRevision` is `undefined` for a key that must not exist yet. The value
   * must be JSON.
   */
  write(
    key: string,
    value: unknown,
    expectedRevision: string | undefined,
  ): Promise<CredentialWriteResult>;
  /** Keeps a pending sign-in in this process's memory only, until `expiresAt`. */
  savePending(state: string, value: unknown, expiresAt: number): Promise<void>;
  /** Returns a pending sign-in once, then never again, and never an expired one. */
  takePending(state: string): Promise<unknown>;
  /**
   * Removes the older record of a connection that has a readable record of its own, and does
   * nothing otherwise. A write does this itself and ignores a failure, because its record is
   * committed; this reports one, for a host to call at a start and at a sign-out.
   */
  removeSupersededLegacy(key: string): Promise<void>;
};

/** The prefix of a revision that names a legacy record rather than a new one. */
const LEGACY_REVISION_PREFIX = 'legacy:';

function bindingOf(key: string, workspaceId: string): CredentialBinding {
  const binding = parseCredentialKey(key);
  if (binding === undefined) throw new CredentialStoreError('invalid-key');
  if (binding.workspaceId !== workspaceId) throw new CredentialStoreError('workspace-mismatch');
  return binding;
}

/** Creates the store. See the module comment. */
export function createSealedCredentialStore(
  options: SealedCredentialStoreOptions,
): SealedCredentialStore {
  const { records, keys, legacy } = options;
  const workspaceId = options.workspaceId;
  const now = options.now ?? (() => Date.now());
  const pending = new Map<string, { readonly value: unknown; readonly expiresAt: number }>();
  if (typeof workspaceId !== 'string' || workspaceId === '')
    throw new CredentialStoreError('workspace-mismatch');

  /** Whether the older store could hold `binding`: its one owner, provider and connection. */
  function legacyApplies(binding: CredentialBinding): boolean {
    return (
      legacy !== undefined &&
      binding.ownerId === legacy.ownerId &&
      binding.provider === legacy.provider &&
      binding.connectionId === legacy.connectionId
    );
  }

  /** The legacy record for `binding`, or `undefined` when the lookup is not allowed or finds none. */
  async function legacyRecord(binding: CredentialBinding) {
    if (!legacyApplies(binding) || legacy === undefined) return undefined;
    const legacyKey = legacy.legacyKey;
    const text = await legacy.read(legacySecretName(legacyKey));
    if (text === undefined || text === '') return undefined;
    const opened = await openLegacyRecord(text, legacyKey, keys);
    const value =
      opened === undefined
        ? null
        : legacy.translate === undefined
          ? opened.value
          : legacy.translate(opened.value, { ...binding });
    return {
      value: value === undefined ? null : value,
      revision: `${LEGACY_REVISION_PREFIX}${textRevision(text)}`,
    };
  }

  /** Removes the older record of `binding`, only once a record that supersedes it is durable. */
  async function removeSuperseded(binding: CredentialBinding): Promise<void> {
    if (!legacyApplies(binding) || legacy?.writerQuiesced !== true) return;
    if (legacy.remove === undefined) return;
    const stored = await records.read(credentialSecretName(binding));
    if (stored === undefined) return;
    if ((await openRecord(stored.text, binding, keys)) === undefined) return;
    const secretName = legacySecretName(legacy.legacyKey);
    const older = await legacy.read(secretName);
    if (older === undefined || older === '') return;
    await legacy.remove(secretName);
  }

  async function read(key: string): Promise<StoredCredential | undefined> {
    const binding = bindingOf(key, workspaceId);
    const stored = await records.read(credentialSecretName(binding));
    if (stored !== undefined) {
      const opened = await openRecord(stored.text, binding, keys);
      return { value: opened === undefined ? null : opened.value, revision: stored.revision };
    }
    // Only a connection with no record of its own falls back, and a tombstone is a record.
    return legacyRecord(binding);
  }

  async function write(
    key: string,
    value: unknown,
    expectedRevision: string | undefined,
  ): Promise<CredentialWriteResult> {
    // Everything the caller owns is read before the first await: the binding, the value and the
    // expected revision cannot change after this point.
    const binding = bindingOf(key, workspaceId);
    const valueJson = jsonOf(value);
    const expected = expectedRevision;
    // A store without a versioned write fails closed before it reads, seals or mutates anything.
    if (!records.writable) throw new CredentialStoreError('read-only');
    if (!records.versioned) throw new CredentialStoreError('unversioned');

    const name = credentialSecretName(binding);
    const current = await records.read(name);
    if (current !== undefined) {
      const parsed = parseRecord(current.text, binding);
      // A record of a newer version is never replaced by this one.
      if (!parsed.ok && parsed.reason === 'unsupported-version')
        throw new CredentialStoreError('unsupported-version');
      if (current.revision !== expected) return { ok: false, reason: 'conflict' };
    } else {
      // The older store is a writer this package cannot fence, so the first write for a connection
      // it could hold is refused unless the host attests that it no longer writes.
      if (legacyApplies(binding) && legacy?.writerQuiesced !== true)
        throw new CredentialStoreError('legacy-writer-active');
      const older = await legacyRecord(binding);
      if (older?.revision !== expected) return { ok: false, reason: 'conflict' };
    }

    const text = await sealRecord(binding, valueJson, keys);
    if (text.length > MAXIMUM_RECORD_CHARACTERS) throw new CredentialStoreError('record-too-large');
    // The store's own conditional write decides the race against the revision it read above.
    const result = await records.write(name, text, current === undefined ? null : current.revision);
    if (result.outcome !== 'committed') return { ok: false, reason: 'conflict' };
    // The new record is durable. A failure to remove the older one must not read as a lost write:
    // `removeSupersededLegacy` reports it and tries again.
    await removeSuperseded(binding).catch(() => undefined);
    return { ok: true, revision: result.revision };
  }

  return {
    read,
    write,
    removeSupersededLegacy: async (key) => removeSuperseded(bindingOf(key, workspaceId)),
    savePending(state, value, expiresAt) {
      const moment = now();
      const snapshot = structuredClone(value);
      for (const [name, entry] of pending) if (entry.expiresAt <= moment) pending.delete(name);
      pending.set(state, { value: snapshot, expiresAt });
      return Promise.resolve();
    },
    takePending(state) {
      const entry = pending.get(state);
      pending.delete(state);
      return Promise.resolve(
        entry === undefined || entry.expiresAt <= now() ? undefined : entry.value,
      );
    },
  };
}

/** The JSON text of `value`, or a refusal when it has none: undefined, a function, a cycle, a bigint. */
function jsonOf(value: unknown): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new CredentialStoreError('invalid-value');
  }
  if (text === undefined) throw new CredentialStoreError('invalid-value');
  return text;
}

/**
 * Maps the value the application's ChatGPT sign-in store keeps, its `CredentialRecord`
 * (`@lostgradient/chatgpt-sign-in`, version 1: `tokens` holds `accessToken`, `refreshToken` and
 * `expiresAt`, or is `null` after a sign-out or a terminal refresh error), to the record
 * `createOutboundCredentials` reads. Pass it as `translate` of a legacy source.
 *
 * Signed-in tokens become active material with the same expiry, so the old sign-in is used and
 * renewed with no new login. A record with `tokens: null`, or one that is not that shape, yields
 * `undefined`: the connection reads as not signed in, never as active, and a new sign-in replaces
 * it. The structure is checked here and imports nothing from the sign-in package.
 */
export function translateChatgptSignInRecord(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const tokens: unknown = Reflect.get(value, 'tokens');
  if (typeof tokens !== 'object' || tokens === null) return undefined;
  const accessToken: unknown = Reflect.get(tokens, 'accessToken');
  const refreshToken: unknown = Reflect.get(tokens, 'refreshToken');
  const expiresAt: unknown = Reflect.get(tokens, 'expiresAt');
  if (typeof accessToken !== 'string' || accessToken === '') return undefined;
  if (typeof refreshToken !== 'string' || refreshToken === '') return undefined;
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return undefined;
  return {
    version: 1,
    state: 'active',
    material: { secret: accessToken, refreshSecret: refreshToken, expiresAt },
  };
}
