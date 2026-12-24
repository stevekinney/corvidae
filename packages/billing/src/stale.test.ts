/** `refreshStale`: the accounts tried longest ago, so that a missed webhook is put right. */

import { describe, expect, test } from 'bun:test';
import {
  atEveryAwait,
  countedStorage,
  createShop,
  HOUR,
  overriding,
  START,
  stripeFailure,
  watched,
  type Shop,
} from './billing.test-support.ts';
import type { RefreshStaleResult } from './stale.ts';

const failureOf = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (error: unknown) => error,
  );

/** Accounts that each bought a theme pack, an hour apart, the first the longest ago. */
async function buyers(...accounts: string[]) {
  const shop = await createShop();
  const bought = new Map<string, Awaited<ReturnType<Shop['buy']>>>();
  for (const account of accounts) {
    bought.set(account, await shop.buy(account, 'themes.lifetime'));
    shop.clock.advance(HOUR);
  }
  return { ...shop, bought };
}

/** Which of these accounts have been read from Stripe. */
async function read(shop: Shop, accounts: string[]) {
  const found: string[] = [];
  for (const account of accounts) {
    const { checkedAt } = await shop.billing.summary(account);
    if (checkedAt !== null) found.push(account);
  }
  return found;
}

const attemptKey = (shop: Shop, time: number, account: string) => shop.keys.attempt(time, account);

/** That an account has one attempt key, for the time in its record. */
async function expectOneAttempt(shop: Shop, account: string) {
  const { attemptedAt } = await shop.record(account);
  const keys = await shop.attemptKeys();
  expect(keys.filter((key) => key.endsWith(`:${account}`))).toEqual([
    attemptKey(shop, attemptedAt!, account),
  ]);
}

describe('refreshStale', () => {
  test('refreshes the accounts tried longest ago, and says whether more remain', async () => {
    const shop = await buyers('cyd', 'ada', 'bob');
    expect(await shop.billing.refreshStale({ limit: 2 })).toEqual({
      refreshed: 2,
      failed: 0,
      more: true,
    });
    expect(await read(shop, ['ada', 'bob', 'cyd'])).toEqual(['ada', 'cyd']);
    shop.clock.advance(HOUR);
    const { fetch, requests } = watched(shop.standIn);
    const { billing } = shop.connect({ fetch });
    expect(await billing.refreshStale({ limit: 1 })).toEqual({
      refreshed: 1,
      failed: 0,
      more: true,
    });
    expect(requests[0]).toContain(shop.bought.get('bob')!.customer);
  });

  test('says no more remain once every account was tried since the call began', async () => {
    const shop = await buyers('ada', 'bob');
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 2,
      failed: 0,
      more: false,
    });
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 0,
      failed: 0,
      more: false,
    });
  });

  test('alone corrects access when every webhook was missed', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    const plan = await shop.buy('ada', 'pro.monthly');
    shop.clock.advance(HOUR);
    await shop.billing.refreshStale({ limit: 10 });
    expect(await shop.billing.summary('ada')).toMatchObject({
      features: ['export', 'themes', 'priority'],
    });
    shop.standIn.refund(theme.charge);
    shop.standIn.endSubscription(plan.subscription);
    shop.clock.advance(HOUR);
    await shop.billing.refreshStale({ limit: 10 });
    expect(await shop.billing.summary('ada')).toMatchObject({ features: [] });
  });

  test('tells onPurchase of what it finds', async () => {
    const told: string[] = [];
    const shop = await createShop({ onPurchase: ({ price }) => void told.push(price) });
    await shop.buy('ada', 'themes.lifetime');
    shop.clock.advance(HOUR);
    await shop.billing.refreshStale({ limit: 1 });
    expect(told).toEqual(['themes.lifetime']);
  });

  test('refuses no options at all', async () => {
    const shop = await createShop();
    const refreshing = shop.billing.refreshStale(undefined as never);
    expect(await failureOf(refreshing)).toMatchObject({ code: 'invalid-input' });
  });

  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', undefined]) {
    test(`refuses a limit of ${String(limit)} before any read`, async () => {
      const shop = await createShop();
      const { counted, calls } = countedStorage(shop.storage);
      const { billing } = shop.connect({ storage: counted });
      const refreshing = billing.refreshStale({ limit: limit as number });
      expect(await failureOf(refreshing)).toMatchObject({ code: 'invalid-input' });
      expect(calls).toEqual([]);
    });
  }
});

