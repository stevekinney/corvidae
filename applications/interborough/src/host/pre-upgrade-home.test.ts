/**
 * COR-3223: the pre-upgrade home fixture checks itself. Its writer is pinned (the bytes of every
 * stored secret are fixed by digest), the current store reads what the pinned writer wrote, and a
 * pointer that is wrong in the old format's terms fails the fixture's own check, so a home test
 * can never start from a home that only looks signed in.
 */
import { importEncryptionKey, sha256HexSync } from '@lostgradient/cryptography';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { homeCredentialsOver } from './home-credentials.test-support.ts';
import {
  ACCOUNT,
  checkSeededHome,
  HOME_KEY,
  keyIdOf,
  OTHER_KEY,
  PLAN_RECORD,
  planSecrets,
  POINTER,
  sealedText,
  secretNameOf,
  STORE_KEYS,
  writeBaseHome,
  writeCredentials,
} from './pre-upgrade-home.test-support.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';
import { createWorkspaceSecrets } from './workspace-secrets.ts';

/**
 * The digest of each stored text, by store key, as the old format produced it at `2840f3e1fb`.
 * A change to the writer in the support file changes these and fails here, loudly, before any
 * home test can pass on a different format.
 */
const PINNED_DIGESTS = {
  [STORE_KEYS.pointer]: '7f99a56027e4f934bafec552297945667af50e48768ec1a88fe6caa2d0858e7a',
  [STORE_KEYS.host]: '2b3a051f41e992cbfcc119b92e8abb5c777da125970273697caafb534959067b',
  [STORE_KEYS.account]: '91e8f2f4236ea0a77e52a54f0587ff52ef2ee5f2fefde5afead2382a1964af0a',
};

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function seededDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-pre-upgrade-unit-'));
  directories.push(directory);
  await writeBaseHome({
    directory,
    kind: 'plan-and-key',
    keyEndpointBaseURL: 'http://127.0.0.1:9/v1',
  });
  await writeCredentials(directory, 'plan-and-key');
  return directory;
}

describe('the pinned writer', () => {
  test('fixes the bytes of every stored secret, and names them as the store does', async () => {
    const secrets = await planSecrets();
    for (const [storeKey, digest] of Object.entries(PINNED_DIGESTS)) {
      expect(secrets.get(secretNameOf(storeKey)) ?? '').not.toBe('');
      expect(sha256HexSync(secrets.get(secretNameOf(storeKey)) ?? '')).toBe(digest);
      expect(secretNameOf(storeKey)).toBe(`chatgpt-sign-in-${sha256HexSync(storeKey)}`);
    }
    expect([...secrets.keys()].toSorted()).toEqual(
      Object.keys(PINNED_DIGESTS).map(secretNameOf).toSorted(),
    );
  });

  test('uses the key ids the cryptography package derives', async () => {
    expect(await keyIdOf(HOME_KEY.material)).toBe(HOME_KEY.keyId);
    expect(await keyIdOf(OTHER_KEY.material)).toBe(OTHER_KEY.keyId);
  });

  test('is read by the current store as the sign-in package’s own records', async () => {
    const home = memoryHome();
    for (const [name, text] of await planSecrets()) home.state.secrets.set(name, text);
    const store = homeCredentialsOver(home, {
      current: await importEncryptionKey(HOME_KEY.material),
    }).signInStore;

    const pointer = await store.read(STORE_KEYS.pointer);
    const account = await store.read(STORE_KEYS.account);
    const host = await store.read(STORE_KEYS.host);
    expect(pointer?.value).toEqual(POINTER);
    expect(account?.value).toEqual(PLAN_RECORD);
    expect(host?.value).toMatchObject({ hostId: ACCOUNT.hostId });
  });

  test('is replaced one record at a time: a write removes only the older record it supersedes', async () => {
    const home = memoryHome();
    const pinned = await planSecrets();
    for (const [name, text] of pinned) home.state.secrets.set(name, text);
    const store = homeCredentialsOver(home, {
      current: await importEncryptionKey(HOME_KEY.material),
    }).signInStore;
    const pointer = await store.read(STORE_KEYS.pointer);

    const written = await store.write(
      STORE_KEYS.pointer,
      { ...POINTER, signedOut: true },
      pointer?.revision,
    );

    expect(written.ok).toBe(true);
    // The superseded record is emptied, every other pinned secret is byte for byte what it was,
    // and the one new record sits beside them.
    for (const [name, text] of pinned)
      expect(home.state.secrets.get(name)).toBe(
        name === secretNameOf(STORE_KEYS.pointer) ? '' : text,
      );
    const added = [...home.state.secrets.keys()].filter((name) => !pinned.has(name));
    expect(added).toHaveLength(1);
    expect(added[0]).toStartWith('sealed-credential-');
    expect(home.state.versions.size).toBe(0);
    expect(home.state.configuration).toBeUndefined();
  });
});

