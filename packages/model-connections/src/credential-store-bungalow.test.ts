import { inspect } from 'node:util';

import { BungalowLockedError, openLocalBungalow, type Bungalow } from '@lostgradient/bungalow';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { runCredentialStoreConformance } from './credential-store-testing.ts';
import {
  filesUnder,
  OLD_FIXTURE,
  oldFixtureKeys,
  useThrowawayHomes,
  valueOf,
} from './credential-store.test-support.ts';
import {
  createBungalowLegacyReader,
  createBungalowRecordStore,
  createSealedCredentialStore,
  CredentialStoreError,
  legacySecretName,
  type BungalowCredentialHome,
  type CredentialBinding,
  type SealedRecordStore,
} from './credential-store.ts';

const homes = useThrowawayHomes();

const OWNER = 'original-owner';
const binding = (ownerId = OWNER): CredentialBinding => ({
  ownerId,
  workspaceId: 'unset',
  provider: 'chatgpt',
  connectionId: 'account',
});
const keyOf = (workspaceId: string, ownerId = OWNER) => {
  const value = { ...binding(ownerId), workspaceId };
  return [
    'outbound-credentials',
    value.ownerId,
    value.workspaceId,
    value.provider,
    value.connectionId,
  ]
    .map(encodeURIComponent)
    .join(':');
};

/** A record store over a home that counts the writes it was asked for. */
function countingStore(home: BungalowCredentialHome) {
  const inner = createBungalowRecordStore(home);
  let writes = 0;
  const records: SealedRecordStore = {
    ...inner,
    write: (name, text, expected) => ((writes += 1), inner.write(name, text, expected)),
  };
  return { records, writes: () => writes };
}

function exposure(error: unknown): string {
  return inspect(error, { depth: Infinity, showHidden: true });
}

describe('conformance over a real local home (AC2)', () => {
  test('a writable local home conforms, including two writers on one revision', async () => {
    const home = await homes.open(homes.root());
    const { records, writes } = countingStore(home);
    const report = await runCredentialStoreConformance({
      records,
      seed: (name, text) => home.deploymentSecrets.write(name, text),
      writeCalls: writes,
    });

    expect(report.failed).toEqual([]);
    expect(report.passed).toContain('two-writers-one-revision');
    expect(report.passed).toContain('tombstone-wins-over-a-write-that-read-first');
  });

  test('a read-only handle of the same home reads and refuses every write before a store call', async () => {
    const root = homes.root();
    const writer = await homes.open(root);
    const reader = await openLocalBungalow({ name: 'credential-test', root, access: 'read' });
    const { records, writes } = countingStore(reader);
    expect(records.writable).toBe(false);
    expect(records.versioned).toBe(false);

    const report = await runCredentialStoreConformance({
      records,
      seed: (name, text) => writer.deploymentSecrets.write(name, text),
      writeCalls: writes,
    });
    reader.close();

    expect(report.failed).toEqual([]);
    expect(report.passed).toContain('write-refused-before-mutation');
  });

  test('a remote home is read-only for the store whatever its secrets hold', async () => {
    const home = await homes.open(homes.root());
    const remote: BungalowCredentialHome = {
      mode: 'remote',
      capabilities: { personalMachine: false },
      deploymentSecrets: {
        ...home.deploymentSecrets,
        writable: false,
        read: (key) => home.deploymentSecrets.read(key),
        write: () => Promise.reject(new Error('read-only')),
      },
      secretProvider: home.secretProvider,
      readConfiguration: () => home.readConfiguration(),
    };
    const { records, writes } = countingStore(remote);
    const report = await runCredentialStoreConformance({
      records,
      seed: (name, text) => home.deploymentSecrets.write(name, text),
      writeCalls: writes,
    });

    expect(records.writable).toBe(false);
    expect(report.failed).toEqual([]);
    expect(report.passed).toContain('write-refused-before-mutation');
  });

  test('two stores over one handle, each past its read of one revision, cannot both commit', async () => {
    const home = await homes.open(homes.root());
    const name = 'sealed-credential-adapter-race';
    await home.deploymentSecrets.write(name, 'seed');
    const gate = (() => {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    })();
    // Every read parks after it has looked, until both writers have been started.
    const parked: BungalowCredentialHome = {
      ...home,
      deploymentSecrets: {
        writable: home.deploymentSecrets.writable,
        write: (key, value) => home.deploymentSecrets.write(key, value),
        read: async (key) => {
          const text = await home.deploymentSecrets.read(key);
          await gate.promise;
          return text;
        },
      },
    };
    const first = createBungalowRecordStore(parked);
    const second = createBungalowRecordStore(parked);
    const seeded = await createBungalowRecordStore(home).read(name);
    const revision = seeded?.revision ?? '';

    const attempts = [first.write(name, 'left', revision), second.write(name, 'right', revision)];
    gate.release();
    const outcomes = await Promise.all(attempts);

    expect(outcomes.filter((outcome) => outcome.outcome === 'committed')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.outcome === 'conflict')).toHaveLength(1);
    const stored = await home.deploymentSecrets.read(name);
    expect(stored).toBe(outcomes[0]?.outcome === 'committed' ? 'left' : 'right');
  });

  test('a local home on a shared machine, or with unwritable secrets, is not versioned', async () => {
    const home = await homes.open(homes.root());
    const shared = {
      ...home,
      capabilities: { ...home.capabilities, personalMachine: false },
    } as BungalowCredentialHome;

    expect(createBungalowRecordStore(shared).versioned).toBe(false);
    expect(createBungalowRecordStore(home).versioned).toBe(true);
  });

  test('the exclusive home lock is what keeps a second writer out of the same root', async () => {
    const root = homes.root();
    await homes.open(root);

    const error = await openLocalBungalow({ name: 'credential-test', root }).then(
      (second: Bungalow) => (second.close(), undefined),
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(BungalowLockedError);
  });
});

