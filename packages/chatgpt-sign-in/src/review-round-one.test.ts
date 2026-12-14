import { describe, expect, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing';

import type { ChatgptSignInError } from './errors.ts';
import { createHarness, redirectPort, rejection } from './harness.test-support.ts';
import { createChatgptSignIn } from './index.ts';
import { parseCredentialRecord } from './records.ts';
import { createMemoryCredentialStore } from './testing.ts';
import type { CredentialStore } from './types.ts';

const minute = 60_000;
const discoveryUrl = 'https://auth.openai.com/.well-known/openid-configuration';

async function failure(promise: Promise<unknown>): Promise<ChatgptSignInError> {
  return (await rejection(promise)) as ChatgptSignInError;
}

/** A promise a test settles by hand, to hold a fake response. */
function gate() {
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}

describe('the issued client survives a rejected first exchange', () => {
  test('the next sign-in reuses the issued client identifier and registers no second client', async () => {
    const harness = await createHarness();
    const first = await harness.signIn.begin({ redirectPort });
    harness.issuer.state.onToken = () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    const rejected = await failure(
      harness.signIn.complete(harness.issuer.authorize(first.authorizationUrl)),
    );
    expect(rejected.code).toBe('code_rejected');
    harness.issuer.state.onToken = undefined;

    const second = await harness.signIn.begin({ redirectPort });
    expect(second.authorizationUrl.searchParams.get('client_id')).toBe('issued-client-1');
    expect(second.authorizationUrl.searchParams.has('agent_name_hint')).toBe(false);
    const session = await harness.signIn.complete(
      harness.issuer.authorize(second.authorizationUrl, { omitClientId: true }),
    );
    expect(session.clientId).toBe('issued-client-1');

    // The client is claimed now: the next new account registers again.
    const third = await harness.signIn.begin({ redirectPort });
    expect(third.authorizationUrl.searchParams.get('client_id')).toBe('dynamic_agent_client');
  });
});

describe('revocation is asked again when the issuer cannot be reached', () => {
  async function signedOut(respond: (call: number) => Response | undefined) {
    const waits: number[] = [];
    const harness = await createHarness({
      wait: (milliseconds) => {
        waits.push(milliseconds);
        return Promise.resolve();
      },
    });
    const session = await harness.signInNewAccount();
    let calls = 0;
    harness.issuer.state.onRevocation = () => {
      calls += 1;
      return respond(calls);
    };
    const result = await harness.signIn.signOut(session.clientId);
    return { result, calls, waits, harness, clientId: session.clientId };
  }

  test('a 5xx twice and then a 200 is confirmed after three requests', async () => {
    const { result, calls, waits } = await signedOut((call) =>
      call < 3 ? new Response('', { status: 503 }) : undefined,
    );
    expect(result.revocation).toBe('confirmed');
    expect(calls).toBe(3);
    expect(waits).toHaveLength(2);
  });

  test('three failures leave the outcome not confirmed and the tokens cleared', async () => {
    const { result, calls, harness, clientId } = await signedOut(
      () => new Response('', { status: 502 }),
    );
    expect(result).toEqual({ revocation: 'not_confirmed', clearedLocally: true });
    expect(calls).toBe(3);
    const resolved1 = await harness.readRecord(clientId);
    expect(resolved1.tokens).toBeNull();
  });

  test('a 4xx is not retried', async () => {
    const { result, calls, waits } = await signedOut(
      () => new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 }),
    );
    expect(result.revocation).toBe('not_confirmed');
    expect(calls).toBe(1);
    expect(waits).toEqual([]);
  });
});

describe('revocation is asked again after a network failure', () => {
  async function signedOutOffline(failures: number) {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    let calls = 0;
    harness.issuer.state.onRevocation = () => {
      calls += 1;
      if (calls <= failures) throw new Error('offline');
      return undefined;
    };
    const result = await harness.signIn.signOut(session.clientId);
    return { result, calls };
  }

  test('twice and then a 200 is confirmed after three requests', async () => {
    const { result, calls } = await signedOutOffline(2);
    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(calls).toBe(3);
  });

  test('three failures leave the outcome not confirmed and the tokens cleared', async () => {
    const { result, calls } = await signedOutOffline(3);
    expect(result).toEqual({ revocation: 'not_confirmed', clearedLocally: true });
    expect(calls).toBe(3);
  });
});

