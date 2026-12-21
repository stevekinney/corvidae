/**
 * COR-3223: disposable Interborough homes in the format that existed before the host's eligibility
 * policy (COR-3221), for upgrade tests. The format is pinned to the host at `2840f3e1fb` (the
 * parent of `c5f95678ed`, "Apply provider eligibility policy in the Interborough host"): the
 * earlier ChatGPT credential store (since replaced by the sealed sign-in store), a pointer `{ version, clientId,
 * signedOut? }` at the store key `chatgpt-account`, no `eligibility-state` key, and the sign-in
 * package's version 1 records.
 *
 * Nothing here calls a production writer. A stored value is sealed by the function below, with
 * AES-256-GCM through WebCrypto under fixed key material and a fixed initialization vector, so the
 * bytes of every fixture file are the same on every run and a change to
 * the sealed store's `write`, the pointer writer or the answer-key generator cannot
 * change what a test reads. Only the shape of the format is copied: the layout of a stored secret
 * is `{ "version": 1, "key": <store key>, "sealed": { version, ciphertext, iv, keyId } }`, which
 * opens to `{ "key": <store key>, "value": <what the package saved> }`.
 *
 * The secrets sit in the home's `secrets/` directory as plain files, which Bungalow reads for a
 * key with no binding in `configuration.json` (its legacy read). The first write the current host
 * makes moves a key under a binding; a test that counts records counts them by name.
 *
 * Every credential is a throwaway value that names itself, so a scan for it can find it.
 *
 * @module pre-upgrade-home.test-support
 */

import type { CredentialRecord, HostRecord } from '@lostgradient/chatgpt-sign-in';
import {
  decrypt,
  importEncryptionKey,
  sha256HexSync,
  type EncryptedValue,
} from '@lostgradient/cryptography';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The home's answer key as the host keeps it in `secrets/answer-encryption-key`. */
export const HOME_KEY = {
  material: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  keyId: '6e779941253d0cf0d06bd4b6',
} as const;

/** A key the home does not hold: what seals the credential of an inaccessible home. */
export const OTHER_KEY = {
  material: 'Hx4dHBsaGRgXFhUUExIREA8ODQwLCgkIBwYFBAMCAQA',
  keyId: 'f1e3056937e61d4dac9f60f6',
} as const;

const WORKSPACE_IDENTIFIER = '01JZ7M3Q8R5T2W4X6Y9A0B1C2D';

/** The identifiers every fixture home carries, so a test can tell a home that was replaced. */
export const HOME_IDENTITY = {
  workspaceId: WORKSPACE_IDENTIFIER,
  deploymentId: WORKSPACE_IDENTIFIER,
} as const;

/** The throwaway credentials. Each names itself so a scan finds it anywhere it leaked. */
export const SENTINELS = {
  accessToken: 'pre-upgrade-sentinel-access-token',
  refreshToken: 'pre-upgrade-sentinel-refresh-token',
  idToken: 'pre-upgrade-sentinel-id-token',
  apiKey: 'sk-pre-upgrade-sentinel-api-key',
} as const;

/** The account the plan homes are signed in as. */
export const ACCOUNT = {
  clientId: 'pre-upgrade-client',
  subject: 'pre-upgrade-subject',
  // What the fake issuer reports for this subject, so a sign-in again leaves the address as it was.
  email: 'pre-upgrade-subject@example.test',
  hostId: 'urn:uuid:00000000-0000-4000-8000-000000000001',
} as const;

/** The store keys of the old format, spelled out: they are persisted names. */
export const STORE_KEYS = {
  pointer: 'chatgpt-account',
  host: 'chatgpt-sign-in-host',
  account: ACCOUNT.clientId,
} as const;

/** The scope that grants plan use, as the issuer reports it. */
const PLAN_USE_SCOPE = 'chatgpt.tokens.use.direct';

/** When the fixture's credential was saved, in milliseconds since the epoch (2026-12-21 12:00 UTC). */
const SAVED_AT = Date.UTC(2026, 11, 21, 12, 0, 0);

/**
 * When its access token stops being valid: far enough ahead that no run of a test renews it, so
 * the host reads the pinned token as it is and the issuer is not asked to refresh one it never
 * issued. The host's clock is the real one, because the store expires a pending sign-in by it.
 */
const TOKEN_EXPIRES_AT = Date.UTC(2099, 0, 1);

/** The old account pointer. `signedOut` is set only by a sign-out. */
export type PreUpgradePointer = {
  readonly version: 1;
  readonly clientId: string;
  readonly signedOut?: true;
};

