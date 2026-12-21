import { createOutboundCredentials } from '@lostgradient/credentials/outbound';
import { generateEncryptionKey, sha256HexSync } from '@lostgradient/cryptography';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import {
  createFakeRecordStore,
  runCredentialStoreConformance,
  type FakeRecordStoreMode,
} from './credential-store-testing.ts';
import { OLD_FIXTURE, oldFixtureKeys, textOf, valueOf } from './credential-store.test-support.ts';
import {
  createSealedCredentialStore,
  credentialSecretName,
  CredentialStoreError,
  legacySecretName,
  MAXIMUM_RECORD_CHARACTERS,
  parseCredentialKey,
  sealRecord,
  translateChatgptSignInRecord,
  type CredentialBinding,
  type LegacyCredentialAccess,
  type SealedRecordStore,
} from './credential-store.ts';

const WORKSPACE = 'workspace-1';
const binding = (ownerId: string): CredentialBinding => ({
  ownerId,
  workspaceId: WORKSPACE,
  provider: 'provider-1',
  connectionId: 'connection-1',
});
const keyOf = (value: CredentialBinding) =>
  ['outbound-credentials', value.ownerId, value.workspaceId, value.provider, value.connectionId]
    .map(encodeURIComponent)
    .join(':');

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

describe('conformance, run unchanged against each kind of record store (AC2)', () => {
  const modes: readonly FakeRecordStoreMode[] = ['versioned', 'read-only', 'unversioned'];
  for (const mode of modes) {
    test(`a ${mode} fake conforms`, async () => {
      const fake = createFakeRecordStore(mode);
      const report = await runCredentialStoreConformance(fake);

      expect(report.failed).toEqual([]);
      // A refusing store runs the refusal case and none of the write cases, and a writer runs those.
      expect(report.passed.includes('write-refused-before-mutation')).toBe(mode !== 'versioned');
      expect(report.passed.includes('two-writers-one-revision')).toBe(mode === 'versioned');
      expect(report.passed).toContain('other-owner-cannot-substitute');
      expect(report.passed).toContain('damaged-record-truncated');
    });
  }

  test('a store that claims a conditional write and has none fails the write guarantees', async () => {
    const honest = createFakeRecordStore('unversioned');
    const lying: SealedRecordStore = { ...honest.records, versioned: true };
    const report = await runCredentialStoreConformance({
      records: lying,
      seed: honest.seed,
      writeCalls: honest.writeCalls,
    });

    const ids = report.failed.map((failure) => failure.id);
    // Sequential stale writes still lose to the store's own read; only the race gets through.
    expect(ids).toEqual(['two-writers-one-revision']);
  });

  test('a store that writes although it says it is read-only fails the refusal case', async () => {
    const readOnly = createFakeRecordStore('read-only');
    let reached = 0;
    const careless: SealedRecordStore = {
      ...readOnly.records,
      write: () => {
        reached += 1;
        return Promise.resolve({ outcome: 'committed', revision: 'x' });
      },
    };
    // The credential store must refuse before this is reached; the suite counts calls on the subject.
    const report = await runCredentialStoreConformance({
      records: careless,
      seed: readOnly.seed,
      writeCalls: () => reached,
    });

    expect(report.failed).toEqual([]);
    expect(reached).toBe(0);
  });
});

