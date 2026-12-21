/**
 * Test support for the sealed credential store (COR-3225): in-memory record stores that fail
 * closed in the three ways a real one can, and a conformance suite that runs unchanged against any
 * {@link SealedRecordStore}. Like `./testing`, no production entry reaches it.
 *
 * @module credential-store-testing
 */

import { generateEncryptionKey } from '@lostgradient/cryptography';

import {
  CredentialStoreError,
  SEALED_CREDENTIAL_FORMAT,
  createSealedCredentialStore,
  credentialSecretName,
  sealRecord,
  type CredentialBinding,
  type SealedRecord,
  type SealedRecordStore,
  type SealedRecordWrite,
} from './credential-store.ts';

/** What a fake record store guarantees. `read-only` and `unversioned` are the two it must refuse over. */
export type FakeRecordStoreMode = 'versioned' | 'read-only' | 'unversioned';

/** An in-memory {@link SealedRecordStore}, with the calls it saw. */
export type FakeRecordStore = {
  readonly records: SealedRecordStore;
  /** Places text under a name without going through the store, as an earlier run or another host did. */
  seed(name: string, text: string): Promise<void>;
  /** How many times `write` was called, whether or not it committed. */
  writeCalls(): number;
  /** The stored texts, for a test that scans them. */
  texts(): readonly string[];
};

/**
 * A record store that holds text in memory. A `versioned` one assigns its own revisions (`r1`,
 * `r2`, …) and writes conditionally; a `read-only` one reads and refuses to write, as a remote home
 * whose secrets come from the environment does; an `unversioned` one writes but has no condition, so
 * it must never be written through.
 */
export function createFakeRecordStore(mode: FakeRecordStoreMode): FakeRecordStore {
  const entries = new Map<string, SealedRecord>();
  let counter = 0;
  let writes = 0;
  const records: SealedRecordStore = {
    writable: mode !== 'read-only',
    versioned: mode === 'versioned',
    read: (name) => Promise.resolve(entries.get(name)),
    write(name, text, expectedRevision): Promise<SealedRecordWrite> {
      writes += 1;
      if (mode === 'read-only') return Promise.reject(new Error('The fake store is read-only.'));
      const current = entries.get(name);
      if (
        mode === 'versioned' &&
        (current === undefined ? null : current.revision) !== expectedRevision
      )
        return Promise.resolve({ outcome: 'conflict' });
      counter += 1;
      const revision = `r${counter}`;
      entries.set(name, { text, revision });
      return Promise.resolve({ outcome: 'committed', revision });
    },
  };
  return {
    records,
    seed(name, text) {
      counter += 1;
      entries.set(name, { text, revision: `r${counter}` });
      return Promise.resolve();
    },
    writeCalls: () => writes,
    texts: () => [...entries.values()].map((entry) => entry.text),
  };
}

/** One conformance case that did not hold. The reason names the check, never a value. */
export type CredentialStoreConformanceFailure = { readonly id: string; readonly reason: string };

/** What {@link runCredentialStoreConformance} found. */
export type CredentialStoreConformanceReport = {
  readonly passed: readonly string[];
  readonly failed: readonly CredentialStoreConformanceFailure[];
};

/** What the conformance suite needs to drive a record store. */
export type CredentialStoreConformanceSubject = {
  readonly records: SealedRecordStore;
  /** Places text under a name outside the store under test. Works on a read-only store too. */
  seed(name: string, text: string): Promise<void>;
  /** How many times the subject's `write` was called. */
  writeCalls(): number;
};

function check(condition: boolean, reason: string): void {
  if (!condition) throw new Error(reason);
}

