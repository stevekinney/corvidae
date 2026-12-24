/**
 * COR-3548: a store that reports failure for a write that landed. A refresh token is used once, so
 * a client that falls back to the record it has already renewed from signs the person out. Each
 * fault is scripted on one store call, so every ordering is forced without concurrency or sleeps.
 */
import { describe, expect, test } from 'bun:test';

import { createFakeIssuer } from './fake-issuer.ts';
import { redirectPort, rejection } from './harness.test-support.ts';
import type { CredentialRecord, CredentialStore } from './index.ts';
import { createChatgptSignIn } from './index.ts';
import { createMemoryCredentialStore } from './testing.ts';

/** `lands`: the write is made and then throws. `fails`: it throws unmade. */
type WriteFault = 'lands' | 'fails' | 'conflicts';
type ReadFault = 'fails' | 'answers';

/** `oneAccessToken`: an issuer that rotates the refresh token and repeats the access token. */
async function createWorld({ oneAccessToken = false } = {}) {
  const time = Date.UTC(2026, 11, 12);
  const now = () => time;
  const issuer = await createFakeIssuer({ now });
  const fetch = async (input: string, init?: RequestInit) => {
    const answer = await issuer.fetch(input, init);
    if (!oneAccessToken || !answer.ok || !input.endsWith('/oauth/token')) return answer;
    const body = (await answer.json()) as Record<string, unknown>;
    return Response.json({ ...body, access_token: 'the-same-access-token' });
  };
  const inner = createMemoryCredentialStore();
  const faults = { clientId: '', writes: [] as WriteFault[], reads: [] as ReadFault[] };
  const store: CredentialStore = {
    ...inner,
    read(key) {
      if (key === faults.clientId && faults.reads.shift() === 'fails')
        return Promise.reject(new Error('the store is unavailable'));
      return inner.read(key);
    },
    async write(key, value, expectedRevision) {
      const fault = key === faults.clientId ? faults.writes.shift() : undefined;
      if (fault === 'fails') throw new Error('the store is unavailable');
      if (fault === 'conflicts') return { ok: false, reason: 'conflict' };
      const written = await inner.write(key, value, expectedRevision);
      if (fault === 'lands') throw new Error('the answer was lost');
      return written;
    },
  };
  const options = {
    fetch,
    applicationName: 'Test Application',
    now,
    wait: () => Promise.resolve(),
    // Every token is inside the window, so each call renews and no clock moves.
    renewalWindowMilliseconds: 10 * 365 * 86_400_000,
  };
  const signIn = createChatgptSignIn({ ...options, store });

  async function authorize() {
    const { authorizationUrl } = await signIn.begin({
      redirectPort,
      ...(faults.clientId === '' ? {} : { clientId: faults.clientId }),
    });
    return issuer.authorize(authorizationUrl);
  }
  const { clientId } = await signIn.complete(await authorize());
  faults.clientId = clientId;

  const saved = async () => (await inner.read(clientId))!.value as CredentialRecord;
  const token = () => signIn.getAccessToken(clientId);
  const refreshesSent = () =>
    issuer.requestsTo('/oauth/token').flatMap((request) => request.form.get('refresh_token') ?? []);
  const revocationsSent = () =>
    issuer.requestsTo('/oauth/revoke').map((request) => request.form.get('token')!);
  /** A spent token is never sent again, and the sign-in still works once the store does. */
  async function expectSignedIn() {
    faults.writes = [];
    faults.reads = [];
    const { accessToken } = await token();
    const { tokens } = await saved();
    expect(tokens!.accessToken).toBe(accessToken);
    expect(issuer.liveRefreshTokens()).toContain(tokens!.refreshToken);
    expect(new Set(refreshesSent()).size).toBe(refreshesSent().length);
  }

  return {
    issuer,
    signIn,
    /** A second client on the same store, which the scripted faults do not reach. */
    otherSignIn: createChatgptSignIn({ ...options, store: inner }),
    clientId,
    faults,
    authorize,
    saved,
    token,
    refreshesSent,
    revocationsSent,
    expectSignedIn,
  };
}

type World = Awaited<ReturnType<typeof createWorld>>;

/** The first renewal's write lands and reports failure, and its read back fails: it is held. */
async function holdALandedRenewal(world: World) {
  world.faults.writes = ['lands'];
  world.faults.reads = ['answers', 'fails'];
  await world.token();
}

