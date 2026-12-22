/**
 * COR-3248: an upgrade interrupted at every write step. Each record of the older format is read,
 * written and then removed; a process that dies before or after any of those writes loses no
 * secret, makes no second record or connection, and completes when it is tried again.
 */
import { importEncryptionKey } from '@lostgradient/cryptography';
import { createCredentialEligibilityStore } from '@lostgradient/host-eligibility';
import { credentialSecretName } from '@lostgradient/model-connections/credential-store';
import { signInBindingOf } from '@lostgradient/model-connections/sign-in-store';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { CHATGPT_CONNECTION_ID } from './chatgpt-plan.ts';
import { TEST_OWNER } from './home-credentials.test-support.ts';
import { createHomeCredentials } from './home-credentials.ts';
import {
  ACCOUNT,
  HOME_KEY,
  PLAN_RECORD,
  POINTER,
  sealedText,
  secretNameOf,
  STORE_KEYS,
} from './pre-upgrade-home.test-support.ts';
import { memoryHome } from './tool-source-memory-home.test-support.ts';
import { createWorkspaceSecrets } from './workspace-secrets.ts';

const STEPS = ['before', 'after'] as const;
const RENAMED = 'connection-renamed';

const SELECTION = {
  selectionId: `${CHATGPT_CONNECTION_ID}:1`,
  connectionId: CHATGPT_CONNECTION_ID,
  mode: 'plan',
  billing: 'plan',
  accountId: ACCOUNT.subject,
  generation: 1,
};
const ELIGIBILITY = {
  version: 1,
  generation: 1,
  blocked: {},
  selections: { [CHATGPT_CONNECTION_ID]: SELECTION },
};

/** Each record the older format held: what it was, and what the current host writes over it. */
const OLDER_RECORDS = [
  { name: 'account pointer', key: STORE_KEYS.pointer, older: POINTER, next: POINTER },
  {
    name: 'host record',
    key: STORE_KEYS.host,
    older: { version: 1, hostId: ACCOUNT.hostId },
    next: { version: 1, hostId: 'urn:uuid:00000000-0000-4000-8000-000000000002' },
  },
  {
    name: 'eligibility state',
    key: 'eligibility-state',
    older: ELIGIBILITY,
    next: { ...ELIGIBILITY, generation: 2 },
  },
  {
    name: 'client record',
    key: STORE_KEYS.account,
    older: PLAN_RECORD,
    next: { ...PLAN_RECORD, savedAt: PLAN_RECORD.savedAt + 1 },
  },
] as const;

/** A home whose next write of one secret file can be interrupted, before or after it lands. */
function interruptibleHome() {
  const home = memoryHome('local');
  const fault: { name: string | undefined; step: (typeof STEPS)[number] } = {
    name: undefined,
    step: 'before',
  };
  const secrets = home.bungalow.deploymentSecrets;
  const bungalow = {
    ...home.bungalow,
    deploymentSecrets: {
      ...secrets,
      async write(name: string, value: string) {
        if (fault.name !== name) return secrets.write(name, value);
        fault.name = undefined;
        if (fault.step === 'after') await secrets.write(name, value);
        throw new Error('interrupted');
      },
    },
  };
  /** The sealed credentials as a new process over the home has them. */
  const restart = async () =>
    createHomeCredentials({
      bungalow,
      keys: { current: await importEncryptionKey(HOME_KEY.material) },
      ownerId: TEST_OWNER,
      audience: 'deployment-1',
    });
  const reopened = async () => {
    const credentials = await restart();
    return credentials.signInStore;
  };
  const sealedName = (key: string) =>
    credentialSecretName(signInBindingOf(TEST_OWNER, bungalow.workspaceId, key));
  const sealedCount = () =>
    [...home.state.secrets.keys()].filter((name) => name.startsWith('sealed-credential-')).length;
  return { home, fault, restart, reopened, sealedName, sealedCount };
}

/** An older home holding the pointer and one more record, as the pinned writer wrote them. */
async function olderHome(record: { readonly key: string; readonly older: unknown }) {
  const world = interruptibleHome();
  for (const { key, older } of [{ key: STORE_KEYS.pointer, older: POINTER }, record])
    world.home.state.secrets.set(secretNameOf(key), await sealedText(key, older, HOME_KEY));
  return world;
}