describe('a superseded record in the shape the older store published it (COR-3248)', () => {
  /** A home whose older records are managed versions bound in the configuration. */
  async function publishedHome() {
    const home = memoryHome();
    const older = createWorkspaceSecrets(home.bungalow);
    for (const [name, text] of await planSecrets()) await older.write(name, text);
    const keys = { current: await importEncryptionKey(HOME_KEY.material) };
    const credentials = homeCredentialsOver(home, keys);
    // The older build's eyes: the committed binding, read the way it read it.
    const olderReads = (storeKey: string) => older.read(secretNameOf(storeKey));
    return { home, credentials, olderReads };
  }

  test('a renewal leaves the older build no retired refresh token', async () => {
    const { credentials, olderReads } = await publishedHome();
    const account = await credentials.signInStore.read(STORE_KEYS.account);
    expect(await olderReads(STORE_KEYS.account)).not.toBe('');

    await credentials.signInStore.write(STORE_KEYS.account, PLAN_RECORD, account?.revision);

    expect(await olderReads(STORE_KEYS.account)).toBe('');
    expect(await olderReads(STORE_KEYS.pointer)).not.toBe('');
  });

  test('keeps the sealed text of the older version on disk, which the binding no longer names', async () => {
    const { home, credentials } = await publishedHome();
    const secrets = await planSecrets();
    const pinned = secrets.get(secretNameOf(STORE_KEYS.account));
    if (pinned === undefined) throw new Error('the fixture holds no client record');
    const account = await credentials.signInStore.read(STORE_KEYS.account);

    await credentials.signInStore.write(STORE_KEYS.account, PLAN_RECORD, account?.revision);

    // Bungalow deletes no published version: what an older build reads changes, not what is kept.
    expect([...home.state.versions.values()]).toContain(pinned);
  });
});

describe('the fixture’s own check', () => {
  test('passes a seeded plan home', async () => {
    expect(await checkSeededHome(await seededDirectory())).toEqual([]);
  });

  test('fails a pointer that names a client with no record', async () => {
    const directory = await seededDirectory();
    await writeFile(
      join(directory, 'secrets', secretNameOf(STORE_KEYS.pointer)),
      await sealedText(STORE_KEYS.pointer, { version: 1, clientId: 'some-other-client' }, HOME_KEY),
    );

    const problems = await checkSeededHome(directory);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('names a client with no record');
  });

  test('fails a pointer with a version or a field the old format never wrote', async () => {
    const directory = await seededDirectory();
    await writeFile(
      join(directory, 'secrets', secretNameOf(STORE_KEYS.pointer)),
      await sealedText(
        STORE_KEYS.pointer,
        { version: 2, clientId: ACCOUNT.clientId, accountId: 'x' },
        HOME_KEY,
      ),
    );

    const problems = await checkSeededHome(directory);

    expect(problems).toContain('the pointer is not version 1');
    expect(problems.some((problem) => problem.includes('fields the old format did not'))).toBe(
      true,
    );
  });

  test('fails a plan sealed under a key the home does not hold', async () => {
    const directory = await seededDirectory();
    await writeCredentials(directory, 'inaccessible');

    expect(await checkSeededHome(directory)).toEqual([
      expect.stringContaining('does not open under the home'),
    ]);
  });
});