describe('a renewal whose write landed and reported failure', () => {
  test('twice over leaves the person signed in', async () => {
    const world = await createWorld();
    world.faults.writes = ['lands', 'fails'];
    await world.token();
    await world.token();
    await world.expectSignedIn();
  });

  test('twice over, with the record unreadable after each, does the same', async () => {
    const world = await createWorld();
    await holdALandedRenewal(world);
    world.faults.writes = ['fails'];
    world.faults.reads = ['fails'];
    await world.token();
    await world.expectSignedIn();
  });

  test('then a conflict that cannot be checked fails retryably and keeps the renewal', async () => {
    const world = await createWorld();
    await holdALandedRenewal(world);
    // The retry throws and cannot be checked; the next renewal's write conflicts, unchecked too.
    world.faults.writes = ['fails'];
    world.faults.reads = ['fails', 'fails'];
    expect(await rejection(world.token())).toMatchObject({
      code: 'store_failed',
      retryable: true,
    });
    await world.expectSignedIn();
  });

  test('refused when nothing was written is not taken for another writer’s', async () => {
    const world = await createWorld();
    world.faults.writes = ['conflicts'];
    await world.token();
    await world.expectSignedIn();
  });

  test('refused when nothing was written, and unreadable, keeps the renewal', async () => {
    const world = await createWorld();
    world.faults.writes = ['conflicts'];
    world.faults.reads = ['answers', 'fails'];
    expect(await rejection(world.token())).toMatchObject({
      code: 'store_failed',
      retryable: true,
    });
    await world.expectSignedIn();
  });

  test('clears on a refusal without sending the token it spent', async () => {
    const world = await createWorld();
    await holdALandedRenewal(world);
    const held = world.issuer.liveRefreshTokens();
    world.issuer.state.onToken = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    world.faults.writes = ['fails'];
    world.faults.reads = ['fails'];
    expect(await rejection(world.token())).toMatchObject({ code: 'sign_in_again' });
    const cleared = await world.saved();
    expect(cleared.tokens).toBeNull();
    expect(world.refreshesSent().at(-1)).toBe(held[0]);
    expect(new Set(world.refreshesSent()).size).toBe(world.refreshesSent().length);
  });

  test.each([
    ['the token held is the one saved', [] as WriteFault[]],
    ['the token held is newer than the one saved', ['fails', 'fails'] as WriteFault[]],
  ])('signs out revoking nothing twice, where %s', async (_, later) => {
    const world = await createWorld();
    await holdALandedRenewal(world);
    if (later.length > 0) {
      world.faults.writes = [...later];
      await world.token();
    }
    const [live] = world.issuer.liveRefreshTokens();
    expect(await world.signIn.signOut(world.clientId)).toEqual({
      revocation: 'confirmed',
      clearedLocally: true,
    });
    expect(world.revocationsSent()).toEqual([live!]);
    const cleared = await world.saved();
    expect(cleared.tokens).toBeNull();
  });

  test('is replaced by a new sign-in without revoking the token it spent', async () => {
    const world = await createWorld();
    await holdALandedRenewal(world);
    world.faults.writes = ['fails', 'fails'];
    await world.token();
    const [live] = world.issuer.liveRefreshTokens();
    const stale = await world.saved();
    const spent = stale.tokens!.refreshToken;
    await world.signIn.complete(await world.authorize());
    await world.signIn.settleRevocations();
    expect(world.revocationsSent()).toEqual([live!]);
    expect(world.revocationsSent()).not.toContain(spent);
  });
});

/**
 * A client whose account writes and token answers can be held. A held write is made or not before
 * it waits, as `made` says, so a save can land long before the client hears of it.
 */
