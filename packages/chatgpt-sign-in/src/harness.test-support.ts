import { createFakeIssuer } from './fake-issuer.test-support.ts';
import type { ChatgptSignInOptions, CredentialRecord, CredentialStore } from './index.ts';
import { createChatgptSignIn } from './index.ts';
import { parseCredentialRecord } from './records.ts';
import { createMemoryCredentialStore } from './testing.ts';

export const redirectPort = 45_871;

/** A store whose writes can be made to fail, to play a disk or network that stops answering. */
function createFlakyStore(inner: CredentialStore = createMemoryCredentialStore()) {
  const behavior = { failWrites: false, failReads: false, failPending: false, writes: 0 };
  const store: CredentialStore = {
    read(key) {
      if (behavior.failReads) return Promise.reject(new Error('the store is unavailable'));
      return inner.read(key);
    },
    write(key, value, expectedRevision) {
      behavior.writes += 1;
      if (behavior.failWrites) return Promise.reject(new Error('the store is unavailable'));
      return inner.write(key, value, expectedRevision);
    },
    savePending(state, value, expiresAt) {
      if (behavior.failPending) return Promise.reject(new Error('the store is unavailable'));
      return inner.savePending(state, value, expiresAt);
    },
    takePending(state) {
      if (behavior.failPending) return Promise.reject(new Error('the store is unavailable'));
      return inner.takePending(state);
    },
  };
  return { store, behavior, inner };
}

export async function createHarness(overrides: Partial<ChatgptSignInOptions> = {}) {
  const clock = { time: Date.UTC(2026, 11, 12, 12, 0, 0) };
  const now = () => clock.time;
  const issuer = await createFakeIssuer({ now });
  const flaky = createFlakyStore();
  const signIn = createChatgptSignIn({
    store: flaky.store,
    fetch: issuer.fetch,
    applicationName: 'Test Application',
    now,
    // No test sleeps by omission: a test that wants the delays injects its own `wait`.
    wait: () => Promise.resolve(),
    ...overrides,
  });

  async function signInNewAccount(callback?: Parameters<typeof issuer.authorize>[1]) {
    const { authorizationUrl } = await signIn.begin({ redirectPort });
    return signIn.complete(issuer.authorize(authorizationUrl, callback));
  }

  async function readRecord(clientId: string): Promise<CredentialRecord> {
    const stored = await flaky.inner.read(clientId);
    if (stored === undefined) throw new Error('no record');
    return parseCredentialRecord(stored.value);
  }

  /** Plays a second process: saves a record directly, moving the key's revision. */
  async function saveFromAnotherProcess(record: CredentialRecord): Promise<void> {
    const stored = await flaky.inner.read(record.clientId);
    await flaky.inner.write(record.clientId, record, stored?.revision);
  }

  return { clock, issuer, signIn, flaky, signInNewAccount, readRecord, saveFromAnotherProcess };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}