describe('an upgrade interrupted at a write of a sealed record', () => {
  for (const record of OLDER_RECORDS) {
    for (const step of STEPS) {
      test(`${step} the ${record.name} is written: both reads hold a secret, and the retry completes`, async () => {
        const world = await olderHome(record);
        const pinned = world.home.state.secrets.get(secretNameOf(record.key));
        const store = await world.reopened();
        const read = await store.read(record.key);
        Object.assign(world.fault, { name: world.sealedName(record.key), step });

        await rejectionOf(store.write(record.key, record.next, read?.revision));

        // Nothing is removed by a write that never said it committed.
        expect(world.home.state.secrets.get(secretNameOf(record.key))).toBe(pinned);
        const again = await world.reopened();
        const seen = await again.read(record.key);
        expect(seen?.value).toEqual(step === 'before' ? record.older : record.next);
        expect(await again.write(record.key, record.next, seen?.revision)).toMatchObject({
          ok: true,
        });
        const kept = await again.read(record.key);
        expect(kept?.value).toEqual(record.next);
        expect(world.sealedCount()).toBe(1);
        expect(world.home.state.secrets.get(secretNameOf(record.key))).toBe('');
      });
    }
  }

  for (const step of STEPS) {
    test(`${step} the plan model list is written: there is one list or none, and the retry completes`, async () => {
      const world = interruptibleHome();
      const list = { version: 1, subject: ACCOUNT.subject, freshness: 'now', models: [] };
      const store = await world.reopened();
      Object.assign(world.fault, { name: world.sealedName('chatgpt-plan-catalog'), step });

      await rejectionOf(store.write('chatgpt-plan-catalog', list, undefined));

      const again = await world.reopened();
      const seen = await again.read('chatgpt-plan-catalog');
      expect(seen?.value).toEqual(step === 'before' ? undefined : list);
      expect(await again.write('chatgpt-plan-catalog', list, seen?.revision)).toMatchObject({
        ok: true,
      });
      expect(world.sealedCount()).toBe(1);
    });

    test(`${step} the renamed selection is written: it stays one selection, and the retry completes`, async () => {
      const record = OLDER_RECORDS[2];
      const world = await olderHome(record);
      const eligibilityOver = async () =>
        createCredentialEligibilityStore(await world.reopened(), {
          renamed: { [CHATGPT_CONNECTION_ID]: RENAMED },
        });
      const first = await eligibilityOver();
      const read = await first.read();
      Object.assign(world.fault, { name: world.sealedName(record.key), step });

      await rejectionOf(first.write(read.state, read.revision));

      const again = await eligibilityOver();
      const seen = await again.read();
      expect([...seen.state.selections.keys()]).toEqual([RENAMED]);
      expect(seen.state.selections.get(RENAMED)).toMatchObject({ generation: 1 });
      expect(await again.write(seen.state, seen.revision)).toBe(true);
      const reread = await world.reopened();
      const stored = await reread.read(record.key);
      if (stored === undefined) throw new Error('no stored state');
      const { selections } = stored.value as typeof ELIGIBILITY;
      expect(Object.keys(selections)).toEqual([RENAMED]);
      expect(world.sealedCount()).toBe(1);
    });

    test(`${step} the registry is written: the retry names one plan connection`, async () => {
      const world = await olderHome(OLDER_RECORDS[3]);
      const credentials = await world.restart();
      const registryName = credentialSecretName({
        ownerId: TEST_OWNER,
        workspaceId: world.home.bungalow.workspaceId,
        provider: 'connection-registry',
        connectionId: 'registry',
      });
      Object.assign(world.fault, { name: registryName, step });

      const interrupted = await credentials.reconcileConnections([]);
      const restarted = await world.restart();
      const retried = await restarted.reconcileConnections([]);

      expect(interrupted.failed).toEqual(['chatgpt']);
      expect(retried.failed).toEqual([]);
      expect(retried.connections).toEqual(interrupted.connections);
      expect(await credentials.registry.list()).toEqual(retried.connections);
      expect(retried.connections).toHaveLength(1);
    });
  }
});

describe('an upgrade interrupted at the removal of a superseded record', () => {
  for (const record of OLDER_RECORDS) {
    for (const step of STEPS) {
      test(`${step} the older ${record.name} is emptied: the new one stands, and the next start finishes`, async () => {
        const world = await olderHome(record);
        const store = await world.reopened();
        const read = await store.read(record.key);
        Object.assign(world.fault, { name: secretNameOf(record.key), step });

        expect(await store.write(record.key, record.next, read?.revision)).toMatchObject({
          ok: true,
        });

        const again = await world.restart();
        await again.removeSupersededRecords();
        expect(world.home.state.secrets.get(secretNameOf(record.key))).toBe('');
        const kept = await again.signInStore.read(record.key);
        expect(kept?.value).toEqual(record.next);
        expect(world.sealedCount()).toBe(1);
      });
    }
  }

  for (const failure of ['before-replacing', 'after-replacing'] as const) {
    test(`a published record emptied with a failure ${failure} the configuration is emptied on retry`, async () => {
      const world = interruptibleHome();
      const older = createWorkspaceSecrets(world.home.bungalow);
      const name = secretNameOf(STORE_KEYS.account);
      await older.write(name, await sealedText(STORE_KEYS.account, PLAN_RECORD, HOME_KEY));
      await older.write(
        secretNameOf(STORE_KEYS.pointer),
        await sealedText(STORE_KEYS.pointer, POINTER, HOME_KEY),
      );
      const store = await world.reopened();
      const read = await store.read(STORE_KEYS.account);
      world.home.state.configurationFailure = failure;

      expect(await store.write(STORE_KEYS.account, PLAN_RECORD, read?.revision)).toMatchObject({
        ok: true,
      });

      world.home.state.configurationFailure = 'none';
      const again = await world.restart();
      await again.removeSupersededRecords();
      expect(await older.read(name)).toBe('');
      const kept = await again.signInStore.read(STORE_KEYS.account);
      expect(kept?.value).toEqual(PLAN_RECORD);
      expect(world.sealedCount()).toBe(1);
    });
  }

  test('reports a record it cannot empty, so a sign-out does not claim to have removed it', async () => {
    const record = OLDER_RECORDS[3];
    const world = await olderHome(record);
    const credentials = await world.restart();
    const read = await credentials.signInStore.read(record.key);
    Object.assign(world.fault, { name: secretNameOf(record.key), step: 'before' });
    await credentials.signInStore.write(record.key, record.next, read?.revision);
    Object.assign(world.fault, { name: secretNameOf(record.key), step: 'before' });

    await rejectionOf(credentials.removeSupersededRecords());

    expect(world.home.state.secrets.get(secretNameOf(record.key))).not.toBe('');
  });
});