async function createHeldWorld() {
  const time = Date.UTC(2026, 11, 12);
  const now = () => time;
  const issuer = await createFakeIssuer({ now });
  const inner = createMemoryCredentialStore();
  const state = { clientId: '', unavailable: false };
  const holds: Array<(write: () => ReturnType<CredentialStore['write']>) => Promise<unknown>> = [];
  const renewalAnswer = {
    held: false,
    reached: Promise.withResolvers<void>(),
    released: Promise.withResolvers<void>(),
  };
  const signIn = createChatgptSignIn({
    store: {
      ...inner,
      read: (key) =>
        key === state.clientId && state.unavailable
          ? Promise.reject(new Error('the store is unavailable'))
          : inner.read(key),
      write(key, value, expectedRevision) {
        const write = () => inner.write(key, value, expectedRevision);
        if (key !== state.clientId) return write();
        if (state.unavailable) return Promise.reject(new Error('the store is unavailable'));
        const hold = holds.shift();
        return hold === undefined ? write() : (hold(write) as ReturnType<typeof write>);
      },
    },
    applicationName: 'Test Application',
    now,
    wait: () => Promise.resolve(),
    renewalWindowMilliseconds: 10 * 365 * 86_400_000,
    async fetch(input, init) {
      const answer = issuer.fetch(input, init);
      const grantType = issuer.requests.at(-1)?.form.get('grant_type');
      const response = await answer;
      if (renewalAnswer.held && grantType === 'refresh_token') {
        renewalAnswer.held = false;
        renewalAnswer.reached.resolve();
        await renewalAnswer.released.promise;
      }
      return response;
    },
  });

  async function start() {
    const { authorizationUrl } = await signIn.begin({
      redirectPort,
      ...(state.clientId === '' ? {} : { clientId: state.clientId }),
    });
    return signIn.complete(issuer.authorize(authorizationUrl));
  }
  const session = await start();
  state.clientId = session.clientId;

  /** Starts a sign-in whose save waits, after it is made when `made`. */
  async function startHeldSignIn(made: boolean) {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    holds.push(async (write) => {
      const written = made ? await write() : undefined;
      reached.resolve();
      await released.promise;
      return written ?? write();
    });
    const completed = start();
    await reached.promise;
    return async () => {
      released.resolve();
      await completed;
    };
  }

  /** Starts a renewal that read the record as it is now, and waits with the issuer's answer. */
  async function startHeldRenewal() {
    renewalAnswer.held = true;
    const renewal = signIn.getAccessToken(state.clientId);
    renewal.catch(() => undefined);
    await renewalAnswer.reached.promise;
    return () => {
      state.unavailable = true;
      renewalAnswer.released.resolve();
      return renewal;
    };
  }

  return { start, startHeldSignIn, startHeldRenewal };
}

describe('the one replaced sign-in a client remembers', () => {
  test('once dropped, is still never served again', async () => {
    const world = await createHeldWorld();
    const finishRenewal = await world.startHeldRenewal();
    // The second of these drops the record of the first sign-in, which the renewal is of.
    await world.start();
    await world.start();

    expect(await rejection(finishRenewal())).toMatchObject({ code: 'store_failed' });
  });

  test('is not dropped for one an earlier save reports late', async () => {
    const world = await createHeldWorld();
    const finishFirst = await world.startHeldSignIn(true);
    const finishSecond = await world.startHeldSignIn(false);
    // Reads the first one's record, which the second is about to replace.
    const finishRenewal = await world.startHeldRenewal();
    await finishSecond();
    await finishFirst();

    expect(await rejection(finishRenewal())).toMatchObject({ code: 'store_failed' });
  });
});

describe('an issuer that keeps the refresh token', () => {
  test('has the newest access token saved after a write that did not land', async () => {
    const world = await createWorld();
    let issued = 0;
    world.issuer.state.onToken = () => {
      issued += 1;
      return Response.json({
        access_token: `access-${issued}`,
        token_type: 'Bearer',
        expires_in: 3600,
      });
    };
    world.faults.writes = ['fails'];
    const first = await world.token();
    const before = await world.saved();
    expect(first.accessToken).not.toBe(before.tokens!.accessToken);
    world.issuer.state.onToken = () => Response.json({}, { status: 503 });
    await rejection(world.token());
    const after = await world.saved();
    expect(after.tokens!.accessToken).toBe(first.accessToken);
  });
});

describe('an issuer that repeats the access token', () => {
  test('has the rotated refresh token saved after a write that did not land', async () => {
    const world = await createWorld({ oneAccessToken: true });
    world.faults.writes = ['fails'];
    await world.token();
    await world.expectSignedIn();
  });

  test('does not take another client’s renewal for its own earlier write', async () => {
    const world = await createWorld({ oneAccessToken: true });
    await holdALandedRenewal(world);
    await world.otherSignIn.getAccessToken(world.clientId);
    await world.expectSignedIn();
  });
});
