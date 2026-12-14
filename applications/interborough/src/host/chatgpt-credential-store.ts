/**
 * Where the host keeps the credential `@lostgradient/chatgpt-sign-in` renews (COR-3127): a
 * {@link CredentialStore} over the home's Bungalow secrets, sealed the way the tool-source vault
 * seals its OAuth state, with the answer key of the installation.
 *
 * A store key `k` (the package's host record, an account's client identifier, or this host's
 * account pointer) is the Bungalow secret `chatgpt-sign-in-<sha256 hex of k>`, which holds JSON:
 *
 * ```json
 * { "version": 1, "key": "k",
 *   "sealed": { "version": 1, "ciphertext": "…", "iv": "…", "keyId": "…" } }
 * ```
 *
 * `sealed` opens to `{ "key": "k", "value": <what the package saved> }`, and a sealed value that
 * names another key is refused, so a record copied from one secret to another reads as unreadable.
 * The key's revision is the sha256 hex of its stored text, which changes with every write because
 * each seal has its own initialization vector.
 *
 * `workspaceSecrets.publish` is conditioned on the whole `configuration.json` revision, not on one
 * key, so a write compares the key's own revision under the configuration snapshot it read and
 * publishes against that snapshot. A configuration that moved while the key did not is read again
 * and retried, three times at most, then the write throws. Publication runs outside the
 * configuration queue, as the tool-source vault's does. A pending sign-in stays in this process's
 * memory, because its loopback listener lives here too.
 *
 * @module chatgpt-credential-store
 */

import type { ConfigurationSnapshot } from '@lostgradient/bungalow';
import type { AnswerEncryptionKeys } from '@lostgradient/bureau';
import type { CredentialStore, StoredValue } from '@lostgradient/chatgpt-sign-in';
import {
  CryptographyError,
  decrypt,
  encrypt,
  sha256HexSync,
  type EncryptedValue,
  type EncryptionKey,
} from '@lostgradient/cryptography';
import { randomUUID } from 'node:crypto';

import { parseDocument } from './providers.ts';
import {
  createWorkspaceSecrets,
  SecretPublicationError,
  type SecretHome,
  type WorkspaceSecrets,
} from './workspace-secrets.ts';

/** The prefix of the Bungalow secret that holds one store key: `chatgpt-sign-in-<sha256 hex>`. */
export const CHATGPT_SECRET_PREFIX = 'chatgpt-sign-in-';

/** How many times a write is tried again when only the configuration moved. */
const CONFIGURATION_RETRIES = 3;

/** The Bungalow secret that holds the store key `key`. */
export function chatgptSecretKey(key: string): string {
  return `${CHATGPT_SECRET_PREFIX}${sha256HexSync(key)}`;
}

/** What {@link createChatgptCredentialStore} reads. */
export type ChatgptCredentialStoreOptions = {
  /** The open home. */
  readonly bungalow: SecretHome;
  /** The installation's answer keys: the current one seals, a retired one only opens. */
  readonly keys: AnswerEncryptionKeys;
  /** Shared host recovery service. Defaults to one over `bungalow`. */
  readonly workspaceSecrets?: WorkspaceSecrets;
  /** Milliseconds since the epoch, to expire a pending sign-in. Defaults to `Date.now`. */
  readonly now?: () => number;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether `value` has the fields of an encrypted value; `decrypt` checks their contents. */
function isEncryptedValue(value: unknown): value is EncryptedValue {
  return (
    isPlainObject(value) &&
    value['version'] === 1 &&
    typeof value['ciphertext'] === 'string' &&
    typeof value['iv'] === 'string' &&
    typeof value['keyId'] === 'string'
  );
}

/** The store of the sign-in package over the home's secrets. See the module comment. */
export function createChatgptCredentialStore(
  options: ChatgptCredentialStoreOptions,
): CredentialStore {
  const { bungalow, keys } = options;
  const workspaceSecrets = options.workspaceSecrets ?? createWorkspaceSecrets(bungalow);
  const now = options.now ?? (() => Date.now());
  const pending = new Map<string, { readonly value: unknown; readonly expiresAt: number }>();

  async function keyringFor(encrypted: EncryptedValue) {
    let retired: EncryptionKey | undefined;
    if (encrypted.keyId !== keys.current.keyId && keys.retired !== undefined) {
      retired = await keys.retired(encrypted.keyId);
    }
    return { current: keys.current, retired: retired === undefined ? [] : [retired] };
  }

  /** The stored text of `key` under `snapshot`; an empty secret is how a secret is removed. */
  async function storedText(
    key: string,
    snapshot: ConfigurationSnapshot,
  ): Promise<string | undefined> {
    const text = await workspaceSecrets.read(chatgptSecretKey(key), snapshot);
    return text === undefined || text === '' ? undefined : text;
  }

  /** What the text holds for `key`, or `null` when it cannot be opened as this key's record. */
  async function open(key: string, text: string): Promise<unknown> {
    try {
      const record: unknown = JSON.parse(text);
      if (
        !isPlainObject(record) ||
        record['version'] !== 1 ||
        record['key'] !== key ||
        !isEncryptedValue(record['sealed'])
      )
        return null;
      const sealed = record['sealed'];
      const envelope: unknown = JSON.parse(await decrypt(sealed, await keyringFor(sealed)));
      if (!isPlainObject(envelope) || envelope['key'] !== key || !('value' in envelope))
        return null;
      return envelope['value'];
    } catch (error) {
      // A `CryptographyError` or text that is not JSON. Neither message holds a value.
      if (error instanceof CryptographyError || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async function read(key: string): Promise<StoredValue | undefined> {
    const snapshot = await bungalow.readConfiguration();
    const text = await storedText(key, snapshot);
    if (text === undefined) return undefined;
    return { value: await open(key, text), revision: sha256HexSync(text) };
  }

  async function write(
    key: string,
    value: unknown,
    expectedRevision: string | undefined,
  ): Promise<{ ok: true; revision: string } | { ok: false; reason: 'conflict' }> {
    // The package may change `value` once this awaits.
    const copy: unknown = structuredClone(value);
    for (let attempt = 0; attempt <= CONFIGURATION_RETRIES; attempt += 1) {
      const snapshot = await bungalow.readConfiguration();
      const text = await storedText(key, snapshot);
      if ((text === undefined ? undefined : sha256HexSync(text)) !== expectedRevision)
        return { ok: false, reason: 'conflict' };
      const stored = JSON.stringify({
        version: 1,
        key,
        sealed: await encrypt(JSON.stringify({ key, value: copy }), keys.current),
      });
      const result = await workspaceSecrets.publish({
        // A new operation each time: an abandoned one answers `conflict` for its revision for good.
        operationId: randomUUID(),
        key: chatgptSecretKey(key),
        value: stored,
        document: parseDocument(snapshot.text, bungalow.configurationLocation),
        expectedRevision: snapshot.revision,
      });
      if (result.outcome === 'committed') return { ok: true, revision: sha256HexSync(stored) };
      // Only the configuration moved: read again, and the key's own revision decides.
      if (result.outcome === 'conflict') continue;
      throw new SecretPublicationError(result.outcome);
    }
    throw new SecretPublicationError('conflict');
  }

  return {
    read,
    write,
    savePending(state, value, expiresAt) {
      const moment = now();
      for (const [name, entry] of pending) if (entry.expiresAt <= moment) pending.delete(name);
      pending.set(state, { value: structuredClone(value), expiresAt });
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
