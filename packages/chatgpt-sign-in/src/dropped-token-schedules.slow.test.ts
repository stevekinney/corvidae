/**
 * COR-3445: two processes over one store sign in, renew and sign out at once, in a seeded order,
 * while the store fails and revocations are refused. Each revocation a sign-in or renewal sends is
 * judged as it is sent: none may name a token of the sign-in saved at that moment. At the end every
 * live token the record does not hold has a report of its own. A process that exits holding an
 * unsaved renewal is not covered: each makes one more call first. An issuer that hands one token to
 * two code exchanges has limits the README states, so with one the revocation of a saved token is
 * not judged, and a token the sign-in found saved, and that has left the record since, must not be
 * saved again.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing';

import { createFakeIssuer } from './fake-issuer.ts';
import { redirectPort } from './harness.test-support.ts';
import { createChatgptSignIn } from './index.ts';
import { createMemoryCredentialStore } from './testing.ts';
import type { CredentialRecord, CredentialStore, FetchImplementation } from './types.ts';

interface Faults {
  /** A save that throws and saved nothing. */
  fail?: boolean;
  /** A save that is made and then throws. */
  lands?: boolean;
  unreadable?: boolean;
  signOut?: boolean;
  /**
   * An issuer that may answer a code exchange with the first sign-in's token, wherever that token
   * has got to since, when the sign-in found it saved before its exchange.
   */
  reissued?: boolean;
  /**
   * One process signs in, a second signs in, and the first renews what it then finds. Which steps
   * come first is still the schedule's.
   */
  overtaken?: boolean;
}

type Happening =
  | 'a read failed'
  | 'a renewal went unsaved'
  | 'a renewal went unsaved during a sign-in save'
  | 'the first token was issued again after it left the record';

/** What the accepted limits look like. */
const sent = 'sent a token of the saved sign-in';
const ended = 'ended the saved token';
const savedAgain = 'saved the first token again after it had left the record';

/** A repeatable source of numbers in [0, 1). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** How many WebCrypto calls are running: the only work here that no step of the schedule holds. */
const cryptography = { pending: 0 };

function watchCryptography() {
  const names = ['digest', 'importKey', 'sign', 'verify'] as const;
  return names.map((name) => {
    const original = crypto.subtle[name].bind(crypto.subtle) as (
      ...values: unknown[]
    ) => Promise<unknown>;
    return spyOn(crypto.subtle, name).mockImplementation((async (...values: unknown[]) => {
      cryptography.pending += 1;
      try {
        return await original(...values);
      } finally {
        cryptography.pending -= 1;
      }
    }) as never);
  });
}

let watched: ReturnType<typeof watchCryptography> = [];
beforeAll(() => {
  watched = watchCryptography();
});
afterAll(() => {
  for (const spy of watched) spy.mockRestore();
});