/** The granted plan's credential record, typed as the package's own, so a change to it fails the type check. */
export const PLAN_RECORD = {
  version: 1,
  clientId: ACCOUNT.clientId,
  hostId: ACCOUNT.hostId,
  issuer: 'https://auth.openai.com',
  subject: ACCOUNT.subject,
  email: ACCOUNT.email,
  idToken: SENTINELS.idToken,
  tokenType: 'Bearer',
  scopes: ['openid', 'profile', 'email', 'offline_access', PLAN_USE_SCOPE],
  tokens: {
    accessToken: SENTINELS.accessToken,
    refreshToken: SENTINELS.refreshToken,
    expiresAt: TOKEN_EXPIRES_AT,
  },
  savedAt: SAVED_AT,
} as const satisfies CredentialRecord;

/** The host record every registration shares. */
const HOST_RECORD = {
  version: 1,
  hostId: ACCOUNT.hostId,
} as const satisfies HostRecord;

/** The pointer a signed-in home holds. */
export const POINTER = {
  version: 1,
  clientId: ACCOUNT.clientId,
} as const satisfies PreUpgradePointer;

/** The kinds of home a test seeds. */
export type HomeKind = 'plan-and-key' | 'key-only' | 'empty' | 'inaccessible';

/** The model each kind of home saved, as an agent file names it. */
export const SAVED_MODEL: Readonly<Record<HomeKind, string>> = {
  'plan-and-key': 'chatgpt/gpt-5',
  'key-only': 'openai/gpt-4.1',
  empty: 'openai/gpt-4.1',
  inaccessible: 'chatgpt/gpt-5',
};

/** The agent file that holds a home's saved model selection. */
export function savedAgentFile(kind: HomeKind): string {
  return `---\nmodel: ${SAVED_MODEL[kind]}\n---\nYou are the assistant this home saved.\n`;
}

/** The name of the Bungalow secret that holds one store key of the old format. */
export function secretNameOf(storeKey: string): string {
  return `chatgpt-sign-in-${sha256HexSync(storeKey)}`;
}

const encoder = new TextEncoder();

function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(text, 'base64url'));
}

/**
 * Seals `value` for `storeKey` the way the old store did, deterministically: the initialization
 * vector is the first twelve bytes of the digest of the store key, so each record has its own and
 * no run differs from another.
 */
export async function sealedText(
  storeKey: string,
  value: unknown,
  key: { readonly material: string; readonly keyId: string },
): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey('raw', bytesOf(key.material), 'AES-GCM', false, [
    'encrypt',
  ]);
  const iv = new Uint8Array(Buffer.from(sha256HexSync(`iv:${storeKey}`).slice(0, 24), 'hex'));
  const sealed = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: encoder.encode(`corvidae.cryptography.aes-256-gcm\u00001\u0000${key.keyId}`),
      tagLength: 128,
    },
    cryptoKey,
    encoder.encode(JSON.stringify({ key: storeKey, value })),
  );
  const stored = {
    version: 1,
    key: storeKey,
    sealed: {
      version: 1,
      ciphertext: Buffer.from(sealed).toString('base64url'),
      iv: Buffer.from(iv).toString('base64url'),
      keyId: key.keyId,
    },
  };
  return JSON.stringify(stored);
}

/** The key id of `material`, from the cryptography package. */
export async function keyIdOf(material: string): Promise<string> {
  const key = await importEncryptionKey(material);
  return key.keyId;
}

/** What phase one of a seed needs to know about the world around the home. */
export type BaseHomeOptions = {
  readonly directory: string;
  readonly kind: HomeKind;
  /** Where the OpenAI plugin sends a request: a loopback server a test counts. */
  readonly keyEndpointBaseURL: string;
};

/**
 * Phase one: the files a home has before it holds a credential: its identifiers, its answer key,
 * its saved model selection and its plugin configuration. A real host may open the home after
 * this, to give it a session, without having a credential to touch.
 */
export async function writeBaseHome(options: BaseHomeOptions): Promise<void> {
  const { directory, kind } = options;
  await mkdir(join(directory, 'secrets'), { recursive: true, mode: 0o700 });
  await mkdir(join(directory, 'agents'), { recursive: true });
  await writeFile(join(directory, 'workspace-id'), HOME_IDENTITY.workspaceId);
  await writeFile(join(directory, 'deployment-id'), HOME_IDENTITY.deploymentId);
  await writeFile(join(directory, 'secrets', 'answer-encryption-key'), HOME_KEY.material, {
    mode: 0o600,
  });
  await writeFile(join(directory, 'agents', 'assistant.md'), savedAgentFile(kind));
  await writeFile(
    join(directory, 'configuration.json'),
    `${JSON.stringify({ plugins: { openai: { configuration: { baseURL: options.keyEndpointBaseURL } } } }, null, 2)}\n`,
  );
}

/** Every stored text of a granted plan home, by Bungalow secret name, sealed under `key`. */
export async function planSecrets(
  key: { readonly material: string; readonly keyId: string } = HOME_KEY,
): Promise<ReadonlyMap<string, string>> {
  return new Map([
    [secretNameOf(STORE_KEYS.pointer), await sealedText(STORE_KEYS.pointer, POINTER, key)],
    [secretNameOf(STORE_KEYS.host), await sealedText(STORE_KEYS.host, HOST_RECORD, key)],
    [secretNameOf(STORE_KEYS.account), await sealedText(STORE_KEYS.account, PLAN_RECORD, key)],
  ]);
}