/** Calls `refreshStale` until it says no more remain, the clock moving on between calls. */
async function loop(shop: Shop, options: { limit: number; before: number }) {
  const results: RefreshStaleResult[] = [];
  do {
    shop.clock.advance(1000);
    results.push(await shop.billing.refreshStale(options));
    // A loop that does not end is stopped here, for the test to say so.
  } while (results.at(-1)!.more && results.length < 8);
  return results;
}

describe('a caller that sets `before` ahead of its loop', () => {
  test('ends with more accounts than the limit, and has each refreshed once', async () => {
    const shop = await buyers('ada', 'bob', 'cyd');
    expect(await loop(shop, { limit: 2, before: shop.clock.now() })).toEqual([
      { refreshed: 2, failed: 0, more: true },
      { refreshed: 1, failed: 0, more: false },
    ]);
  });

  test('ends, and has an unreadable account with two keys tried once', async () => {
    const shop = await buyers('ada');
    await shop.put(shop.keys.account('ada'), 'not a record');
    await shop.put(attemptKey(shop, START - HOUR, 'ada'), { version: 1, account: 'ada' });
    expect(await loop(shop, { limit: 1, before: shop.clock.now() })).toEqual([
      { refreshed: 0, failed: 1, more: true },
      { refreshed: 0, failed: 0, more: false },
    ]);
    expect(shop.errors.map(({ code }) => code)).toEqual(['invalid-record', 'refresh-failed']);
    expect(await shop.attemptKeys()).toHaveLength(1);
  });

  /** `ada` and `bob` bought, and `ada` alone was tried after the time returned as `before`. */
  async function oneTriedSince() {
    const shop = await buyers('ada', 'bob');
    const before = shop.clock.now();
    shop.clock.advance(HOUR);
    await shop.billing.refresh('ada');
    const tried = await shop.record('ada');
    shop.clock.advance(HOUR);
    return { ...shop, before, tried };
  }

  test('leaves alone an account tried after `before`', async () => {
    const shop = await oneTriedSince();
    const { before, tried } = shop;
    expect(await shop.billing.refreshStale({ limit: 10, before })).toEqual({
      refreshed: 1,
      failed: 0,
      more: false,
    });
    expect(await shop.record('ada')).toEqual(tried);
  });

  test('leaves it alone when an older key of its is still there, and removes the key', async () => {
    const shop = await oneTriedSince();
    const { before, tried } = shop;
    await shop.put(attemptKey(shop, START - HOUR, 'ada'), { version: 1, account: 'ada' });
    expect(await shop.billing.refreshStale({ limit: 10, before })).toEqual({
      refreshed: 1,
      failed: 0,
      more: false,
    });
    expect(await shop.record('ada')).toEqual(tried);
    await expectOneAttempt(shop, 'ada');
  });

  test('is refused a `before` later than now, before any read, and takes now itself', async () => {
    const shop = await buyers('ada', 'bob');
    const { counted, calls } = countedStorage(shop.storage);
    const { billing } = shop.connect({ storage: counted });
    const later = billing.refreshStale({ limit: 10, before: shop.clock.now() + 1 });
    expect(await failureOf(later)).toMatchObject({ code: 'invalid-input' });
    expect(calls).toEqual([]);
    expect(await billing.refreshStale({ limit: 10, before: shop.clock.now() })).toEqual({
      refreshed: 2,
      failed: 0,
      more: false,
    });
  });

  test('takes `before` from a clock that reads fractions of a millisecond', async () => {
    const shop = await buyers('ada');
    const now = () => shop.clock.now() + 0.7;
    const { billing } = shop.connect({ now });
    expect(await billing.refreshStale({ limit: 10, before: now() })).toEqual({
      refreshed: 1,
      failed: 0,
      more: false,
    });
  });

  test('takes a fraction of a millisecond as it reads', async () => {
    const shop = await buyers('ada', 'bob');
    const { attemptedAt } = await shop.record('ada');
    expect(await shop.billing.refreshStale({ limit: 10, before: attemptedAt! + 0.5 })).toEqual({
      refreshed: 1,
      failed: 0,
      more: false,
    });
  });

  for (const before of [-1, -8.64e15]) {
    test(`tries nothing before ${before}`, async () => {
      const shop = await buyers('ada');
      expect(await shop.billing.refreshStale({ limit: 10, before })).toEqual({
        refreshed: 0,
        failed: 0,
        more: false,
      });
    });
  }

  const { NaN: notANumber, POSITIVE_INFINITY: endless } = Number;
  for (const before of [notANumber, endless, -endless, 8.64e15 + 1, '1', null]) {
    test(`is refused a \`before\` of ${String(before)} before any read`, async () => {
      const shop = await createShop();
      const { counted, calls } = countedStorage(shop.storage);
      const { billing } = shop.connect({ storage: counted });
      const refreshing = billing.refreshStale({ limit: 1, before: before as number });
      expect(await failureOf(refreshing)).toMatchObject({ code: 'invalid-input' });
      expect(calls).toEqual([]);
    });
  }
});