/** Runs one schedule and returns everything it did wrong, and what it went through. */
async function schedule(seed: number, revocationEnds: 'grant' | 'token', faults: Faults) {
  const random = seeded(seed);
  const start = Date.UTC(2026, 11, 12);
  let time = start;
  const now = () => time;
  const issuer = await createFakeIssuer({ now, revocationEnds });
  const inner = createMemoryCredentialStore();
  const broken: string[] = [];
  const happened = new Set<Happening>();
  /** The sign-in saves that have not returned. */
  let returning = 0;

  // Every store and network step waits here, and the pump lets one go at a time, in any order.
  const waiting: (() => void)[] = [];
  let ordered = false;
  const gate = () =>
    ordered ? new Promise<void>((resolve) => waiting.push(resolve)) : Promise.resolve();
  let pumping = true;
  const pump = (async () => {
    while (pumping) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      // Signing and verifying take as long as they take: choosing before they finish would make
      // the order, and so the seed, depend on the host.
      if (cryptography.pending === 0 && waiting.length > 0)
        waiting.splice(Math.floor(random() * waiting.length), 1)[0]?.();
    }
  })();

  const account = (key: string) => key.startsWith('issued-client-');
  const happens = (fault: boolean | undefined, chance: number) =>
    ordered && fault === true && random() < chance;
  const store: CredentialStore = {
    async read(key) {
      await gate();
      if (account(key) && happens(faults.unreadable, 0.12)) {
        happened.add('a read failed');
        throw new Error('unreadable');
      }
      const value = await inner.read(key);
      const signIn = signingIn.getStore();
      if (account(key) && signIn !== undefined && !signIn.exchanged)
        signIn.foundFirst =
          (value?.value as CredentialRecord | undefined)?.tokens?.refreshToken === initialToken;
      // A read, too, is now and then slow to return.
      for (let step = account(key) && ordered && random() < 0.15 ? 30 : 1; step > 0; step -= 1)
        await gate();
      return value;
    },
    async write(key, value, expectedRevision) {
      await gate();
      const record = account(key) ? (value as CredentialRecord) : undefined;
      const stored = record && (await inner.read(key));
      const before = stored?.value as CredentialRecord | undefined;
      const renewal = record !== undefined && record.idToken === before?.idToken;
      // Overtaken, a renewal mostly cannot be saved and a sign-in always can.
      const failing = faults.overtaken === true ? renewal : faults.fail;
      if (account(key) && happens(failing, faults.overtaken === true ? 0.8 : 0.15)) {
        if (renewal) happened.add('a renewal went unsaved');
        if (renewal && returning > 0) happened.add('a renewal went unsaved during a sign-in save');
        throw new Error('not saved');
      }
      const lands = account(key) && happens(faults.lands, 0.15);
      const signInSave = record !== undefined && !renewal && record.tokens !== null;
      const written = await inner.write(key, value, expectedRevision);
      if (
        signInSave &&
        written.ok &&
        record.tokens?.refreshToken === initialToken &&
        before !== undefined &&
        before.tokens?.refreshToken !== initialToken
      )
        broken.push(savedAgain);
      // A committed save is slow to return, now and then very: others sign in and renew meanwhile.
      const often = faults.overtaken === true ? 0.6 : 0.2;
      const slow = !account(key) ? 1 : ordered && random() < often ? 60 : 8;
      if (signInSave) returning += 1;
      for (let step = 0; step < slow; step += 1) await gate();
      if (signInSave) returning -= 1;
      if (lands) throw new Error('saved, then lost');
      return written;
    },
    savePending: (state, value, expiresAt) => inner.savePending(state, value, expiresAt),
    takePending: (state) => inner.takePending(state),
  };

  let clientId = '';
  let initialToken: string | undefined;
  /** For each sign-in: whether its last read before the code exchange found the first token saved. */
  const signingIn = new AsyncLocalStorage<{ exchanged: boolean; foundFirst: boolean }>();
  const savedToken = async () => {
    const stored = await inner.read(clientId);
    return (stored?.value as CredentialRecord | undefined)?.tokens?.refreshToken;
  };

  /** A sign-out sends the saved token on purpose, so what it sends is told apart from the rest. */
  const signingOut = new AsyncLocalStorage<Set<string>>();
  const revoked = new Set<string>();
  const dropped = new Set<string>();
  const toldBySignOut = new Set<string>();
  const fetch: FetchImplementation = async (input, init) => {
    await gate();
    const revocation = input.endsWith('/oauth/revoke');
    const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const token = form.get('token') ?? '';
    if (revocation) {
      const bySignOut = signingOut.getStore();
      if (bySignOut !== undefined) bySignOut.add(token);
      else {
        dropped.add(token);
        const saved = await savedToken();
        if (saved !== undefined && issuer.grantOf(token) === issuer.grantOf(saved))
          broken.push(sent);
      }
    }
    const response = await issuer.fetch(input, init);
    if (revocation && response.status === 200) revoked.add(token);
    await gate();
    return response;
  };

  let reports = 0;
  const processes = [0, 1].map(() =>
    createChatgptSignIn({
      store,
      fetch,
      applicationName: 't',
      now,
      wait: gate,
      onDiagnostic: ({ kind }) => {
        if (kind === 'dropped_token_unconfirmed') reports += 1;
      },
    }),
  );
  const [first] = processes;
  if (first === undefined) throw new Error('no process');

  const initial = await first.begin({ redirectPort });
  ({ clientId } = await first.complete(issuer.authorize(initial.authorizationUrl)));
  issuer.state.onRevocation = () =>
    ordered && random() < 0.3 ? new Response('', { status: 503 }) : undefined;
  initialToken = await savedToken();
  issuer.state.onToken = async (form) => {
    issuer.state.exchangedRefreshToken = undefined;
    const signIn = signingIn.getStore();
    if (form.get('grant_type') !== 'authorization_code' || signIn === undefined) return;
    signIn.exchanged = true;
    if (faults.reissued !== true || !signIn.foundFirst || random() >= 0.5) return;
    if ((await savedToken()) !== initialToken)
      happened.add('the first token was issued again after it left the record');
    issuer.state.exchangedRefreshToken = initialToken;
    return undefined;
  };
  ordered = true;

  const running: Promise<unknown>[] = [];
  // Overtaken: which process does what is fixed, under 0.55 a sign-in and over it a renewal.
  const fixed: [number, number][] | undefined =
    faults.overtaken === true
      ? [
          [0, 0],
          [1, 0],
          [0, 0.6],
        ]
      : undefined;
  const count = fixed?.length ?? 2 + Math.floor(random() * 3);
  for (let index = 0; index < count; index += 1) {
    const signIn = processes[fixed?.[index]?.[0] ?? Math.floor(random() * 2)] ?? first;
    const roll = fixed?.[index]?.[1] ?? random();
    if (roll < 0.55) {
      const subject = random() < 0.2 ? 'someone-else' : `subject-${clientId}`;
      running.push(
        signingIn
          .run({ exchanged: false, foundFirst: false }, async () => {
            const begun = await signIn.begin({ redirectPort, clientId });
            await signIn.complete(issuer.authorize(begun.authorizationUrl, { subject }));
          })
          .catch(() => undefined),
      );
    } else if (roll < 0.85 || faults.signOut !== true) {
      // Time passes some steps in, which may be after a sign-in of this run saved.
      const later = Math.floor(random() * (faults.overtaken === true ? 60 : 24));
      running.push(
        (async () => {
          for (let step = 0; step <= later; step += 1) await gate();
          time += 58 * 60_000;
          await signIn.getAccessToken(clientId);
        })().catch(() => undefined),
      );
    } else {
      const sends = new Set<string>();
      const told = () => {
        for (const token of sends) toldBySignOut.add(token);
      };
      running.push(
        signingOut.run(sends, () =>
          signIn.signOut(clientId).then(
            ({ revocation }) => {
              if (revocation === 'not_confirmed') told();
            },
            // A sign-out that throws has told its caller it did not finish.
            told,
          ),
        ),
      );
    }
    if (fixed === undefined && random() < 0.4) await Promise.all(running);
  }
  await Promise.all(running);
  await waitUntil(() => waiting.length === 0 && cryptography.pending === 0);
  ordered = false;
  pumping = false;
  await pump;

  // Saves what a process still holds. No token is due at the start, so nothing is renewed, and a
  // record whose token is spent is not cleared before it is looked at.
  time = start;
  for (const signIn of processes) await signIn.getAccessToken(clientId).catch(() => undefined);
  await Promise.all(processes.map((signIn) => signIn.settleRevocations()));

  const saved = await savedToken();
  // A token can be revoked while another record stands and be saved afterwards.
  const endedSaved = [...revoked].some(
    (token) =>
      dropped.has(token) &&
      saved !== undefined &&
      (revocationEnds === 'token'
        ? token === saved
        : issuer.grantOf(token) === issuer.grantOf(saved)),
  );
  if (endedSaved) broken.push(ended);
  const refused = [...dropped].filter((token) => !revoked.has(token));
  const unsent = issuer
    .liveRefreshTokens()
    .filter((token) => token !== saved && !toldBySignOut.has(token) && !dropped.has(token));
  if (refused.length + unsent.length > reports) broken.push('left a token live and unreported');
  return { broken, happened };
}