/**
 * Phase two: the credentials of `kind`. A plan home holds a granted plan and an API key; an
 * inaccessible home holds the same, but its plan was sealed under a key the home does not have;
 * a key-only home holds the key; an empty home holds none.
 */
export async function writeCredentials(directory: string, kind: HomeKind): Promise<void> {
  const secrets = new Map<string, string>();
  if (kind === 'plan-and-key')
    for (const [name, text] of await planSecrets()) secrets.set(name, text);
  if (kind === 'inaccessible')
    for (const [name, text] of await planSecrets(OTHER_KEY)) secrets.set(name, text);
  if (kind !== 'empty') secrets.set('openai-api-key', SENTINELS.apiKey);
  for (const [name, text] of secrets)
    await writeFile(join(directory, 'secrets', name), text, { mode: 0o600 });
}

/** One finding of {@link checkSeededHome}. */
export type SeedProblem = string;

/** The secrets of a home's directory, by file name, that hold a ChatGPT store key. */
async function readStored(directory: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const name of await readdir(join(directory, 'secrets')))
    if (name.startsWith('chatgpt-sign-in-'))
      found.set(name, await readFile(join(directory, 'secrets', name), 'utf8'));
  return found;
}

/** The value a stored text holds for `storeKey`, opened with the home's key, or the problem. */
async function openStored(
  storeKey: string,
  text: string | undefined,
): Promise<{ readonly value: unknown } | { readonly problem: string }> {
  if (text === undefined) return { problem: `no secret holds the store key ${storeKey}` };
  const key = await importEncryptionKey(HOME_KEY.material);
  try {
    const stored = JSON.parse(text) as { key?: unknown; sealed?: EncryptedValue };
    if (stored.key !== storeKey || stored.sealed === undefined)
      return { problem: `the secret of ${storeKey} names another store key` };
    const envelope = JSON.parse(await decrypt(stored.sealed, { current: key })) as {
      key?: unknown;
      value?: unknown;
    };
    return envelope.key === storeKey
      ? { value: envelope.value }
      : { problem: `the sealed value of ${storeKey} names another store key` };
  } catch {
    return { problem: `the secret of ${storeKey} does not open under the home's key` };
  }
}

/**
 * Checks that a seeded plan home is what it claims to be, by opening its files directly: the
 * pointer is `{ version: 1, clientId }` (and `signedOut` only as `true`), the client it names has a
 * version 1 record that names the same client, grants the plan and holds tokens, and the host
 * record is the one that record names. A fixture that fails this is a fixture, not a product,
 * defect: every test starts from `[]`.
 */
export async function checkSeededHome(directory: string): Promise<readonly SeedProblem[]> {
  const stored = await readStored(directory);
  const problems: SeedProblem[] = [];
  const pointer = await openStored(
    STORE_KEYS.pointer,
    stored.get(secretNameOf(STORE_KEYS.pointer)),
  );
  if ('problem' in pointer) return [pointer.problem];
  const value = pointer.value as Record<string, unknown> | null;
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return ['the pointer is not an object'];
  const extra = Object.keys(value).filter(
    (field) => field !== 'version' && field !== 'clientId' && field !== 'signedOut',
  );
  if (value['version'] !== 1) problems.push('the pointer is not version 1');
  if (extra.length > 0)
    problems.push(`the pointer has fields the old format did not: ${extra.join(', ')}`);
  if (value['signedOut'] !== undefined && value['signedOut'] !== true)
    problems.push('the pointer signedOut is not true');
  const clientId = value['clientId'];
  if (typeof clientId !== 'string' || clientId === '')
    return [...problems, 'the pointer names no client'];
  const account = await openStored(clientId, stored.get(secretNameOf(clientId)));
  if ('problem' in account)
    return [...problems, `the pointer names a client with no record: ${account.problem}`];
  const record = account.value as Partial<CredentialRecord> | null;
  if (record === null || typeof record !== 'object')
    return [...problems, 'the record is not an object'];
  if (record.version !== 1) problems.push('the record is not version 1');
  if (record.clientId !== clientId) problems.push('the record names another client');
  if (record.tokens === null || typeof record.tokens !== 'object')
    problems.push('the record holds no tokens');
  if (!(record.scopes ?? []).includes(PLAN_USE_SCOPE))
    problems.push('the record does not grant the plan');
  const host = await openStored(STORE_KEYS.host, stored.get(secretNameOf(STORE_KEYS.host)));
  if ('problem' in host) problems.push(host.problem);
  else if ((host.value as Partial<HostRecord> | null)?.hostId !== record.hostId)
    problems.push('the host record is not the one the account record names');
  return problems;
}
