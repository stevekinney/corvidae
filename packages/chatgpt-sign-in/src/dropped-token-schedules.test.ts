/**
 * COR-3445: two processes over one store sign in, renew and sign out at once, in a seeded order,
 * while the store fails and revocations are refused. Each revocation a sign-in or renewal sends is
 * judged as it is sent: none may name a token of the sign-in saved at that moment. At the end every
 * live token the record does not hold has a report of its own. A process that exits holding an
 * unsaved renewal is not covered: each makes one more call first.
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
  /** An issuer that may answer a code exchange with the saved token. */
  reissued?: boolean;
}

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

/** Runs one schedule and returns everything it did wrong. */
async function schedule(seed: number, revocationEnds: 'grant' | 'token', faults: Faults) {
  const random = seeded(seed);
  const start = Date.UTC(2026, 11, 12);
  let time = start;
  const now = () => time;
  const issuer = await createFakeIssuer({ now, revocationEnds });
  const inner = createMemoryCredentialStore();
  const broken: string[] = [];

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
      if (account(key) && happens(faults.unreadable, 0.12)) throw new Error('unreadable');
      const value = await inner.read(key);
      await gate();
      return value;
    },
    async write(key, value, expectedRevision) {
      await gate();
      if (account(key) && happens(faults.fail, 0.15)) throw new Error('not saved');
      const lands = account(key) && happens(faults.lands, 0.15);
      const written = await inner.write(key, value, expectedRevision);
      // A committed save is slow to return: a renewal of what it saved has time to run.
      for (let step = 0; step < (account(key) ? 8 : 1); step += 1) await gate();
      if (lands) throw new Error('saved, then lost');
      return written;
    },
    savePending: (state, value, expiresAt) => inner.savePending(state, value, expiresAt),
    takePending: (state) => inner.takePending(state),
  };

  let clientId = '';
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
          broken.push('sent a token of the saved sign-in');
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
  issuer.state.onToken = async (form) => {
    issuer.state.exchangedRefreshToken = undefined;
    if (form.get('grant_type') !== 'authorization_code' || faults.reissued !== true) return;
    const saved = random() < 0.3 ? await savedToken() : undefined;
    if (saved !== undefined && issuer.liveRefreshTokens().includes(saved))
      issuer.state.exchangedRefreshToken = saved;
    return undefined;
  };
  ordered = true;

  const running: Promise<unknown>[] = [];
  const count = 2 + Math.floor(random() * 3);
  for (let index = 0; index < count; index += 1) {
    const signIn = processes[Math.floor(random() * 2)] ?? first;
    const roll = random();
    if (roll < 0.55) {
      const subject = random() < 0.2 ? 'someone-else' : `subject-${clientId}`;
      running.push(
        (async () => {
          const begun = await signIn.begin({ redirectPort, clientId });
          await signIn.complete(issuer.authorize(begun.authorizationUrl, { subject }));
        })().catch(() => undefined),
      );
    } else if (roll < 0.85 || faults.signOut !== true) {
      // Time passes some steps in, which may be after a sign-in of this run saved.
      const later = Math.floor(random() * 24);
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
    if (random() < 0.4) await Promise.all(running);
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
  const ended = [...revoked].some(
    (token) =>
      dropped.has(token) &&
      saved !== undefined &&
      (revocationEnds === 'token'
        ? token === saved
        : issuer.grantOf(token) === issuer.grantOf(saved)),
  );
  if (ended) broken.push('ended the saved token');
  const refused = [...dropped].filter((token) => !revoked.has(token));
  const unsent = issuer
    .liveRefreshTokens()
    .filter((token) => token !== saved && !toldBySignOut.has(token) && !dropped.has(token));
  if (refused.length + unsent.length > reports) broken.push('left a token live and unreported');
  return broken;
}
const sent = 'sent a token of the saved sign-in';
const ended = 'ended the saved token';

// The fewest seeds that fail when a guard the schedules are for is taken out. A change to the order
// of the package's reads and writes moves every schedule, so sweep a few hundred seeds again then.
describe('random schedules over two processes', () => {
  test.each<[string, number, 'grant' | 'token', Faults]>([
    [
      'reads that fail, and saves: a failed read sends nothing and is reported',
      19,
      'grant',
      { unreadable: true, fail: true },
    ],
    [
      'saves that fail, saved or not: a held renewal of the saved sign-in is left',
      398,
      'grant',
      { fail: true, lands: true },
    ],
    ['a reissued token: one the saved sign-in held is not sent', 18, 'token', { reissued: true }],
  ])('%s (seed %i)', async (_name, seed, revocationEnds, faults) => {
    expect(await schedule(seed, revocationEnds, faults)).toEqual([]);
  });

  // The accepted limits, each only with an issuer that hands one token to two code exchanges.
  test.each<[string, number, 'grant' | 'token', string[]]>([
    ['saved between the two reads', 2654, 'grant', [sent, ended]],
    ['back under a new identity token a late renewal takes for another', 339, 'token', [sent]],
    ['already spent by a renewal not yet saved', 13, 'grant', [sent, ended]],
  ])('accepted: a token %s (seed %i)', async (_name, seed, revocationEnds, broken) => {
    expect(await schedule(seed, revocationEnds, { reissued: true })).toEqual(broken);
  });
});