// Each case runs schedules 1 to its count, enough that each guard it is for fails several of them: a
// change to the order of the package's reads and writes moves every schedule, and one of several is
// not lost that way. It also says what those schedules must go through.
describe('random schedules over two processes', () => {
  test.each<[string, 'grant' | 'token', Faults, Happening, number]>([
    [
      'reads that fail, and saves: a failed read sends nothing and is reported',
      'grant',
      { unreadable: true, fail: true, lands: true },
      'a read failed',
      300,
    ],
    [
      'saves that fail, saved or not, with sign-outs',
      'grant',
      { fail: true, lands: true, signOut: true },
      'a renewal went unsaved',
      50,
    ],
    // With a reissuing issuer the README's limits stand, so what they describe is not judged.
    [
      'a reissued token: one that had left the record is not saved again',
      'token',
      { reissued: true },
      'the first token was issued again after it left the record',
      200,
    ],
    [
      'a sign-in overtaken while its save returns',
      'grant',
      { overtaken: true },
      'a renewal went unsaved during a sign-in save',
      200,
    ],
    [
      'a sign-in overtaken while its lost save is read back',
      'grant',
      { overtaken: true, lands: true },
      'a renewal went unsaved during a sign-in save',
      200,
    ],
  ])('%s', async (_name, revocationEnds, faults, happening, seeds) => {
    const broken: string[] = [];
    let happened = false;
    for (let seed = 1; seed <= seeds; seed += 1) {
      const result = await schedule(seed, revocationEnds, faults);
      const judged = faults.reissued
        ? result.broken.filter((each) => each !== sent && each !== ended)
        : result.broken;
      broken.push(...judged.map((each) => `seed ${seed}: ${each}`));
      happened ||= result.happened.has(happening);
    }
    expect(broken).toEqual([]);
    expect(happened).toBe(true);
  });
});
