import { generateEncryptionKey } from '@lostgradient/cryptography';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import {
  CONNECTION_REGISTRY_PROVIDER,
  connectionForChoice,
  connectionIdOf,
  createConnectionRegistry,
  parseConnectionRegistry,
  type ConnectionSource,
} from './connection-registry.ts';
import { createFakeRecordStore } from './credential-store-testing.ts';
import {
  createSealedCredentialStore,
  credentialKeyOf,
  credentialSecretName,
  type SealedRecordStore,
  type SealedRecordWrite,
} from './credential-store.ts';

const WORKSPACE = 'workspace-1';
const OWNER = 'owner-1';
const PLAN: ConnectionSource = { provider: 'chatgpt', kind: 'plan', reference: 'chatgpt-account' };
const KEY: ConnectionSource = { provider: 'openai', kind: 'api-key', reference: 'openai-api-key' };
const OTHER_KEY: ConnectionSource = {
  provider: 'anthropic',
  kind: 'api-key',
  reference: 'anthropic-api-key',
};

async function registryOver(records: SealedRecordStore) {
  const keys = { current: await generateEncryptionKey() };
  const store = createSealedCredentialStore({ records, keys, workspaceId: WORKSPACE });
  return {
    store,
    registry: createConnectionRegistry({
      store,
      workspaceId: WORKSPACE,
      ownerId: OWNER,
      audience: 'deployment-1',
    }),
  };
}

function interruptible(fake: ReturnType<typeof createFakeRecordStore>) {
  const plan: { step: 'before' | 'after' | undefined } = { step: undefined };
  const records: SealedRecordStore = {
    writable: fake.records.writable,
    versioned: fake.records.versioned,
    read: (name) => fake.records.read(name),
    async write(name, text, expected): Promise<SealedRecordWrite> {
      const step = plan.step;
      plan.step = undefined;
      if (step === 'before') throw new Error('interrupted before the write');
      const result = await fake.records.write(name, text, expected);
      if (step === 'after') throw new Error('interrupted after the write');
      return result;
    },
  };
  return { records, plan };
}

describe('the identifier', () => {
  test('is pinned by golden vectors, opaque, and a function of the home facts alone', () => {
    expect(connectionIdOf(WORKSPACE, OWNER, PLAN)).toBe(
      'connection-a1cab036a66d4de71d44e8f5666837bf',
    );
    expect(connectionIdOf(WORKSPACE, OWNER, KEY)).toBe(
      'connection-03063774b9258699e91207a56a0d1d62',
    );
    expect(connectionIdOf(WORKSPACE, OWNER, PLAN)).not.toContain('chatgpt');
  });

  test('changes with every field, and a field cannot slide into its neighbour', () => {
    const base = connectionIdOf(WORKSPACE, OWNER, PLAN);
    expect(connectionIdOf('workspace-2', OWNER, PLAN)).not.toBe(base);
    expect(connectionIdOf(WORKSPACE, 'owner-2', PLAN)).not.toBe(base);
    expect(connectionIdOf(WORKSPACE, OWNER, { ...PLAN, provider: 'other' })).not.toBe(base);
    expect(connectionIdOf(WORKSPACE, OWNER, { ...PLAN, kind: 'api-key' })).not.toBe(base);
    expect(connectionIdOf(WORKSPACE, OWNER, { ...PLAN, reference: 'other' })).not.toBe(base);
    expect(connectionIdOf('a', 'bc', PLAN)).not.toBe(connectionIdOf('ab', 'c', PLAN));
  });
});

