/**
 * COR-3127 AC1 and AC2: the credential store over a temporary Bungalow home, including the stored
 * bytes' structure, which is a persisted format.
 */
import { decrypt, generateEncryptionKey, sha256HexSync } from '@lostgradient/cryptography';
import { describe, expect, test } from 'bun:test';

import { createChatgptCredentialStore } from './chatgpt-credential-store.ts';
import { activeFixtureSecret, memoryHome } from './tool-source-memory-home.test-support.ts';
import { SecretPublicationError, type WorkspaceSecrets } from './workspace-secrets.ts';

async function storeOver(
  home = memoryHome(),
  options: {
    now?: () => number;
    keys?: { current: Awaited<ReturnType<typeof generateEncryptionKey>> };
  } = {},
) {
  const keys = options.keys ?? { current: await generateEncryptionKey() };
  const store = createChatgptCredentialStore({
    bungalow: home.bungalow,
    keys,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { home, keys, store };
}

/** The Bungalow secret of a store key, spelled out: the persisted name is pinned here, not imported. */
function chatgptSecretKey(key: string): string {
  return `chatgpt-sign-in-${sha256HexSync(key)}`;
}

function readOk(result: { ok: boolean; revision?: string }): string {
  if (!result.ok || result.revision === undefined) throw new Error('expected the write to succeed');
  return result.revision;
}

describe('the credential store (AC1)', () => {
  test('a missing key reads undefined', async () => {
    const { store } = await storeOver();

    expect(await store.read('missing')).toBeUndefined();
  });

  test('a write naming the current revision returns a new one, and reads back', async () => {
    const { store } = await storeOver();
    const first = readOk(await store.write('account', { token: 'one' }, undefined));

    expect(await store.read('account')).toEqual({ value: { token: 'one' }, revision: first });
    const second = readOk(await store.write('account', { token: 'two' }, first));

    expect(second).not.toBe(first);
    expect(await store.read('account')).toEqual({ value: { token: 'two' }, revision: second });
  });

  test('a stale revision, or undefined for an existing key, conflicts and stores nothing', async () => {
    const { home, store } = await storeOver();
    const first = readOk(await store.write('account', { token: 'one' }, undefined));
    const second = readOk(await store.write('account', { token: 'two' }, first));
    const configurationBefore = home.state.configuration;

    expect(await store.write('account', { token: 'stale' }, first)).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(await store.write('account', { token: 'created' }, undefined)).toEqual({
      ok: false,
      reason: 'conflict',
    });

    expect(home.state.configuration).toBe(configurationBefore);
    expect(await store.read('account')).toEqual({ value: { token: 'two' }, revision: second });
  });

  test('a configuration moved by another writer with the key unchanged is retried and succeeds', async () => {
    const { home, keys, store: other } = await storeOver();
    const interference = { remaining: 1 };
    const store = createChatgptCredentialStore({
      keys,
      bungalow: {
        ...home.bungalow,
        readConfiguration: async () => {
          const snapshot = await home.bungalow.readConfiguration();
          if (interference.remaining > 0) {
            interference.remaining -= 1;
            // Another writer publishes a different key after this snapshot was read.
            readOk(await other.write('elsewhere', 1, undefined));
          }
          return snapshot;
        },
      },
    });

    const written = await store.write('account', { token: 'one' }, undefined);

    expect(written.ok).toBe(true);
    const account = await store.read('account');
    const elsewhere = await store.read('elsewhere');
    expect(account?.value).toEqual({ token: 'one' });
    expect(elsewhere?.value).toBe(1);
  });

  test('a configuration that keeps moving is retried three times, then the write throws', async () => {
    const { home, keys, store: other } = await storeOver();
    let moves = 0;
    const store = createChatgptCredentialStore({
      keys,
      bungalow: {
        ...home.bungalow,
        readConfiguration: async () => {
          const snapshot = await home.bungalow.readConfiguration();
          moves += 1;
          readOk(await other.write(`elsewhere-${moves}`, moves, undefined));
          return snapshot;
        },
      },
    });

    const failure = await store
      .write('account', { token: 'one' }, undefined)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(SecretPublicationError);
    expect((failure as SecretPublicationError).code).toBe('conflict');
    expect(await other.read('account')).toBeUndefined();
  });

  test('takePending returns an attempt once, then undefined, and an expired one never', async () => {
    const clock = { time: 1_000 };
    const { store } = await storeOver(memoryHome(), { now: () => clock.time });

    await store.savePending('state-live', { verifier: 'v' }, 5_000);
    await store.savePending('state-late', { verifier: 'w' }, 2_000);
    clock.time = 2_000;

    expect(await store.takePending('state-live')).toEqual({ verifier: 'v' });
    expect(await store.takePending('state-live')).toBeUndefined();
    expect(await store.takePending('state-late')).toBeUndefined();
    expect(await store.takePending('state-unknown')).toBeUndefined();
  });

  test('a secret sealed for another key, or one not decryptable, reads { value: null } with a revision', async () => {
    const { home, keys, store } = await storeOver();
    readOk(await store.write('first', { token: 'one' }, undefined));
    readOk(await store.write('second', { token: 'two' }, undefined));
    const first = activeFixtureSecret(home, chatgptSecretKey('first'));
    const second = activeFixtureSecret(home, chatgptSecretKey('second'));
    // The record of `first` placed under the secret of `second`.
    home.state.versions.set(second.reference.version, first.value);

    const copied = await store.read('second');
    const elsewhere = createChatgptCredentialStore({
      bungalow: home.bungalow,
      keys: { current: await generateEncryptionKey() },
    });
    const keyGone = await elsewhere.read('first');

    expect(copied).toEqual({ value: null, revision: sha256HexSync(first.value) });
    expect(keyGone).toEqual({ value: null, revision: sha256HexSync(first.value) });
    // The same sealed value under the right key still opens: the refusal is about the other key.
    const rightKey = await createChatgptCredentialStore({ bungalow: home.bungalow, keys }).read(
      'first',
    );
    expect(rightKey?.value).toEqual({ token: 'one' });
    // A damaged record is unreadable too, and a write over it names its revision.
    home.state.versions.set(first.reference.version, 'not json');
    const damaged = await store.read('first');
    expect(damaged).toEqual({ value: null, revision: sha256HexSync('not json') });
  });

  test('pins the stored structure: the secret name, the record, and what the seal opens to', async () => {
    const { home, keys, store } = await storeOver();
    const revision = readOk(
      await store.write('chatgpt-account', { version: 1, clientId: 'plain-client' }, undefined),
    );

    const secretKey = chatgptSecretKey('chatgpt-account');
    expect(secretKey).toMatch(/^chatgpt-sign-in-[0-9a-f]{64}$/);
    const { value } = activeFixtureSecret(home, secretKey);
    const record = JSON.parse(value) as Record<string, unknown>;

    expect(Object.keys(record).toSorted()).toEqual(['key', 'sealed', 'version']);
    expect(record['version']).toBe(1);
    expect(record['key']).toBe('chatgpt-account');
    const sealed = record['sealed'] as Record<string, unknown>;
    expect(Object.keys(sealed).toSorted()).toEqual(['ciphertext', 'iv', 'keyId', 'version']);
    expect(sealed['keyId']).toBe(keys.current.keyId);
    expect(value).not.toContain('plain-client');
    expect(revision).toBe(sha256HexSync(value));
    const opened = JSON.parse(await decrypt(sealed as never, { current: keys.current })) as unknown;
    expect(opened).toEqual({
      key: 'chatgpt-account',
      value: { version: 1, clientId: 'plain-client' },
    });
  });
});

/** A `WorkspaceSecrets` that answers every publication with `outcome`. */
function secretsAnswering(
  outcome: 'unknown' | 'read-only' | 'unavailable' | 'unsupported',
): WorkspaceSecrets {
  return {
    writable: true,
    read: async () => undefined,
    publish: async () => ({ outcome }),
    write: async () => undefined,
    reconcile: async () => [],
    pending: () => [],
  };
}

describe('a publication that did not commit (AC2)', () => {
  for (const outcome of ['unknown', 'read-only', 'unavailable'] as const) {
    test(`${outcome} throws and is never a conflict`, async () => {
      const home = memoryHome();
      const store = createChatgptCredentialStore({
        bungalow: home.bungalow,
        keys: { current: await generateEncryptionKey() },
        workspaceSecrets: secretsAnswering(outcome),
      });

      const failure = await store.write('account', { token: 'one' }, undefined).then(
        (result) => result,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(SecretPublicationError);
      expect(JSON.stringify(failure)).not.toContain('conflict');
      expect(String(failure)).not.toContain('"token"');
    });
  }
});