describe('the store over a versioned record store', () => {
  async function setup(options: { legacy?: LegacyCredentialAccess } = {}) {
    const fake = createFakeRecordStore('versioned');
    const keys = { current: await generateEncryptionKey() };
    const store = createSealedCredentialStore({
      records: fake.records,
      keys,
      workspaceId: WORKSPACE,
      ...options,
    });
    return { fake, keys, store };
  }

  test('writes a sealed version 2 record under the derived name and never the plaintext', async () => {
    const { fake, store } = await setup();
    const key = keyOf(binding('owner-1'));
    const written = await store.write(key, { token: 'sentinel-store-token' }, undefined);

    expect(written.ok).toBe(true);
    expect(fake.texts()).toHaveLength(1);
    expect(fake.texts()[0]).not.toContain('sentinel-store-token');
    expect(await fake.records.read(credentialSecretName(binding('owner-1')))).toBeDefined();
    expect(await store.read(key)).toEqual({
      value: { token: 'sentinel-store-token' },
      revision: written.ok ? written.revision : '',
    });
  });

  test('equal provider and connection under two owners are two credentials', async () => {
    const { store } = await setup();
    await store.write(keyOf(binding('owner-a')), { token: 'sentinel-a' }, undefined);
    await store.write(keyOf(binding('owner-b')), { token: 'sentinel-b' }, undefined);

    expect(await valueOf(store.read(keyOf(binding('owner-a'))))).toEqual({ token: 'sentinel-a' });
    expect(await valueOf(store.read(keyOf(binding('owner-b'))))).toEqual({ token: 'sentinel-b' });
    expect(await store.read(keyOf(binding('owner-c')))).toBeUndefined();
  });

  test('refuses a key that is not a connection key, or names another workspace, without a store call', async () => {
    const { fake, store } = await setup();
    let reads = 0;
    const counting = createSealedCredentialStore({
      records: { ...fake.records, read: (name) => ((reads += 1), fake.records.read(name)) },
      keys: { current: await generateEncryptionKey() },
      workspaceId: WORKSPACE,
    });
    const foreign = keyOf({ ...binding('owner-1'), workspaceId: 'workspace-2' });

    const codes: string[] = [];
    for (const key of ['account', foreign]) {
      for (const run of [() => counting.read(key), () => counting.write(key, 1, undefined)]) {
        const error = await run().then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        codes.push(error instanceof CredentialStoreError ? error.code : 'none');
      }
    }

    expect(codes).toEqual([
      'invalid-key',
      'invalid-key',
      'workspace-mismatch',
      'workspace-mismatch',
    ]);
    expect(reads).toBe(0);
    expect(fake.writeCalls()).toBe(0);
    expect(await store.read(keyOf(binding('owner-1')))).toBeUndefined();
  });

  test('refuses a value that is not JSON before any store call', async () => {
    const { fake, store } = await setup();
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;

    for (const value of [undefined, () => 1, cycle, 10n, Symbol('x')]) {
      const error = await store.write(keyOf(binding('owner-1')), value, undefined).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(CredentialStoreError);
      expect((error as CredentialStoreError).code).toBe('invalid-value');
    }
    expect(fake.writeCalls()).toBe(0);
    expect(fake.texts()).toEqual([]);
  });

  test('refuses a value whose sealed record would pass the size cap, before any store call', async () => {
    const { fake, store } = await setup();
    const huge = { token: 'x'.repeat(MAXIMUM_RECORD_CHARACTERS) };

    const error = await rejectionOf(store.write(keyOf(binding('owner-1')), huge, undefined));

    expect((error as CredentialStoreError).code).toBe('record-too-large');
    expect(fake.writeCalls()).toBe(0);
    expect(fake.texts()).toEqual([]);
  });

  test('snapshots the value and the revision before its first await', async () => {
    const { fake, keys } = await setup();
    const gate = deferred();
    const entered = deferred();
    const parked: SealedRecordStore = {
      ...fake.records,
      read: async (name) => {
        entered.resolve();
        await gate.promise;
        return fake.records.read(name);
      },
    };
    const store = createSealedCredentialStore({ records: parked, keys, workspaceId: WORKSPACE });
    const value = { token: 'before', nested: { list: [1] } };

    const pending = store.write(keyOf(binding('owner-1')), value, undefined);
    await entered.promise;
    // The caller changes its object while the write is parked on its first read.
    value.token = 'after';
    value.nested.list.push(2);
    gate.resolve();
    const result = await pending;
    expect(result.ok).toBe(true);

    const read = await createSealedCredentialStore({
      records: fake.records,
      keys,
      workspaceId: WORKSPACE,
    }).read(keyOf(binding('owner-1')));
    expect(read?.value).toEqual({ token: 'before', nested: { list: [1] } });
  });

  test('never overwrites a record of a newer version, and leaves it as it was', async () => {
    const { fake, keys, store } = await setup();
    const owner = binding('owner-1');
    const sealed = await sealRecord(owner, '1', keys);
    const future = sealed.replace('"version":2', '"version":3');
    expect(future).not.toBe(sealed);
    await fake.seed(credentialSecretName(owner), future);
    const standing = await fake.records.read(credentialSecretName(owner));
    const revision = standing?.revision;

    const error = await store.write(keyOf(owner), { token: 'x' }, revision).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect((error as CredentialStoreError).code).toBe('unsupported-version');
    expect(await textOf(fake.records.read(credentialSecretName(owner)))).toBe(future);
    expect(fake.writeCalls()).toBe(0);
    // It still reads as unreadable, never as a value.
    expect(await valueOf(store.read(keyOf(owner)))).toBeNull();
  });

  test('a damaged record reads unreadable and can be replaced on its revision', async () => {
    const { fake, store } = await setup();
    const owner = binding('owner-1');
    await fake.seed(credentialSecretName(owner), 'not json');
    const read = await store.read(keyOf(owner));

    expect(read?.value).toBeNull();
    const replaced = await store.write(keyOf(owner), { token: 'new' }, read?.revision);
    expect(replaced.ok).toBe(true);
    expect(await valueOf(store.read(keyOf(owner)))).toEqual({ token: 'new' });
  });

  test('a pending sign-in is single-use, expires, is copied, and never reaches the record store', async () => {
    const clock = { time: 1_000 };
    const fake = createFakeRecordStore('versioned');
    const store = createSealedCredentialStore({
      records: fake.records,
      keys: { current: await generateEncryptionKey() },
      workspaceId: WORKSPACE,
      now: () => clock.time,
    });
    const verifier = { verifier: 'sentinel-verifier' };
    await store.savePending('live', verifier, 5_000);
    await store.savePending('late', { verifier: 'w' }, 2_000);
    verifier.verifier = 'changed';
    clock.time = 2_000;

    expect(await store.takePending('live')).toEqual({ verifier: 'sentinel-verifier' });
    expect(await store.takePending('live')).toBeUndefined();
    expect(await store.takePending('late')).toBeUndefined();
    expect(await store.takePending('unknown')).toBeUndefined();
    expect(fake.texts()).toEqual([]);
    expect(fake.writeCalls()).toBe(0);
  });
});

