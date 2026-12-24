/**
 * COR-3553: every account's claim is kept in the one host record, so accounts renewing at once
 * write over each other. A write refused for that is made again and fails nothing, and a claim does
 * not outlive its sign-in. Random latency is scripted by a seeded order, not by a timer.
 */
import { describe, expect, test } from 'bun:test';

import { hostRecordKey } from './client.ts';
import { createFakeIssuer } from './fake-issuer.ts';
import { redirectPort } from './harness.test-support.ts';
import type { CredentialStore, HostRecord } from './index.ts';
import { createChatgptSignIn } from './index.ts';
import { createMemoryCredentialStore } from './testing.ts';

const minute = 60_000;

async function createWorld() {
  const clock = { time: Date.UTC(2026, 11, 12) };
  const now = () => clock.time;
  const issuer = await createFakeIssuer({ now });
  const inner = createMemoryCredentialStore();
  let seed = 1;
  let jitter = false;
  let hostFault: 'reports' | 'throws' | undefined;
  /** A step of a store or network call: now and then several turns long. */
  async function step(): Promise<void> {
    if (!jitter) return;
    seed = (seed * 48_271) % 2_147_483_647;
    for (let turn = seed % 7; turn > 0; turn -= 1) await Promise.resolve();
  }
  const store: CredentialStore = {
    ...inner,
    async read(key) {
      await step();
      const value = await inner.read(key);
      await step();
      return value;
    },
    async write(key, value, expectedRevision) {
      await step();
      const fault = key === hostRecordKey ? hostFault : undefined;
      let kept = value;
      if (fault !== undefined) {
        const { renewals: _claims, ...rest } = value as HostRecord;
        kept = rest;
      }
      const written = await inner.write(key, kept, expectedRevision);
      await step();
      if (fault === 'throws' && written.ok) throw new Error('The answer was lost.');
      return fault === 'reports' ? { ok: false, reason: 'conflict' as const } : written;
    },
  };
  const client = () =>
    createChatgptSignIn({
      store,
      async fetch(input, init) {
        await step();
        return issuer.fetch(input, init);
      },
      applicationName: 'Test Application',
      now,
      wait: () => Promise.resolve(),
    });

  async function signIn(by: ReturnType<typeof client>, clientId?: string) {
    const { authorizationUrl } = await by.begin({
      redirectPort,
      ...(clientId === undefined ? {} : { clientId }),
    });
    const session = await by.complete(issuer.authorize(authorizationUrl));
    return session.clientId;
  }

  async function claimed(): Promise<string[]> {
    const stored = await inner.read(hostRecordKey);
    return Object.keys((stored!.value as HostRecord).renewals ?? {});
  }

  return {
    clock,
    client,
    signIn,
    claimed,
    fails(how: 'reports' | 'throws') {
      hostFault = how;
    },
    slowly() {
      jitter = true;
    },
  };
}

async function accounts(count: number, processes: number) {
  const world = await createWorld();
  const clients = Array.from({ length: processes }, () => world.client());
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) ids.push(await world.signIn(clients[0]!));
  world.clock.time += 56 * minute;
  world.slowly();
  return { world, clients, ids };
}

describe('accounts that renew at once', () => {
  test.each([
    [10, 1],
    [40, 1],
    [10, 3],
  ])('%i of them in %i clients all renew, and a sign-in completes', async (count, processes) => {
    const { world, clients, ids } = await accounts(count, processes);

    const renewals = ids.map((id, index) => clients[index % processes]!.getAccessToken(id));
    // A new account: its sign-in writes the host record before and after its exchange.
    const signedIn = world.signIn(clients.at(-1)!);

    await Promise.all(renewals);
    expect(await signedIn).toBeString();
  });
});

describe('a store that drops claims and reports a landed host write as failed', () => {
  // The faults of COR-3548 and a locked host's adapter at once: the revision moves on every write
  // and no claim is ever there to be read back.
  test.each(['reports', 'throws'] as const)(
    '%s, and nothing is waited on for good',
    async (how) => {
      const world = await createWorld();
      const by = world.client();
      const id = await world.signIn(by);
      world.clock.time += 56 * minute;
      world.fails(how);

      expect(await by.getAccessToken(id)).toBeDefined();
      // The sign-in that follows ends too. A host write that throws fails it, as it always has.
      const signedIn = world.signIn(by).then(
        () => 'signed in',
        () => 'failed',
      );
      expect(await signedIn).toBe(how === 'reports' ? 'signed in' : 'failed');
    },
  );
});

describe('a sign-out under way', () => {
  test('already reads as signed out, as its refusal of every token says', async () => {
    const world = await createWorld();
    const by = world.client();
    const id = await world.signIn(by);

    const signedOut = by.signOut(id);
    const refused = by.getAccessToken(id).catch((error: unknown) => error);

    expect(await refused).toMatchObject({ code: 'sign_in_again' });
    expect(await by.getSession(id)).toMatchObject({ signedIn: false, expiresAt: undefined });
    await signedOut;
  });
});

describe('claims', () => {
  test('are removed when their account signs out', async () => {
    const { world, clients, ids } = await accounts(3, 1);
    await Promise.all(ids.map((id) => clients[0]!.getAccessToken(id)));
    expect(await world.claimed()).toHaveLength(3);

    for (const id of ids) await clients[0]!.signOut(id);

    expect(await world.claimed()).toEqual([]);
  });

  test('whose time is over are dropped when the record is written anyway', async () => {
    const { world, clients, ids } = await accounts(3, 1);
    await Promise.all(ids.map((id) => clients[0]!.getAccessToken(id)));
    world.clock.time += 56 * minute;

    await clients[0]!.getAccessToken(ids[0]!);

    expect(await world.claimed()).toEqual([ids[0]!]);
  });
});
