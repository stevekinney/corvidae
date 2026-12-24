import type { CredentialRecord, HostRecord } from '@lostgradient/chatgpt-sign-in';
import { createChatgptSignIn, hostRecordKey } from '@lostgradient/chatgpt-sign-in';
import { importEncryptionKey } from '@lostgradient/cryptography';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { createFakeRecordStore } from './credential-store-testing.ts';
import { OLD_FIXTURE, oldFixtureKeys, oldRecordText } from './credential-store.test-support.ts';
import {
  credentialSecretName,
  CredentialStoreError,
  type SealedRecordStore,
  type SealedRecordWrite,
} from './credential-store.ts';
import {
  createSignInCredentialStore,
  SIGN_IN_PROVIDER,
  signInBindingOf,
  signInSlotOf,
  signInStoreKeyOf,
  withoutRenewalClaims,
} from './sign-in-store.ts';

const OWNER = 'owner-1';

const valueAt = async (
  store: { read(key: string): Promise<{ value: unknown } | undefined> },
  key: string,
) => {
  const stored = await store.read(key);
  return stored?.value;
};
const revisionAt = async (
  store: { read(key: string): Promise<{ revision: string } | undefined> },
  key: string,
) => {
  const stored = await store.read(key);
  return stored?.revision;
};
const signedOutFalse = (
  store: {
    write(key: string, value: unknown, revision: string | undefined): Promise<{ ok: boolean }>;
  },
  revision: string | undefined,
) =>
  store.write(
    'chatgpt-account',
    { version: 1, clientId: OLD_FIXTURE.legacyKey, signedOut: false },
    revision,
  );
const WORKSPACE = 'workspace-1';

/** The three records of a signed-in account, typed as the package's own so a change breaks the build. */
const ACCOUNT_RECORD = {
  version: 1,
  clientId: OLD_FIXTURE.legacyKey,
  hostId: 'host-1',
  issuer: 'https://issuer.example.test',
  subject: 'subject-1',
  email: 'person@example.test',
  idToken: 'id-token-sentinel',
  tokenType: 'Bearer',
  scopes: ['openid', 'chatgpt.tokens.use.direct'],
  tokens: { accessToken: 'access-sentinel', refreshToken: 'refresh-sentinel', expiresAt: 9_000 },
  earliestRefreshAt: 100,
  savedAt: 50,
} as const satisfies CredentialRecord;
const HOST_RECORD = { version: 1, hostId: 'host-1' } as const satisfies HostRecord;
const POINTER = { version: 1, clientId: OLD_FIXTURE.legacyKey, signedOut: true } as const;

/** A legacy source over a map of texts, recording every name it was asked for. */
function legacySource(texts: Map<string, string>) {
  const asked: string[] = [];
  return {
    asked,
    read(name: string) {
      asked.push(name);
      return Promise.resolve(texts.get(name));
    },
  };
}

/** The old store's secret name of a raw key, as the application derives it. */
async function legacyName(rawKey: string) {
  const { legacySecretName } = await import('./credential-store.ts');
  return legacySecretName(rawKey);
}

/**
 * A record store that stops a write at a named step, so a test can interrupt at each one:
 * `before` throws before the record store sees the write, `after` lets it commit and then throws,
 * as a process that died before the caller heard back.
 */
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

async function storeOver(
  records: SealedRecordStore,
  legacy?: {
    read(name: string): Promise<string | undefined>;
    writerQuiesced?: boolean;
    remove?: (name: string) => Promise<void>;
  },
) {
  const keys = await oldFixtureKeys();
  return createSignInCredentialStore({
    records,
    keys,
    workspaceId: WORKSPACE,
    ownerId: OWNER,
    ...(legacy === undefined ? {} : { legacy }),
  });
}