describe('a sign-out in one process never clears a token it did not send for revocation', () => {
  /** A second process: its own client over the same store, with the revocation held on the first. */
  async function twoProcesses() {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const held = gate();
    let revocations = 0;
    const processA = createChatgptSignIn({
      store: harness.flaky.store,
      fetch: async (input, init) => {
        if (input.endsWith('/oauth/revoke')) {
          revocations += 1;
          if (revocations === 1) await held.opened;
        }
        return harness.issuer.fetch(input, init);
      },
      applicationName: 'Test Application',
      now: () => harness.clock.time,
      wait: () => Promise.resolve(),
    });
    const processB = createChatgptSignIn({
      store: harness.flaky.store,
      fetch: harness.issuer.fetch,
      applicationName: 'Test Application',
      now: () => harness.clock.time,
      wait: () => Promise.resolve(),
    });
    const initial = await harness.readRecord(session.clientId);
    const first = initial.tokens?.refreshToken ?? '';
    const started = () => revocations > 0;
    return { harness, session, held, processA, processB, first, started };
  }

  test('process B renews during process A revocation: both tokens are revoked', async () => {
    const { harness, session, held, processA, processB, first, started } = await twoProcesses();
    const signingOut = processA.signOut(session.clientId);
    await waitUntil(started);
    harness.clock.time += 58 * minute;
    await processB.getAccessToken(session.clientId);
    const renewed = harness.issuer.issuedTokens.at(-1) ?? '';
    held.release();
    const result = await signingOut;
    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(harness.issuer.revokedTokens).toContain(first);
    expect(harness.issuer.revokedTokens).toContain(renewed);
    const cleared = await harness.readRecord(session.clientId);
    expect(cleared.tokens).toBeNull();
  });

  test('process B completes a sign-in for the account during the revocation: both tokens are revoked', async () => {
    const { harness, session, held, processA, processB, first, started } = await twoProcesses();
    const signingOut = processA.signOut(session.clientId);
    await waitUntil(started);
    const { authorizationUrl } = await processB.begin({
      redirectPort,
      clientId: session.clientId,
    });
    await processB.complete(
      harness.issuer.authorize(authorizationUrl, { subject: `subject-${session.clientId}` }),
    );
    const signedInAgain = harness.issuer.issuedTokens.at(-2) ?? '';
    held.release();
    const result = await signingOut;
    expect(result).toEqual({ revocation: 'confirmed', clearedLocally: true });
    expect(harness.issuer.revokedTokens).toContain(first);
    expect(harness.issuer.revokedTokens).toContain(signedInAgain);
    const cleared = await harness.readRecord(session.clientId);
    expect(cleared.tokens).toBeNull();
  });

  test('a record that keeps moving after four passes is left as it is, never reported as cleared', async () => {
    const inner = createMemoryCredentialStore();
    const refusingClears: CredentialStore = {
      ...inner,
      read: (key) => inner.read(key),
      write: (key, value, expectedRevision) =>
        key.startsWith('issued-client') && (value as { tokens: unknown }).tokens === null
          ? Promise.resolve({ ok: false, reason: 'conflict' })
          : inner.write(key, value, expectedRevision),
    };
    const harness = await createHarness({ store: refusingClears });
    const session = await harness.signInNewAccount();
    const result = await harness.signIn.signOut(session.clientId);
    expect(result).toEqual({ revocation: 'not_confirmed', clearedLocally: false });
    expect(harness.issuer.requestsTo('/oauth/revoke')).toHaveLength(4);
    const stored = await inner.read(session.clientId);
    expect(parseCredentialRecord(stored?.value).tokens).not.toBeNull();
  });
});

describe('concurrent sign-outs for one account share one result', () => {
  test('a second call joins the first and gets the same failure', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    harness.flaky.behavior.failWrites = true;
    const first = harness.signIn.signOut(session.clientId);
    const second = harness.signIn.signOut(session.clientId);
    const firstError = await failure(first);
    const secondError = await failure(second);
    expect(firstError.code).toBe('store_failed');
    expect(secondError).toBe(firstError);
  });

  test('a second call joins the first and gets the same result', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    const [first, second] = await Promise.all([
      harness.signIn.signOut(session.clientId),
      harness.signIn.signOut(session.clientId),
    ]);
    expect(second).toBe(first);
    expect(harness.issuer.requestsTo('/oauth/revoke')).toHaveLength(1);
  });
});

