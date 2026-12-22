import { inspect } from 'node:util';

import { BungalowLockedError, openLocalBungalow, type Bungalow } from '@lostgradient/bungalow';
import { createOutboundCredentials } from '@lostgradient/credentials/outbound';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { runCredentialStoreConformance } from './credential-store-testing.ts';
import {
  filesUnder,
  OLD_FIXTURE,
  oldFixtureKeys,
  oldRecordText,
  useThrowawayHomes,
  valueOf,
} from './credential-store.test-support.ts';
import {
  createBungalowLegacyReader,
  createBungalowRecordStore,
  createSealedCredentialStore,
  createWriteSerializer,
  CredentialStoreError,
  legacySecretName,
  translateChatgptSignInRecord,
  type BungalowCredentialHome,
  type CredentialBinding,
  type SealedRecordStore,
  type WriteSerializer,
} from './credential-store.ts';

const homes = useThrowawayHomes();

describe('the Bungalow adapters without a home (COR-3240)', () => {
  // A host that loads Bungalow optionally and finds it absent has no home to pass.
  const absent = undefined as unknown as BungalowCredentialHome;

  test('refuse at construction, naming the package that opens a home', () => {
    for (const build of [
      () => createBungalowRecordStore(absent),
      () => createBungalowLegacyReader(absent, LEGACY),
    ]) {
      expect(build).toThrow(
        'This adapter needs an open home from the optional @lostgradient/bungalow package. Install it and pass the home it opens.',
      );
    }
  });
});

const OWNER = 'original-owner';
/** The one connection the old fixture held, with the host's attestation that the old store is quiet. */
const LEGACY = {
  ownerId: OWNER,
  provider: 'chatgpt',
  connectionId: 'account',
  legacyKey: OLD_FIXTURE.legacyKey,
  writerQuiesced: true,
};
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

/** The one serializer a host holds per open home: the tests keep it beside the home. */
const serializers = new WeakMap<object, WriteSerializer>();
function serializerOf(home: object): WriteSerializer {
  const existing = serializers.get(home);
  if (existing !== undefined) return existing;
  const created = createWriteSerializer();
  serializers.set(home, created);
  return created;
}

/** The record store over a home, with the home's one serializer. */
function recordsOver(home: BungalowCredentialHome) {
  return createBungalowRecordStore(home, {
    serializer: serializerOf(home),
    exclusiveHomeLock: true,
  });
}

