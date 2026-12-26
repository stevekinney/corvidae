/**
 * What billing must do on any store: every overlap, with the slower caller held at each of its
 * awaits. Bun runs it over memory, SQLite and Postgres, and workerd over D1.
 */

import type { Storage } from '@lostgradient/storage';
import { expect, test } from 'bun:test';
import {
  atEveryAwait,
  createShop,
  HOUR,
  requestOf,
  watched,
  type Fetch,
  type Hold,
  type Shop,
  type ShopOptions,
} from './billing.test-support.ts';
import { describeCheckoutContract } from './checkout.contract.test-support.ts';
import { describeClosingContract } from './close-account.contract.test-support.ts';

/** An application name of its own, so that every shop can use one store. */
const unique = () => `shop-${crypto.randomUUID().slice(0, 8)}`;

/** A caller of its own whose store and network stop where `hold` says. */
const held = (made: Shop, hold: Hold, fetch: Fetch = made.standIn.fetch) =>
  made.connect({ storage: hold.storage(made.storage), fetch: hold.fetch(fetch) });

const tester = { feature: 'export', reason: 'Beta tester' } as const;

export function describeBillingContract(name: string, open: () => Promise<Storage>): void {
  describeCheckoutContract(name, open);
  describeClosingContract(name, open);

  const shop = async (options: ShopOptions = {}) =>
    createShop({ ...options, storage: await open(), application: unique() });

  /** A shop whose account has paid for the theme pack and has been read once. */
  async function bought() {
    const made = await shop();
    const purchase = await made.buy('ada', 'themes.lifetime');
    await made.billing.refresh('ada');
    return { ...made, purchase };
  }

  type Bought = Awaited<ReturnType<typeof bought>>;

  /** How many requests one refresh of that account makes. */
  async function requestsOfOneRefresh(): Promise<number> {
    const made = await bought();
    const { fetch, requests } = watched(made.standIn);
    await made.connect({ fetch }).billing.refresh('ada');
    return requests.length;
  }

  const customerIds = async (made: Shop) => {
    const { data } = await made.stripe.customers.list({ limit: 100 });
    return data.map(({ id }) => id);
  };

  /** That the account has one attempt key, for the time in its record. */
  async function expectOneAttempt(made: Shop) {
    const { attemptedAt } = await made.record('ada');
    expect(await made.attemptKeys()).toEqual([made.keys.attempt(attemptedAt!, 'ada')]);
  }

  test(`${name}: refresh saves what an account paid for`, async () => {
    const made = await shop();
    await made.buy('ada', 'pro.monthly');
    await made.buy('ada', 'themes.lifetime');
    const summary = await made.billing.refresh('ada');
    expect(summary.features).toEqual(['export', 'themes', 'priority']);
    expect(await made.billing.summary('ada')).toEqual(summary);
    await expectOneAttempt(made);
  });

  test(`${name}: two refresh calls for one account`, async () => {
    const interleavings = await atEveryAwait({
      world: bought,
      slow: (made, hold) => held(made, hold).billing.refresh('ada'),
      // What Stripe says changes after the slower call began.
      fast: async (made) => {
        made.standIn.refund(made.purchase.charge);
        await made.billing.refresh('ada');
      },
      // The slower call never puts back what was true before the faster one's read.
      check: async (made) => {
        expect(await made.billing.summary('ada')).toMatchObject({ features: [] });
        // Both reads were saved, and the slower one saved what was true after the faster one.
        expect(await made.record('ada')).toMatchObject({ facts: { readNumber: 3 } });
        await expectOneAttempt(made);
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  });

  /** What `refreshStale` needs: a later time than the account was last tried at. */
  async function refundThenRefreshStale(made: Bought) {
    made.clock.advance(1);
    made.standIn.refund(made.purchase.charge);
    return made.billing.refreshStale({ limit: 10 });
  }

  test(`${name}: refresh held while refreshStale reads the account`, async () => {
    const interleavings = await atEveryAwait({
      world: bought,
      slow: (made, hold) => held(made, hold).billing.refresh('ada'),
      fast: refundThenRefreshStale,
      check: async (made, { fast }) => {
        expect(fast).toEqual({ refreshed: 1, failed: 0, more: false });
        expect(await made.billing.summary('ada')).toMatchObject({ features: [] });
        expect(await made.record('ada')).toMatchObject({ facts: { readNumber: 3 } });
        await expectOneAttempt(made);
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  });

  test(`${name}: refreshStale held while a refresh reads the account`, async () => {
    const interleavings = await atEveryAwait({
      world: async () => {
        const made = await bought();
        made.clock.advance(1);
        return made;
      },
      slow: (made, hold) => held(made, hold).billing.refreshStale({ limit: 10 }),
      fast: async (made) => {
        made.clock.advance(1);
        made.standIn.refund(made.purchase.charge);
        await made.billing.refresh('ada');
      },
      check: async (made, { slow }) => {
        expect(slow).toMatchObject({ failed: 0, more: false });
        expect(await made.billing.summary('ada')).toMatchObject({ features: [] });
        await expectOneAttempt(made);
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  });

  test(`${name}: refreshStale takes the accounts tried longest ago first`, async () => {
    const made = await shop();
    for (const account of ['cyd', 'ada', 'bob']) {
      await made.buy(account, 'themes.lifetime');
      made.clock.advance(HOUR);
    }
    const checked = async () => {
      const found: string[] = [];
      for (const account of ['cyd', 'ada', 'bob']) {
        const { checkedAt } = await made.billing.summary(account);
        if (checkedAt !== null) found.push(account);
      }
      return found;
    };
    for (const expected of [['cyd'], ['cyd', 'ada'], ['cyd', 'ada', 'bob']]) {
      expect(await made.billing.refreshStale({ limit: 1 })).toMatchObject({ refreshed: 1 });
      expect(await checked()).toEqual(expected);
      made.clock.advance(HOUR);
    }
  });

  test(`${name}: two ensureCustomer calls for one account`, async () => {
    const interleavings = await atEveryAwait({
      world: () => shop(),
      slow: (made, hold) =>
        held(made, hold).customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }),
      fast: (made) => made.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }),
      check: async (made, { slow, fast }) => {
        expect(slow).toBe(fast);
        expect(await customerIds(made)).toEqual([fast]);
        const record = await made.record('ada');
        expect([record.customers, record.customerRequest]).toEqual([
          [{ id: fast, deleted: false }],
          null,
        ]);
        await expectOneAttempt(made);
      },
    });
    expect(interleavings).toBeGreaterThan(6);
  });

  /** An account whose customer Stripe deleted, and which has been read since. */
  async function deleted() {
    const made = await bought();
    made.standIn.deleteCustomer(made.purchase.customer);
    await made.billing.refresh('ada');
    return made;
  }

  async function keepsNewCustomer(made: Bought, added: string) {
    const record = await made.record('ada');
    expect(record.customers).toEqual([
      { id: made.purchase.customer, deleted: true },
      { id: added, deleted: false },
    ]);
    expect(await made.billing.summary('ada')).toMatchObject({ features: ['themes'] });
    await expectOneAttempt(made);
  }

  test(`${name}: refresh held while ensureCustomer replaces a deleted customer`, async () => {
    const interleavings = await atEveryAwait({
      world: deleted,
      slow: (made, hold) => held(made, hold).billing.refresh('ada'),
      fast: (made) => made.customers.ensureCustomer({ id: 'ada' }),
      check: (made, { fast }) => keepsNewCustomer(made, fast),
    });
    expect(interleavings).toBeGreaterThan(6);
  });

  test(`${name}: ensureCustomer replacing a deleted customer held during a refresh`, async () => {
    const interleavings = await atEveryAwait({
      world: deleted,
      slow: (made, hold) => held(made, hold).customers.ensureCustomer({ id: 'ada' }),
      fast: (made) => made.billing.refresh('ada'),
      check: (made, { slow }) => keepsNewCustomer(made, slow),
    });
    expect(interleavings).toBeGreaterThan(6);
  });

  /** An account that has been read and has one grant. */
  async function granted() {
    const made = await bought();
    const grant = await made.billing.grant('ada', tester);
    return { ...made, grant };
  }

  const grantedFeatures = async (made: Shop) => {
    const { grants } = await made.billing.summary('ada');
    return grants.map(({ feature }) => feature).toSorted();
  };

  /** Holds a refresh while `change` is made to the grants, which must not send it to Stripe again. */
  async function refreshDuring<World extends Shop>(
    world: () => Promise<World>,
    change: (made: World) => Promise<unknown>,
    expected: string[],
  ) {
    const reads = await requestsOfOneRefresh();
    const interleavings = await atEveryAwait({
      world,
      slow: async (made, hold) => {
        const requests: string[] = [];
        const counted: Fetch = (input, init) => {
          requests.push(requestOf(input, init));
          return made.standIn.fetch(input, init);
        };
        await held(made, hold, counted).billing.refresh('ada');
        return requests.length;
      },
      fast: change,
      check: async (made, { slow }) => {
        expect(slow).toBe(reads);
        expect(await grantedFeatures(made)).toEqual(expected);
        expect(await made.record('ada')).toMatchObject({ facts: { readNumber: 2 } });
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  }

  test(`${name}: refresh held while grant gives a feature`, async () => {
    await refreshDuring(bought, (made) => made.billing.grant('ada', tester), ['export']);
  });

  test(`${name}: refresh held while removeGrant takes one away`, async () => {
    await refreshDuring(granted, (made) => made.billing.removeGrant('ada', made.grant.id), []);
  });

  /** Holds a change to the grants while another call runs from start to end. */
  async function changeDuring<World extends Shop>(
    world: () => Promise<World>,
    slow: (made: World, billing: Shop['billing']) => Promise<unknown>,
    fast: (made: World) => Promise<unknown>,
    check: (made: World) => Promise<void>,
  ) {
    const interleavings = await atEveryAwait({
      world,
      slow: (made, hold) => slow(made, held(made, hold).billing),
      fast,
      check,
    });
    // Its read and its write, each held before and after.
    expect(interleavings).toBe(4);
  }

  const give = (billing: Shop['billing']) =>
    billing.grant('ada', { feature: 'priority', reason: 'Friend' });

  const refundThenRefresh = async (made: Bought) => {
    made.standIn.refund(made.purchase.charge);
    await made.billing.refresh('ada');
  };

  test(`${name}: grant held during a refresh`, async () => {
    await changeDuring(
      bought,
      (_, billing) => give(billing),
      refundThenRefresh,
      async (made) => {
        expect(await made.billing.summary('ada')).toMatchObject({ features: ['priority'] });
      },
    );
  });

  test(`${name}: removeGrant held during a refresh`, async () => {
    await changeDuring(
      granted,
      (made, billing) => billing.removeGrant('ada', made.grant.id),
      refundThenRefresh,
      async (made) => {
        expect(await made.billing.summary('ada')).toMatchObject({ features: [], grants: [] });
      },
    );
  });

  test(`${name}: two grant calls`, async () => {
    await changeDuring(
      granted,
      (_, billing) => give(billing),
      (made) => made.billing.grant('ada', { feature: 'themes', reason: 'Friend' }),
      async (made) => {
        expect(await grantedFeatures(made)).toEqual(['export', 'priority', 'themes']);
      },
    );
  });

  test(`${name}: grant held during a removeGrant`, async () => {
    await changeDuring(
      granted,
      (_, billing) => give(billing),
      (made) => made.billing.removeGrant('ada', made.grant.id),
      async (made) => {
        expect(await grantedFeatures(made)).toEqual(['priority']);
      },
    );
  });

  test(`${name}: removeGrant held during a grant`, async () => {
    await changeDuring(
      granted,
      (made, billing) => billing.removeGrant('ada', made.grant.id),
      (made) => give(made.billing),
      async (made) => {
        expect(await grantedFeatures(made)).toEqual(['priority']);
      },
    );
  });

  /** An account with a paid purchase that `onPurchase` has not yet been told of. */
  async function waiting() {
    const told: string[] = [];
    const hook = { failing: true };
    const onPurchase = ({ purchaseId }: { purchaseId: string }) => {
      if (hook.failing) throw new Error('Not yet');
      told.push(purchaseId);
    };
    const made = await shop({ onPurchase });
    const purchase = await made.buy('ada', 'themes.lifetime');
    await made.billing.refresh('ada');
    hook.failing = false;
    return { ...made, onPurchase, purchase, told };
  }

  test(`${name}: two refresh calls that both see a purchase waiting for onPurchase`, async () => {
    const runs = new Set<number>();
    const interleavings = await atEveryAwait({
      world: waiting,
      // The hook is one of the caller's awaits too.
      slow: (made, hold) =>
        made
          .connect({
            storage: hold.storage(made.storage),
            fetch: hold.fetch(made.standIn.fetch),
            onPurchase: hold.hook(made.onPurchase),
          })
          .billing.refresh('ada'),
      fast: (made) => made.billing.refresh('ada'),
      check: async (made) => {
        runs.add(made.told.length);
        expect(new Set(made.told)).toEqual(new Set([made.purchase.session]));
        expect(await made.record('ada')).toMatchObject({ facts: { sessions: [{ hook: 'done' }] } });
      },
    });
    expect(interleavings).toBeGreaterThan(8);
    // Once or twice, and both happen.
    expect([...runs].toSorted((a, b) => a - b)).toEqual([1, 2]);
  });

  /** A store that loses every conditional write, and counts them. */
  function losingStore(made: Shop) {
    const writes = { count: 0 };
    const storage: Storage = {
      capabilities: () => made.storage.capabilities(),
      get: (key) => made.storage.get(key),
      put: (key, value) => made.storage.put(key, value),
      delete: (key) => made.storage.delete(key),
      batch: (operations) => made.storage.batch(operations),
      scan: (prefix, options) => made.storage.scan(prefix, options),
      conditionalBatch: async () => {
        writes.count += 1;
        return false;
      },
      [Symbol.dispose]: () => {},
    };
    return { storage, writes };
  }

  const refusalOf = (call: Promise<unknown>) =>
    call.then(
      () => undefined,
      (error: unknown) => error,
    );

  const conflicted = { name: 'BillingError', code: 'write-conflict' };

  test(`${name}: ensureCustomer and grant give up after five lost writes`, async () => {
    const made = await shop();
    for (const call of [
      (caller: ReturnType<Shop['connect']>) => caller.customers.ensureCustomer({ id: 'ada' }),
      (caller: ReturnType<Shop['connect']>) => caller.billing.grant('ada', tester),
    ]) {
      const { storage, writes } = losingStore(made);
      expect(await refusalOf(call(made.connect({ storage })))).toMatchObject(conflicted);
      expect(writes.count).toBe(5);
    }
    expect(made.errors.map(({ code }) => code)).toEqual(['write-conflict', 'write-conflict']);
    expect(await made.storage.get(made.keys.account('ada'))).toBeNull();
    expect(await customerIds(made)).toEqual([]);
  });

  test(`${name}: a write that keeps losing gives up after five tries`, async () => {
    const made = await bought();
    const before = await made.storage.get(made.keys.account('ada'));
    const { storage, writes } = losingStore(made);
    const refused = await refusalOf(made.connect({ storage }).billing.refresh('ada'));
    expect(refused).toMatchObject(conflicted);
    expect(writes.count).toBe(5);
    expect(made.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['write-conflict', 'ada'],
    ]);
    expect(await made.storage.get(made.keys.account('ada'))).toEqual(before);
  });
}