/** What `refreshStale` rejects with when the store did not move a key. */
const unmoved = { name: 'BillingError', code: 'refresh-failed' };

describe('a store that does not move a key', () => {
  /** A store's own error, which may hold what billing's must not. */
  const down = () => new Error('card@example.com billing:v1:shop:test:account:ada');

  test('ends a loop at its first call when nothing can be written', async () => {
    const shop = await buyers('ada', 'bob');
    const storage = writing(shop, async () => {
      throw down();
    });
    const { billing } = shop.connect({ storage });
    const before = shop.clock.now();
    let calls = 0;
    const looping = async () => {
      let more = true;
      // A loop that does not end is stopped here, for the test to say so.
      while (more && calls < 8) {
        calls += 1;
        ({ more } = await billing.refreshStale({ limit: 10, before }));
      }
    };
    const error = await failureOf(looping());
    expect(calls).toBe(1);
    expect(error).toMatchObject(unmoved);
    expect((error as Error).message).not.toMatch(/card@|billing:v1|ada/);
    expect(error).not.toHaveProperty('cause');
    expect((error as { accountId?: string }).accountId).toBeUndefined();
  });

  test('has the other accounts refreshed before it rejects', async () => {
    const shop = await buyers('ada', 'bob', 'cyd');
    const storage = writing(shop, async (conditions, operations) => {
      if (conditions[0]!.key === shop.keys.account('ada')) throw down();
      return shop.storage.conditionalBatch!(conditions, operations);
    });
    const refreshing = shop.connect({ storage }).billing.refreshStale({ limit: 10 });
    expect(await failureOf(refreshing)).toMatchObject(unmoved);
    expect(await read(shop, ['ada', 'bob', 'cyd'])).toEqual(['bob', 'cyd']);
    expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['refresh-failed', 'ada'],
    ]);
  });

  test('is not taken for one that did when a key with no account cannot be removed', async () => {
    const shop = await buyers('ada');
    await shop.put(attemptKey(shop, START - HOUR, 'ghost'), { version: 1, account: 'ghost' });
    const storage = writing(shop, async (conditions, operations) => {
      if (conditions[0]!.key === shop.keys.account('ghost')) throw down();
      return shop.storage.conditionalBatch!(conditions, operations);
    });
    const refreshing = shop.connect({ storage }).billing.refreshStale({ limit: 10 });
    expect(await failureOf(refreshing)).toMatchObject(unmoved);
    expect(await read(shop, ['ada'])).toEqual(['ada']);
  });

  test('goes on past a key that names no account and cannot be removed', async () => {
    const shop = await buyers('ada');
    const nameless = `${shop.keys.attempts}000000000000001:`;
    await shop.put(nameless, { version: 1, account: '' });
    const storage = overriding(shop.storage, {
      delete: async (key) => {
        if (key === nameless) throw down();
        return shop.storage.delete(key);
      },
    });
    const refreshing = shop.connect({ storage }).billing.refreshStale({ limit: 10 });
    expect(await failureOf(refreshing)).toMatchObject(unmoved);
    expect(await read(shop, ['ada'])).toEqual(['ada']);
  });
});