describe('a store failure inside complete keeps its own code', () => {
  test('a credential save that throws after a successful exchange is store_failed, not retryable', async () => {
    const inner = createMemoryCredentialStore();
    const failing: CredentialStore = {
      ...inner,
      read: (key) => inner.read(key),
      write: (key, value, expectedRevision) =>
        key.startsWith('issued-client')
          ? Promise.reject(new Error('the store is unavailable'))
          : inner.write(key, value, expectedRevision),
    };
    const harness = await createHarness({ store: failing });
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const query = harness.issuer.authorize(authorizationUrl);
    const error = await failure(harness.signIn.complete(query));
    expect(error.code).toBe('store_failed');
    expect(error.retryable).toBe(false);
    expect((error.cause as Error).message).toBe('the store is unavailable');
    const again = await failure(harness.signIn.complete(query));
    expect(again.code).toBe('state_unknown');
  });
});

describe('pending attempts live in the injected store', () => {
  test('begin on one client and complete on another sharing the store', async () => {
    const harness = await createHarness();
    const other = createChatgptSignIn({
      store: harness.flaky.store,
      fetch: harness.issuer.fetch,
      applicationName: 'Test Application',
      now: () => harness.clock.time,
    });
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const session = await other.complete(harness.issuer.authorize(authorizationUrl));
    expect(session.signedIn).toBe(true);
  });

  test('the state is single use across clients', async () => {
    const harness = await createHarness();
    const other = createChatgptSignIn({
      store: harness.flaky.store,
      fetch: harness.issuer.fetch,
      applicationName: 'Test Application',
      now: () => harness.clock.time,
    });
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const query = harness.issuer.authorize(authorizationUrl);
    await other.complete(query);
    const resolved2 = await failure(harness.signIn.complete(query));
    expect(resolved2.code).toBe('state_unknown');
  });
});

describe('complete never claims a retry it cannot honor', () => {
  async function spent(prepare: (harness: Awaited<ReturnType<typeof createHarness>>) => void) {
    const harness = await createHarness();
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const query = harness.issuer.authorize(authorizationUrl);
    prepare(harness);
    const error = await failure(harness.signIn.complete(query));
    expect(error.code).toBe('begin_again');
    expect(error.retryable).toBe(false);
    const resolved3 = await failure(harness.signIn.complete(query));
    expect(resolved3.code).toBe('state_unknown');
  }

  test('a network failure', async () => {
    const harness = await createHarness();
    const failing = createChatgptSignIn({
      store: harness.flaky.store,
      fetch: (input, init) =>
        input.endsWith('/oauth/token')
          ? Promise.reject(new Error('offline'))
          : harness.issuer.fetch(input, init),
      applicationName: 'Test Application',
      now: () => harness.clock.time,
    });
    const { authorizationUrl } = await failing.begin({ redirectPort });
    const error = await failure(failing.complete(harness.issuer.authorize(authorizationUrl)));
    expect(error.code).toBe('begin_again');
    expect(error.retryable).toBe(false);
  });

  test('a 5xx from the token endpoint', async () => {
    await spent((harness) => {
      harness.issuer.state.onToken = () => new Response('', { status: 503 });
    });
  });

  test('a key fetch that fails', async () => {
    await spent((harness) => {
      harness.issuer.state.keysUnavailable = true;
    });
  });

  test('a store conflict on the final save', async () => {
    const inner = createMemoryCredentialStore();
    const conflicting: CredentialStore = {
      ...inner,
      read: (key) => inner.read(key),
      write: (key, value, expectedRevision) =>
        key.startsWith('issued-client')
          ? Promise.resolve({ ok: false, reason: 'conflict' })
          : inner.write(key, value, expectedRevision),
    };
    const harness = await createHarness({ store: conflicting });
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const query = harness.issuer.authorize(authorizationUrl);
    const error = await failure(harness.signIn.complete(query));
    expect(error.code).toBe('begin_again');
    expect(error.retryable).toBe(false);
    const resolved4 = await failure(harness.signIn.complete(query));
    expect(resolved4.code).toBe('state_unknown');
  });
});

