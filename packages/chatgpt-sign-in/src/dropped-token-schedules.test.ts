/**
 * COR-3445: two processes over one store sign in, renew and sign out at once, in a seeded random
 * order, while the store fails and revocations are refused. Whatever the order: the saved token is
 * never ended by a revocation a sign-in or renewal sent, and no other token is left live with nothing
 * reporting it. A process that exits holding an unsaved renewal is not covered: each makes one more
 * call first.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';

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

async function schedule(seed: number, revocationEnds: 'grant' | 'token', faults: Faults) {
  const random = seeded(seed);
  let time = Date.UTC(2026, 11, 12);
  const now = () => time;
  const issuer = await createFakeIssuer({ now, revocationEnds });
  const inner = createMemoryCredentialStore();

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
      if (lands) throw new Error('saved, then lost');
      await gate();
      return written;
    },
    savePending: (state, value, expiresAt) => inner.savePending(state, value, expiresAt),
    takePending: (state) => inner.takePending(state),
  };
  const fetch: FetchImplementation = async (input, init) => {
    await gate();
    const response = await issuer.fetch(input, init);
    await gate();
    return response;
  };
  const processes = [0, 1].map(() =>
    createChatgptSignIn({ store, fetch, applicationName: 't', now, wait: gate }),
  );
  const [first] = processes;
  if (first === undefined) throw new Error('no process');

  const initial = await first.begin({ redirectPort });
  const { clientId } = await first.complete(issuer.authorize(initial.authorizationUrl));
  issuer.state.onRevocation = () =>
    ordered && random() < 0.3 ? new Response('', { status: 503 }) : undefined;
  ordered = true;

  let signedOut = false;
  let toldBySignOut = false;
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
      time += 58 * 60_000;
      running.push(signIn.getAccessToken(clientId).catch(() => undefined));
    } else {
      signedOut = true;
      running.push(
        signIn.signOut(clientId).then(
          ({ revocation }) => {
            if (revocation === 'not_confirmed') toldBySignOut = true;
          },
          // A sign-out that throws has told its caller it did not finish.
          () => {
            toldBySignOut = true;
          },
        ),
      );
    }
    if (random() < 0.4) await Promise.all(running);
  }
  await Promise.all(running);
  ordered = false;
  pumping = false;
  await pump;
  for (const resolve of waiting) resolve();

  for (const signIn of processes) await signIn.getAccessToken(clientId).catch(() => undefined);
  const reports = await Promise.all(processes.map((signIn) => signIn.settleRevocations()));
  const outcomes = reports.flat();
  const stored = await inner.read(clientId);
  const saved = (stored?.value as CredentialRecord | undefined)?.tokens?.refreshToken;
  const live = issuer.liveRefreshTokens();

  const endedByUs =
    saved !== undefined &&
    !live.includes(saved) &&
    issuer.revokedTokens.some((token) =>
      revocationEnds === 'token'
        ? token === saved
        : issuer.grantOf(token) === issuer.grantOf(saved),
    );
  return {
    // A sign-out revokes the saved token by design, before the write that clears it.
    savedEnded: endedByUs && !signedOut,
    unreported:
      live.some((token) => token !== saved) &&
      !toldBySignOut &&
      !outcomes.some(({ outcome }) => outcome === 'not_confirmed'),
  };
}

// Seed 227 under failing saves is a renewal that lost its write to its own sign-in's spent token.
const schedules = 250;

describe.each(['grant', 'token'] as const)(
  'random schedules, an issuer that ends the %s',
  (revocationEnds) => {
    test.each<[string, Faults]>([
      ['nothing failing', {}],
      ['saves that fail, saved or not', { fail: true, lands: true }],
      ['reads that fail, and saves', { unreadable: true, fail: true }],
      ['sign-outs, and saves that fail', { signOut: true, fail: true, lands: true }],
    ])('%s: the saved token stays, and no other is left unreported', async (_name, faults) => {
      const broken: string[] = [];
      for (let seed = 1; seed <= schedules; seed += 1) {
        const { savedEnded, unreported } = await schedule(seed, revocationEnds, faults);
        if (savedEnded) broken.push(`seed ${seed} ended the saved token`);
        if (unreported) broken.push(`seed ${seed} left a token live and unreported`);
      }
      expect(broken).toEqual([]);
    });
  },
);
