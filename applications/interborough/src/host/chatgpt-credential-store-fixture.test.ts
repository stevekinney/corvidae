/**
 * COR-3225 characterization: the stored format of the ChatGPT credential store, pinned by a
 * hand-written synthetic fixture (a throwaway key, a throwaway value). The same literal is the old
 * format fixture of `packages/model-connections/src/credential-store-fixtures.test-support.ts`, so a
 * change to either store's reading of it fails both suites. The application store is unchanged.
 */
import { importEncryptionKey, sha256HexSync } from '@lostgradient/cryptography';
import { describe, expect, test } from 'bun:test';

import { createChatgptCredentialStore } from './chatgpt-credential-store.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';

const FIXTURE = {
  keyMaterial: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  keyId: '6e779941253d0cf0d06bd4b6',
  storeKey: 'old-fixture-account',
  secretName: 'chatgpt-sign-in-6027b4a650a8f0cb2676dd38130a96b1009e3242e38d84d2afd903e2d2fc79b2',
  text: '{"version":1,"key":"old-fixture-account","sealed":{"version":1,"ciphertext":"vCbxYoP__bNYO-WRhCWM5vI27obJo9oT189MiYvkJ08hMK9yJEGCO4Prg2d4yqf5nefKdUjJCHZdbCUiLkYz8dFSR9HIzh0YGnKFvM9sIsA-Fb2f7D_Da1GcSc7eX65fyuK0JnuTmU19ps8ha7_H3vMDkhGzWz2xgFeuwJg3eDKpi-9R-ky0MBmT-Q","iv":"QgMH0868PnBksagT","keyId":"6e779941253d0cf0d06bd4b6"}}',
  revision: '14666c3a89863351d788bd2d97a8f66527de52d2aecdd92fb21cd2df4b8d5232',
  value: { accessToken: 'old-fixture-access-token', refreshToken: 'old-fixture-refresh-token' },
};

describe('the old-format fixture', () => {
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