describe('a store that throws becomes a typed error with the original as its cause', () => {
  function expectStoreFailure(error: ChatgptSignInError) {
    expect(error.code).toBe('store_failed');
    expect((error.cause as Error).message).toBe('the store is unavailable');
    expect(error.message).not.toContain('token');
  }

  test('begin', async () => {
    const harness = await createHarness();
    harness.flaky.behavior.failReads = true;
    expectStoreFailure(await failure(harness.signIn.begin({ redirectPort })));
  });

  test('complete, and the same callback completes once the store answers', async () => {
    const harness = await createHarness();
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort });
    const query = harness.issuer.authorize(authorizationUrl);
    harness.flaky.behavior.failPending = true;
    const error = await failure(harness.signIn.complete(query));
    expectStoreFailure(error);
    expect(error.retryable).toBe(true);
    harness.flaky.behavior.failPending = false;
    const resolved5 = await harness.signIn.complete(query);
    expect(resolved5.signedIn).toBe(true);
  });

  test('getAccessToken', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    harness.flaky.behavior.failReads = true;
    expectStoreFailure(await failure(harness.signIn.getAccessToken(session.clientId)));
  });

  test('signOut', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    harness.flaky.behavior.failReads = true;
    expectStoreFailure(await failure(harness.signIn.signOut(session.clientId)));
  });

  test('clearing the tokens after a terminal refresh error', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    harness.clock.time += 58 * minute;
    harness.issuer.state.onToken = () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    harness.flaky.behavior.failWrites = true;
    expectStoreFailure(await failure(harness.signIn.getAccessToken(session.clientId)));
  });
});

describe('a sign-out fences renewals for its account', () => {
  async function secondClient(
    harness: Awaited<ReturnType<typeof createHarness>>,
    held: Promise<void>,
  ) {
    return createChatgptSignIn({
      store: harness.flaky.store,
      fetch: async (input, init) => {
        if (input === discoveryUrl) await held;
        return harness.issuer.fetch(input, init);
      },
      applicationName: 'Test Application',
      now: () => harness.clock.time,
    });
  }

  test('a renewal asked for while discovery is held is refused, and the latest token is revoked', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    harness.clock.time += 58 * minute;
    const resolved6 = await harness.readRecord(session.clientId);
    const latest = resolved6.tokens?.refreshToken ?? '';
    const discovery = gate();
    const client = await secondClient(harness, discovery.opened);
    const tokenRequestsBefore = harness.issuer.requestsTo('/oauth/token').length;

    const signingOut = client.signOut(session.clientId);
    const refused = await failure(client.getAccessToken(session.clientId));
    expect(refused.code).toBe('sign_in_again');
    expect(refused.reason).toBe('signed_out');
    discovery.release();
    const resolved7 = await signingOut;
    expect(resolved7.revocation).toBe('confirmed');

    expect(harness.issuer.revokedTokens).toEqual([latest]);
    expect(harness.issuer.requestsTo('/oauth/token')).toHaveLength(tokenRequestsBefore);
    const resolved8 = await failure(client.getAccessToken(session.clientId));
    expect(resolved8.code).toBe('sign_in_again');
  });

  test('a renewal already in flight finishes first, and its token is the one revoked', async () => {
    const harness = await createHarness();
    const session = await harness.signInNewAccount();
    harness.clock.time += 58 * minute;
    const response = gate();
    harness.issuer.state.onToken = () => response.opened.then(() => undefined);
    const renewing = harness.signIn.getAccessToken(session.clientId);
    const signingOut = harness.signIn.signOut(session.clientId);
    response.release();
    await renewing;
    await signingOut;
    const renewed = await harness.flaky.inner.read(session.clientId);
    // The renewal's response is the last the issuer issued: its refresh token follows its access token.
    expect(harness.issuer.revokedTokens).toEqual([harness.issuer.issuedTokens.at(-1) ?? '']);
    expect(parseCredentialRecord(renewed?.value).tokens).toBeNull();
  });
});

describe('the in-memory store is for tests', () => {
  test('the root entry no longer exports it, and ./testing does', async () => {
    const root = (await import('./index.ts')) as Record<string, unknown>;
    expect('createMemoryCredentialStore' in root).toBe(false);
    expect(typeof createMemoryCredentialStore).toBe('function');
  });
});
