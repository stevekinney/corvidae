/**
 * COR-3553: two clients over one store, each standing for a process. A refresh token works once, so
 * a client must not send one that another may have spent and not yet saved. Every stop is a barrier
 * or a request that never returns; nothing sleeps.
 */
import { describe, expect, test } from 'bun:test';

import { hostRecordKey } from './client.ts';
import { createFakeIssuer } from './fake-issuer.ts';
import { redirectPort, rejection } from './harness.test-support.ts';
import type { CredentialRecord, CredentialStore, FetchImplementation } from './index.ts';
import { ChatgptSignInError, createChatgptSignIn } from './index.ts';
import { createMemoryCredentialStore } from './testing.ts';

const minute = 60_000;

/** Where a renewing process is stopped. `request`: the issuer has not taken it yet. */
type Stop = 'claiming' | 'claim' | 'request' | 'answer' | 'save' | 'cleared' | 'claimRead';
type WriteFault = 'fails' | 'lands';

interface Barrier {
  reached: PromiseWithResolvers<void>;
  released: PromiseWithResolvers<void>;
}

async function createWorld() {
  const clock = { time: Date.UTC(2026, 11, 12) };
  const now = () => clock.time;
  const issuer = await createFakeIssuer({ now });
  const inner = createMemoryCredentialStore();
  const state = { clientId: '' };

  function createProcess() {
    const stops = new Map<Stop, Barrier>();
    const faults = {
      saves: [] as WriteFault[],
      claims: [] as WriteFault[],
      /** How many reads of the claims fail from here. */
      claimReads: 0,
      /** How many reads of the sign-in succeed before they all fail. */
      readsLeft: Number.POSITIVE_INFINITY,
      answers: [] as Array<'lost' | 'refused by a server error'>,
      afterClaim: undefined as (() => void) | undefined,
    };
    async function pass(stop: Stop): Promise<void> {
      const barrier = stops.get(stop);
      if (barrier === undefined) return;
      stops.delete(stop);
      barrier.reached.resolve();
      await barrier.released.promise;
    }
    const store: CredentialStore = {
      ...inner,
      async read(key) {
        if (key === state.clientId && (faults.readsLeft -= 1) < 0)
          throw new Error('the store is unavailable');
        if (key === hostRecordKey) await pass('claimRead');
        if (key !== hostRecordKey || faults.claimReads === 0) return inner.read(key);
        faults.claimReads -= 1;
        throw new Error('the store is unavailable');
      },
      async write(key, value, expectedRevision) {
        const account = key === state.clientId;
        const claim = key === hostRecordKey;
        if (account) await pass('save');
        if (claim) await pass('claiming');
        const fault = account ? faults.saves.shift() : claim ? faults.claims.shift() : undefined;
        if (fault === 'fails') throw new Error('the store is unavailable');
        const written = await inner.write(key, value, expectedRevision);
        if (account && written.ok && (value as CredentialRecord).tokens === null)
          await pass('cleared');
        if (fault === 'lands') throw new Error('the answer was lost');
        if (claim) {
          faults.afterClaim?.();
          await pass('claim');
        }
        return written;
      },
    };
    const fetch: FetchImplementation = async (input, init) => {
      const renewing = typeof init?.body === 'string' && init.body.includes('=refresh_token');
      if (!renewing) return issuer.fetch(input, init);
      await pass('request');
      const fault = faults.answers.shift();
      if (fault === 'refused by a server error') return Response.json({}, { status: 503 });
      const response = await issuer.fetch(input, init);
      await pass('answer');
      if (fault === 'lost') throw new Error('the connection dropped');
      return response;
    };
    const signIn = createChatgptSignIn({
      store,
      fetch,
      applicationName: 'Test Application',
      now,
      wait: () => Promise.resolve(),
    });
    /** A token, holding every "sign in again" to a status that says signed out. */
    async function token() {
      try {
        return await signIn.getAccessToken(state.clientId);
      } catch (error) {
        if (error instanceof ChatgptSignInError && error.code === 'sign_in_again') {
          const session = await signIn.getSession(state.clientId);
          expect(session?.signedIn).toBe(false);
        }
        throw error;
      }
    }
    return {
      signIn,
      faults,
      token,
      /** The access token the next call answers with. */
      async access() {
        const { accessToken } = await token();
        return accessToken;
      },
      /** Stops the next pass of `stop`. A barrier never released is a process that died there. */
      stopAt(stop: Stop) {
        const barrier = {
          reached: Promise.withResolvers<void>(),
          released: Promise.withResolvers<void>(),
        };
        stops.set(stop, barrier);
        return barrier;
      },
    };
  }

  const first = createProcess();
  const second = createProcess();
  const { authorizationUrl } = await first.signIn.begin({ redirectPort });
  ({ clientId: state.clientId } = await first.signIn.complete(issuer.authorize(authorizationUrl)));

  const saved = async () => (await inner.read(state.clientId))!.value as CredentialRecord;
  const savedTokens = async () => {
    const record = await saved();
    return record.tokens;
  };
  const savedAccess = async () => {
    const tokens = await savedTokens();
    return tokens!.accessToken;
  };
  const savedHost = async () => {
    const stored = await inner.read(hostRecordKey);
    return stored!.value as Record<string, unknown>;
  };
  const original = (await savedTokens())!;
  const refreshesSent = () =>
    issuer.requestsTo('/oauth/token').flatMap((each) => each.form.get('refresh_token') ?? []);

  /** Due for renewal, with the access token still good. */
  clock.time += 56 * minute;

  /** The same account signs in again, as after a sign-out or a lost sign-in. */
  async function signInAgain() {
    const { signIn } = createProcess();
    const { authorizationUrl } = await signIn.begin({ redirectPort, clientId: state.clientId });
    await signIn.complete(issuer.authorize(authorizationUrl));
  }

  /** Both processes end with the saved sign-in, which the issuer still answers, and no resend. */
  async function expectBothSignedIn() {
    const { accessToken } = await first.token();
    expect(await second.access()).toBe(accessToken);
    const { tokens } = await saved();
    expect(tokens!.accessToken).toBe(accessToken);
    expect(accessToken).not.toBe(original.accessToken);
    expect(issuer.liveRefreshTokens()).toContain(tokens!.refreshToken);
    expect(new Set(refreshesSent()).size).toBe(refreshesSent().length);
  }

  return {
    clock,
    issuer,
    inner,
    state,
    first,
    second,
    saved,
    savedTokens,
    savedAccess,
    savedHost,
    original,
    refreshesSent,
    expectBothSignedIn,
    createProcess,
    signInAgain,
  };
}

