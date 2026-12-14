import type { CredentialStore, StoredValue } from './types.ts';

/**
 * An issuer that answers discovery, keys, token and revocation from memory, and plays the browser
 * (`authorize`), for a host's tests. It imports nothing from Node and is reachable only from here.
 */
export { createFakeIssuer } from './fake-issuer.test-support.ts';
export type { FakeIssuerOptions, IdTokenOverrides } from './fake-issuer.test-support.ts';

/**
 * An in-process store with revisions, for tests. Nothing survives the process, so a host that
 * ships uses its own durable store.
 */
export function createMemoryCredentialStore(): CredentialStore {
  const entries = new Map<string, StoredValue>();
  const pending = new Map<string, unknown>();
  let counter = 0;
  return {
    read(key) {
      const entry = entries.get(key);
      return Promise.resolve(entry === undefined ? undefined : structuredClone(entry));
    },
    write(key, value, expectedRevision) {
      if (entries.get(key)?.revision !== expectedRevision)
        return Promise.resolve({ ok: false, reason: 'conflict' });
      counter += 1;
      const revision = String(counter);
      entries.set(key, { value: structuredClone(value), revision });
      return Promise.resolve({ ok: true, revision });
    },
    savePending(state, value) {
      pending.set(state, structuredClone(value));
      return Promise.resolve();
    },
    takePending(state) {
      const value = pending.get(state);
      pending.delete(state);
      return Promise.resolve(value);
    },
  };
}
