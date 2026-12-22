/**
 * The persisted format of a sealed credential (COR-3225): a one-way door. A record is the JSON text
 * of an object with exactly four own properties, stored under a secret name derived from its
 * binding.
 *
 * ```json
 * { "format": "sealed-credential", "version": 2,
 *   "binding": { "ownerId": "…", "workspaceId": "…", "provider": "…", "connectionId": "…" },
 *   "sealed": { "version": 1, "ciphertext": "…", "iv": "…", "keyId": "…" } }
 * ```
 *
 * `sealed` is an AES-256-GCM value from `@lostgradient/cryptography` that opens to
 * `{ "version": 2, "binding": { … }, "value": <what the host saved> }`. The cryptography helpers take
 * no caller-supplied additional data, so the binding travels inside the authenticated plaintext and
 * again outside it, and a record is usable only when the outer binding, the sealed binding and the
 * binding its secret name was derived from are all the binding the reader asked for. Owner, workspace,
 * provider and connection are all part of that binding, so equal provider identifiers under two
 * owners are two credentials that cannot be swapped for one another.
 *
 * Version 1 is the application's older ChatGPT record, which this module reads only through
 * {@link openLegacyRecord}: it has no `format` and names no owner. Any other version of a record
 * whose `format` matches is refused as unsupported and never overwritten.
 *
 * @module credential-store-format
 */

import {
  CryptographyError,
  decrypt,
  encrypt,
  sha256HexSync,
  type EncryptedValue,
  type EncryptionKey,
} from '@lostgradient/cryptography';

/** The `format` property of a version 2 record. */
export const SEALED_CREDENTIAL_FORMAT = 'sealed-credential';

/** The current record version. Version 1 is the legacy record, which has no `format`. */
export const SEALED_CREDENTIAL_VERSION = 2;

/** The most text a stored record or legacy secret may hold, so a hostile file cannot exhaust memory. */
export const MAXIMUM_RECORD_CHARACTERS = 1_048_576;

/** What one credential is bound to. Every field is compared exactly, with no fallback. */
export type CredentialBinding = {
  readonly ownerId: string;
  readonly workspaceId: string;
  readonly provider: string;
  readonly connectionId: string;
};

/** The installation's encryption keys: the current one seals, a retired one only opens. */
export type CredentialKeys = {
  readonly current: EncryptionKey;
  /** A key retired by a rotation, by its identifier; `undefined` when it is not held. */
  readonly retired?: (
    keyId: string,
  ) => EncryptionKey | undefined | Promise<EncryptionKey | undefined>;
};

/** Why a record could not be used. A reason never carries any part of the record. */
export type RecordRejection = 'malformed' | 'unsupported-version';

