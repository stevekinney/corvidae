/**
 * COR-3445: every refresh token a sign-in receives and does not keep, or replaces, is sent for
 * revocation, and the saved record's never is. The fake issuer ends a whole grant when any token of
 * it is revoked, the strictest policy RFC 7009 allows, so revoking a token the saved session
 * depends on shows up as a dead saved token.
 */
import { describe, expect, spyOn, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing';

import type { ChatgptSignIn } from './client.ts';
import type { ChatgptSignInError } from './errors.ts';
import { createExampleHost } from './example-host.ts';
import { createHarness, type Harness, redirectPort, rejection } from './harness.test-support.ts';
import { createChatgptSignIn } from './index.ts';
import type { CredentialStore, FetchImplementation } from './types.ts';

const minute = 60_000;

/** A promise a test settles by hand, and whether anything has reached it. */
function barrier() {
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { reached: false };
  return {
    release,
    reached: () => state.reached,
    wait: () => {
      state.reached = true;
      return opened;
    },
  };
}

/** The harness's store, holding the first write of an account record (not the host record). */
function holdingAccountWrite(harness: Harness, held: ReturnType<typeof barrier>): CredentialStore {
  const { store } = harness.flaky;
  let first = true;
  return {
    ...store,
    async write(key, value, expectedRevision) {
      if (first && key.startsWith('issued-client-')) {
        first = false;
        await held.wait();
      }
      return store.write(key, value, expectedRevision);
    },
  };
}

/** A second process over the same store and issuer. */
function anotherProcess(
  harness: Harness,
  options: { store?: CredentialStore; fetch?: FetchImplementation } = {},
): ChatgptSignIn {
  return createChatgptSignIn({
    store: options.store ?? harness.flaky.store,
    fetch: options.fetch ?? harness.issuer.fetch,
    applicationName: 'Test Application',
    now: () => harness.clock.time,
    wait: () => Promise.resolve(),
  });
}

const settle = (signIn: ChatgptSignIn) => signIn.settleRevocations();

async function saved(harness: Harness, clientId: string): Promise<string> {
  const record = await harness.readRecord(clientId);
  return record.tokens?.refreshToken ?? '';
}

/** Every token a revocation request carried, in order. */
const sent = (harness: Harness) =>
  harness.issuer.requestsTo('/oauth/revoke').map(({ form }) => form.get('token') ?? '');

/** After everything settles, the saved token is live and nothing else is. */
async function expectOnlySavedIsLive(harness: Harness, clientId: string) {
  expect(harness.issuer.liveRefreshTokens()).toEqual([await saved(harness, clientId)]);
}

async function signedIn() {
  const harness = await createHarness();
  const session = await harness.signInNewAccount();
  const { clientId } = session;
  return { harness, clientId, first: await saved(harness, clientId) };
}

/** Starts a sign-in again for the saved account and returns its callback. */
async function again(harness: Harness, signIn: ChatgptSignIn, clientId: string) {
  const { authorizationUrl } = await signIn.begin({ redirectPort, clientId });
  return harness.issuer.authorize(authorizationUrl, { subject: `subject-${clientId}` });
}

async function signInAgain(harness: Harness, signIn: ChatgptSignIn, clientId: string) {
  return signIn.complete(await again(harness, signIn, clientId));
}

const unconfirmed = (clientId: string) => [{ clientId, outcome: 'not_confirmed' as const }];

/** Leaves a record this version cannot parse. */
async function spoil(harness: Harness, clientId: string) {
  const stored = await harness.flaky.inner.read(clientId);
  await harness.flaky.inner.write(clientId, 'garbage', stored?.revision);
}

/** An issuer whose answer to a code exchange is held. */
const holdingExchange =
  (harness: Harness, held: ReturnType<typeof barrier>): FetchImplementation =>
  async (input, init) => {
    const response = await harness.issuer.fetch(input, init);
    const exchange = typeof init?.body === 'string' && init.body.includes('authorization_code');
    if (exchange) await held.wait();
    return response;
  };

/** The refresh token the issuer handed out last. */
const newest = (harness: Harness) =>
  harness.issuer.issuedTokens.findLast((token) => token.startsWith('refresh-token-')) ?? '';

describe('a sign-in that replaces a record', () => {
  test('revokes the replaced token, only once the new record is saved', async () => {
    const { harness, clientId, first } = await signedIn();
    const held = barrier();
    const signIn = anotherProcess(harness, { store: holdingAccountWrite(harness, held) });
    const completing = signInAgain(harness, signIn, clientId);
    await waitUntil(held.reached);
    expect(sent(harness)).toEqual([]);
    held.release();
    await completing;
    await settle(signIn);
    expect(sent(harness)).toEqual([first]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('revokes nothing when the issuer returns the same token again', async () => {
    const { harness, clientId, first } = await signedIn();
    harness.issuer.state.exchangedRefreshToken = first;
    await signInAgain(harness, harness.signIn, clientId);
    expect(await settle(harness.signIn)).toEqual([]);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('keeps the same token again when the record could not be read before the exchange', async () => {
    const { harness, clientId, first } = await signedIn();
    const query = await again(harness, harness.signIn, clientId);
    harness.flaky.behavior.failReads = true;
    harness.issuer.state.exchangedRefreshToken = first;
    harness.issuer.state.onToken = () => {
      harness.flaky.behavior.failReads = false;
      return undefined;
    };
    await harness.signIn.complete(query);
    expect(await settle(harness.signIn)).toEqual([]);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('revokes the renewed token the host held, not the spent one it replaced', async () => {
    const { harness, clientId, first } = await signedIn();
    harness.clock.time += 58 * minute;
    harness.flaky.behavior.failWrites = true;
    await harness.signIn.getAccessToken(clientId);
    harness.flaky.behavior.failWrites = false;
    const held = newest(harness);
    await signInAgain(harness, harness.signIn, clientId);
    await settle(harness.signIn);
    expect(held).not.toBe(first);
    expect(sent(harness)).toEqual([held]);
    await expectOnlySavedIsLive(harness, clientId);
    // It is let go: the next call neither tries to save it nor sends it again.
    await harness.signIn.getAccessToken(clientId);
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([held]);
  });

  test('has nothing to revoke after a sign-out', async () => {
    const { harness, clientId, first } = await signedIn();
    await harness.signIn.signOut(clientId);
    await signInAgain(harness, harness.signIn, clientId);
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([first]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('cannot revoke from a record it cannot read, and says so', async () => {
    const { harness, clientId } = await signedIn();
    await spoil(harness, clientId);
    await signInAgain(harness, harness.signIn, clientId);
    expect(await settle(harness.signIn)).toEqual(unconfirmed(clientId));
    expect(sent(harness)).toEqual([]);
  });
});

test('the account workflow hands the wait through', async () => {
  const host = await createExampleHost();
  const account = host.startSession();
  for (let signIn = 0; signIn < 2; signIn += 1) {
    const begun = await account.begin();
    host.listeners
      .at(-1)
      ?.deliver(host.redirect(begun.authorizationUrl, { subject: 'one-person' }));
    expect(await begun.completion).toEqual({ status: 'completed' });
  }
  expect(await account.settleRevocations()).toMatchObject([{ outcome: 'confirmed' }]);
});

test('the account workflow passes the diagnostics hook on', async () => {
  const host = await createExampleHost();
  const diagnostics: unknown[] = [];
  const account = host.startSession({ onDiagnostic: (event) => diagnostics.push(event) });
  host.issuer.state.onRevocation = () => new Response('', { status: 400 });
  for (let signIn = 0; signIn < 2; signIn += 1) {
    const begun = await account.begin();
    host.listeners
      .at(-1)
      ?.deliver(host.redirect(begun.authorizationUrl, { subject: 'one-person' }));
    await begun.completion;
  }
  await account.settleRevocations();
  expect(diagnostics).toEqual([{ kind: 'dropped_token_unconfirmed' }]);
});

describe('a sign-in that is refused or fails after the exchange', () => {
  /** Signs in again with `arrange` applied, and returns the refusal. */
  async function failing(arrange: (harness: Harness) => void, subject?: string) {
    const context = await signedIn();
    const { harness, clientId } = context;
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort, clientId });
    const query = harness.issuer.authorize(authorizationUrl, {
      subject: subject ?? `subject-${clientId}`,
    });
    arrange(harness);
    const error = (await rejection(harness.signIn.complete(query))) as ChatgptSignInError;
    harness.flaky.behavior.failReads = false;
    harness.flaky.behavior.failWrites = false;
    const outcomes = await settle(harness.signIn);
    return { ...context, error, outcomes };
  }

  async function expectNewTokenRevoked(
    { harness, clientId, first }: Awaited<ReturnType<typeof signedIn>>,
    revoked = newest(harness),
  ) {
    expect(revoked).not.toBe(first);
    expect(sent(harness)).toEqual([revoked]);
    expect(await saved(harness, clientId)).toBe(first);
    await expectOnlySavedIsLive(harness, clientId);
  }

  test('wrong account', async () => {
    const context = await failing(() => undefined, 'someone-else');
    expect(context.error.code).toBe('account_mismatch');
    await expectNewTokenRevoked(context);
  });

  test('failed identity verification', async () => {
    const context = await failing((harness) => {
      harness.issuer.state.idToken = { nonce: 'another' };
    });
    expect(context.error.code).toBe('id_token_invalid');
    await expectNewTokenRevoked(context);
  });

  test.each<[string, Record<string, unknown>]>([
    ['no identity token', { id_token: undefined }],
    ['an identity token that is not text', { id_token: 7 }],
    ['no access token', { access_token: undefined }],
    ['an expiry that is not a number', { expires_in: 'soon' }],
  ])('a response with %s', async (_name, change) => {
    const context = await failing((harness) => {
      harness.issuer.state.onExchanged = (body) => ({ ...body, ...change });
    });
    expect(context.error.code).toBe('response_malformed');
    await expectNewTokenRevoked(context);
  });

  test('a store that cannot be read: revokes nothing, and says so', async () => {
    const context = await failing((harness) => {
      harness.issuer.state.onExchanged = (body) => {
        harness.flaky.behavior.failReads = true;
        return body;
      };
    });
    expect(context.error.code).toBe('store_failed');
    expect(sent(context.harness)).toEqual([]);
    expect(context.outcomes).toEqual(unconfirmed(context.clientId));
  });

  test.each<[string, (harness: Harness, clientId: string) => Promise<void> | void]>([
    [
      'cannot be read',
      (harness) => {
        harness.flaky.behavior.failReads = true;
      },
    ],
    ['cannot be parsed', spoil],
  ])(
    'the saved token issued again, then a record that %s: it is not revoked',
    async (_name, ruin) => {
      const { harness, clientId, first } = await signedIn();
      const held = barrier();
      const signIn = anotherProcess(harness, { fetch: holdingExchange(harness, held) });
      harness.issuer.state.exchangedRefreshToken = first;
      harness.issuer.state.idToken = { nonce: 'another' };
      const completing = rejection(signInAgain(harness, signIn, clientId));
      await waitUntil(held.reached);
      await ruin(harness, clientId);
      held.release();
      await completing;
      harness.flaky.behavior.failReads = false;
      expect(await settle(signIn)).toEqual(unconfirmed(clientId));
      expect(sent(harness)).toEqual([]);
      expect(harness.issuer.liveRefreshTokens()).toEqual([first]);
    },
  );

  test.each<[string, (harness: Harness, clientId: string) => Promise<void> | void]>([
    [
      'cannot be read',
      (harness) => {
        harness.flaky.behavior.failReads = true;
      },
    ],
    ['cannot be parsed', spoil],
  ])(
    'a record that %s before the exchange: nothing is sent, and it says so',
    async (_name, ruin) => {
      const { harness, clientId, first } = await signedIn();
      const whole = await harness.flaky.inner.read(clientId);
      const query = await again(harness, harness.signIn, clientId);
      await ruin(harness, clientId);
      harness.issuer.state.idToken = { nonce: 'another' };
      // Mended while the issuer answers, so every read after the first one succeeds.
      harness.issuer.state.onToken = async () => {
        harness.flaky.behavior.failReads = false;
        const now = await harness.flaky.inner.read(clientId);
        await harness.flaky.inner.write(clientId, whole?.value, now?.revision);
        return undefined;
      };
      const error = (await rejection(harness.signIn.complete(query))) as ChatgptSignInError;
      expect(error.code).toBe('id_token_invalid');
      expect(await settle(harness.signIn)).toEqual(unconfirmed(clientId));
      expect(sent(harness)).toEqual([]);
      expect(await saved(harness, clientId)).toBe(first);
    },
  );

  test.each<[string, (harness: Harness) => void, string | undefined]>([
    [
      'failed identity verification',
      (harness) => {
        harness.issuer.state.idToken = { nonce: 'another' };
      },
      undefined,
    ],
    ['wrong account', () => undefined, 'someone-else'],
  ])(
    'the saved token issued again and renewed during the exchange, then %s: it is not sent',
    async (_name, arrange, subject) => {
      const { harness, clientId, first } = await signedIn();
      harness.clock.time += 58 * minute;
      const held = barrier();
      const signIn = anotherProcess(harness, { fetch: holdingExchange(harness, held) });
      harness.issuer.state.exchangedRefreshToken = first;
      arrange(harness);
      const { authorizationUrl } = await signIn.begin({ redirectPort, clientId });
      const query = harness.issuer.authorize(authorizationUrl, {
        subject: subject ?? `subject-${clientId}`,
      });
      const completing = rejection(signIn.complete(query));
      await waitUntil(held.reached);
      await anotherProcess(harness).getAccessToken(clientId);
      held.release();
      await completing;
      expect(await settle(signIn)).toEqual([]);
      expect(sent(harness)).toEqual([]);
      await expectOnlySavedIsLive(harness, clientId);
    },
  );

  test('the unsaved renewal issued again and renewed during the exchange: it is not sent', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    const held = barrier();
    const signIn = anotherProcess(harness, { fetch: holdingExchange(harness, held) });
    harness.flaky.behavior.failWrites = true;
    await signIn.getAccessToken(clientId);
    harness.flaky.behavior.failWrites = false;
    harness.issuer.state.exchangedRefreshToken = newest(harness);
    harness.issuer.state.idToken = { nonce: 'another' };
    const completing = rejection(signInAgain(harness, signIn, clientId));
    await waitUntil(held.reached);
    harness.clock.time += 58 * minute;
    await signIn.getAccessToken(clientId);
    held.release();
    await completing;
    expect(await settle(signIn)).toEqual([]);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('a held renewal saved and rotated while the record is read: its token is not sent', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    const { store } = harness.flaky;
    let meanwhile: (() => Promise<unknown>) | undefined;
    const signIn: ChatgptSignIn = anotherProcess(harness, {
      store: {
        ...store,
        async read(key) {
          const stored = await store.read(key);
          const run = key.startsWith('issued-client-') ? meanwhile : undefined;
          if (run !== undefined) {
            meanwhile = undefined;
            await run();
          }
          return stored;
        },
      },
    });
    harness.flaky.behavior.failWrites = true;
    await signIn.getAccessToken(clientId);
    harness.flaky.behavior.failWrites = false;
    harness.issuer.state.exchangedRefreshToken = newest(harness);
    harness.issuer.state.idToken = { nonce: 'another' };
    const query = await again(harness, signIn, clientId);
    meanwhile = () => {
      harness.clock.time += 58 * minute;
      return signIn.getAccessToken(clientId);
    };
    await rejection(signIn.complete(query));
    await settle(signIn);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('a renewal made during the exchange and issued to it, unsaved: it is not sent', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    const signIn: ChatgptSignIn = anotherProcess(harness, {
      fetch: async (input, init) => {
        if (typeof init?.body === 'string' && init.body.includes('authorization_code')) {
          harness.flaky.behavior.failWrites = true;
          await signIn.getAccessToken(clientId);
          harness.flaky.behavior.failWrites = false;
          harness.issuer.state.exchangedRefreshToken = newest(harness);
        }
        return harness.issuer.fetch(input, init);
      },
    });
    harness.issuer.state.idToken = { nonce: 'another' };
    await rejection(signInAgain(harness, signIn, clientId));
    await settle(signIn);
    expect(sent(harness)).toEqual([]);
  });

  test('a record that came to hold the issued token is left it', async () => {
    const { harness, clientId } = await signedIn();
    const held = barrier();
    const signIn = anotherProcess(harness, { store: holdingAccountWrite(harness, held) });
    const completing = rejection(signInAgain(harness, signIn, clientId));
    await waitUntil(held.reached);
    const record = await harness.readRecord(clientId);
    const tokens = record.tokens;
    if (tokens === null) throw new Error('no tokens');
    await harness.saveFromAnotherProcess({
      ...record,
      idToken: 'another-sign-in',
      tokens: { ...tokens, refreshToken: newest(harness) },
    });
    held.release();
    await completing;
    expect(await settle(signIn)).toEqual([]);
    expect(sent(harness)).toEqual([]);
  });

  test.each<[string, (harness: Harness, clientId: string) => Promise<unknown>]>([
    ['renewed', (harness, clientId) => anotherProcess(harness).getAccessToken(clientId)],
    ['replaced', (harness, clientId) => signInAgain(harness, anotherProcess(harness), clientId)],
    ['signed out', (harness, clientId) => anotherProcess(harness).signOut(clientId)],
  ])(
    'a saved token issued again, then %s before the save: the save is refused',
    async (_name, meanwhile) => {
      const { harness, clientId, first } = await signedIn();
      harness.clock.time += 58 * minute;
      const held = barrier();
      const signIn = anotherProcess(harness, { fetch: holdingExchange(harness, held) });
      harness.issuer.state.exchangedRefreshToken = first;
      const query = await again(harness, signIn, clientId);
      const completing = rejection(signIn.complete(query));
      await waitUntil(held.reached);
      harness.issuer.state.exchangedRefreshToken = undefined;
      await meanwhile(harness, clientId);
      const before = await harness.readRecord(clientId);
      held.release();
      const error = (await completing) as ChatgptSignInError;
      expect(error.code).toBe('begin_again');
      await settle(signIn);
      expect(await harness.readRecord(clientId)).toEqual(before);
      expect(harness.issuer.liveRefreshTokens()).toEqual(
        before.tokens === null ? [] : [before.tokens.refreshToken],
      );
    },
  );

  test('the saved token issued again over a record that has become unreadable is saved', async () => {
    const { harness, clientId, first } = await signedIn();
    harness.issuer.state.exchangedRefreshToken = first;
    harness.issuer.state.onToken = async () => {
      await spoil(harness, clientId);
      return undefined;
    };
    await signInAgain(harness, harness.signIn, clientId);
    expect(await saved(harness, clientId)).toBe(first);
    expect(sent(harness)).toEqual([]);
  });

  test('the token the host held, issued again, is saved', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    harness.flaky.behavior.failWrites = true;
    await harness.signIn.getAccessToken(clientId);
    harness.flaky.behavior.failWrites = false;
    const held = newest(harness);
    harness.issuer.state.exchangedRefreshToken = held;
    await signInAgain(harness, harness.signIn, clientId);
    expect(await settle(harness.signIn)).toEqual([]);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('after a failed read before the exchange, a replaced token is not sent', async () => {
    const { harness, clientId } = await signedIn();
    const query = await again(harness, harness.signIn, clientId);
    harness.flaky.behavior.failReads = true;
    harness.issuer.state.onToken = () => {
      harness.flaky.behavior.failReads = false;
      return undefined;
    };
    await harness.signIn.complete(query);
    expect(await settle(harness.signIn)).toEqual(unconfirmed(clientId));
    expect(sent(harness)).toEqual([]);
  });

  test.each([7, '', null])('a refresh token of %p is not sent for revocation', async (value) => {
    const context = await failing((harness) => {
      harness.issuer.state.onExchanged = (body) => ({ ...body, refresh_token: value });
    });
    expect(context.error.code).toBe('response_malformed');
    expect(sent(context.harness)).toEqual([]);
    expect(context.outcomes).toEqual([]);
  });

  test('a save that fails and saved nothing', async () => {
    const context = await failing((harness) => {
      harness.issuer.state.onExchanged = (body) => {
        harness.flaky.behavior.failWrites = true;
        return body;
      };
    });
    expect(context.error.code).toBe('store_failed');
    await expectNewTokenRevoked(context);
  });

  test('the same token again, then a failure: the saved token is not revoked', async () => {
    const { harness, clientId, first } = await signedIn();
    harness.issuer.state.exchangedRefreshToken = first;
    harness.issuer.state.idToken = { nonce: 'another' };
    await rejection(signInAgain(harness, harness.signIn, clientId));
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('the token the host held again, then a failure: it is not revoked', async () => {
    const { harness, clientId } = await signedIn();
    harness.clock.time += 58 * minute;
    harness.flaky.behavior.failWrites = true;
    await harness.signIn.getAccessToken(clientId);
    harness.issuer.state.exchangedRefreshToken = newest(harness);
    harness.issuer.state.idToken = { nonce: 'another' };
    await rejection(signInAgain(harness, harness.signIn, clientId));
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([]);
  });

  test('a first sign-in that cannot be saved revokes what it was issued', async () => {
    const harness = await createHarness();
    harness.issuer.state.onExchanged = (body) => {
      harness.flaky.behavior.failWrites = true;
      return body;
    };
    await rejection(harness.signInNewAccount());
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([newest(harness)]);
    expect(harness.issuer.liveRefreshTokens()).toEqual([]);
  });
});

describe('a save that throws', () => {
  /** A store whose account write lands, or not, and then throws. */
  function throwingStore(
    harness: Harness,
    behavior: { lands: boolean; readsAfter: boolean },
  ): CredentialStore {
    const { store } = harness.flaky;
    let thrown = false;
    return {
      ...store,
      read: (key) =>
        thrown && !behavior.readsAfter
          ? Promise.reject(new Error('the store is unavailable'))
          : store.read(key),
      async write(key, value, expectedRevision) {
        if (!key.startsWith('issued-client-')) return store.write(key, value, expectedRevision);
        if (behavior.lands) await store.write(key, value, expectedRevision);
        thrown = true;
        throw new Error('the store is unavailable');
      },
    };
  }

  async function attempt(behavior: { lands: boolean; readsAfter: boolean }) {
    const context = await signedIn();
    const signIn = anotherProcess(context.harness, {
      store: throwingStore(context.harness, behavior),
    });
    const error = (await rejection(
      signInAgain(context.harness, signIn, context.clientId),
    )) as ChatgptSignInError;
    expect(error.code).toBe('store_failed');
    return { ...context, outcomes: await settle(signIn) };
  }

  test('after saving: the new token is kept and the replaced one revoked', async () => {
    const { harness, clientId, first } = await attempt({ lands: true, readsAfter: true });
    expect(sent(harness)).toEqual([first]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('with the saved token issued again: revokes nothing', async () => {
    const context = await signedIn();
    const { harness, clientId, first } = context;
    harness.issuer.state.exchangedRefreshToken = first;
    const signIn = anotherProcess(harness, {
      store: throwingStore(harness, { lands: false, readsAfter: true }),
    });
    await rejection(signInAgain(harness, signIn, clientId));
    await settle(signIn);
    expect(sent(harness)).toEqual([]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('over a record that cannot be read back as one: revokes nothing, and says so', async () => {
    const { harness, clientId } = await signedIn();
    await spoil(harness, clientId);
    const signIn = anotherProcess(harness, {
      store: throwingStore(harness, { lands: false, readsAfter: true }),
    });
    await rejection(signInAgain(harness, signIn, clientId));
    expect(await settle(signIn)).toEqual(unconfirmed(clientId));
    expect(sent(harness)).toEqual([]);
  });

  test('and cannot be read back: the new token and the replaced one are each reported', async () => {
    const { harness, clientId } = await signedIn();
    const diagnostics: unknown[] = [];
    const signIn = createChatgptSignIn({
      store: throwingStore(harness, { lands: true, readsAfter: false }),
      fetch: harness.issuer.fetch,
      applicationName: 'Test Application',
      now: () => harness.clock.time,
      onDiagnostic: (event) => diagnostics.push(event),
    });
    await rejection(signInAgain(harness, signIn, clientId));
    expect(diagnostics).toEqual([
      { kind: 'dropped_token_unconfirmed' },
      { kind: 'dropped_token_unconfirmed' },
    ]);
  });

  test.each([true, false])(
    'and cannot be read back (landed: %p): revokes nothing, and says so',
    async (lands) => {
      const { harness, clientId, outcomes } = await attempt({ lands, readsAfter: false });
      expect(sent(harness)).toEqual([]);
      expect(outcomes).toEqual(unconfirmed(clientId));
    },
  );

  /** Due for renewal, and the sign-in's save throws after `meanwhile` renews what is saved. */
  async function renewedUnderTheSave(lands: boolean) {
    const context = await signedIn();
    const { harness, clientId } = context;
    const { store } = harness.flaky;
    let issued = '';
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        async write(key, value, expectedRevision) {
          if (!key.startsWith('issued-client-')) return store.write(key, value, expectedRevision);
          if (lands) await store.write(key, value, expectedRevision);
          issued = newest(harness);
          harness.clock.time += 58 * minute;
          await anotherProcess(harness).getAccessToken(clientId);
          throw new Error('the store is unavailable');
        },
      },
    });
    await rejection(signInAgain(harness, signIn, clientId));
    await settle(signIn);
    return { ...context, issued };
  }

  test('after saving, then renewed: the spent new token is not sent', async () => {
    const { harness, clientId, first } = await renewedUnderTheSave(true);
    expect(sent(harness)).toEqual([first]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('saving nothing, with the saved token renewed: only the new token is sent', async () => {
    const { harness, clientId, issued } = await renewedUnderTheSave(false);
    expect(sent(harness)).toEqual([issued]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('the saved token issued again, then another sign-in in the record: it is not sent', async () => {
    const { harness, clientId, first } = await signedIn();
    harness.issuer.state.exchangedRefreshToken = first;
    const { store } = harness.flaky;
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        async write(key, value, expectedRevision) {
          if (!key.startsWith('issued-client-')) return store.write(key, value, expectedRevision);
          const record = await harness.readRecord(clientId);
          const tokens = record.tokens;
          if (tokens === null) throw new Error('no tokens');
          await harness.saveFromAnotherProcess({
            ...record,
            idToken: 'another-sign-in',
            tokens: { ...tokens, refreshToken: 'refresh-elsewhere' },
          });
          throw new Error('the store is unavailable');
        },
      },
    });
    await rejection(signInAgain(harness, signIn, clientId));
    expect(await settle(signIn)).toEqual(unconfirmed(clientId));
    expect(sent(harness)).toEqual([]);
  });

  test.each<[string, boolean, (harness: Harness, clientId: string) => Promise<unknown>]>([
    [
      'saved, then replaced by another sign-in',
      true,
      (harness, clientId) => signInAgain(harness, anotherProcess(harness), clientId),
    ],
    [
      'not saved, with another sign-in saved instead',
      false,
      (harness, clientId) => signInAgain(harness, anotherProcess(harness), clientId),
    ],
    [
      'saved, then signed out',
      true,
      (harness, clientId) => anotherProcess(harness).signOut(clientId),
    ],
  ])('%s: the token the first replaced is not left live', async (_name, lands, meanwhile) => {
    const { harness, clientId, first } = await signedIn();
    const { store } = harness.flaky;
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        async write(key, value, expectedRevision) {
          if (!key.startsWith('issued-client-')) return store.write(key, value, expectedRevision);
          if (lands) await store.write(key, value, expectedRevision);
          await meanwhile(harness, clientId);
          throw new Error('the store is unavailable');
        },
      },
    });
    await rejection(signInAgain(harness, signIn, clientId));
    await settle(signIn);
    expect(sent(harness)).toContain(first);
    const record = await harness.readRecord(clientId);
    expect(harness.issuer.liveRefreshTokens()).toEqual(
      record.tokens === null ? [] : [record.tokens.refreshToken],
    );
  });
});

describe('a renewal of the saved sign-in that is held while a sign-in saves', () => {
  test.each<[string, { lands: boolean; throws: boolean; another: boolean }]>([
    ['the save commits', { lands: true, throws: false, another: false }],
    ['the save lands and throws', { lands: true, throws: true, another: false }],
    [
      "the save throws after another process's sign-in was saved",
      { lands: false, throws: true, another: true },
    ],
  ])('%s: its token is not sent', async (_name, { lands, throws, another }) => {
    const { harness, clientId } = await signedIn();
    const { store } = harness.flaky;
    const held = barrier();
    let holding = true;
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        async write(key, value, expectedRevision) {
          if (!holding || !key.startsWith('issued-client-'))
            return store.write(key, value, expectedRevision);
          holding = false;
          const written = lands ? await store.write(key, value, expectedRevision) : undefined;
          await held.wait();
          if (throws || written === undefined) throw new Error('the store is unavailable');
          return written;
        },
      },
    });
    const completing = signInAgain(harness, signIn, clientId).catch(() => undefined);
    await waitUntil(held.reached);
    if (another) await signInAgain(harness, anotherProcess(harness), clientId);
    harness.clock.time += 58 * minute;
    harness.flaky.behavior.failWrites = true;
    await signIn.getAccessToken(clientId);
    harness.flaky.behavior.failWrites = false;
    const renewed = newest(harness);
    held.release();
    await completing;
    await settle(signIn);
    expect(sent(harness)).not.toContain(renewed);
    await signIn.getAccessToken(clientId);
    expect(await saved(harness, clientId)).toBe(renewed);
    expect(harness.issuer.liveRefreshTokens()).toContain(renewed);
  });
});

describe('two sign-ins at once', () => {
  test('the loser revokes its own token and the winner the replaced one, once each', async () => {
    const { harness, clientId, first } = await signedIn();
    const heldA = barrier();
    const heldB = barrier();
    const processA = anotherProcess(harness, { store: holdingAccountWrite(harness, heldA) });
    const processB = anotherProcess(harness, { store: holdingAccountWrite(harness, heldB) });
    const completingA = signInAgain(harness, processA, clientId);
    await waitUntil(heldA.reached);
    const completingB = signInAgain(harness, processB, clientId);
    await waitUntil(heldB.reached);
    const second = newest(harness);
    heldA.release();
    await completingA;
    heldB.release();
    const error = (await rejection(completingB)) as ChatgptSignInError;
    expect(error.code).toBe('begin_again');
    await Promise.all([settle(processA), settle(processB)]);
    expect(sent(harness).toSorted()).toEqual([first, second].toSorted());
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('one after the other: the later replaces the earlier and revokes it', async () => {
    const { harness, clientId, first } = await signedIn();
    const held = barrier();
    const processA = anotherProcess(harness);
    const processB = anotherProcess(harness, {
      fetch: async (input, init) => {
        const response = await harness.issuer.fetch(input, init);
        if (input.endsWith('/oauth/token')) await held.wait();
        return response;
      },
    });
    const completingB = signInAgain(harness, processB, clientId);
    await waitUntil(held.reached);
    const fromB = newest(harness);
    await signInAgain(harness, processA, clientId);
    const fromA = newest(harness);
    await settle(processA);
    held.release();
    await completingB;
    await settle(processB);
    expect(sent(harness)).toEqual([first, fromA]);
    expect(await saved(harness, clientId)).toBe(fromB);
    await expectOnlySavedIsLive(harness, clientId);
  });
});

describe('a renewal during a sign-in', () => {
  /** A signed-in account due for renewal, and a second process that can renew it. */
  async function due() {
    const context = await signedIn();
    context.harness.clock.time += 58 * minute;
    return context;
  }

  test('finished before the sign-in reads: the renewed token is revoked, not the spent one', async () => {
    const { harness, clientId, first } = await due();
    const held = barrier();
    const signIn = anotherProcess(harness, {
      fetch: async (input, init) => {
        const response = await harness.issuer.fetch(input, init);
        if (input.endsWith('/oauth/token')) await held.wait();
        return response;
      },
    });
    const completing = signInAgain(harness, signIn, clientId);
    await waitUntil(held.reached);
    await anotherProcess(harness).getAccessToken(clientId);
    const renewed = newest(harness);
    held.release();
    await completing;
    await settle(signIn);
    expect(renewed).not.toBe(first);
    expect(sent(harness)).toEqual([renewed]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('saved between the sign-in reading and writing: the save is refused', async () => {
    const { harness, clientId } = await due();
    const held = barrier();
    const signIn = anotherProcess(harness, { store: holdingAccountWrite(harness, held) });
    const completing = signInAgain(harness, signIn, clientId);
    await waitUntil(held.reached);
    const issued = newest(harness);
    await anotherProcess(harness).getAccessToken(clientId);
    held.release();
    await rejection(completing);
    await settle(signIn);
    expect(sent(harness)).toEqual([issued]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  /** A renewal the issuer has answered and whose answer is held until after a sign-in saved. */
  async function lateRenewal(sameProcess: boolean) {
    const context = await due();
    const { harness, clientId } = context;
    const held = barrier();
    const renewing = anotherProcess(harness, {
      fetch: async (input, init) => {
        const response = await harness.issuer.fetch(input, init);
        const renewal = typeof init?.body === 'string' && init.body.includes('grant_type=refresh');
        if (renewal) await held.wait();
        return response;
      },
    });
    const renewal = renewing.getAccessToken(clientId);
    await waitUntil(held.reached);
    const renewed = newest(harness);
    const signingIn = sameProcess ? renewing : anotherProcess(harness);
    await signInAgain(harness, signingIn, clientId);
    await settle(signingIn);
    return { ...context, renewed, renewing, renewal, release: held.release };
  }

  test.each([
    ['this', true],
    ['another', false],
  ])('finishing after the save, in %s process: its token is revoked', async (_name, same) => {
    const { harness, clientId, first, renewed, renewing, renewal, release } =
      await lateRenewal(same);
    const signedInToken = newest(harness);
    release();
    await renewal;
    await settle(renewing);
    expect(sent(harness)).toEqual([first, renewed]);
    expect(await saved(harness, clientId)).toBe(signedInToken);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test('that cannot save after the sign-in revokes its token on the next call', async () => {
    const { harness, clientId, first, renewed, renewing, renewal, release } =
      await lateRenewal(true);
    harness.flaky.behavior.failWrites = true;
    release();
    await renewal;
    harness.flaky.behavior.failWrites = false;
    await renewing.getAccessToken(clientId);
    await settle(renewing);
    expect(sent(harness)).toEqual([first, renewed]);
    await expectOnlySavedIsLive(harness, clientId);
  });

  test.each<[string, (harness: Harness, clientId: string) => Promise<void>, boolean]>([
    ['a record that cannot be read', spoil, true],
    [
      'another sign-in holding the same token',
      async (harness, clientId) => {
        const record = await harness.readRecord(clientId);
        const tokens = record.tokens;
        if (tokens === null) throw new Error('no tokens');
        await harness.saveFromAnotherProcess({
          ...record,
          idToken: 'another-sign-in',
          tokens: { ...tokens, refreshToken: newest(harness), expiresAt: harness.clock.time * 2 },
        });
      },
      false,
    ],
    [
      'a store that cannot say',
      (harness) => {
        harness.flaky.behavior.failReads = true;
        return Promise.resolve();
      },
      true,
    ],
  ])('that loses its write to %s revokes nothing', async (_name, change, unknown) => {
    const { harness, clientId } = await due();
    const held = barrier();
    const signIn = anotherProcess(harness, { store: holdingAccountWrite(harness, held) });
    // The renewal's own answer is not this test's subject: what it revoked is.
    const renewal = signIn.getAccessToken(clientId).catch(() => undefined);
    await waitUntil(held.reached);
    await change(harness, clientId);
    if (harness.flaky.behavior.failReads) {
      const record = await harness.flaky.inner.read(clientId);
      await harness.flaky.inner.write(clientId, record?.value, record?.revision);
    }
    held.release();
    await renewal;
    harness.flaky.behavior.failReads = false;
    expect(await settle(signIn)).toEqual(unknown ? unconfirmed(clientId) : []);
    expect(sent(harness)).toEqual([]);
  });

  test.each<[string, (harness: Harness, clientId: string) => Promise<void>, boolean]>([
    [
      'a cleared record of the same sign-in',
      async (harness, clientId) => {
        const record = await harness.readRecord(clientId);
        await harness.saveFromAnotherProcess({ ...record, tokens: null });
      },
      false,
    ],
    ['no record at all', () => Promise.resolve(), true],
  ])('that loses its write to %s revokes its token', async (_name, change, gone) => {
    const { harness, clientId } = await due();
    const held = barrier();
    let removed = false;
    const holding = holdingAccountWrite(harness, held);
    const signIn = anotherProcess(harness, {
      store: {
        ...holding,
        read: (key) => (removed ? Promise.resolve(undefined) : holding.read(key)),
        write: async (key, value, expectedRevision) => {
          const written = await holding.write(key, value, expectedRevision);
          return gone ? { ok: false, reason: 'conflict' } : written;
        },
      },
    });
    const renewal = signIn.getAccessToken(clientId).catch(() => undefined);
    await waitUntil(held.reached);
    const renewed = newest(harness);
    await change(harness, clientId);
    removed = gone;
    held.release();
    await renewal;
    await settle(signIn);
    expect(sent(harness)).toEqual([renewed]);
  });

  test('that loses to another renewal of the same grant sends nothing, and says so', async () => {
    const { harness, clientId } = await due();
    const held = barrier();
    const signIn = anotherProcess(harness, { store: holdingAccountWrite(harness, held) });
    const renewal = signIn.getAccessToken(clientId);
    await waitUntil(held.reached);
    // What the winning renewal saved: the same sign-in, not due for another renewal.
    const record = await harness.readRecord(clientId);
    const tokens = record.tokens;
    if (tokens === null) throw new Error('no tokens');
    await harness.saveFromAnotherProcess({
      ...record,
      tokens: { ...tokens, expiresAt: harness.clock.time + 60 * minute },
    });
    held.release();
    await renewal;
    expect(await settle(signIn)).toEqual(unconfirmed(clientId));
    expect(sent(harness)).toEqual([]);
  });

  test('whose write landed before it threw has nothing to report', async () => {
    const { harness, clientId } = await due();
    const { store } = harness.flaky;
    let thrown = false;
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        async write(key, value, expectedRevision) {
          const written = await store.write(key, value, expectedRevision);
          if (thrown || !key.startsWith('issued-client-')) return written;
          thrown = true;
          throw new Error('the store is unavailable');
        },
      },
    });
    await signIn.getAccessToken(clientId);
    await signIn.getAccessToken(clientId);
    expect(await settle(signIn)).toEqual([]);
    expect(sent(harness)).toEqual([]);
  });
});

describe('a sign-out during a sign-in', () => {
  test('sends the replaced token once', async () => {
    const { harness, clientId, first } = await signedIn();
    const held = barrier();
    harness.issuer.state.onRevocation = async (form) => {
      if (form.get('token') === first) await held.wait();
      return undefined;
    };
    const signingOut = harness.signIn.signOut(clientId);
    await waitUntil(held.reached);
    await signInAgain(harness, harness.signIn, clientId);
    const issued = newest(harness);
    held.release();
    await signingOut;
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([first, issued]);
    expect(harness.issuer.liveRefreshTokens()).toEqual([]);
  });

  test('that finishes first leaves the new record its token', async () => {
    const { harness, clientId, first } = await signedIn();
    const query = await again(harness, harness.signIn, clientId);
    await harness.signIn.signOut(clientId);
    await harness.signIn.complete(query);
    await settle(harness.signIn);
    expect(sent(harness)).toEqual([first]);
    await expectOnlySavedIsLive(harness, clientId);
  });
});

describe('a revocation that fails or stalls', () => {
  test.each<[string, () => Response]>([
    ['refused', () => new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 })],
    ['unreachable', () => new Response('', { status: 503 })],
  ])('%s: the sign-in succeeds and the wait reports it', async (_name, answer) => {
    const { harness, clientId } = await signedIn();
    harness.issuer.state.onRevocation = answer;
    const session = await signInAgain(harness, harness.signIn, clientId);
    expect(session.signedIn).toBe(true);
    expect(await settle(harness.signIn)).toEqual([{ clientId, outcome: 'not_confirmed' }]);
  });

  test('never answered: the sign-in settles, with its own reason, without it', async () => {
    const { harness, clientId } = await signedIn();
    const held = barrier();
    harness.issuer.state.onRevocation = async () => {
      await held.wait();
      return new Response('', { status: 400 });
    };
    const session = await signInAgain(harness, harness.signIn, clientId);
    expect(session.signedIn).toBe(true);
    const { authorizationUrl } = await harness.signIn.begin({ redirectPort, clientId });
    const query = harness.issuer.authorize(authorizationUrl, { subject: 'someone-else' });
    const error = (await rejection(harness.signIn.complete(query))) as ChatgptSignInError;
    expect(error.code).toBe('account_mismatch');
    held.release();
    expect(await settle(harness.signIn)).toEqual(unconfirmed(clientId));
  });

  test('an outcome is returned once, one for each client, and an unconfirmed one outlasts the rest', async () => {
    const { harness, clientId } = await signedIn();
    harness.issuer.state.onRevocation = () => new Response('', { status: 400 });
    await signInAgain(harness, harness.signIn, clientId);
    harness.issuer.state.onRevocation = undefined;
    for (let time = 0; time < 3; time += 1) await signInAgain(harness, harness.signIn, clientId);
    expect(await settle(harness.signIn)).toEqual(unconfirmed(clientId));
    expect(await settle(harness.signIn)).toEqual([]);
  });

  test('a revocation that has settled is no longer held', async () => {
    const { harness, clientId } = await signedIn();
    await signInAgain(harness, harness.signIn, clientId);
    await signInAgain(harness, harness.signIn, clientId);
    const all = spyOn(Promise, 'all');
    try {
      await settle(harness.signIn);
      const waited = all.mock.calls.flatMap(([running]) =>
        running instanceof Set ? [running] : [],
      );
      expect(waited.map((running) => running.size)).toEqual([0]);
    } finally {
      all.mockRestore();
    }
  });

  test('a dropped token that was not confirmed is a diagnostic naming nothing', async () => {
    const diagnostics: unknown[] = [];
    const harness = await createHarness({ onDiagnostic: (event) => diagnostics.push(event) });
    const { clientId } = await harness.signInNewAccount();
    await signInAgain(harness, harness.signIn, clientId);
    await settle(harness.signIn);
    expect(diagnostics).toEqual([]);
    harness.issuer.state.onRevocation = () => new Response('', { status: 400 });
    await signInAgain(harness, harness.signIn, clientId);
    await settle(harness.signIn);
    expect(diagnostics).toEqual([{ kind: 'dropped_token_unconfirmed' }]);
  });

  test('a wait between attempts that fails: the wait reports it, not confirmed', async () => {
    const context = await signedIn();
    const { harness, clientId } = context;
    const signIn = createChatgptSignIn({
      store: harness.flaky.store,
      fetch: harness.issuer.fetch,
      applicationName: 'Test Application',
      now: () => harness.clock.time,
      wait: () => Promise.reject(new Error('the timer is gone')),
    });
    harness.issuer.state.onRevocation = () => new Response('', { status: 503 });
    await signInAgain(harness, signIn, clientId);
    expect(await settle(signIn)).toEqual([{ clientId, outcome: 'not_confirmed' }]);
  });

  test('the outcomes, errors and diagnostics hold no token', async () => {
    const { harness, clientId } = await signedIn();
    harness.issuer.state.onRevocation = () => {
      throw new Error(`offline ${newest(harness)}`);
    };
    await signInAgain(harness, harness.signIn, clientId);
    const outcomes = JSON.stringify(await settle(harness.signIn));
    for (const token of harness.issuer.issuedTokens) expect(outcomes).not.toContain(token);
  });
});

/** Leaves `signIn` holding a renewal it could not save. Returns that renewal's refresh token. */
async function holdRenewal(harness: Harness, signIn: ChatgptSignIn, clientId: string) {
  harness.clock.time += 58 * minute;
  harness.flaky.behavior.failWrites = true;
  await signIn.getAccessToken(clientId);
  harness.flaky.behavior.failWrites = false;
  return newest(harness);
}

describe('a renewal of a newer sign-in, held while an older save returns', () => {
  test.each<[string, boolean]>([
    ['the older save commits', false],
    ['the older save lands, throws, and its read-back is slow', true],
  ])('%s: the newer sign-in keeps its token', async (_name, lands) => {
    const { harness, clientId } = await signedIn();
    const { store } = harness.flaky;
    const held = barrier();
    let saving = true;
    let readingBack = false;
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        async read(key) {
          const value = await store.read(key);
          if (readingBack && key.startsWith('issued-client-')) {
            readingBack = false;
            await held.wait();
          }
          return value;
        },
        async write(key, value, expectedRevision) {
          const written = await store.write(key, value, expectedRevision);
          if (saving && key.startsWith('issued-client-')) {
            saving = false;
            if (lands) {
              readingBack = true;
              throw new Error('saved, then lost');
            }
            await held.wait();
          }
          return written;
        },
      },
    });
    const completing = signInAgain(harness, signIn, clientId).catch(() => undefined);
    await waitUntil(held.reached);
    await signInAgain(harness, anotherProcess(harness), clientId);
    const renewed = await holdRenewal(harness, signIn, clientId);
    held.release();
    await completing;
    await settle(signIn);
    expect(sent(harness)).not.toContain(renewed);
    await signIn.getAccessToken(clientId);
    expect(await saved(harness, clientId)).toBe(renewed);
    expect(harness.issuer.liveRefreshTokens()).toContain(renewed);
  });
});

/** Holds a renewal of one sign-in, then saves two more over it: the second from the holder. */
async function heldFromAnEarlierSignIn() {
  const context = await signedIn();
  const { harness, clientId } = context;
  const earlier = await holdRenewal(harness, harness.signIn, clientId);
  await signInAgain(harness, anotherProcess(harness), clientId);
  return { ...context, earlier };
}

describe('a renewal of an earlier sign-in than the one a save replaces', () => {
  test.each<[string, (harness: Harness, clientId: string) => Promise<unknown>]>([
    ['the new sign-in saved', () => Promise.resolve()],
    [
      'a later sign-in saved',
      (harness, clientId) => signInAgain(harness, anotherProcess(harness), clientId),
    ],
    ['the record cleared', (harness, clientId) => anotherProcess(harness).signOut(clientId)],
  ])('is settled when the sign-in saves, and once, with %s', async (_name, meanwhile) => {
    const { harness, clientId, earlier } = await heldFromAnEarlierSignIn();
    await signInAgain(harness, harness.signIn, clientId);
    await settle(harness.signIn);
    expect(sent(harness)).toContain(earlier);
    await meanwhile(harness, clientId);
    await harness.signIn.getAccessToken(clientId).catch(() => undefined);
    await settle(harness.signIn);
    expect(sent(harness).filter((token) => token === earlier)).toHaveLength(1);
    expect(harness.issuer.liveRefreshTokens()).not.toContain(earlier);
  });

  /** Holds a renewal, then leaves the record to an earlier or unreadable sign-in's successor. */
  async function heldThenReplaced(over: 'another sign-in' | 'an unreadable record') {
    const { harness, clientId } = await signedIn();
    const held = await holdRenewal(harness, harness.signIn, clientId);
    if (over === 'another sign-in') await signInAgain(harness, anotherProcess(harness), clientId);
    else await spoil(harness, clientId);
    harness.clock.time += minute;
    return { harness, clientId, held };
  }

  describe.each(['another sign-in', 'an unreadable record'] as const)('held over %s', (over) => {
    test.each<[string, boolean]>([
      ['commits', false],
      ['lands and throws', true],
    ])('is never served once a save that %s has landed', async (_name, lands) => {
      const { harness, clientId, held } = await heldThenReplaced(over);
      const { store } = harness.flaky;
      if (lands)
        harness.flaky.store.write = async (key, value, expectedRevision) => {
          const written = await harness.flaky.inner.write(key, value, expectedRevision);
          if (key.startsWith('issued-client-')) throw new Error('saved, then lost');
          return written;
        };
      await signInAgain(harness, harness.signIn, clientId).catch(() => undefined);
      harness.flaky.store.write = store.write;
      await settle(harness.signIn);
      const record = await harness.readRecord(clientId);
      // The next call cannot write: nothing held is there to be answered from.
      harness.flaky.behavior.failWrites = true;
      const session = await harness.signIn.getSession(clientId);
      expect(session?.expiresAt).toBe(record.tokens?.expiresAt);
      const answered = await harness.signIn.getAccessToken(clientId);
      expect(answered.accessToken).toBe(record.tokens?.accessToken ?? '');
      await settle(harness.signIn);
      expect(sent(harness).filter((token) => token === held)).toHaveLength(1);
    });

    test('is reported once, and not sent, when the record cannot be read back for it', async () => {
      const { harness, clientId } = await signedIn();
      const diagnostics: unknown[] = [];
      let unreadable = false;
      const { store } = harness.flaky;
      let saving = false;
      const signIn = createChatgptSignIn({
        store: {
          ...store,
          read: (key) =>
            unreadable && key.startsWith('issued-client-')
              ? Promise.reject(new Error('the store is unavailable'))
              : store.read(key),
          async write(key, value, expectedRevision) {
            const written = await store.write(key, value, expectedRevision);
            if (saving && key.startsWith('issued-client-')) unreadable = true;
            return written;
          },
        },
        fetch: harness.issuer.fetch,
        applicationName: 'Test Application',
        now: () => harness.clock.time,
        onDiagnostic: (event) => diagnostics.push(event),
      });
      const held = await holdRenewal(harness, signIn, clientId);
      if (over === 'another sign-in') await signInAgain(harness, anotherProcess(harness), clientId);
      else await spoil(harness, clientId);
      saving = true;
      await signInAgain(harness, signIn, clientId);
      await settle(signIn);
      expect(sent(harness)).not.toContain(held);
      // Over a record that cannot be read, what it held is reported besides.
      expect(diagnostics).toHaveLength(over === 'another sign-in' ? 1 : 2);
    });
  });

  test('is settled by the next call, with no record', async () => {
    const { harness, clientId } = await signedIn();
    const { store } = harness.flaky;
    let gone = false;
    const signIn = anotherProcess(harness, {
      store: {
        ...store,
        read: (key) => (gone ? Promise.resolve(undefined) : store.read(key)),
        write: (key, value, expectedRevision) =>
          gone
            ? Promise.resolve({ ok: false, reason: 'conflict' })
            : store.write(key, value, expectedRevision),
      },
    });
    const renewed = await holdRenewal(harness, signIn, clientId);
    gone = true;
    await rejection(signIn.getAccessToken(clientId));
    await settle(signIn);
    expect(sent(harness)).toEqual([renewed]);
  });

  test('is reported with the others when the save cannot be read back', async () => {
    const { harness, clientId } = await signedIn();
    const { store } = harness.flaky;
    let lost = false;
    let gone = false;
    const diagnostics: unknown[] = [];
    const signIn = createChatgptSignIn({
      store: {
        ...store,
        read: (key) => (gone ? Promise.reject(new Error('unreadable')) : store.read(key)),
        async write(key, value, expectedRevision) {
          const written = await store.write(key, value, expectedRevision);
          if (!lost || !key.startsWith('issued-client-')) return written;
          gone = true;
          throw new Error('saved, then lost');
        },
      },
      fetch: harness.issuer.fetch,
      applicationName: 'Test Application',
      now: () => harness.clock.time,
      onDiagnostic: (event) => diagnostics.push(event),
    });
    await holdRenewal(harness, signIn, clientId);
    // The other process cannot reach the issuer to revoke, so the held token stays live.
    const unreachable: FetchImplementation = (input, init) =>
      input.endsWith('/oauth/revoke')
        ? Promise.resolve(new Response('', { status: 503 }))
        : harness.issuer.fetch(input, init);
    await signInAgain(harness, anotherProcess(harness, { fetch: unreachable }), clientId);
    lost = true;
    await rejection(signInAgain(harness, signIn, clientId));
    // The new token, the one it replaced and the held one are all live.
    expect(harness.issuer.liveRefreshTokens()).toHaveLength(3);
    expect(diagnostics).toEqual(
      Array.from({ length: 3 }, () => ({ kind: 'dropped_token_unconfirmed' })),
    );
  });
});