describe('the registry record', () => {
  test('adds each source once, in one conditional write, and names the same identifiers after a restart', async () => {
    const fake = createFakeRecordStore('versioned');
    const first = await registryOver(fake.records);

    const plan = await first.registry.ensure(PLAN);
    const key = await first.registry.ensure(KEY);
    const again = await first.registry.ensure(PLAN);

    expect(plan.persisted && key.persisted && again.persisted).toBe(true);
    expect(again.connection).toEqual(plan.connection);
    expect(fake.writeCalls()).toBe(2);
    expect(fake.texts()).toHaveLength(1);
    const listed = await first.registry.list();
    expect(listed.map((entry) => entry.id)).toEqual(
      [plan.connection.id, key.connection.id].toSorted(),
    );
    // A restart over the same records, with the same key, reads the same ones and writes nothing.
    const stored = await first.store.read(
      credentialKeyOf({
        ownerId: OWNER,
        workspaceId: WORKSPACE,
        provider: CONNECTION_REGISTRY_PROVIDER,
        connectionId: 'registry',
      }),
    );
    expect(stored?.value).toEqual({ version: 1, entries: listed });
    expect(JSON.stringify(stored?.value)).toBe(
      `{"version":1,"entries":${JSON.stringify(listed.map(({ id, provider, kind, reference }) => ({ id, provider, kind, reference })))}}`,
    );
  });

  test('converges when two registrations race', async () => {
    const fake = createFakeRecordStore('versioned');
    const { registry } = await registryOver(fake.records);

    await Promise.all([registry.ensure(PLAN), registry.ensure(KEY), registry.ensure(OTHER_KEY)]);

    const listed = await registry.list();
    expect(listed.map((entry) => entry.reference).toSorted()).toEqual([
      'anthropic-api-key',
      'chatgpt-account',
      'openai-api-key',
    ]);
  });

  for (const step of ['before', 'after'] as const) {
    test(`an interruption ${step} the write duplicates nothing, and the retry names the same connection`, async () => {
      const fake = createFakeRecordStore('versioned');
      const interrupted = interruptible(fake);
      const { registry } = await registryOver(interrupted.records);
      const expected = registry.idOf(PLAN);

      interrupted.plan.step = step;
      await rejectionOf(registry.ensure(PLAN));
      expect(fake.texts()).toHaveLength(step === 'before' ? 0 : 1);

      const retried = await registry.ensure(PLAN);

      expect(retried.connection.id).toBe(expected);
      expect(retried.persisted).toBe(true);
      const listed = await registry.list();
      expect(listed.map((entry) => entry.id)).toEqual([expected]);
      expect(fake.texts()).toHaveLength(1);
    });
  }

  test('a home that cannot commit a write still names every connection, and writes nothing', async () => {
    for (const mode of ['read-only', 'unversioned'] as const) {
      const fake = createFakeRecordStore(mode);
      const { registry } = await registryOver(fake.records);

      const ensured = await registry.ensure(PLAN);

      expect(ensured.persisted).toBe(false);
      expect(ensured.connection.id).toBe(connectionIdOf(WORKSPACE, OWNER, PLAN));
      expect(fake.writeCalls()).toBe(0);
    }
  });

  test('replaces a record it cannot read, because every entry derives again from its source', async () => {
    const fake = createFakeRecordStore('versioned');
    const { registry, store } = await registryOver(fake.records);
    const key = credentialKeyOf({
      ownerId: OWNER,
      workspaceId: WORKSPACE,
      provider: CONNECTION_REGISTRY_PROVIDER,
      connectionId: 'registry',
    });
    await store.write(
      key,
      {
        version: 1,
        entries: [{ id: 'connection-forged', provider: 'x', kind: 'plan', reference: 'y' }],
      },
      undefined,
    );
    expect(await registry.list()).toEqual([]);

    const ensured = await registry.ensure(PLAN);

    expect(ensured.persisted).toBe(true);
    const afterwards = await registry.list();
    expect(afterwards.map((entry) => entry.id)).toEqual([ensured.connection.id]);
  });

  test('never replaces a record of a newer version', async () => {
    const fake = createFakeRecordStore('versioned');
    const { registry, store } = await registryOver(fake.records);
    const key = credentialKeyOf({
      ownerId: OWNER,
      workspaceId: WORKSPACE,
      provider: CONNECTION_REGISTRY_PROVIDER,
      connectionId: 'registry',
    });
    await store.write(key, { version: 2, entries: [] }, undefined);
    const writes = fake.writeCalls();

    const ensured = await registry.ensure(PLAN);

    expect(ensured.persisted).toBe(false);
    expect(fake.writeCalls()).toBe(writes);
    expect(ensured.connection.id).toBe(connectionIdOf(WORKSPACE, OWNER, PLAN));
  });

  test('removes the entry of a source the home no longer holds, and gives it the same identifier again', async () => {
    const fake = createFakeRecordStore('versioned');
    const { registry } = await registryOver(fake.records);
    await registry.ensure(PLAN);
    await registry.ensure(KEY);

    await registry.remove(KEY);

    const kept = await registry.list();
    expect(kept.map((entry) => entry.id)).toEqual([registry.idOf(PLAN)]);
    const writes = fake.writeCalls();
    await registry.remove(KEY);
    expect(fake.writeCalls()).toBe(writes);
    const again = await registry.ensure(KEY);
    expect(again.connection.id).toBe(registry.idOf(KEY));
  });

  for (const step of ['before', 'after'] as const) {
    test(`a removal interrupted ${step} its write keeps every other entry, and completes on retry`, async () => {
      const fake = createFakeRecordStore('versioned');
      const interrupted = interruptible(fake);
      const { registry } = await registryOver(interrupted.records);
      await registry.ensure(PLAN);
      await registry.ensure(KEY);
      interrupted.plan.step = step;

      await rejectionOf(registry.remove(KEY));
      await registry.remove(KEY);

      const kept = await registry.list();
      expect(kept.map((entry) => entry.id)).toEqual([registry.idOf(PLAN)]);
    });
  }

  test('keeps the registry under its own name, apart from every sign-in record', () => {
    expect(
      credentialSecretName({
        ownerId: OWNER,
        workspaceId: WORKSPACE,
        provider: CONNECTION_REGISTRY_PROVIDER,
        connectionId: 'registry',
      }),
    ).toBe('sealed-credential-5044cd2c4bc35708e6ff84a52225c3c651c42e7e2c0610b05bf1335802560826');
  });
});