const stillSignedIn = { code: 'retryable', retryable: true };

describe('a second process while the first is renewing', () => {
  test.each<Stop>(['request', 'answer', 'save'])(
    'sends nothing while the first one’s %s is in transit, and both stay signed in',
    async (stop) => {
      const world = await createWorld();
      const barrier = world.first.stopAt(stop);
      const renewal = world.first.token();
      await barrier.reached.promise;
      const sent = world.refreshesSent().length;

      // The access token is still good, so it is what the second process gets meanwhile.
      expect(await world.second.access()).toBe(world.original.accessToken);
      expect(world.refreshesSent()).toHaveLength(sent);
      expect(await world.savedTokens()).not.toBeNull();

      barrier.released.resolve();
      await renewal;
      await world.expectBothSignedIn();
      expect(world.refreshesSent()).toHaveLength(1);
    },
  );

  test.each<Stop>(['request', 'answer', 'save'])(
    'says to try again, and clears nothing, with nothing left to serve and the %s in transit',
    async (stop) => {
      const world = await createWorld();
      world.clock.time = world.original.expiresAt;
      const barrier = world.first.stopAt(stop);
      const renewal = world.first.token();
      await barrier.reached.promise;

      expect(await rejection(world.second.token())).toMatchObject(stillSignedIn);
      expect(await world.savedTokens()).not.toBeNull();

      barrier.released.resolve();
      await renewal;
      await world.expectBothSignedIn();
    },
  );

  test('that read the record before the first one saved does not send what it read', async () => {
    const world = await createWorld();
    // Read, found due, and not yet claimed.
    const claiming = world.second.stopAt('claiming');
    const late = world.second.access();
    await claiming.reached.promise;
    const accessToken = await world.first.access();
    claiming.released.resolve();
    expect(await late).toBe(accessToken);
    await world.expectBothSignedIn();
    expect(world.refreshesSent()).toHaveLength(1);
  });
});

