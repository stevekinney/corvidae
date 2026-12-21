/**
 * COR-3225 characterization: the stored format of the ChatGPT credential store, pinned by a
 * fixture whose value is typed as the package's real `CredentialRecord` (throwaway key and token
 * values), so a change to that type fails this file's type check. The same literal is the old
 * format fixture of `packages/model-connections/src/credential-store.test-support.ts`, so a
 * change to either store's reading of it fails both suites. The application store is unchanged.
 */
import type { CredentialRecord } from '@lostgradient/chatgpt-sign-in';
import { importEncryptionKey, sha256HexSync } from '@lostgradient/cryptography';
import { describe, expect, test } from 'bun:test';

import { createChatgptCredentialStore } from './chatgpt-credential-store.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';

const FIXTURE = {
  keyMaterial: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  keyId: '6e779941253d0cf0d06bd4b6',
  storeKey: 'old-fixture-account',
  secretName: 'chatgpt-sign-in-6027b4a650a8f0cb2676dd38130a96b1009e3242e38d84d2afd903e2d2fc79b2',
  text: '{"version":1,"key":"old-fixture-account","sealed":{"version":1,"ciphertext":"Vp5L-EzZnfTm48184BTBfIgWl2ilHqnULHwAVPOOTCAZMEWC_RKmvWmMDY0T0CICf1Q1ehbXRl976IN2-7A0-DI6OF8EKxp3bN9Q7E5A9jDTwIaTPhIbj4D30aFI2C40iv-HIFCQSw8igVHzNtU9rT95KoMr-5oNNYKImq7THPSSwOOEjuC3emKJPLid4SqOnILsa68X4CrhMH5wm39KoiO-IaTIMf9nZLTSHsb6-XbAfEOm-iUR7KXRrD7Ff9CEYJ-OoP_JpAf2PYzaewXNq6lCZSPhg40lwXu1Qx-17FtC_hYP79XS1RU4x46jQzy7NHU5n7nLQI91ZluTo9tA5dmzgUm6t249LrLTc4I9sQ5--VzCcVqiM6plFWPFk_zzL5jok03IE2AmNJoI57tHUZY2JcCJNpOKBIopjOkU8UDREm09_wQVqEs9GNhIWfPFdilyxi036ZC9XScBSIPXkZe6LG2gMW6ltGcHub4LD9Uy0X0BdjduzR52beYvYG5KLPSE5W8GghM052SFeAWiZDFrXYFUzWYQJjTihheIaA","iv":"QGMnQlDPFsrlKPqz","keyId":"6e779941253d0cf0d06bd4b6"}}',
  revision: '302f7b3fff695475a2ebd912bce458ecff8f0a2436e4c0f9f4b2001d1135924d',
  value: {
    version: 1,
    clientId: 'old-fixture-client',
    hostId: 'old-fixture-host',
    issuer: 'https://issuer.example.test',
    subject: 'old-fixture-subject',
    idToken: 'old-fixture-id-token',
    tokenType: 'Bearer',
    scopes: ['openid', 'offline_access'],
    tokens: {
      accessToken: 'old-fixture-access-token',
      refreshToken: 'old-fixture-refresh-token',
      expiresAt: 5000,
    },
    savedAt: 400,
  } satisfies CredentialRecord,
};

describe('the old-format fixture', () => {
  test('round-trips as the real credential record through the application store', async () => {
    const key = await importEncryptionKey(FIXTURE.keyMaterial);
    const home = memoryHome();
    const store = createChatgptCredentialStore({ bungalow: home.bungalow, keys: { current: key } });

    await store.write(FIXTURE.storeKey, FIXTURE.value, undefined);

    expect(await store.read(FIXTURE.storeKey)).toMatchObject({ value: FIXTURE.value });
  });

  test('derives its secret name and revision as the model-connections store assumes', async () => {
    expect(`chatgpt-sign-in-${sha256HexSync(FIXTURE.storeKey)}`).toBe(FIXTURE.secretName);
    expect(sha256HexSync(FIXTURE.text)).toBe(FIXTURE.revision);
  });

  test('opens under its key with the text unchanged, and a wrong key reads unreadable', async () => {
    const key = await importEncryptionKey(FIXTURE.keyMaterial);
    expect(key.keyId).toBe(FIXTURE.keyId);
    const home = memoryHome();
    home.state.secrets.set(FIXTURE.secretName, FIXTURE.text);
    const store = createChatgptCredentialStore({ bungalow: home.bungalow, keys: { current: key } });

    expect(await store.read(FIXTURE.storeKey)).toEqual({
      value: FIXTURE.value,
      revision: FIXTURE.revision,
    });
    // Reading rewrites nothing.
    expect(home.state.secrets.get(FIXTURE.secretName)).toBe(FIXTURE.text);
    expect(home.state.configuration).toBeUndefined();

    // The record names its own key: another store key over the same secret text is unreadable.
    home.state.secrets.set(`chatgpt-sign-in-${sha256HexSync('other-account')}`, FIXTURE.text);
    expect(await store.read('other-account')).toEqual({ value: null, revision: FIXTURE.revision });
  });
});