describe('the strict parser', () => {
  const good = (source: ConnectionSource) => ({
    id: connectionIdOf(WORKSPACE, OWNER, source),
    ...source,
  });
  const parse = (value: unknown) => parseConnectionRegistry(value, WORKSPACE, OWNER);

  test('reads a registry with entries in order', () => {
    const entries = [good(PLAN), good(KEY)].toSorted((a, b) => (a.id < b.id ? -1 : 1));
    expect(parse({ version: 1, entries })).toEqual({ ok: true, entries });
    expect(parse({ version: 1, entries: [] })).toEqual({ ok: true, entries: [] });
  });

  test('refuses malformed, truncated and contradictory records', () => {
    const entry = good(PLAN);
    const cases: Record<string, unknown> = {
      'not an object': 'text',
      array: [],
      'no version': { entries: [] },
      'string version': { version: '1', entries: [] },
      'extra property': { version: 1, entries: [], note: 'x' },
      'missing entries': { version: 1 },
      'entries not an array': { version: 1, entries: {} },
      truncated: { version: 1, entries: [{ id: entry.id, provider: 'chatgpt' }] },
      'extra entry property': { version: 1, entries: [{ ...entry, extra: 1 }] },
      'unknown kind': { version: 1, entries: [{ ...entry, kind: 'workload' }] },
      'empty reference': { version: 1, entries: [{ ...entry, reference: '' }] },
      'empty provider': { version: 1, entries: [{ ...entry, provider: '' }] },
      'identifier of another source': { version: 1, entries: [{ ...entry, reference: 'other' }] },
      duplicate: { version: 1, entries: [entry, entry] },
      'inherited properties only': {
        version: 1,
        entries: [Object.create(entry) as unknown],
      },
      'too many': {
        version: 1,
        // Each one valid and in order, so only the count refuses it.
        entries: Array.from({ length: 257 }, (_, index) =>
          good({ provider: 'p', kind: 'api-key', reference: `reference-${index}` }),
        ).toSorted((left, right) => (left.id < right.id ? -1 : 1)),
      },
    };
    for (const [name, value] of Object.entries(cases))
      expect({ name, result: parse(value) }).toEqual({
        name,
        result: { ok: false, reason: 'malformed' },
      });
    expect(parse(Object.create({ version: 1, entries: [] }) as unknown)).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  test('refuses entries out of order, and a version it does not know', () => {
    const entries = [good(PLAN), good(KEY)].toSorted((a, b) => (a.id < b.id ? 1 : -1));
    expect(parse({ version: 1, entries })).toEqual({ ok: false, reason: 'malformed' });
    expect(parse({ version: 2, entries: [] })).toEqual({
      ok: false,
      reason: 'unsupported-version',
    });
  });
});

describe('descriptors and saved model choices', () => {
  test('builds a valid, credential-free descriptor for each kind at the revision given', async () => {
    const { registry } = await registryOver(createFakeRecordStore('versioned').records);
    const { connection: plan } = await registry.ensure(PLAN);
    const { connection: key } = await registry.ensure(KEY);

    expect(registry.describe(plan, 4)).toEqual({
      version: 1,
      id: plan.id,
      workspace: WORKSPACE,
      owner: 'user',
      ownerId: OWNER,
      audience: 'deployment-1',
      runtime: 'local',
      auth: 'plan',
      billing: 'plan',
      purpose: 'model-inference',
      reference: 'chatgpt-account',
      revision: 4,
    });
    expect(registry.describe(key, 1)).toMatchObject({ auth: 'api-key', billing: 'api-key' });
    expect(JSON.stringify(registry.describe(key, 1))).not.toContain('sk-');
  });

  test('maps a saved model choice to the connection of its provider, and to none when that is not one', async () => {
    const { registry } = await registryOver(createFakeRecordStore('versioned').records);
    await registry.ensure(PLAN);
    await registry.ensure(KEY);
    const listed = await registry.list();

    expect(connectionForChoice(listed, 'chatgpt/gpt-5')?.id).toBe(registry.idOf(PLAN));
    expect(connectionForChoice(listed, 'openai/gpt-4.1')?.id).toBe(registry.idOf(KEY));
    expect(connectionForChoice(listed, 'unknown/model')).toBeUndefined();
    expect(connectionForChoice(listed, 'no-slash')).toBeUndefined();
    const [first] = listed;
    if (first === undefined) throw new Error('the registry listed nothing');
    // Two connections of one provider are ambiguous, so a choice names neither.
    expect(
      connectionForChoice(
        [...listed, { ...first, id: 'connection-second' }],
        `${first.provider}/m`,
      ),
    ).toBeUndefined();
  });
});