describe('a renewing process that stops partway', () => {
  test.each<Stop>(['claim', 'request'])(
    'at its %s, with the token unspent, leaves another to renew once its claim ends',
    async (stop) => {
      const world = await createWorld();
      const barrier = world.first.stopAt(stop);
      void world.first.token();
      await barrier.reached.promise;
      expect(await world.second.access()).toBe(world.original.accessToken);

      world.clock.time += 2 * minute;
      const { accessToken } = await world.second.token();
      expect(accessToken).not.toBe(world.original.accessToken);
      expect(await world.savedAccess()).toBe(accessToken);
    },
  );

  test.each<Stop>(['answer', 'save'])(
    'at its %s, with the token spent, has another told to sign in again',
    async (stop) => {
      const world = await createWorld();
      const barrier = world.first.stopAt(stop);
      void world.first.token();
      await barrier.reached.promise;

      world.clock.time += 2 * minute;
      expect(await rejection(world.second.token())).toMatchObject({ code: 'sign_in_again' });
      expect(await world.savedTokens()).toBeNull();
    },
  );

  test.each<[string, WriteFault[]]>([
    ['its save fails', ['fails']],
    ['its save fails, and the next', ['fails', 'fails']],
  ])('holding a renewal because %s is never sent behind', async (_, saves) => {
    const world = await createWorld();
    world.first.faults.saves = [...saves];
    await world.first.token();
    if (saves.length > 1) await world.first.token();

    world.clock.time += 3 * minute;
    // The token is known to be spent, so no claim's age lets another process send it.
    expect(await world.second.access()).toBe(world.original.accessToken);
    expect(world.refreshesSent()).toHaveLength(1);
    expect(await world.savedTokens()).not.toBeNull();

    // The process that holds it saves it, and both are signed in.
    await world.first.token();
    await world.expectBothSignedIn();
  });

  test('and is gone leaves a restarted process saying, and reporting, signed out', async () => {
    const world = await createWorld();
    world.first.faults.saves = ['fails'];
    await world.first.token();
    // The first process exits here. The next one starts with nothing in memory.
    const restarted = world.createProcess();
    world.clock.time = world.original.expiresAt;

    expect(await rejection(restarted.token())).toMatchObject({ code: 'sign_in_again' });
    const session = await restarted.signIn.getSession(world.state.clientId);
    expect(session).toMatchObject({ signedIn: false, expiresAt: undefined });
    expect(await world.savedTokens()).toBeNull();
    expect(world.refreshesSent()).toHaveLength(1);
  });

  test('saying so before the holder saves ends the holder’s renewal too', async () => {
    const world = await createWorld();
    world.first.faults.saves = ['fails'];
    await world.first.token();
    world.clock.time = world.original.expiresAt;
    expect(await rejection(world.second.token())).toMatchObject({ code: 'sign_in_again' });

    expect(await rejection(world.first.token())).toMatchObject({ code: 'sign_in_again' });
    const session = await world.first.signIn.getSession(world.state.clientId);
    expect(session?.signedIn).toBe(false);
  });

  test('a renewal of a held renewal still covers the token the store holds', async () => {
    const world = await createWorld();
    world.first.faults.saves = ['fails', 'fails'];
    await world.first.token();
    // An hour on, the held token is due itself, and its request is in transit.
    world.clock.time += 60 * minute;
    const barrier = world.first.stopAt('answer');
    const renewal = world.first.token();
    await barrier.reached.promise;

    expect(await rejection(world.second.token())).toMatchObject(stillSignedIn);
    expect(world.refreshesSent()).toHaveLength(2);

    barrier.released.resolve();
    await renewal;
    await world.expectBothSignedIn();
  });
});

