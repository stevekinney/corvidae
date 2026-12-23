/**
 * COR-3525: a renewal whose read runs while a new sign-in saves. The current sign-in is never
 * signed out, and an earlier one is never served once the new one has saved. Every ordering is
 * forced by barriers; nothing sleeps.
 */
import { describe, expect, test } from 'bun:test';

import { hostRecordKey } from './client.ts';
import { createFakeIssuer } from './fake-issuer.ts';
import { redirectPort, rejection } from './harness.test-support.ts';
import type { CredentialRecord, CredentialStore } from './index.ts';
import { createChatgptSignIn } from './index.ts';
import { createMemoryCredentialStore } from './testing.ts';

const tenYears = 10 * 365 * 86_400_000;

type Read = () => ReturnType<CredentialStore['read']>;
type Commit = () => ReturnType<CredentialStore['write']>;

type Ordering = {
  /** Where the renewal's read starts, against the new sign-in `S`. */
  start: 'before the save begins' | 'during the save' | 'after both saves';
  /** What that read returns: the replaced `X`, the new `S`, or `S2` saved by another client. */
  returns: 'X' | 'S' | 'S2';
  unreadable?: boolean;
  /** `S` is saved, and the write says it failed. */
  lost?: boolean;
  alwaysRenews?: boolean;
  /** The sign-ins whose tokens are sent for revocation. */
  sent: string[];
  /** Neither sign-in can be vouched for, so the call fails and its token is reported. */
  refused?: boolean;
};

async function createWorld(revocationEnds: 'grant' | 'token', ordering: Ordering) {
  const time = Date.UTC(2026, 11, 12);
  const now = () => time;
  const issuer = await createFakeIssuer({ now, revocationEnds });
  // Every signed-in record needs renewal at once, so no clock moves.
  if (ordering.alwaysRenews !== true)
    issuer.state.onExchanged = (body) => ({ ...body, expires_in: 120 });
  const inner = createMemoryCredentialStore();
  const state = { clientId: '', failWrites: false, failReads: false, reports: 0 };
  const hooks: {
    host?: () => Promise<void>;
    read?: (read: Read) => ReturnType<Read>;
    save?: (commit: Commit) => ReturnType<Commit>;
  } = {};
  const store: CredentialStore = {
    ...inner,
    async read(key) {
      if (key !== state.clientId) {
        const hook = key === hostRecordKey ? hooks.host : undefined;
        if (hook !== undefined) delete hooks.host;
        await hook?.();
        return inner.read(key);
      }
      const hook = hooks.read;
      delete hooks.read;
      if (hook !== undefined) return hook(() => inner.read(key));
      if (state.failReads) throw new Error('the store is unavailable');
      return inner.read(key);
    },
    write(key, value, expectedRevision) {
      const commit = () => inner.write(key, value, expectedRevision);
      if (key !== state.clientId) return commit();
      const hook = hooks.save;
      delete hooks.save;
      if (hook !== undefined) return hook(commit);
      if (state.failWrites) return Promise.reject(new Error('the store is unavailable'));
      return commit();
    },
  };

  let holding = false;
  const answered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const client = (clientStore: CredentialStore) =>
    createChatgptSignIn({
      store: clientStore,
      applicationName: 'Test Application',
      now,
      wait: () => Promise.resolve(),
      ...(ordering.alwaysRenews === true ? { renewalWindowMilliseconds: tenYears } : {}),
      onDiagnostic: (diagnostic) => {
        if (diagnostic.kind === 'dropped_token_unconfirmed') state.reports += 1;
      },
      fetch: async (input, init) => {
        const answer = issuer.fetch(input, init);
        // The issuer records a request as it takes it, so the last one is this call's.
        const grantType = issuer.requests.at(-1)?.form.get('grant_type');
        const response = await answer;
        if (holding && grantType === 'refresh_token') {
          holding = false;
          answered.resolve();
          await released.promise;
        }
        return response;
      },
    });
  const signIn = client(store);
  const other = client(inner);

  const saved = async (): Promise<CredentialRecord> => {
    const stored = await inner.read(state.clientId);
    return stored!.value as CredentialRecord;
  };
  const names = new Map<number, string>();
  const nameSaved = async (name: string) => {
    const { tokens } = await saved();
    names.set(issuer.grantOf(tokens!.refreshToken)!, name);
  };
  const signInOf = (refreshToken: string) => names.get(issuer.grantOf(refreshToken)!);

  async function authorize(from = signIn) {
    const clientId = state.clientId === '' ? undefined : state.clientId;
    const { authorizationUrl } = await from.begin({
      redirectPort,
      ...(clientId === undefined ? {} : { clientId }),
    });
    return issuer.authorize(authorizationUrl);
  }

  const { clientId } = await signIn.complete(await authorize());
  state.clientId = clientId;
  await nameSaved('X');

  /** The sign-in whose access token a call answered with, or the code it failed with. */
  const served = async (call: Promise<{ accessToken: string }>) => {
    try {
      const { accessToken } = await call;
      // The issuer lists each access token just before the refresh token issued with it.
      return signInOf(issuer.issuedTokens[issuer.issuedTokens.indexOf(accessToken) + 1]!);
    } catch (error) {
      return (error as { code: string }).code;
    }
  };

  return {
    issuer,
    state,
    hooks,
    signIn,
    other,
    authorize,
    saved,
    nameSaved,
    signInOf,
    served,
    answered,
    released,
    holdNextRenewal: () => {
      holding = true;
    },
  };
}