describe('a real home through close and reopen (AC1)', () => {
  async function storeOn(home: Bungalow, options: { workspaceId?: string; legacy?: boolean } = {}) {
    const workspaceId = options.workspaceId ?? home.workspaceId;
    return createSealedCredentialStore({
      records: createBungalowRecordStore(home),
      keys: await oldFixtureKeys(),
      workspaceId,
      ...(options.legacy === true
        ? {
            legacy: createBungalowLegacyReader(home, {
              ownerId: OWNER,
              keyFor: () => OLD_FIXTURE.legacyKey,
            }),
          }
        : {}),
    });
  }

  test('a renewal survives the process reopening, with the secret file holding no plaintext', async () => {
    const root = homes.root();
    const first = await homes.open(root);
    const key = keyOf(first.workspaceId);
    const store = await storeOn(first);
    const created = await store.write(key, { accessToken: 'sentinel-access-1' }, undefined);
    const renewed = await store.write(
      key,
      { accessToken: 'sentinel-access-2', refreshToken: 'sentinel-refresh-2' },
      created.ok ? created.revision : undefined,
    );
    first.close();

    const second = await homes.open(root);
    const reopened = await storeOn(second);
    const read = await reopened.read(key);

    expect(renewed.ok).toBe(true);
    expect(read).toEqual({
      value: { accessToken: 'sentinel-access-2', refreshToken: 'sentinel-refresh-2' },
      revision: renewed.ok ? renewed.revision : '',
    });
    for (const file of filesUnder(root)) {
      expect(file.path).not.toContain('sentinel');
      expect(file.text).not.toContain('sentinel');
    }
  });

  test('a sign-out survives a restart and is not undone by the old record or a stale renewal', async () => {
    const root = homes.root();
    const first = await homes.open(root);
    const key = keyOf(first.workspaceId);
    await first.deploymentSecrets.write(OLD_FIXTURE.secretName, OLD_FIXTURE.text);
    const store = await storeOn(first, { legacy: true });
    const old = await store.read(key);
    const signedOut = await store.write(key, { state: 'revoked' }, old?.revision);
    first.close();

    const second = await homes.open(root);
    const reopened = await storeOn(second, { legacy: true });
    const read = await reopened.read(key);
    const stale = await reopened.write(key, { accessToken: 'sentinel-stale' }, old?.revision);

    expect(signedOut.ok).toBe(true);
    expect(read?.value).toEqual({ state: 'revoked' });
    expect(stale).toEqual({ ok: false, reason: 'conflict' });
    expect(await valueOf(reopened.read(key))).toEqual({ state: 'revoked' });
  });

  test('a mismatched workspace neither reads nor writes, and the stored sign-out stands', async () => {
    const root = homes.root();
    const first = await homes.open(root);
    const key = keyOf(first.workspaceId);
    const store = await storeOn(first);
    const created = await store.write(key, { state: 'active' }, undefined);
    await store.write(key, { state: 'revoked' }, created.ok ? created.revision : undefined);
    const workspaceId = first.workspaceId;
    first.close();

    // Bungalow itself refuses to reopen the root under another workspace.
    const reopenError = await rejectionOf(
      openLocalBungalow({ name: 'credential-test', root, workspaceId: 'another-workspace' }),
    );
    expect(reopenError).toBeInstanceOf(Error);

    const second = await homes.open(root);
    let legacyReads = 0;
    const foreign = createSealedCredentialStore({
      records: createBungalowRecordStore(second),
      keys: await oldFixtureKeys(),
      workspaceId: 'another-workspace',
      legacy: {
        ownerId: OWNER,
        keyFor: () => OLD_FIXTURE.legacyKey,
        read: () => ((legacyReads += 1), Promise.resolve(OLD_FIXTURE.text)),
      },
    });
    const refusals: unknown[] = [];
    for (const run of [
      () => foreign.read(key),
      () => foreign.write(key, { state: 'active' }, undefined),
    ])
      refusals.push(
        await run().then(
          () => undefined,
          (thrown: unknown) => thrown,
        ),
      );

    expect(refusals.map((error) => (error as CredentialStoreError).code)).toEqual([
      'workspace-mismatch',
      'workspace-mismatch',
    ]);
    expect(legacyReads).toBe(0);
    const standing = await storeOn(second);
    expect(await valueOf(standing.read(keyOf(workspaceId)))).toEqual({ state: 'revoked' });
  });

  test('an old fixture opens with no new sign-in and no rewrite, bound or not', async () => {
    const root = homes.root();
    const first = await homes.open(root);
    const key = keyOf(first.workspaceId);
    const name = legacySecretName(OLD_FIXTURE.legacyKey);
    expect(name).toBe(OLD_FIXTURE.secretName);
    await first.deploymentSecrets.write(name, OLD_FIXTURE.text);
    const before = filesUnder(root).filter((file) => file.path !== 'lock');

    const reader = await storeOn(first, { legacy: true });
    const read = await reader.read(key);
    const after = filesUnder(root).filter((file) => file.path !== 'lock');

    expect(read).toEqual({ value: OLD_FIXTURE.value, revision: `legacy:${OLD_FIXTURE.revision}` });
    expect(after).toEqual(before);
    first.close();

    // Reopened, the same unbound fixture still opens.
    const second = await homes.open(root);
    const reopened = await storeOn(second, { legacy: true });
    expect(await valueOf(reopened.read(key))).toEqual(OLD_FIXTURE.value);
  });

  test('an old fixture the application bound through the configuration opens, and a damaged binding is refused', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    const key = keyOf(home.workspaceId);
    const name = legacySecretName(OLD_FIXTURE.legacyKey);
    // What the application's publish did: a prepared version, bound by a committed configuration.
    const operation = await home.secretProvider.prepare({
      operationId: 'fixture-operation',
      key: name,
      value: OLD_FIXTURE.text,
      expectedRevision: null,
      requestDigest: 'ab'.repeat(32),
    });
    await home.secretProvider.transitionOperation('fixture-operation', {
      from: 'prepared',
      to: 'publishing',
    });
    const configuration = `${JSON.stringify({ secretBindings: { [name]: operation.reference.serialized } })}\n`;
    expect(await home.writeConfiguration(configuration, { expectedRevision: null })).toEqual({
      outcome: 'committed',
    });
    await home.secretProvider.transitionOperation('fixture-operation', {
      from: 'publishing',
      to: 'published',
    });

    const bound = await storeOn(home, { legacy: true });
    const read = await bound.read(key);
    expect(read).toEqual({ value: OLD_FIXTURE.value, revision: `legacy:${OLD_FIXTURE.revision}` });

    const snapshot = await home.readConfiguration();
    await home.writeConfiguration(`${JSON.stringify({ secretBindings: { [name]: 7 } })}\n`, {
      expectedRevision: snapshot.revision,
    });
    const error = await bound.read(key).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect(exposure(error)).not.toContain('old-fixture');
  });

  test('the first write over an old fixture leaves the old file as it was and shadows it', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    const key = keyOf(home.workspaceId);
    await home.deploymentSecrets.write(OLD_FIXTURE.secretName, OLD_FIXTURE.text);
    const store = await storeOn(home, { legacy: true });
    const old = await store.read(key);

    const written = await store.write(key, { accessToken: 'sentinel-new' }, old?.revision);

    expect(written.ok).toBe(true);
    expect(await home.deploymentSecrets.read(OLD_FIXTURE.secretName)).toBe(OLD_FIXTURE.text);
    expect(await valueOf(store.read(key))).toEqual({ accessToken: 'sentinel-new' });
  });

  test('a record of another owner placed under this owner name never opens', async () => {
    const home = await homes.open(homes.root());
    const store = await storeOn(home);
    const a = keyOf(home.workspaceId, 'owner-a');
    const b = keyOf(home.workspaceId, 'owner-b');
    await store.write(a, { accessToken: 'sentinel-a' }, undefined);
    await store.write(b, { accessToken: 'sentinel-b' }, undefined);
    const names = await Promise.all(
      ['owner-a', 'owner-b'].map(async (owner) => {
        const { credentialSecretName } = await import('./credential-store.ts');
        return credentialSecretName({ ...binding(owner), workspaceId: home.workspaceId });
      }),
    );
    const copied = await home.deploymentSecrets.read(names[0] ?? '');
    await home.deploymentSecrets.write(names[1] ?? '', copied ?? '');

    expect(await valueOf(store.read(b))).toBeNull();
    expect(await valueOf(store.read(a))).toEqual({ accessToken: 'sentinel-a' });
  });
});