describe('a claim made while holding an unsaved renewal', () => {
  test('does not call the token it has not sent yet spent', async () => {
    const world = await createWorld();
    world.first.faults.saves = ['fails'];
    await world.first.token();
    // The held renewal is saved, unnoticed, and the next renewal is refused without being spent.
    world.clock.time += 56 * minute;
    world.first.faults.saves = ['lands'];
    world.first.faults.readsLeft = 0;
    world.first.faults.answers = ['refused by a server error'];
    await world.first.token().catch(() => undefined);
    world.clock.time += 30 * minute;

    expect(await world.second.access()).not.toBe(world.original.accessToken);
    expect(await world.savedTokens()).not.toBeNull();
  });
});

describe('a claim of a newer sign-in', () => {
  type World = Awaited<ReturnType<typeof createWorld>>;

  /**
   * The account signs in again and a process is renewing that sign-in. `resume` lets the stalled
   * operation finish; no other process may then send the token in transit.
   */
  async function outlasts(world: World, resume: () => Promise<unknown>) {
    await world.signInAgain();
    world.clock.time += 56 * minute;
    const renewing = world.createProcess();
    const barrier = renewing.stopAt('answer');
    const renewed = renewing.token();
    await barrier.reached.promise;
    const sent = world.refreshesSent().length;

    await resume();

    const other = world.createProcess();
    expect(await other.access()).toBe(await world.savedAccess());
    expect(world.refreshesSent()).toHaveLength(sent);
    barrier.released.resolve();
    const { accessToken } = await renewed;
    expect(await other.access()).toBe(accessToken);
  }

  test.each<Stop>(['cleared', 'claiming'])(
    'is left by a sign-out that stalled at "%s"',
    async (stop) => {
      const world = await createWorld();
      // A renewal leaves a claim for the sign-out to remove.
      await world.first.token();
      const barrier = world.second.stopAt(stop);
      const leaving = world.second.signIn.signOut(world.state.clientId);
      await barrier.reached.promise;

      await outlasts(world, async () => {
        barrier.released.resolve();
        await leaving;
      });
    },
  );

  test('is left by a sign-out that found the account already signed out', async () => {
    const world = await createWorld();
    await world.first.signIn.signOut(world.state.clientId);
    const barrier = world.second.stopAt('claimRead');
    const leaving = world.second.signIn.signOut(world.state.clientId);
    await barrier.reached.promise;

    await outlasts(world, async () => {
      barrier.released.resolve();
      await leaving;
    });
  });

  test('is left by a process that stalled after ending a lost sign-in', async () => {
    const world = await createWorld();
    world.first.faults.saves = ['fails'];
    await world.first.token();
    world.clock.time = world.original.expiresAt;
    const barrier = world.second.stopAt('cleared');
    const ended = rejection(world.second.signIn.getAccessToken(world.state.clientId));
    await barrier.reached.promise;

    await outlasts(world, async () => {
      barrier.released.resolve();
      expect(await ended).toMatchObject({ code: 'sign_in_again' });
    });
  });
});

describe('a renewing process that outlives its claim', () => {
  test('before the issuer has its token, adopts what another renewed', async () => {
    const world = await createWorld();
    const barrier = world.first.stopAt('request');
    const renewal = world.first.access();
    await barrier.reached.promise;
    world.clock.time += 2 * minute;
    const accessToken = await world.second.access();

    barrier.released.resolve();
    expect(await renewal).toBe(accessToken);
    expect(await world.savedAccess()).toBe(accessToken);
  });

  // The limit a claim's time sets: both are signed out, as they were before there were claims.
  test('after the issuer has spent its token, leaves both to sign in again', async () => {
    const world = await createWorld();
    const barrier = world.first.stopAt('answer');
    const renewal = rejection(world.first.token());
    await barrier.reached.promise;
    world.clock.time += 2 * minute;
    expect(await rejection(world.second.token())).toMatchObject({ code: 'sign_in_again' });

    barrier.released.resolve();
    expect(await renewal).toMatchObject({ code: 'sign_in_again' });
    expect(await world.savedTokens()).toBeNull();
  });
});