type World = Awaited<ReturnType<typeof createWorld>>;

/** Saves `S`, with the renewal started and released around it as `ordering` says. */
async function play(world: World, ordering: Ordering) {
  const { hooks, state, signIn, other, answered, released } = world;
  const callback = await world.authorize();
  const reading = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  let renewal: Promise<string | undefined> = Promise.resolve(undefined);
  const startRenewal = async () => {
    world.holdNextRenewal();
    if (ordering.returns !== 'X') {
      hooks.read = async (read) => {
        reading.resolve();
        await deliver.promise;
        return read();
      };
    }
    renewal = world.served(signIn.getAccessToken(state.clientId));
    await (ordering.returns === 'X' ? answered.promise : reading.promise);
  };
  /** Lets the renewal finish, with its own write failing. */
  const finishRenewal = async () => {
    state.failWrites = true;
    if (ordering.unreadable === true) state.failReads = true;
    released.resolve();
    await renewal;
  };

  if (ordering.start === 'before the save begins') hooks.host = startRenewal;
  hooks.save = async (commit) => {
    if (ordering.start === 'during the save') await startRenewal();
    const written = await commit();
    await world.nameSaved('S');
    if (ordering.lost !== true) return written;
    hooks.read = async (read) => {
      const found = await read();
      deliver.resolve();
      await answered.promise;
      await finishRenewal();
      return found;
    };
    throw new Error('the answer was lost');
  };

  const completed = signIn.complete(callback);
  if (ordering.lost === true)
    expect(await rejection(completed)).toMatchObject({ code: 'store_failed' });
  else await completed;
  if (ordering.returns === 'S2') {
    await other.complete(await world.authorize(other));
    await world.nameSaved('S2');
  }
  if (ordering.start === 'after both saves') await startRenewal();
  deliver.resolve();
  await Promise.race([answered.promise, renewal]);
  await finishRenewal();
  return renewal;
}