/** A record store over a home that counts the writes it was asked for. */
function countingStore(home: BungalowCredentialHome) {
  const inner = recordsOver(home);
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
      capabilities: { personalMachine: false, sharedBetweenInstances: true },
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
    // Every read parks after it has looked, until both writers have been started. The two stores
    // sit over two different wrapper objects of one home, so no object identity can be what keeps
    // them apart: only the serializer the host shares.
    const wrapper = (): BungalowCredentialHome => ({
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
    });
    const serializer = createWriteSerializer();
    const first = createBungalowRecordStore(wrapper(), { serializer, exclusiveHomeLock: true });
    const second = createBungalowRecordStore(wrapper(), { serializer, exclusiveHomeLock: true });
    const seeded = await recordsOver(home).read(name);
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

    expect(recordsOver(shared).versioned).toBe(false);
    expect(recordsOver(home).versioned).toBe(true);
  });

  test('a home with no serializer from the host is writable but not versioned, and refuses before any mutation', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    const records = createBungalowRecordStore(home);
    const store = createSealedCredentialStore({
      records,
      keys: await oldFixtureKeys(),
      workspaceId: home.workspaceId,
    });

    expect(records.writable).toBe(true);
    expect(records.versioned).toBe(false);
    const refusal = await rejectionOf(
      store.write(keyOf(home.workspaceId), { accessToken: 'sentinel-x' }, undefined),
    );
    expect((refusal as CredentialStoreError).code).toBe('unversioned');
    expect(filesUnder(root).filter((file) => file.path.includes('sealed-credential'))).toEqual([]);
    // A direct caller is refused too, rather than being handed a lost race.
    expect(
      await rejectionOf(records.write('sealed-credential-direct', 'text', null)),
    ).toBeInstanceOf(Error);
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
      records: recordsOver(home),
      keys: await oldFixtureKeys(),
      workspaceId,
      ...(options.legacy === true
        ? {
            legacy: createBungalowLegacyReader(home, LEGACY),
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
      records: recordsOver(second),
      keys: await oldFixtureKeys(),
      workspaceId: 'another-workspace',
      legacy: {
        ...LEGACY,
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

describe('an old sign-in used through the outbound credential service (AC1)', () => {
  const scope = (workspaceId: string) => ({
    ownerId: OWNER,
    workspaceId,
    provider: 'chatgpt',
    connectionId: 'account',
  });

  /** The outbound service over a home with the old fixture, mapping the old value to outbound material. */
  async function outboundOver(
    home: Bungalow,
    options: {
      refresh?: () => Promise<{ secret: string; refreshSecret: string; expiresAt: number }>;
    } = {},
  ) {
    const counting = countingStore(home);
    const sealed = createSealedCredentialStore({
      records: counting.records,
      keys: await oldFixtureKeys(),
      workspaceId: home.workspaceId,
      legacy: createBungalowLegacyReader(home, {
        ...LEGACY,
        translate: translateChatgptSignInRecord,
      }),
    });
    const outbound = createOutboundCredentials({
      store: sealed,
      resolveGrant: (requested) => Promise.resolve(requested),
      ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
      now: () => 1_000,
      refreshSkewMilliseconds: 0,
    });
    return { outbound, writes: counting.writes };
  }

  test('a fresh old token is used with no new sign-in and no write', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    await home.deploymentSecrets.write(OLD_FIXTURE.secretName, OLD_FIXTURE.text);
    const before = filesUnder(root).filter((file) => file.path !== 'lock');
    const { outbound, writes } = await outboundOver(home);
    const seen: string[] = [];

    const result = await outbound.withCredential(scope(home.workspaceId), async (secret) => {
      seen.push(secret);
    });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(seen).toEqual([OLD_FIXTURE.value.tokens.accessToken]);
    expect(writes()).toBe(0);
    expect(filesUnder(root).filter((file) => file.path !== 'lock')).toEqual(before);
  });

  test('an expired old token renews once, leaves the old secret alone, and the renewal survives a reopen', async () => {
    const root = homes.root();
    const first = await homes.open(root);
    const expired = await oldRecordText({
      tokens: { ...OLD_FIXTURE.value.tokens, expiresAt: 500 },
    });
    await first.deploymentSecrets.write(OLD_FIXTURE.secretName, expired);
    const refreshed: string[] = [];
    const { outbound, writes } = await outboundOver(first, {
      refresh: async () => {
        refreshed.push('refresh');
        return {
          secret: 'sentinel-renewed-token',
          refreshSecret: 'sentinel-renewed-refresh',
          expiresAt: 9_000,
        };
      },
    });
    const used: string[] = [];

    const renewed = await outbound.withCredential(scope(first.workspaceId), async (secret) => {
      used.push(secret);
    });
    first.close();

    const second = await homes.open(root);
    const reopened = await outboundOver(second);
    const again = await reopened.outbound.withCredential(
      scope(second.workspaceId),
      async (secret) => {
        used.push(secret);
      },
    );

    expect(renewed).toEqual({ ok: true, value: undefined });
    expect(again).toEqual({ ok: true, value: undefined });
    expect(refreshed).toEqual(['refresh']);
    expect(writes()).toBe(1);
    expect(reopened.writes()).toBe(0);
    expect(used).toEqual(['sentinel-renewed-token', 'sentinel-renewed-token']);
    expect(await second.deploymentSecrets.read(OLD_FIXTURE.secretName)).toBe(expired);
  });

  test('a signed-out old record (tokens null) reads as not signed in, and a new sign-in replaces it', async () => {
    const home = await homes.open(homes.root());
    const signedOut = await oldRecordText({ tokens: null });
    await home.deploymentSecrets.write(OLD_FIXTURE.secretName, signedOut);
    const { outbound } = await outboundOver(home);

    expect(await outbound.withCredential(scope(home.workspaceId), async () => 'unused')).toEqual({
      ok: false,
      code: 'not-found',
      retryable: false,
    });
    const saved = await outbound.save(scope(home.workspaceId), { secret: 'sentinel-new-login' });

    expect(saved.ok).toBe(true);
    expect(
      await outbound.withCredential(scope(home.workspaceId), async (secret) => secret),
    ).toEqual({ ok: true, value: 'sentinel-new-login' });
    expect(await home.deploymentSecrets.read(OLD_FIXTURE.secretName)).toBe(signedOut);
  });

  test('an old value the host cannot translate reads unreadable and is not found, never another value', async () => {
    const home = await homes.open(homes.root());
    await home.deploymentSecrets.write(OLD_FIXTURE.secretName, OLD_FIXTURE.text);
    const sealed = createSealedCredentialStore({
      records: recordsOver(home),
      keys: await oldFixtureKeys(),
      workspaceId: home.workspaceId,
      legacy: createBungalowLegacyReader(home, {
        ...LEGACY,
        translate: () => undefined,
      }),
    });
    const outbound = createOutboundCredentials({
      store: sealed,
      resolveGrant: (requested) => Promise.resolve(requested),
    });

    expect(await valueOf(sealed.read(keyOf(home.workspaceId)))).toBeNull();
    expect(await outbound.withCredential(scope(home.workspaceId), async () => 'unused')).toEqual({
      ok: false,
      code: 'not-found',
      retryable: false,
    });
  });
});

describe('when the record store may claim a versioned write (AC2)', () => {
  function stubHome(
    configuration: string | undefined,
    overrides: Partial<Pick<BungalowCredentialHome, 'mode' | 'capabilities'>> = {},
  ) {
    const calls = { legacy: [] as string[], version: [] as string[] };
    const home: BungalowCredentialHome = {
      mode: 'local',
      capabilities: { personalMachine: true, sharedBetweenInstances: false },
      deploymentSecrets: {
        writable: true,
        read: () => Promise.resolve(undefined),
        write: () => Promise.resolve(),
      },
      secretProvider: {
        readLegacy: (key) => (calls.legacy.push(key), Promise.resolve('legacy-text')),
        readVersion: (reference) => (
          calls.version.push(reference),
          Promise.resolve('version-text')
        ),
      },
      readConfiguration: () => Promise.resolve({ text: configuration }),
      ...overrides,
    };
    return { home, calls };
  }
  const versionedWith = (home: BungalowCredentialHome, lock = true) =>
    createBungalowRecordStore(home, {
      serializer: createWriteSerializer(),
      exclusiveHomeLock: lock,
    });

  test('only a local, personal, unshared home with its lock attested and a serializer is versioned', () => {
    const { home } = stubHome(undefined);
    const shared = { capabilities: { personalMachine: true, sharedBetweenInstances: true } };
    const remote = { mode: 'remote' as const };

    expect(versionedWith(home).versioned).toBe(true);
    expect(versionedWith(home, false).versioned).toBe(false);
    expect(versionedWith(home, false).writable).toBe(true);
    expect(versionedWith(stubHome(undefined, shared).home).writable).toBe(false);
    expect(versionedWith(stubHome(undefined, shared).home).versioned).toBe(false);
    // `personalMachine` alone does not make a remote-mode home local.
    expect(versionedWith(stubHome(undefined, remote).home).writable).toBe(false);
  });

  test('a home shared between instances, or without its lock attested, refuses writes before any mutation', async () => {
    const { home } = stubHome(undefined, {
      capabilities: { personalMachine: true, sharedBetweenInstances: true },
    });
    let writes = 0;
    home.deploymentSecrets.write = () => ((writes += 1), Promise.resolve());
    const refusals: string[] = [];
    for (const records of [versionedWith(home), versionedWith(stubHome(undefined).home, false)]) {
      const store = createSealedCredentialStore({
        records,
        keys: await oldFixtureKeys(),
        workspaceId: 'workspace-1',
      });
      const error = await rejectionOf(
        store.write(keyOf('workspace-1'), { accessToken: 'sentinel-shared' }, undefined),
      );
      refusals.push((error as CredentialStoreError).code);
    }

    expect(refusals).toEqual(['read-only', 'unversioned']);
    expect(writes).toBe(0);
  });

  test('a failed piece of work does not stall the ones queued behind it', async () => {
    const serialize = createWriteSerializer();
    const order: string[] = [];
    const failed = serialize(async () => {
      order.push('first');
      throw new Error('first failed');
    });
    const next = serialize(async () => {
      order.push('second');
      return 'ran';
    });

    expect(await rejectionOf(failed)).toBeInstanceOf(Error);
    expect(await next).toBe('ran');
    expect(order).toEqual(['first', 'second']);
  });

  describe('the legacy reader reads only what the configuration binds, and only its own entries', () => {
    const reader = (home: BungalowCredentialHome) => createBungalowLegacyReader(home, LEGACY);

    test('a binding that is not a non-empty string is refused before any provider read', async () => {
      for (const bound of [7, '', null, {}]) {
        const { home, calls } = stubHome(
          JSON.stringify({ secretBindings: { [OLD_FIXTURE.secretName]: bound } }),
        );
        const error = await rejectionOf(reader(home).read(OLD_FIXTURE.secretName));

        expect((error as Error).message, JSON.stringify(bound)).toBe(
          'A secret binding is invalid.',
        );
        expect(calls).toEqual({ legacy: [], version: [] });
      }
    });

    test('a bound reference is read as a version, an unbound name as a legacy file', async () => {
      const bound = stubHome(
        JSON.stringify({ secretBindings: { [OLD_FIXTURE.secretName]: 'reference-1' } }),
      );
      const unbound = stubHome(JSON.stringify({ secretBindings: {} }));

      expect(await reader(bound.home).read(OLD_FIXTURE.secretName)).toBe('version-text');
      expect(bound.calls).toEqual({ legacy: [], version: ['reference-1'] });
      expect(await reader(unbound.home).read(OLD_FIXTURE.secretName)).toBe('legacy-text');
      expect(unbound.calls).toEqual({ legacy: [OLD_FIXTURE.secretName], version: [] });
    });

    test('a binding inherited from the prototype never stands in for one of the configuration', async () => {
      const { home, calls } = stubHome(JSON.stringify({ secretBindings: {} }));
      // `constructor` is inherited by every plain object but is no entry of the bindings.
      expect(await reader(home).read('constructor')).toBe('legacy-text');
      expect(calls).toEqual({ legacy: ['constructor'], version: [] });
    });
  });
});

describe('a revocation during a refresh on a real home (AC2)', () => {
  test('wins: the renewal never replaces the tombstone, and the tombstone survives a reopen', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    const scope = {
      ownerId: OWNER,
      workspaceId: home.workspaceId,
      provider: 'chatgpt',
      connectionId: 'account',
    };
    const clock = { time: 1_000_000 };
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const sealed = createSealedCredentialStore({
      records: recordsOver(home),
      keys: await oldFixtureKeys(),
      workspaceId: home.workspaceId,
    });
    const outbound = createOutboundCredentials({
      store: sealed,
      resolveGrant: (requested) => Promise.resolve(requested),
      refresh: async () => {
        entered.resolve();
        await release.promise;
        return {
          secret: 'sentinel-renewed',
          refreshSecret: 'sentinel-r2',
          expiresAt: clock.time + 10_000,
        };
      },
      now: () => clock.time,
      refreshSkewMilliseconds: 0,
    });
    await outbound.save(scope, {
      secret: 'sentinel-old',
      refreshSecret: 'sentinel-r1',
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
    home.close();

    const reopened = await homes.open(root);
    const again = createOutboundCredentials({
      store: createSealedCredentialStore({
        records: recordsOver(reopened),
        keys: await oldFixtureKeys(),
        workspaceId: reopened.workspaceId,
      }),
      resolveGrant: (requested) => Promise.resolve(requested),
    });

    expect(revoked.ok).toBe(true);
    expect(result).toEqual({ ok: false, code: 'revoked', retryable: false });
    expect(used).toBe(0);
    expect(await again.status(scope)).toMatchObject({ ok: true, value: { state: 'revoked' } });
  });
});

describe('what reaches disk and diagnostics (AC3)', () => {
  test('no sentinel token, refresh token or verifier appears in a file, a name, or an error', async () => {
    const root = homes.root();
    const home = await homes.open(root);
    const keys = { current: await generateEncryptionKey() };
    const store = createSealedCredentialStore({
      records: recordsOver(home),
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
      records: recordsOver(home),
      keys: { current: await generateEncryptionKey() },
      workspaceId: home.workspaceId,
    });
    const unreadable = await wrongKey.read(key);
    const refusal = await createSealedCredentialStore({
      records: { ...recordsOver(home), writable: false, versioned: false },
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