const BINDING_FIELDS = ['ownerId', 'workspaceId', 'provider', 'connectionId'] as const;
const OUTBOUND_KEY_PREFIX = 'outbound-credentials';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether `value` has exactly the own enumerable properties `names`, and no others. */
function hasExactlyOwn(value: Record<string, unknown>, names: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === names.length && names.every((name) => Object.hasOwn(value, name));
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Whether `value` is a binding with exactly its four fields, each non-empty text. */
function isCredentialBinding(value: unknown): value is CredentialBinding {
  return (
    isPlainObject(value) &&
    hasExactlyOwn(value, BINDING_FIELDS) &&
    BINDING_FIELDS.every((name) => isNonEmptyText(value[name]))
  );
}

function sameBinding(left: CredentialBinding, right: CredentialBinding): boolean {
  return BINDING_FIELDS.every((name) => left[name] === right[name]);
}

/** A copy of `binding` with its four fields in the persisted order. */
function orderedBinding(binding: CredentialBinding): CredentialBinding {
  return {
    ownerId: binding.ownerId,
    workspaceId: binding.workspaceId,
    provider: binding.provider,
    connectionId: binding.connectionId,
  };
}

/**
 * The store key of `binding`, the inverse of {@link parseCredentialKey}:
 * `outbound-credentials:<owner>:<workspace>:<provider>:<connection>`, each part percent-encoded.
 */
export function credentialKeyOf(binding: CredentialBinding): string {
  return [
    OUTBOUND_KEY_PREFIX,
    binding.ownerId,
    binding.workspaceId,
    binding.provider,
    binding.connectionId,
  ]
    .map(encodeURIComponent)
    .join(':');
}

/**
 * The binding of a store key in the shape `@lostgradient/credentials/outbound` uses:
 * `outbound-credentials:<owner>:<workspace>:<provider>:<connection>`, each part percent-encoded.
 * Anything else, including an empty part, extra parts, or a part that does not re-encode to itself,
 * is `undefined`.
 */
export function parseCredentialKey(key: unknown): CredentialBinding | undefined {
  if (typeof key !== 'string') return undefined;
  const parts = key.split(':');
  if (parts.length !== 5 || parts[0] !== OUTBOUND_KEY_PREFIX) return undefined;
  const decoded: string[] = [];
  for (const part of parts.slice(1)) {
    let text: string;
    try {
      text = decodeURIComponent(part);
    } catch {
      return undefined;
    }
    if (text === '' || encodeURIComponent(text) !== part) return undefined;
    decoded.push(text);
  }
  const [ownerId, workspaceId, provider, connectionId] = decoded as [
    string,
    string,
    string,
    string,
  ];
  return { ownerId, workspaceId, provider, connectionId };
}

/**
 * The secret name of a binding: `sealed-credential-<sha256 hex>` over the JSON array of a domain
 * label and the four fields, so no two bindings share a name and a field cannot slide into its
 * neighbour. It matches Bungalow's secret key pattern.
 */
export function credentialSecretName(binding: CredentialBinding): string {
  const { ownerId, workspaceId, provider, connectionId } = binding;
  return `sealed-credential-${sha256HexSync(
    JSON.stringify([
      `${SEALED_CREDENTIAL_FORMAT}.v${SEALED_CREDENTIAL_VERSION}`,
      ownerId,
      workspaceId,
      provider,
      connectionId,
    ]),
  )}`;
}

/** The secret name of the application's older ChatGPT record for a store key. */
export function legacySecretName(legacyKey: string): string {
  return `chatgpt-sign-in-${sha256HexSync(legacyKey)}`;
}

/** The revision of a stored text, as both the legacy store and the Bungalow adapter define it. */
export function textRevision(text: string): string {
  return sha256HexSync(text);
}

function isEncryptedValue(value: unknown): value is EncryptedValue {
  return (
    isPlainObject(value) &&
    hasExactlyOwn(value, ['version', 'ciphertext', 'iv', 'keyId']) &&
    value['version'] === 1 &&
    isNonEmptyText(value['ciphertext']) &&
    isNonEmptyText(value['iv']) &&
    isNonEmptyText(value['keyId'])
  );
}

function parseJson(text: string): unknown {
  if (text.length > MAXIMUM_RECORD_CHARACTERS) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The text of a record that seals `value` for `binding`. */
export async function sealRecord(
  binding: CredentialBinding,
  valueJson: string,
  keys: CredentialKeys,
): Promise<string> {
  const ordered = orderedBinding(binding);
  const plaintext = `{"version":${SEALED_CREDENTIAL_VERSION},"binding":${JSON.stringify(ordered)},"value":${valueJson}}`;
  const sealed = await encrypt(plaintext, keys.current);
  return JSON.stringify({
    format: SEALED_CREDENTIAL_FORMAT,
    version: SEALED_CREDENTIAL_VERSION,
    binding: ordered,
    sealed,
  });
}

/** What a record's text is, before any key is used. The sealed value is returned only for a valid record. */
export function parseRecord(
  text: string,
  expected: CredentialBinding,
):
  | { readonly ok: true; readonly sealed: EncryptedValue }
  | { readonly ok: false; readonly reason: RecordRejection } {
  const record = parseJson(text);
  if (!isPlainObject(record)) return { ok: false, reason: 'malformed' };
  if (!Object.hasOwn(record, 'format') || record['format'] !== SEALED_CREDENTIAL_FORMAT)
    return { ok: false, reason: 'malformed' };
  if (!Object.hasOwn(record, 'version') || typeof record['version'] !== 'number')
    return { ok: false, reason: 'malformed' };
  if (record['version'] !== SEALED_CREDENTIAL_VERSION)
    return { ok: false, reason: 'unsupported-version' };
  if (!hasExactlyOwn(record, ['format', 'version', 'binding', 'sealed']))
    return { ok: false, reason: 'malformed' };
  const binding = record['binding'];
  if (!isCredentialBinding(binding) || !sameBinding(binding, expected))
    return { ok: false, reason: 'malformed' };
  const sealed = record['sealed'];
  if (!isEncryptedValue(sealed)) return { ok: false, reason: 'malformed' };
  return { ok: true, sealed };
}

/** The keyring that can open a value: the current key, and the retired one it names when it is not that. */
async function keyringFor(keys: CredentialKeys, keyId: string) {
  let retired: EncryptionKey | undefined;
  if (keyId !== keys.current.keyId && keys.retired !== undefined)
    retired = await keys.retired(keyId);
  return { current: keys.current, retired: retired === undefined ? [] : [retired] };
}

/** Opens `sealed` under `keys`; `undefined` when the key or the ciphertext is wrong. Never throws a value. */
async function openText(sealed: EncryptedValue, keys: CredentialKeys): Promise<string | undefined> {
  try {
    return await decrypt(sealed, await keyringFor(keys, sealed.keyId));
  } catch (error) {
    // A CryptographyError carries a fixed message; neither it nor a parse failure holds a value.
    if (error instanceof CryptographyError) return undefined;
    throw error;
  }
}

/**
 * The value a version 2 record holds for `expected`, or `undefined` when the record is damaged, was
 * sealed under another key, or its sealed binding contradicts the one asked for.
 */
export async function openRecord(
  text: string,
  expected: CredentialBinding,
  keys: CredentialKeys,
): Promise<{ readonly value: unknown } | undefined> {
  const parsed = parseRecord(text, expected);
  if (!parsed.ok) return undefined;
  const opened = await openText(parsed.sealed, keys);
  if (opened === undefined) return undefined;
  const plaintext = parseJson(opened);
  if (
    !isPlainObject(plaintext) ||
    !hasExactlyOwn(plaintext, ['version', 'binding', 'value']) ||
    plaintext['version'] !== SEALED_CREDENTIAL_VERSION ||
    !isCredentialBinding(plaintext['binding']) ||
    !sameBinding(plaintext['binding'], expected)
  )
    return undefined;
  return { value: plaintext['value'] };
}

/**
 * The value of the application's version 1 record for the store key `legacyKey`: the record names
 * its key, the seal opens to `{ key, value }` naming it again, and nothing else is present. A
 * record that does not satisfy all of it is `undefined`; reading never rewrites it.
 */
export async function openLegacyRecord(
  text: string,
  legacyKey: string,
  keys: CredentialKeys,
): Promise<{ readonly value: unknown } | undefined> {
  const record = parseJson(text);
  if (
    !isPlainObject(record) ||
    !hasExactlyOwn(record, ['version', 'key', 'sealed']) ||
    record['version'] !== 1 ||
    record['key'] !== legacyKey ||
    !isEncryptedValue(record['sealed'])
  )
    return undefined;
  const opened = await openText(record['sealed'], keys);
  if (opened === undefined) return undefined;
  const envelope = parseJson(opened);
  if (
    !isPlainObject(envelope) ||
    !hasExactlyOwn(envelope, ['key', 'value']) ||
    envelope['key'] !== legacyKey
  )
    return undefined;
  return { value: envelope['value'] };
}