const orderings: Array<[string, Ordering]> = [
  ['a', { start: 'before the save begins', returns: 'S', sent: ['X'] }],
  ['a-w', { start: 'before the save begins', returns: 'S', alwaysRenews: true, sent: ['X'] }],
  ['a-l', { start: 'before the save begins', returns: 'S', lost: true, sent: ['X'] }],
  ['a-u', { start: 'before the save begins', returns: 'S', unreadable: true, sent: ['X'] }],
  ['b', { start: 'before the save begins', returns: 'S2', sent: ['S', 'X'] }],
  ['b-u', { start: 'before the save begins', returns: 'S2', unreadable: true, sent: ['S', 'X'] }],
  ['c', { start: 'before the save begins', returns: 'X', sent: ['X', 'X'] }],
  [
    'c-u',
    {
      start: 'before the save begins',
      returns: 'X',
      unreadable: true,
      sent: ['X'],
      refused: true,
    },
  ],
  ['d', { start: 'during the save', returns: 'S', sent: ['X'] }],
  ['d-u', { start: 'during the save', returns: 'S', unreadable: true, sent: ['X'] }],
  ['e', { start: 'during the save', returns: 'X', sent: ['X', 'X'] }],
  ['e-u', { start: 'during the save', returns: 'X', unreadable: true, sent: ['X'], refused: true }],
  ['f', { start: 'during the save', returns: 'S2', sent: ['S', 'X'] }],
  ['f-u', { start: 'during the save', returns: 'S2', unreadable: true, sent: ['S', 'X'] }],
  ['g', { start: 'after both saves', returns: 'S2', sent: ['S', 'X'] }],
  ['g-u', { start: 'after both saves', returns: 'S2', unreadable: true, sent: ['S', 'X'] }],
];

describe.each(['grant', 'token'] as const)(
  'a renewal read around a new sign-in, where a revocation ends the %s',
  (revocationEnds) => {
    test.each(orderings)('%s', async (_, ordering) => {
      const world = await createWorld(revocationEnds, ordering);
      const { state, signIn, issuer } = world;
      const current = ordering.returns === 'S2' ? 'S2' : 'S';
      const answer = ordering.refused === true ? 'store_failed' : current;

      expect(await play(world, ordering)).toBe(answer);
      // While the store still fails: who is described, and who is served.
      if (ordering.refused === true) {
        expect(await rejection(signIn.getSession(state.clientId))).toMatchObject({
          code: 'store_failed',
        });
      } else {
        const session = await signIn.getSession(state.clientId);
        expect(session?.signedIn).toBe(true);
      }
      expect(await world.served(signIn.getAccessToken(state.clientId))).toBe(answer);

      state.failWrites = false;
      state.failReads = false;
      expect(await world.served(signIn.getAccessToken(state.clientId))).toBe(current);
      await signIn.settleRevocations();

      const { tokens } = await world.saved();
      const live = issuer.liveRefreshTokens();
      expect(live).toContain(tokens!.refreshToken);
      const sent = issuer.requestsTo('/oauth/revoke').map((each) => each.form.get('token')!);
      expect(new Set(sent).size).toBe(sent.length);
      const sentSignIns = sent.map((token) => world.signInOf(token) ?? 'unknown');
      expect(sentSignIns.toSorted((left, right) => left.localeCompare(right))).toEqual(
        ordering.sent,
      );
      expect(state.reports).toBe(ordering.refused === true ? 1 : 0);
    });
  },
);

/** As many reads as a call takes before it gives up, which is the bound the renewal rounds set. */
const rounds = 4;

describe('sign-ins that keep saving while the record is read', () => {
  test('end the call with a retryable conflict before anything is renewed', async () => {
    const world = await createWorld('grant', { start: 'after both saves', returns: 'S', sent: [] });
    const { state, signIn, hooks, issuer } = world;
    let reads = 0;
    // A sign-in saves during each of the first five reads of the call that renews.
    const signInDuringRead = async (read: Read): ReturnType<Read> => {
      reads += 1;
      const found = await read();
      if (reads > rounds + 1) return found;
      delete hooks.read;
      await signIn.complete(await world.authorize());
      await world.nameSaved(`S${reads}`);
      hooks.read = signInDuringRead;
      return found;
    };
    const refreshes = () =>
      issuer.requestsTo('/oauth/token').filter((each) => each.form.has('refresh_token')).length;
    hooks.read = signInDuringRead;

    expect(await rejection(signIn.getAccessToken(state.clientId))).toMatchObject({
      code: 'store_conflict',
      retryable: true,
    });
    expect(reads).toBe(rounds);
    expect(refreshes()).toBe(0);
    const { tokens } = await world.saved();
    expect(issuer.liveRefreshTokens()).toContain(tokens!.refreshToken);

    // The next call meets one more sign-in, reads again, and renews the one saved last.
    expect(await world.served(signIn.getAccessToken(state.clientId))).toBe(`S${rounds + 1}`);
    expect(reads).toBe(rounds + 2);
  });
});