describe('the fixed key mapping', () => {
  test('seals each raw key of the workflow under its own connection, and no client identifier can take a fixed one', () => {
    expect(signInSlotOf('chatgpt-account')).toBe('pointer');
    expect(signInSlotOf('chatgpt-sign-in-host')).toBe('host');
    expect(signInSlotOf('eligibility-state')).toBe('eligibility');
    expect(signInSlotOf('chatgpt-plan-catalog')).toBe('catalog');
    expect(signInSlotOf('client-1')).toBe('account-client-1');
    // A client identifier spelled like a fixed connection is still a client.
    expect(signInSlotOf('pointer')).toBe('account-pointer');
    expect(signInSlotOf('account-pointer')).toBe('account-account-pointer');
    expect(signInBindingOf(OWNER, WORKSPACE, 'client-1')).toEqual({
      ownerId: OWNER,
      workspaceId: WORKSPACE,
      provider: SIGN_IN_PROVIDER,
      connectionId: 'account-client-1',
    });
  });

  test('refuses a raw key that is not usable text', () => {
    for (const bad of ['', 'x'.repeat(513), undefined as unknown as string, 7 as unknown as string])
      expect(() => signInSlotOf(bad)).toThrow(CredentialStoreError);
  });

  test('pins the persisted names with golden vectors', () => {
    expect(signInStoreKeyOf(OWNER, WORKSPACE, 'chatgpt-account')).toBe(
      'outbound-credentials:owner-1:workspace-1:chatgpt-sign-in:pointer',
    );
    expect(signInStoreKeyOf(OWNER, WORKSPACE, 'chatgpt-sign-in-host')).toBe(
      'outbound-credentials:owner-1:workspace-1:chatgpt-sign-in:host',
    );
    expect(signInStoreKeyOf(OWNER, WORKSPACE, 'eligibility-state')).toBe(
      'outbound-credentials:owner-1:workspace-1:chatgpt-sign-in:eligibility',
    );
    expect(signInStoreKeyOf(OWNER, WORKSPACE, 'a/b c')).toBe(
      'outbound-credentials:owner-1:workspace-1:chatgpt-sign-in:account-a%2Fb%20c',
    );
    expect(credentialSecretName(signInBindingOf(OWNER, WORKSPACE, 'chatgpt-account'))).toBe(
      'sealed-credential-0d539a604d552cda5130be41d2542295ac423ec0352e1d41c661c5b9a59410f8',
    );
  });
});

describe('a store without renewal claims', () => {
  // The module names the record itself; this holds its name to the sign-in package's (COR-3553).
  test('drops them from the sign-in package’s host record and nothing else', async () => {
    const fake = createFakeRecordStore('versioned');
    const store = withoutRenewalClaims(await storeOver(fake.records));
    const value = { version: 1, renewals: {} };

    await store.write(hostRecordKey, value, undefined);
    await store.write('client-1', value, undefined);

    expect(await valueAt(store, hostRecordKey)).toEqual({ version: 1 });
    expect(await valueAt(store, 'client-1')).toEqual(value);
    expect(signInSlotOf(hostRecordKey)).toBe('host');
  });
});

describe('records the sign-in package reads', () => {
  test('round-trips the pointer, the host record and the real credential record', async () => {
    const fake = createFakeRecordStore('versioned');
    const store = await storeOver(fake.records);
    const written = [
      await store.write('chatgpt-account', POINTER, undefined),
      await store.write('chatgpt-sign-in-host', HOST_RECORD, undefined),
      await store.write(ACCOUNT_RECORD.clientId, ACCOUNT_RECORD, undefined),
    ];
    expect(written.every((result) => result.ok)).toBe(true);
    expect(await valueAt(store, 'chatgpt-account')).toEqual(POINTER);
    expect(await valueAt(store, 'chatgpt-sign-in-host')).toEqual(HOST_RECORD);
    expect(await valueAt(store, ACCOUNT_RECORD.clientId)).toEqual(ACCOUNT_RECORD);
    // Three records, three names, and no plaintext of any of them on disk.
    expect(fake.texts()).toHaveLength(3);
    for (const sentinel of ['access-sentinel', 'refresh-sentinel', 'id-token-sentinel'])
      expect(fake.texts().some((text) => text.includes(sentinel))).toBe(false);
  });

  test('is a compare-and-set per record: a stale revision loses and a retry reads the winner', async () => {
    const store = await storeOver(createFakeRecordStore('versioned').records);
    const first = await store.write('chatgpt-account', POINTER, undefined);
    expect(first.ok).toBe(true);
    expect(await store.write('chatgpt-account', POINTER, undefined)).toEqual({
      ok: false,
      reason: 'conflict',
    });
    const read = await store.read('chatgpt-account');
    const second = await signedOutFalse(store, read?.revision);
    expect(second.ok).toBe(true);
  });

  test('keeps a pending sign-in in memory only, once, across every record', async () => {
    const fake = createFakeRecordStore('versioned');
    const store = await storeOver(fake.records);
    await store.savePending('state-1', { verifier: 'v' }, Date.now() + 60_000);
    expect(fake.writeCalls()).toBe(0);
    expect(await store.takePending('state-1')).toEqual({ verifier: 'v' });
    expect(await store.takePending('state-1')).toBeUndefined();
  });

  test('feeds the real sign-in package its saved account from the older record, with no new sign-in', async () => {
    const texts = new Map([
      [
        await legacyName(ACCOUNT_RECORD.clientId),
        await oldRecordText({ clientId: ACCOUNT_RECORD.clientId }),
      ],
    ]);
    const store = await storeOver(createFakeRecordStore('versioned').records, legacySource(texts));
    const signIn = createChatgptSignIn({
      store,
      fetch: () => Promise.reject(new Error('no request expected')),
      applicationName: 'Test',
      now: () => 1_000,
    });

    const session = await signIn.getSession(ACCOUNT_RECORD.clientId);

    expect(session?.signedIn).toBe(true);
    expect(session?.subject).toBe(OLD_FIXTURE.value.subject);
  });
});

