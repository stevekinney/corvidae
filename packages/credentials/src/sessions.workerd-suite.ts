/** The session suites inside workerd: memory, D1 and both kinds of Durable Object. */
import type { DurableObjectNamespace } from '@cloudflare/workers-types';
import { MemoryStorage } from '@lostgradient/storage';
import { D1Storage, migrate, type D1Database } from '@lostgradient/storage-d1';
import { runDurableObjectAlarm, runInDurableObject } from '@lostgradient/workerd-testing/runtime';
import { env } from 'cloudflare:workers';

import { describeApprovalContract } from './fixtures/approval-contract.test-support.ts';
import {
  endedByAlarm,
  objectFaults,
  type PersonSessions,
} from './fixtures/person-sessions.test-support.ts';
import {
  describeCookieContract,
  describeSessionAlarmContract,
  describeSessionContract,
  describeSessionObjectContract,
  describeStorageStoreContract,
  faultyFind,
  storeFaults,
  type AlarmUnderTest,
} from './fixtures/session-contract.test-support.ts';
import { storageUnderTest } from './fixtures/storage-harness.test-support.ts';
import * as api from './sessions.ts';

/** The parts of `ctx.storage` the suite reads and writes behind the service's back. */
type Storage = {
  list(options: { prefix: string }): Promise<Map<string, unknown>>;
  put(key: string, value: unknown): Promise<void>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
};

const segment = (personId: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(personId)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

function objectStore(binding: string): AlarmUnderTest {
  const namespace = env[binding] as DurableObjectNamespace<PersonSessions>;
  const find = (personId: string) => namespace.get(namespace.idFromName(personId));
  const inside = <Result>(
    personId: string,
    run: (object: PersonSessions, storage: Storage) => Promise<Result>,
  ) =>
    runInDurableObject(
      find(personId) as unknown as Parameters<typeof runInDurableObject>[0],
      (object: PersonSessions, state) => run(object, state.storage as unknown as Storage),
    );
  const faults = storeFaults();
  return {
    faults,
    // The stub goes in as `@cloudflare/workers-types` types it, so the type check covers it.
    store: api.durableObjectSessions(faultyFind(find, faults)),
    rows: (personId) =>
      inside(personId, async (_object, storage) => {
        const found = await storage.list({ prefix: `sessions:app:${segment(personId)}:` });
        return [...found].map(([key, value]): [string, string] => [key, JSON.stringify(value)]);
      }),
    plant: (personId, key, record) =>
      inside(personId, (_object, storage) => storage.put(key, record)),
    // As the platform does it: the alarm is cleared, then its handler runs.
    async purgeExpired(_sessions, personId) {
      await runDurableObjectAlarm(
        find(personId) as unknown as Parameters<typeof runDurableObjectAlarm>[0],
      );
    },
    // The platform retries a rejected alarm by running the handler again.
    async retryPurge(_sessions, personId) {
      await inside(personId, (object) => object.alarm());
    },
    storageFaults: objectFaults,
    scheduled: (personId) => inside(personId, (_object, storage) => storage.getAlarm()),
    schedule: (personId, time) => inside(personId, (_object, storage) => storage.setAlarm(time)),
    endedByAlarm: () => endedByAlarm,
  };
}

const database = env['DB'] as D1Database;
const stores = {
  'memory storage': async () => storageUnderTest(api, new MemoryStorage()),
  'D1 storage': async () => {
    await migrate(database);
    return storageUnderTest(api, new D1Storage(database));
  },
  'SQLite objects': async () => objectStore('PERSON_SESSIONS'),
  'key-value objects': async () => objectStore('KEY_VALUE_SESSIONS'),
};

describeCookieContract(api, ['\u00a0', '\u2000', '\u3000', '\ufeff']);
describeStorageStoreContract(api, () => new MemoryStorage());
for (const [name, open] of Object.entries(stores)) {
  describeSessionContract(api, name, open);
  describeApprovalContract(api, name, open);
}
for (const [name, binding] of [
  ['SQLite objects', 'PERSON_SESSIONS'],
  ['key-value objects', 'KEY_VALUE_SESSIONS'],
] as const)
  describeSessionAlarmContract(api, name, async () => objectStore(binding));
const objects = env['PERSON_SESSIONS'] as DurableObjectNamespace<PersonSessions>;
describeSessionObjectContract(() => objects.get(objects.idFromName('calls')));
