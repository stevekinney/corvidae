/** A `storageSessions` store under test, over any storage, in Bun or in workerd. */
import type { Storage } from '@lostgradient/storage';

import {
  faultyStorage,
  storeFaults,
  type StoreUnderTest,
} from './session-contract.test-support.ts';

type Api = typeof import('../sessions.ts');

const segment = (personId: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(personId)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** Wraps `storage` with the faults and the direct reads the suite uses. */
export function storageUnderTest(api: Api, storage: Storage): StoreUnderTest {
  const faults = storeFaults();
  return {
    faults,
    store: api.storageSessions(faultyStorage(storage, faults)),
    async rows(personId) {
      const found = await Array.fromAsync(storage.scan(`sessions:app:${segment(personId)}:`));
      return found.map(([key, bytes]) => [key, new TextDecoder().decode(bytes)]);
    },
    plant: (_personId, key, record) =>
      storage.put(key, new TextEncoder().encode(JSON.stringify(record))),
    purgeExpired: (sessions) => sessions.purge(),
    retryPurge: (sessions) => sessions.purge(),
    storageFaults: faults,
  };
}