describe('an attempt key that no account answers to', () => {
  const pointer = (account: string) => ({ version: 1, account });
  const none = { refreshed: 0, failed: 0, more: false };

  test('is removed when it names no account billing accepts', async () => {
    const shop = await createShop();
    await shop.put(`${shop.keys.attempts}000000000000001:%E0%A4%A`, pointer('ada'));
    await shop.put(`${shop.keys.attempts}000000000000002:`, pointer(''));
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual(none);
    expect(await shop.attemptKeys()).toEqual([]);
  });

  test('is removed when the account has no record', async () => {
    const shop = await createShop();
    await shop.put(attemptKey(shop, 1, 'ghost'), pointer('ghost'));
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual(none);
    expect(await shop.attemptKeys()).toEqual([]);
  });

  test('is removed when the account has no customer', async () => {
    const shop = await createShop();
    await shop.billing.grant('ada', { feature: 'export', reason: 'Beta tester' });
    const before = await shop.record('ada');
    await shop.put(attemptKey(shop, 1, 'ada'), pointer('ada'));
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual(none);
    expect(await shop.attemptKeys()).toEqual([]);
    expect(await shop.record('ada')).toEqual(before);
  });

  test('is removed, and its account refreshed once, when the record has another time', async () => {
    const shop = await buyers('ada');
    await shop.put(attemptKey(shop, 1, 'ada'), pointer('ada'));
    await shop.put(attemptKey(shop, 2, 'ada'), pointer('ada'));
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 1,
      failed: 0,
      more: false,
    });
    expect(await shop.record('ada')).toMatchObject({ facts: { readNumber: 1 } });
    await expectOneAttempt(shop, 'ada');
  });

  test('is replaced when it is the only one and the record has another time', async () => {
    const shop = await buyers('ada');
    const [key] = await shop.attemptKeys();
    await shop.storage.delete(key!);
    await shop.put(attemptKey(shop, 1, 'ada'), pointer('ada'));
    expect(await shop.billing.refreshStale({ limit: 10 })).toMatchObject({ refreshed: 1 });
    await expectOneAttempt(shop, 'ada');
  });
});

/** A store whose conditional writes go through `write`, and everything else to the real one. */
const writing = (shop: Shop, write: NonNullable<Shop['storage']['conditionalBatch']>) =>
  overriding(shop.storage, { conditionalBatch: write });

/** An account whose one attempt key is not for the time in its record. */
async function mismatched(shop: Shop, account: string) {
  const { attemptedAt } = await shop.record(account);
  await shop.storage.delete(attemptKey(shop, attemptedAt!, account));
  await shop.put(attemptKey(shop, START - HOUR, account), { version: 1, account });
}