describe('a claim', () => {
  test.each(['lost', 'refused by a server error'] as const)(
    'ends with a request that is %s, so another process need not wait',
    async (answer) => {
      const world = await createWorld();
      world.clock.time = world.original.expiresAt;
      world.first.faults.answers = [answer];
      expect(await rejection(world.first.token())).toMatchObject(stillSignedIn);

      // A lost answer spent the token; a server error left it good.
      if (answer === 'lost')
        expect(await rejection(world.second.token())).toMatchObject({ code: 'sign_in_again' });
      else await world.expectBothSignedIn();
    },
  );

  test('ends with a save, where the issuer keeps the refresh token', async () => {
    const world = await createWorld();
    let issued = 0;
    world.issuer.state.onToken = () => {
      issued += 1;
      return Response.json({ access_token: `access-${issued}`, expires_in: 120 });
    };
    expect(await world.first.access()).toBe('access-1');
    expect(await world.second.access()).toBe('access-2');
  });

  test('that lapsed before the request left is taken again', async () => {
    const world = await createWorld();
    let lapsed = false;
    world.first.faults.afterClaim = () => {
      if (lapsed) return;
      lapsed = true;
      world.clock.time += 2 * minute;
    };
    const claim = world.first.stopAt('claim');
    const renewal = world.first.token();
    await claim.reached.promise;
    await world.second.token();
    claim.released.resolve();
    await renewal;
    await world.expectBothSignedIn();
    expect(world.refreshesSent()).toHaveLength(1);
  });

  test.each<WriteFault>(['fails', 'lands'])(
    'whose write %s does not stop its own process renewing',
    async (fault) => {
      const world = await createWorld();
      world.first.faults.claims = [fault];
      await world.first.token();
      await world.expectBothSignedIn();
      expect(world.refreshesSent()).toHaveLength(1);
    },
  );

  test('that cannot be read sends nothing, so nothing is lost', async () => {
    const world = await createWorld();
    world.first.faults.claimReads = 2;
    expect(await world.first.access()).toBe(world.original.accessToken);
    world.clock.time = world.original.expiresAt;
    expect(await rejection(world.first.token())).toMatchObject({
      code: 'store_failed',
      retryable: true,
    });
    expect(world.refreshesSent()).toHaveLength(0);
    await world.expectBothSignedIn();
  });

  test('leaves the credential record as it was, and a host record without one opens', async () => {
    const world = await createWorld();
    const before = await world.saved();
    const host = await world.savedHost();
    expect(Object.keys(host)).toEqual(['version', 'hostId']);

    await world.first.token();
    expect(Object.keys(await world.saved())).toEqual(Object.keys(before));
    const claimed = await world.savedHost();
    expect(claimed).toMatchObject({ version: 1, hostId: host['hostId'] });
    // The claim names a digest, never a token.
    for (const token of world.issuer.issuedTokens)
      expect(JSON.stringify(claimed)).not.toContain(token);
  });

  test('that cannot be read is ignored, and the host identifier is kept', async () => {
    const world = await createWorld();
    const stored = (await world.inner.read(hostRecordKey))!;
    const host = stored.value as Record<string, unknown>;
    const renewals = { [world.state.clientId]: 'nonsense' };
    await world.inner.write(hostRecordKey, { ...host, renewals }, stored.revision);

    await world.first.token();
    await world.expectBothSignedIn();
    expect(await world.savedHost()).toMatchObject({ hostId: host['hostId'] });
  });

  test.each([3, 60, 30 * 24 * 60])(
    'written by a clock %i minutes ahead holds nothing off',
    async (ahead) => {
      const world = await createWorld();
      const real = world.clock.time;
      world.clock.time += ahead * minute;
      const barrier = world.first.stopAt('request');
      void world.first.token();
      await barrier.reached.promise;
      world.clock.time = real;

      expect(await world.second.access()).not.toBe(world.original.accessToken);
    },
  );

  test('written by a clock a few seconds ahead still holds others off', async () => {
    const world = await createWorld();
    world.clock.time += 5000;
    const barrier = world.first.stopAt('request');
    void world.first.token();
    await barrier.reached.promise;
    world.clock.time -= 5000;

    expect(await world.second.access()).toBe(world.original.accessToken);
    expect(world.refreshesSent()).toHaveLength(0);
  });

  test('costs one process with one client no extra token request', async () => {
    const world = await createWorld();
    for (let round = 0; round < 3; round += 1) {
      await world.first.token();
      world.clock.time += 56 * minute;
    }
    expect(world.refreshesSent()).toHaveLength(3);
  });
});