describe('the legacy fallback (AC1, AC3)', () => {
  const owner = binding('original-owner');
  const legacyKey = OLD_FIXTURE.legacyKey;

  async function setup(
    options: { provider?: string; connectionId?: string; writerQuiesced?: boolean } = {},
  ) {
    const fake = createFakeRecordStore('versioned');
    const legacyReads: string[] = [];
    const legacyTexts = new Map<string, string>([[OLD_FIXTURE.secretName, OLD_FIXTURE.text]]);
    const legacy: LegacyCredentialAccess = {
      ownerId: owner.ownerId,
      provider: options.provider ?? owner.provider,
      connectionId: options.connectionId ?? owner.connectionId,
      legacyKey,
      writerQuiesced: options.writerQuiesced ?? true,
      read: (name) => {
        legacyReads.push(name);
        return Promise.resolve(legacyTexts.get(name));
      },
    };
    const store = createSealedCredentialStore({
      records: fake.records,
      keys: await oldFixtureKeys(),
      workspaceId: WORKSPACE,
      legacy,
    });
    return { fake, legacyReads, legacyTexts, store };
  }

  test('opens the old fixture for the trusted owner with no write and the old text unchanged', async () => {
    const { fake, legacyReads, legacyTexts, store } = await setup();
    const read = await store.read(keyOf(owner));

    expect(read).toEqual({ value: OLD_FIXTURE.value, revision: `legacy:${OLD_FIXTURE.revision}` });
    expect(legacyReads).toEqual([legacySecretName(legacyKey)]);
    expect(fake.writeCalls()).toBe(0);
    expect(legacyTexts.get(OLD_FIXTURE.secretName)).toBe(OLD_FIXTURE.text);
  });

  test('another owner with the same provider and connection causes zero legacy reads', async () => {
    const { legacyReads, store } = await setup();

    expect(await store.read(keyOf(binding('another-owner')))).toBeUndefined();
    expect(
      await store.write(
        keyOf(binding('another-owner')),
        { t: 1 },
        `legacy:${OLD_FIXTURE.revision}`,
      ),
    ).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(legacyReads).toEqual([]);
  });

  test('another provider or connection of the same owner causes zero legacy reads and no fallback', async () => {
    const { legacyReads, store } = await setup();
    const otherProvider = keyOf({ ...owner, provider: 'another-provider' });
    const otherConnection = keyOf({ ...owner, connectionId: 'another-connection' });

    expect(await store.read(otherProvider)).toBeUndefined();
    expect(await store.read(otherConnection)).toBeUndefined();
    // Not a legacy connection, so a create is not held back by the older writer either.
    const { store: strict } = await setup({ writerQuiesced: false });
    const created = await strict.write(otherProvider, { t: 1 }, undefined);
    expect(created.ok).toBe(true);
    expect(legacyReads).toEqual([]);
  });

  test('without the attestation that the old writer is quiet, the first write refuses and the old record stays readable', async () => {
    const { fake, legacyReads, legacyTexts, store } = await setup({ writerQuiesced: false });
    const old = await store.read(keyOf(owner));
    // The old application store publishes a newer record after the revision was read.
    const newer = `${OLD_FIXTURE.text} `;
    legacyTexts.set(OLD_FIXTURE.secretName, newer);
    const readsBefore = legacyReads.length;

    const error = await rejectionOf(
      store.write(keyOf(owner), { accessToken: 'new' }, old?.revision),
    );

    expect((error as CredentialStoreError).code).toBe('legacy-writer-active');
    expect(fake.writeCalls()).toBe(0);
    expect(legacyReads.length).toBe(readsBefore);
    expect(fake.texts()).toEqual([]);
    // The newer old record is what a read still returns: nothing shadows it.
    const after = await store.read(keyOf(owner));
    expect(after?.revision).toBe(`legacy:${sha256HexSync(newer)}`);
    expect(after?.value).toEqual(OLD_FIXTURE.value);
  });

  test('an old record that cannot be opened reads unreadable, never as another value', async () => {
    const { legacyTexts, store } = await setup();
    legacyTexts.set(OLD_FIXTURE.secretName, OLD_FIXTURE.text.slice(0, 120));

    expect(await store.read(keyOf(owner))).toEqual({
      value: null,
      revision: expect.stringMatching(/^legacy:[0-9a-f]{64}$/),
    });
  });

  test('the first write names the old revision, creates a new record, and leaves the old text alone', async () => {
    const { fake, legacyTexts, store } = await setup();
    const old = await store.read(keyOf(owner));
    const written = await store.write(keyOf(owner), { accessToken: 'renewed' }, old?.revision);

    expect(written.ok).toBe(true);
    expect(legacyTexts.get(OLD_FIXTURE.secretName)).toBe(OLD_FIXTURE.text);
    expect(fake.writeCalls()).toBe(1);
    expect(await valueOf(store.read(keyOf(owner)))).toEqual({ accessToken: 'renewed' });
    // A second writer holding the old revision lost: the new record is the standing one.
    expect(await store.write(keyOf(owner), { accessToken: 'stale' }, old?.revision)).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(await valueOf(store.read(keyOf(owner)))).toEqual({ accessToken: 'renewed' });
  });

  test('a sign-out written over the old record shadows it for every later read', async () => {
    const { store } = await setup();
    const old = await store.read(keyOf(owner));
    const revoked = await store.write(keyOf(owner), { state: 'revoked' }, old?.revision);

    expect(revoked.ok).toBe(true);
    expect(await valueOf(store.read(keyOf(owner)))).toEqual({ state: 'revoked' });
  });

  test('a create that expects no record loses to an old record that exists', async () => {
    const { fake, store } = await setup();

    expect(await store.write(keyOf(owner), { t: 1 }, undefined)).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(fake.writeCalls()).toBe(0);
  });

  test('an old record that changed between the read and the write conflicts', async () => {
    const { fake, legacyTexts, store } = await setup();
    const old = await store.read(keyOf(owner));
    legacyTexts.set(OLD_FIXTURE.secretName, `${OLD_FIXTURE.text} `);

    expect(await store.write(keyOf(owner), { t: 1 }, old?.revision)).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(fake.writeCalls()).toBe(0);
  });

  test('two writers on the old revision cannot both commit', async () => {
    const { store } = await setup();
    const old = await store.read(keyOf(owner));
    const results = await Promise.all([
      store.write(keyOf(owner), { who: 'left' }, old?.revision),
      store.write(keyOf(owner), { who: 'right' }, old?.revision),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
  });
});

describe('a store that cannot write refuses before anything is read or sealed (AC2)', () => {
  for (const mode of ['read-only', 'unversioned'] as const) {
    test(`${mode}: no read, no seal, no write`, async () => {
      const fake = createFakeRecordStore(mode);
      let reads = 0;
      const store = createSealedCredentialStore({
        records: { ...fake.records, read: (name) => ((reads += 1), fake.records.read(name)) },
        keys: { current: await generateEncryptionKey() },
        workspaceId: WORKSPACE,
      });

      const error = await store
        .write(keyOf(binding('owner-1')), { token: 'sentinel-refused' }, undefined)
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        );

      expect((error as CredentialStoreError).code).toBe(mode);
      expect(String(error)).not.toContain('sentinel-refused');
      expect(reads).toBe(0);
      expect(fake.writeCalls()).toBe(0);
      expect(fake.texts()).toEqual([]);
    });
  }
});

describe('the outbound credential service over the store (AC2)', () => {
  const scope = {
    ownerId: 'owner-1',
    workspaceId: WORKSPACE,
    provider: 'provider-1',
    connectionId: 'connection-1',
  };

  async function setup(refresh?: Parameters<typeof createOutboundCredentials>[0]['refresh']) {
    const fake = createFakeRecordStore('versioned');
    const sealed = createSealedCredentialStore({
      records: fake.records,
      keys: { current: await generateEncryptionKey() },
      workspaceId: WORKSPACE,
    });
    const keysSeen: string[] = [];
    const store = {
      read: (key: string) => (keysSeen.push(key), sealed.read(key)),
      write: sealed.write,
    };
    const clock = { time: 1_000_000 };
    const outbound = createOutboundCredentials({
      store,
      resolveGrant: () => Promise.resolve({ ...scope }),
      ...(refresh === undefined ? {} : { refresh }),
      now: () => clock.time,
      refreshSkewMilliseconds: 0,
    });
    return { fake, keysSeen, outbound, clock };
  }

  test('the keys the outbound service passes are connection keys that bind the whole scope', async () => {
    const { keysSeen, outbound } = await setup();
    await outbound.save(scope, { secret: 'sentinel-outbound' });
    const used = await outbound.withCredential(scope, async (secret) => secret.length);

    expect(used).toEqual({ ok: true, value: 'sentinel-outbound'.length });
    expect(keysSeen.length).toBeGreaterThan(0);
    for (const key of keysSeen) expect(parseCredentialKey(key)).toEqual(scope);
  });

  test('a revocation during a refresh wins: the renewal never replaces the tombstone', async () => {
    const entered = deferred();
    const release = deferred();
    let renewals = 0;
    const { outbound, clock } = await setup(async () => {
      renewals += 1;
      entered.resolve();
      await release.promise;
      return {
        secret: 'sentinel-renewed',
        refreshSecret: 'sentinel-refresh-2',
        expiresAt: clock.time + 10_000,
      };
    });
    await outbound.save(scope, {
      secret: 'sentinel-old',
      refreshSecret: 'sentinel-refresh-1',
      expiresAt: clock.time - 1,
    });
    let used = 0;

    const call = outbound.withCredential(scope, async () => {
      used += 1;
    });
    await entered.promise;
    const revoked = await outbound.revoke(scope);
    release.resolve();
    const result = await call;

    expect(revoked.ok).toBe(true);
    expect(renewals).toBe(1);
    expect(result).toEqual({ ok: false, code: 'revoked', retryable: false });
    expect(used).toBe(0);
    expect(await outbound.status(scope)).toMatchObject({ ok: true, value: { state: 'revoked' } });
  });

  test('two renewals racing one revision commit once, and the loser adopts the winner', async () => {
    const entered = [deferred(), deferred()];
    const release = deferred();
    let count = 0;
    const { outbound, clock } = await setup(async () => {
      const turn = count;
      count += 1;
      entered[turn]?.resolve();
      await release.promise;
      return {
        secret: `sentinel-renewed-${turn}`,
        refreshSecret: 'r',
        expiresAt: clock.time + 10_000,
      };
    });
    await outbound.save(scope, { secret: 'old', refreshSecret: 'r', expiresAt: clock.time - 1 });
    // Two outbound services over one store would each refresh; one service shares the flight.
    const seen: string[] = [];
    const first = outbound.withCredential(scope, async (secret) => void seen.push(secret));
    const second = outbound.withCredential(scope, async (secret) => void seen.push(secret));
    await entered[0]?.promise;
    release.resolve();
    await Promise.all([first, second]);

    expect(count).toBe(1);
    expect(seen).toEqual(['sentinel-renewed-0', 'sentinel-renewed-0']);
  });
});

describe('translating the application sign-in record (AC1)', () => {
  const tokens = { accessToken: 'a-token', refreshToken: 'r-token', expiresAt: 7_000 };

  test('nested tokens become active material that keeps its expiry', () => {
    expect(translateChatgptSignInRecord({ ...OLD_FIXTURE.value, tokens })).toEqual({
      version: 1,
      state: 'active',
      material: { secret: 'a-token', refreshSecret: 'r-token', expiresAt: 7_000 },
    });
  });

  test('a signed-out record, or any shape that is not a signed-in record, is never active', () => {
    for (const value of [
      { ...OLD_FIXTURE.value, tokens: null },
      { accessToken: 'flat', refreshToken: 'flat' },
      { tokens: { ...tokens, accessToken: '' } },
      { tokens: { ...tokens, refreshToken: 7 } },
      { tokens: { ...tokens, expiresAt: Number.NaN } },
      { tokens: { accessToken: 'a-token', refreshToken: 'r-token' } },
      null,
      'text',
    ])
      expect(translateChatgptSignInRecord(value), JSON.stringify(value)).toBeUndefined();
  });
});