describe('what reaches disk and diagnostics (AC3)', () => {
  test('no sentinel token, refresh token or verifier appears in a file, a name, or an error', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    const keys = { current: await generateEncryptionKey() };
    const store = createSealedCredentialStore({
      records: createBungalowRecordStore(home),
      keys,
      workspaceId: home.workspaceId,
    });
    const key = keyOf(home.workspaceId);
    const sentinels = ['sentinel-access-token', 'sentinel-refresh-token', 'sentinel-pkce-verifier'];
    await store.savePending('state-1', { verifier: sentinels[2] }, Date.now() + 60_000);
    const created = await store.write(
      key,
      { accessToken: sentinels[0], refreshToken: sentinels[1] },
      undefined,
    );
    await store.write(
      key,
      { accessToken: `${sentinels[0]}-2` },
      created.ok ? created.revision : undefined,
    );

    // A wrong key and a refused write are the failures a host would log.
    const wrongKey = createSealedCredentialStore({
      records: createBungalowRecordStore(home),
      keys: { current: await generateEncryptionKey() },
      workspaceId: home.workspaceId,
    });
    const unreadable = await wrongKey.read(key);
    const refusal = await createSealedCredentialStore({
      records: { ...createBungalowRecordStore(home), writable: false, versioned: false },
      keys,
      workspaceId: home.workspaceId,
    })
      .write(key, { accessToken: sentinels[0] }, undefined)
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

    const diagnostics = `${exposure(unreadable)}${exposure(refusal)}${exposure(store)}`;
    for (const sentinel of sentinels) {
      expect(diagnostics).not.toContain(sentinel);
      for (const file of filesUnder(root)) {
        expect(file.path).not.toContain(sentinel);
        expect(file.text).not.toContain(sentinel);
      }
    }
    expect(
      filesUnder(root).some((file) => file.path.startsWith('secrets/sealed-credential-')),
    ).toBe(true);
    // The pending verifier is still held in memory, once.
    expect(await store.takePending('state-1')).toEqual({ verifier: sentinels[2] });
    expect(await store.takePending('state-1')).toBeUndefined();
  });
});