type Deferred = { readonly promise: Promise<void>; readonly resolve: () => void };
function deferred(): Deferred {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

const WORKSPACE = 'conformance-workspace';
const binding = (ownerId: string): CredentialBinding => ({
  ownerId,
  workspaceId: WORKSPACE,
  provider: 'example-provider',
  connectionId: 'connection-1',
});
const keyFor = (value: CredentialBinding) =>
  ['outbound-credentials', value.ownerId, value.workspaceId, value.provider, value.connectionId]
    .map(encodeURIComponent)
    .join(':');

/**
 * Runs the same checks against any record store. A subject that is `writable` and `versioned` is
 * held to the write guarantees (two writers on one revision cannot both commit, a stale write never
 * hides a newer record, a tombstone wins over a write that read before it); any other must refuse
 * every write before it calls the store's `write`. Every subject is held to the read checks: a record
 * under another owner's name, a wrong key, a damaged or truncated text, an unknown version and a
 * contradictory binding all read as unreadable and never as a value.
 *
 * The caller starts each subject empty.
 */
export async function runCredentialStoreConformance(
  subject: CredentialStoreConformanceSubject,
): Promise<CredentialStoreConformanceReport> {
  const keys = { current: await generateEncryptionKey() };
  const otherKeys = { current: await generateEncryptionKey() };
  const passed: string[] = [];
  const failed: CredentialStoreConformanceFailure[] = [];
  const owner = binding('owner-a');
  const other = binding('owner-b');
  const storeOver = (records: SealedRecordStore, withKeys = keys) =>
    createSealedCredentialStore({ records, keys: withKeys, workspaceId: WORKSPACE });

  async function run(id: string, body: () => Promise<void>): Promise<void> {
    try {
      await body();
      passed.push(id);
    } catch (error) {
      failed.push({ id, reason: error instanceof Error ? error.message : 'threw a non-error' });
    }
  }

  await run('read-absent', async () => {
    check(
      (await storeOver(subject.records).read(keyFor(binding('nobody')))) === undefined,
      'an absent key read a value',
    );
  });

  await run('read-seeded-record', async () => {
    await subject.seed(
      credentialSecretName(owner),
      await sealRecord(owner, '{"token":"seeded"}', keys),
    );
    const read = await storeOver(subject.records).read(keyFor(owner));
    const stored = await subject.records.read(credentialSecretName(owner));
    check(
      read !== undefined && stored !== undefined && read.revision === stored.revision,
      'the revision is not the store’s',
    );
    check(JSON.stringify(read?.value) === '{"token":"seeded"}', 'the seeded value did not open');
  });

  await run('other-owner-cannot-substitute', async () => {
    // Owner A's record placed under owner B's name, then every consumer read as B.
    await subject.seed(credentialSecretName(other), await sealRecord(owner, '{"token":"a"}', keys));
    const read = await storeOver(subject.records).read(keyFor(other));
    check(read !== undefined && read.value === null, 'a record sealed for another owner opened');
  });

  await run('wrong-key-reads-unreadable', async () => {
    const read = await storeOver(subject.records, otherKeys).read(keyFor(owner));
    check(read !== undefined && read.value === null, 'a record opened under another key');
  });

  const damaged = binding('owner-damaged');
  const sealedText = await sealRecord(damaged, '{"token":"damaged"}', keys);
  const variants: Record<string, string> = {
    truncated: sealedText.slice(0, sealedText.length - 7),
    'unknown-version': sealedText.replace('"version":2', '"version":3'),
    'extra-property': sealedText.replace('{"format"', '{"extra":1,"format"'),
    'contradictory-binding': sealedText.replace('"owner-damaged"', '"owner-other"'),
  };
  for (const [name, text] of Object.entries(variants)) {
    await run(`damaged-record-${name}`, async () => {
      check(text !== sealedText, 'the variant did not change the text');
      await subject.seed(credentialSecretName(damaged), text);
      const read = await storeOver(subject.records).read(keyFor(damaged));
      check(read !== undefined && read.value === null, 'a damaged record read as a value');
    });
  }

  if (!subject.records.writable || !subject.records.versioned) {
    await run('write-refused-before-mutation', async () => {
      const before = subject.writeCalls();
      const store = storeOver(subject.records);
      const refusal = await store
        .write(keyFor(binding('owner-new')), { token: 'x' }, undefined)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      const expected = subject.records.writable ? 'unversioned' : 'read-only';
      check(
        refusal instanceof CredentialStoreError && refusal.code === expected,
        `the write was not refused as ${expected}`,
      );
      check(subject.writeCalls() === before, 'the store was written to');
      const stillThere = await store.read(keyFor(owner));
      check(stillThere !== undefined, 'a refused write removed a record');
    });
    return { passed, failed };
  }

  await run('create-update-and-stale-conflict', async () => {
    const store = storeOver(subject.records);
    const key = keyFor(binding('owner-c'));
    const first = await store.write(key, { token: 'one' }, undefined);
    check(first.ok, 'the first write did not commit');
    const created = await store.write(key, { token: 'again' }, undefined);
    check(!created.ok, 'a create over an existing key committed');
    const revision = first.ok ? first.revision : '';
    const second = await store.write(key, { token: 'two' }, revision);
    check(second.ok, 'an update on the current revision did not commit');
    const stale = await store.write(key, { token: 'stale' }, revision);
    check(!stale.ok, 'a write on a stale revision committed');
    const read = await store.read(key);
    check(JSON.stringify(read?.value) === '{"token":"two"}', 'a stale write hid the newer value');
    check(
      second.ok && read?.revision === second.revision,
      'the returned revision is not the stored one',
    );
  });

  await run('two-writers-one-revision', async () => {
    const key = keyFor(binding('owner-race'));
    const seedStore = storeOver(subject.records);
    const first = await seedStore.write(key, { token: 'zero' }, undefined);
    check(first.ok, 'the seed write did not commit');
    const revision = first.ok ? first.revision : '';
    // Both writers read the record, and neither may write until both have.
    const arrived = [deferred(), deferred()];
    let count = 0;
    const racing: SealedRecordStore = {
      ...subject.records,
      read: async (name) => {
        const current = await subject.records.read(name);
        const turn = count;
        count += 1;
        arrived[turn]?.resolve();
        await Promise.all(arrived.map((gate) => gate.promise));
        return current;
      },
    };
    const results = await Promise.all([
      storeOver(racing).write(key, { token: 'left' }, revision),
      storeOver(racing).write(key, { token: 'right' }, revision),
    ]);
    check(results.filter((result) => result.ok).length === 1, 'not exactly one writer committed');
    const winner = results[0]?.ok ? 'left' : 'right';
    const read = await storeOver(subject.records).read(key);
    check(
      JSON.stringify(read?.value) === `{"token":"${winner}"}`,
      'the stored value is not the winner’s',
    );
  });

  await run('tombstone-wins-over-a-write-that-read-first', async () => {
    const key = keyFor(binding('owner-revoked'));
    const store = storeOver(subject.records);
    const created = await store.write(key, { state: 'active' }, undefined);
    check(created.ok, 'the seed write did not commit');
    const revision = created.ok ? created.revision : '';
    const revoked = await store.write(key, { state: 'revoked' }, revision);
    check(revoked.ok, 'the tombstone did not commit');
    const late = await store.write(key, { state: 'active', renewed: true }, revision);
    check(!late.ok, 'a write that read before the tombstone committed after it');
    const read = await store.read(key);
    check(JSON.stringify(read?.value) === '{"state":"revoked"}', 'the tombstone did not stand');
  });

  await run('record-format-is-versioned-and-bound', async () => {
    const key = keyFor(binding('owner-format'));
    const store = storeOver(subject.records);
    const written = await store.write(key, { token: 'format' }, undefined);
    check(written.ok, 'the write did not commit');
    const stored = await subject.records.read(credentialSecretName(binding('owner-format')));
    const record: unknown = JSON.parse(stored?.text ?? 'null');
    check(
      typeof record === 'object' &&
        record !== null &&
        Object.hasOwn(record, 'format') &&
        (record as { format: unknown }).format === SEALED_CREDENTIAL_FORMAT &&
        (record as { version: unknown }).version === 2,
      'the stored record is not a version 2 record',
    );
  });

  return { passed, failed };
}