describe('a mismatched attempt key, under strain', () => {
  test('leaves the account its key when the process stops right after removing it', async () => {
    const shop = await buyers('ada');
    await mismatched(shop, 'ada');
    let stopped = false;
    const dead = async (): Promise<never> => {
      throw new Error('The process stopped');
    };
    const storage = writing(shop, async (conditions, operations) => {
      if (stopped) return dead();
      stopped = true;
      return shop.storage.conditionalBatch!(conditions, operations);
    });
    const dying: Shop['storage'] = {
      ...storage,
      get: (key) => (stopped ? dead() : shop.storage.get(key)),
      delete: (key) => (stopped ? dead() : shop.storage.delete(key)),
      scan: (prefix, options) => {
        if (stopped) throw new Error('The process stopped');
        return shop.storage.scan(prefix, options);
      },
    };
    await failureOf(shop.connect({ storage: dying }).billing.refreshStale({ limit: 10 }));
    await expectOneAttempt(shop, 'ada');
  });

  test('is put right when a grant lands as its key is being removed', async () => {
    const shop = await buyers('ada');
    await mismatched(shop, 'ada');
    let granted = false;
    const storage = writing(shop, async (conditions, operations) => {
      if (!granted) {
        granted = true;
        await shop.billing.grant('ada', { feature: 'export', reason: 'Friend' });
      }
      return shop.storage.conditionalBatch!(conditions, operations);
    });
    expect(await shop.connect({ storage }).billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 1,
      failed: 0,
      more: false,
    });
    expect(shop.errors).toEqual([]);
    await expectOneAttempt(shop, 'ada');
    expect(await shop.billing.has('ada', 'export')).toBe(true);
  });

  test('reports nothing more of an account when removing its spare key fails', async () => {
    const shop = await buyers('ada');
    const { attemptedAt } = await shop.record('ada');
    await shop.put(attemptKey(shop, attemptedAt! + 5, 'ada'), { version: 1, account: 'ada' });
    const now = shop.clock.now();
    let writes = 0;
    const storage = writing(shop, async (conditions, operations) => {
      writes += 1;
      // The first saves the refresh, and the second removes the spare key.
      if (writes === 2) throw new Error('The store is down');
      return shop.storage.conditionalBatch!(conditions, operations);
    });
    const refreshing = shop.connect({ storage }).billing.refreshStale({ limit: 10 });
    expect(await failureOf(refreshing)).toMatchObject(unmoved);
    expect(writes).toBe(2);
    expect(shop.errors).toEqual([]);
    expect(await shop.record('ada')).toMatchObject({ attemptedAt: now });
  });

  test('reports a write that keeps losing after five tries, and goes on', async () => {
    const shop = await buyers('ada', 'bob');
    await mismatched(shop, 'ada');
    let losses = 0;
    const storage = writing(shop, async (conditions, operations) => {
      if (conditions[0]!.key !== shop.keys.account('ada')) {
        return shop.storage.conditionalBatch!(conditions, operations);
      }
      losses += 1;
      return false;
    });
    const before = await shop.attemptKeys();
    expect(await shop.connect({ storage }).billing.refreshStale({ limit: 10 })).toMatchObject({
      refreshed: 1,
      failed: 1,
    });
    // Five tries to put the key right, and five to move the account back.
    expect(losses).toBe(10);
    expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['write-conflict', 'ada'],
      ['refresh-failed', 'ada'],
      ['write-conflict', 'ada'],
    ]);
    expect(await shop.attemptKeys()).toContain(before[0]!);
  });
});