describe('older records, read from every slot', () => {
  async function olderHome() {
    const texts = new Map<string, string>();
    texts.set(await legacyName('chatgpt-account'), await sealWith('chatgpt-account', POINTER));
    texts.set(
      await legacyName('chatgpt-sign-in-host'),
      await sealWith('chatgpt-sign-in-host', HOST_RECORD),
    );
    texts.set(
      await legacyName(ACCOUNT_RECORD.clientId),
      await sealWith(ACCOUNT_RECORD.clientId, ACCOUNT_RECORD),
    );
    return texts;
  }

  async function sealWith(rawKey: string, value: unknown) {
    const { encrypt } = await import('@lostgradient/cryptography');
    const key = await importEncryptionKey(OLD_FIXTURE.keyMaterial);
    return JSON.stringify({
      version: 1,
      key: rawKey,
      sealed: await encrypt(JSON.stringify({ key: rawKey, value }), key),
    });
  }

  test('reads the pinned text the older store wrote, byte for byte as the fixture holds it', async () => {
    const texts = new Map([[await legacyName(OLD_FIXTURE.legacyKey), OLD_FIXTURE.text]]);
    const store = await storeOver(createFakeRecordStore('versioned').records, legacySource(texts));

    expect(await legacyName(OLD_FIXTURE.legacyKey)).toBe(OLD_FIXTURE.secretName);
    expect(await store.read(OLD_FIXTURE.legacyKey)).toEqual({
      value: OLD_FIXTURE.value,
      revision: `legacy:${OLD_FIXTURE.revision}`,
    });
  });

  test('reads each older record with the older revision, and discovers the client record only when it is read', async () => {
    const texts = await olderHome();
    const source = legacySource(texts);
    const store = await storeOver(createFakeRecordStore('versioned').records, source);

    const pointer = await store.read('chatgpt-account');
    expect(source.asked).toEqual([await legacyName('chatgpt-account')]);
    expect(pointer?.value).toEqual(POINTER);
    expect(pointer?.revision.startsWith('legacy:')).toBe(true);

    expect(await valueAt(store, ACCOUNT_RECORD.clientId)).toEqual(ACCOUNT_RECORD);
    expect(await valueAt(store, 'chatgpt-sign-in-host')).toEqual(HOST_RECORD);
    expect(await store.read('eligibility-state')).toBeUndefined();
  });

  test('refuses the first write over an older record until the host attests its writer stopped, and mutates nothing', async () => {
    const texts = await olderHome();
    const before = new Map(texts);
    const fake = createFakeRecordStore('versioned');
    const store = await storeOver(fake.records, legacySource(texts));
    const pointer = await store.read('chatgpt-account');

    const refusal = await rejectionOf(store.write('chatgpt-account', POINTER, pointer?.revision));

    expect(refusal).toBeInstanceOf(CredentialStoreError);
    expect((refusal as CredentialStoreError).code).toBe('legacy-writer-active');
    expect(fake.writeCalls()).toBe(0);
    expect(texts).toEqual(before);
  });

  test('with the attestation, the first write creates a new record, leaves the older bytes alone, and survives a restart', async () => {
    const texts = await olderHome();
    const before = new Map(texts);
    const fake = createFakeRecordStore('versioned');
    const source = { ...legacySource(texts), writerQuiesced: true };
    const store = await storeOver(fake.records, source);
    const pointer = await store.read('chatgpt-account');

    const result = await store.write(
      'chatgpt-account',
      { ...POINTER, signedOut: false },
      pointer?.revision,
    );

    expect(result.ok).toBe(true);
    expect(texts).toEqual(before);
    const restarted = await storeOver(fake.records, source);
    expect(await valueAt(restarted, 'chatgpt-account')).toEqual({
      ...POINTER,
      signedOut: false,
    });
    // The other records are still the older ones: a slot moves only when it is written.
    const clientRevision = await revisionAt(restarted, ACCOUNT_RECORD.clientId);
    expect(clientRevision?.startsWith('legacy:')).toBe(true);
  });

  for (const step of ['before', 'after'] as const) {
    test(`an upgrade interrupted ${step} the record write loses no secret and duplicates nothing, and completes on retry`, async () => {
      const texts = await olderHome();
      const before = new Map(texts);
      const fake = createFakeRecordStore('versioned');
      const interrupted = interruptible(fake);
      const source = { ...legacySource(texts), writerQuiesced: true };
      const store = await storeOver(interrupted.records, source);
      const read = await store.read(ACCOUNT_RECORD.clientId);
      const renewed = {
        ...ACCOUNT_RECORD,
        tokens: { ...ACCOUNT_RECORD.tokens, expiresAt: 99_000 },
      };

      interrupted.plan.step = step;
      await rejectionOf(store.write(ACCOUNT_RECORD.clientId, renewed, read?.revision));

      // Whatever happened, the older secret is still there and the record count is 0 or 1.
      expect(texts).toEqual(before);
      expect(fake.texts().length).toBe(step === 'before' ? 0 : 1);
      // A restart reads either the older record (nothing committed) or the renewed one.
      const restarted = await storeOver(interrupted.records, source);
      const seen = await restarted.read(ACCOUNT_RECORD.clientId);
      expect(seen?.value).toEqual(step === 'before' ? ACCOUNT_RECORD : renewed);
      // The retry, from what the restart read, completes and leaves exactly one record.
      const retried = await restarted.write(ACCOUNT_RECORD.clientId, renewed, seen?.revision);
      expect(retried.ok).toBe(true);
      expect(fake.texts().length).toBe(1);
      expect(await valueAt(restarted, ACCOUNT_RECORD.clientId)).toEqual(renewed);
    });
  }

  test('a write that committed before the interruption is a conflict for the stale revision, never a second record', async () => {
    const texts = await olderHome();
    const fake = createFakeRecordStore('versioned');
    const interrupted = interruptible(fake);
    const source = { ...legacySource(texts), writerQuiesced: true };
    const store = await storeOver(interrupted.records, source);
    const read = await store.read('chatgpt-account');
    interrupted.plan.step = 'after';
    await rejectionOf(
      store.write('chatgpt-account', { ...POINTER, signedOut: false }, read?.revision),
    );

    const again = await store.write(
      'chatgpt-account',
      { ...POINTER, signedOut: false },
      read?.revision,
    );

    expect(again).toEqual({ ok: false, reason: 'conflict' });
    expect(fake.texts()).toHaveLength(1);
  });

  /**
   * A legacy source that can remove, emptying a text as the home does. A removal can be interrupted
   * before or after it takes effect, once.
   */
  function removableSource(texts: Map<string, string>, sealed: () => number) {
    const plan: { step: 'before' | 'after' | undefined } = { step: undefined };
    const removals: Array<{ name: string; sealedRecords: number }> = [];
    return {
      ...legacySource(texts),
      writerQuiesced: true,
      plan,
      removals,
      async remove(name: string) {
        const step = plan.step;
        plan.step = undefined;
        if (step === 'before') throw new Error('interrupted before the removal');
        removals.push({ name, sealedRecords: sealed() });
        texts.set(name, '');
        if (step === 'after') throw new Error('interrupted after the removal');
      },
    };
  }

  test('removes the older record a write supersedes, only once the new one is durable', async () => {
    const texts = await olderHome();
    const before = new Map(texts);
    const fake = createFakeRecordStore('versioned');
    const source = removableSource(texts, () => fake.texts().length);
    const store = await storeOver(fake.records, source);
    const read = await store.read(ACCOUNT_RECORD.clientId);
    const name = await legacyName(ACCOUNT_RECORD.clientId);

    await store.write(ACCOUNT_RECORD.clientId, ACCOUNT_RECORD, read?.revision);

    expect(source.removals).toEqual([{ name, sealedRecords: 1 }]);
    // Only that record: the others have nothing that supersedes them.
    expect(texts).toEqual(new Map(before).set(name, ''));
    await store.removeSupersededLegacy('chatgpt-account');
    expect(texts).toEqual(new Map(before).set(name, ''));
  });

  test('keeps the older record while the one that supersedes it cannot be opened', async () => {
    const texts = await olderHome();
    const before = new Map(texts);
    const fake = createFakeRecordStore('versioned');
    const source = removableSource(texts, () => fake.texts().length);
    const store = await storeOver(fake.records, source);
    await fake.records.write(
      credentialSecretName(signInBindingOf(OWNER, WORKSPACE, ACCOUNT_RECORD.clientId)),
      'not a sealed record',
      null,
    );

    await store.removeSupersededLegacy(ACCOUNT_RECORD.clientId);

    expect(texts).toEqual(before);
  });

  for (const step of ['before', 'after'] as const) {
    test(`a removal interrupted ${step} it takes effect keeps the new record, and completes on retry`, async () => {
      const texts = await olderHome();
      const fake = createFakeRecordStore('versioned');
      const source = removableSource(texts, () => fake.texts().length);
      const store = await storeOver(fake.records, source);
      const read = await store.read(ACCOUNT_RECORD.clientId);
      const name = await legacyName(ACCOUNT_RECORD.clientId);
      source.plan.step = step;

      // The write is committed, so a removal that fails is not the write's failure.
      const written = await store.write(ACCOUNT_RECORD.clientId, ACCOUNT_RECORD, read?.revision);

      expect(written.ok).toBe(true);
      expect(await valueAt(store, ACCOUNT_RECORD.clientId)).toEqual(ACCOUNT_RECORD);
      source.plan.step = step === 'before' ? 'before' : undefined;
      if (step === 'before')
        await rejectionOf(store.removeSupersededLegacy(ACCOUNT_RECORD.clientId));
      await store.removeSupersededLegacy(ACCOUNT_RECORD.clientId);
      expect(texts.get(name)).toBe('');
      expect(fake.texts()).toHaveLength(1);
    });
  }

  test('a write interrupted after it commits leaves the older record for the next removal', async () => {
    const texts = await olderHome();
    const fake = createFakeRecordStore('versioned');
    const interrupted = interruptible(fake);
    const source = removableSource(texts, () => fake.texts().length);
    const store = await storeOver(interrupted.records, source);
    const read = await store.read(ACCOUNT_RECORD.clientId);
    const name = await legacyName(ACCOUNT_RECORD.clientId);
    interrupted.plan.step = 'after';
    await rejectionOf(store.write(ACCOUNT_RECORD.clientId, ACCOUNT_RECORD, read?.revision));
    expect(texts.get(name)).not.toBe('');

    const restarted = await storeOver(interrupted.records, source);
    await restarted.removeSupersededLegacy(ACCOUNT_RECORD.clientId);

    expect(texts.get(name)).toBe('');
  });

  test('refuses every write on a store that cannot commit one, before any mutation', async () => {
    for (const mode of ['read-only', 'unversioned'] as const) {
      const fake = createFakeRecordStore(mode);
      const store = await storeOver(fake.records);
      const refusal = await rejectionOf(store.write('chatgpt-account', POINTER, undefined));
      expect((refusal as CredentialStoreError).code).toBe(mode);
      expect(fake.writeCalls()).toBe(0);
    }
  });
});
