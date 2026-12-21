import type {
  AccountAuthoritySnapshot,
  AccountTransition,
  ChatgptAccountOptions,
} from './account.ts';
import { createChatgptAccount } from './account.ts';
import { createFakeIssuer } from './fake-issuer.ts';
import type { CredentialStore } from './types.ts';

/** A callback listener whose browser redirect the test delivers by hand. */
export interface SyntheticListener {
  port: number;
  expectedState: string | undefined;
  closed: boolean;
  /** Delivers the redirect the issuer's fake browser produced. */
  deliver(query: URLSearchParams | string): void;
}

export interface ExampleHostOptions {
  /** A remote home is not eligible: it may hold no ChatGPT credential. Defaults to local. */
  environment?: 'local' | 'remote';
  scope?: { owner: string; installation: string };
  fetchCatalog?: ChatgptAccountOptions<string>['fetchCatalog'];
}

/**
 * A complete independent host for the account workflow, in memory: a fake issuer, a disposable
 * credential store that records its writes, a mutable host authority, synthetic redirects in place
 * of a browser and a listener that never opens a port. A test (or a host's own harness) builds an
 * account over it with `startSession()`, and a second call is a restart over the same store.
 */
export async function createExampleHost(options: ExampleHostOptions = {}) {
  const clock = { time: Date.UTC(2026, 11, 12, 12, 0, 0) };
  const now = () => clock.time;
  const issuer = await createFakeIssuer({ now });
  const scope = options.scope ?? { owner: 'owner-1', installation: 'installation-1' };

  const entries = new Map<string, { value: unknown; revision: string }>();
  const pending = new Map<string, unknown>();
  const writes: string[] = [];
  const takenPending: string[] = [];
  let counter = 0;
  /** The disposable store: in memory, with revisions, recording every write and every take. */
  const store: CredentialStore = {
    read(key) {
      const entry = entries.get(key);
      return Promise.resolve(entry === undefined ? undefined : structuredClone(entry));
    },
    write(key, value, expectedRevision) {
      if (entries.get(key)?.revision !== expectedRevision)
        return Promise.resolve({ ok: false, reason: 'conflict' });
      counter += 1;
      writes.push(key);
      entries.set(key, { value: structuredClone(value), revision: String(counter) });
      return Promise.resolve({ ok: true, revision: String(counter) });
    },
    savePending(state, value) {
      pending.set(state, structuredClone(value));
      return Promise.resolve();
    },
    takePending(state) {
      takenPending.push(state);
      const value = pending.get(state);
      pending.delete(state);
      return Promise.resolve(value);
    },
  };

  /** What the host's own records say now. Changing it is how a test revokes or replaces. */
  const authority: AccountAuthoritySnapshot = {
    owner: scope.owner,
    installation: scope.installation,
    epoch: '1',
    revoked: false,
    deploymentAvailable: options.environment !== 'remote',
  };

  const listeners: SyntheticListener[] = [];
  const transitions: AccountTransition[] = [];

  /** The synthetic listener: it opens no port and waits for `deliver`. */
  const listen: ChatgptAccountOptions<string>['listen'] = ({ signal }) => {
    let deliver: (query: URLSearchParams | string) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const callback = new Promise<URLSearchParams | string>((resolve, reject) => {
      deliver = resolve;
      fail = reject;
    });
    callback.catch(() => undefined);
    const listener: SyntheticListener & {
      expectState(state: string): void;
      callback: Promise<URLSearchParams | string>;
      close(): Promise<void>;
    } = {
      port: 45_000 + listeners.length,
      expectedState: undefined,
      closed: false,
      deliver: (query) => deliver(query),
      expectState(state) {
        listener.expectedState = state;
      },
      callback,
      close() {
        listener.closed = true;
        fail(new Error('closed'));
        return Promise.resolve();
      },
    };
    signal.addEventListener('abort', () => fail(new Error('aborted')), { once: true });
    listeners.push(listener);
    return Promise.resolve(listener);
  };

  function startSession(overrides: Partial<ChatgptAccountOptions<string>> = {}) {
    return createChatgptAccount<string>({
      scope,
      store,
      fetch: issuer.fetch,
      applicationName: 'Example Host',
      now,
      wait: () => Promise.resolve(),
      authority: () => Promise.resolve({ ...authority }),
      listen,
      notify: (transition) => transitions.push(transition),
      ...(options.fetchCatalog === undefined ? {} : { fetchCatalog: options.fetchCatalog }),
      ...overrides,
    });
  }

  /** Plays the browser for a sign-in the account began: the callback of the newest listener. */
  function redirect(authorizationUrl: string, callback?: Parameters<typeof issuer.authorize>[1]) {
    return issuer.authorize(new URL(authorizationUrl), callback);
  }

  return {
    clock,
    issuer,
    store,
    authority,
    listeners,
    transitions,
    writes,
    takenPending,
    pending,
    entries,
    startSession,
    listen,
    redirect,
  };
}

export type ExampleHost = Awaited<ReturnType<typeof createExampleHost>>;