describe('an account that fails in refreshStale', () => {
  /** A shop where Stripe fails every request about `ada`, and `ada` is tried first. */
  async function failing() {
    const shop = await buyers('ada', 'bob');
    const { customer } = shop.bought.get('ada')!;
    const { fetch } = watched(shop.standIn, (request) =>
      request.includes(customer) ? stripeFailure(500) : undefined,
    );
    return { ...shop, billing: shop.connect({ fetch }).billing };
  }

  test('is reported, moves to the back, and does not stop the others', async () => {
    const shop = await failing();
    const now = shop.clock.now();
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 1,
      failed: 1,
      more: false,
    });
    expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['refresh-failed', 'ada'],
    ]);
    expect(shop.errors[0]!.message).not.toContain('card@example.com');
    expect(await shop.record('ada')).toMatchObject({ attemptedAt: now, facts: null });
    expect(await shop.record('bob')).toMatchObject({ facts: { readNumber: 1 } });
    await expectOneAttempt(shop, 'ada');
  });

  test('waits its turn behind accounts tried before it failed', async () => {
    const shop = await failing();
    await shop.billing.refreshStale({ limit: 1 });
    shop.clock.advance(HOUR);
    expect(await shop.billing.refreshStale({ limit: 1 })).toEqual({
      refreshed: 1,
      failed: 0,
      more: true,
    });
  });

  test('moves a readable account back though the key it visited has gone', async () => {
    const shop = await buyers('ada');
    const [visited] = await shop.attemptKeys();
    const now = shop.clock.now();
    const fetch = async () => {
      await shop.storage.delete(visited!);
      return stripeFailure(500);
    };
    await shop.connect({ fetch }).billing.refreshStale({ limit: 10 });
    expect(await shop.record('ada')).toMatchObject({ attemptedAt: now });
    await expectOneAttempt(shop, 'ada');
  });

  test('reports no lost write when another call moved the key on the last try', async () => {
    const shop = await buyers('ada');
    await shop.put(shop.keys.account('ada'), 'not a record');
    const [visited] = await shop.attemptKeys();
    const theirs = attemptKey(shop, shop.clock.now() + 1, 'ada');
    let writes = 0;
    const storage = writing(shop, async (conditions, operations) => {
      writes += 1;
      if (writes < 5) return false;
      await shop.storage.delete(visited!);
      await shop.put(theirs, { version: 1, account: 'ada' });
      return shop.storage.conditionalBatch!(conditions, operations);
    });
    await shop.connect({ storage }).billing.refreshStale({ limit: 10 });
    expect(shop.errors.map(({ code }) => code)).toEqual(['invalid-record', 'refresh-failed']);
    expect(writes).toBe(5);
    expect(await shop.attemptKeys()).toEqual([theirs]);
  });

  test('moves only its attempt key when its record cannot be read', async () => {
    const shop = await buyers('ada', 'bob');
    await shop.put(shop.keys.account('ada'), 'not a record');
    const before = await shop.storage.get(shop.keys.account('ada'));
    const now = shop.clock.now();
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 1,
      failed: 1,
      more: false,
    });
    expect(shop.errors.map(({ code }) => code)).toEqual(['invalid-record', 'refresh-failed']);
    expect(await shop.storage.get(shop.keys.account('ada'))).toEqual(before);
    const keys = await shop.attemptKeys();
    expect(keys.filter((key) => key.endsWith(':ada'))).toEqual([attemptKey(shop, now, 'ada')]);
  });

  test('drops a second key of an unreadable record once the account has moved back', async () => {
    const shop = await buyers('ada');
    await shop.put(shop.keys.account('ada'), 'not a record');
    await shop.put(attemptKey(shop, START - HOUR, 'ada'), { version: 1, account: 'ada' });
    const now = shop.clock.now();
    expect(await shop.billing.refreshStale({ limit: 10 })).toEqual({
      refreshed: 0,
      failed: 1,
      more: false,
    });
    expect(await shop.attemptKeys()).toEqual([attemptKey(shop, now, 'ada')]);
  });

  test('keeps another key of an unreadable record when the one it visited is taken', async () => {
    const shop = await buyers('ada');
    await shop.put(shop.keys.account('ada'), 'not a record');
    const [newer] = await shop.attemptKeys();
    const older = attemptKey(shop, START - HOUR, 'ada');
    await shop.put(older, { version: 1, account: 'ada' });
    // Another call drops the older key as its spare, just as this one comes to move it.
    const storage: Shop['storage'] = {
      ...writing(shop, (conditions, operations) =>
        shop.storage.conditionalBatch!(conditions, operations),
      ),
      get: async (key) => {
        if (key === older) await shop.storage.delete(key);
        return shop.storage.get(key);
      },
    };
    await shop.connect({ storage }).billing.refreshStale({ limit: 10 });
    expect(await shop.attemptKeys()).toEqual([newer!]);
  });

  test('keeps one key of an unreadable record when two calls overlap, and `more` ends', async () => {
    const interleavings = await atEveryAwait({
      world: async () => {
        const shop = await buyers('ada');
        await shop.put(shop.keys.account('ada'), 'not a record');
        return shop;
      },
      slow: (shop, hold) =>
        shop.connect({ storage: hold.storage(shop.storage) }).billing.refreshStale({ limit: 10 }),
      // A moment later, so that each call would name a key of its own.
      fast: (shop) => {
        shop.clock.advance(1);
        return shop.billing.refreshStale({ limit: 10 });
      },
      check: async (shop) => {
        expect(await shop.attemptKeys()).toHaveLength(1);
        for (const limit of [1, 10]) {
          shop.clock.advance(1);
          expect(await shop.billing.refreshStale({ limit })).toMatchObject({ more: false });
        }
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  });

  test('starts from the oldest key, whatever order the accounts were made in', async () => {
    const shop = await buyers('zed', 'ada');
    const { fetch, requests } = watched(shop.standIn);
    await shop.connect({ fetch }).billing.refreshStale({ limit: 1 });
    expect(requests[0]).toContain(shop.bought.get('zed')!.customer);
    const [oldest] = await shop.attemptKeys();
    expect(oldest).toBe(attemptKey(shop, START + HOUR, 'ada'));
  });
});
