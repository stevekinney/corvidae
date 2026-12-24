/**
 * What billing must do on any store: every overlap, with the slower caller held at each of its
 * awaits. Bun runs it over memory, SQLite and Postgres, and workerd over D1.
 */

import type { Storage } from '@lostgradient/storage';
import { expect, test } from 'bun:test';
import {
  atEveryAwait,
  createShop,
  requestOf,
  watched,
  type Fetch,
  type Shop,
} from './billing.test-support.ts';
import { encodeRecord } from './records.ts';

/** An application name of its own, so that every shop can use one store. */
const unique = () => `shop-${crypto.randomUUID().slice(0, 8)}`;

export function describeBillingContract(name: string, open: () => Promise<Storage>): void {
  const shop = async () => createShop({ storage: await open(), application: unique() });

  /** A shop whose account has paid for the theme pack and has been read once. */
  async function bought() {
    const made = await shop();
    const purchase = await made.buy('ada', 'themes.lifetime');
    await made.billing.refresh('ada');
    return { ...made, purchase };
  }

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

  test(`${name}: refresh saves what an account paid for`, async () => {
    const made = await shop();
    await made.buy('ada', 'pro.monthly');
    await made.buy('ada', 'themes.lifetime');
    const summary = await made.billing.refresh('ada');
    expect(summary.features).toEqual(['export', 'themes', 'priority']);
    expect(await made.billing.summary('ada')).toEqual(summary);
    expect(await made.attemptKeys()).toHaveLength(1);
  });

  test(`${name}: two refresh calls for one account`, async () => {
    const interleavings = await atEveryAwait({
      world: bought,
      slow: (made, hold) =>
        made
          .connect({
            storage: hold.storage(made.storage),
            fetch: hold.fetch(made.standIn.fetch),
          })
          .billing.refresh('ada'),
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
        expect(await made.attemptKeys()).toHaveLength(1);
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  });

  test(`${name}: two ensureCustomer calls for one account`, async () => {
    const interleavings = await atEveryAwait({
      world: shop,
      slow: async (made, hold) => {
        const slow = made.connect({
          storage: hold.storage(made.storage),
          fetch: hold.fetch(made.standIn.fetch),
        });
        return slow.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' });
      },
      fast: (made) => made.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }),
      check: async (made, { slow, fast }) => {
        expect(slow).toBe(fast);
        expect(await customerIds(made)).toEqual([fast]);
        const record = await made.record('ada');
        expect([record.customers, record.customerRequest]).toEqual([
          [{ id: fast, deleted: false }],
          null,
        ]);
        expect(await made.attemptKeys()).toHaveLength(1);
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

  async function keepsNewCustomer(made: Shop & { purchase: { customer: string } }, added: string) {
    const record = await made.record('ada');
    expect(record.customers).toEqual([
      { id: made.purchase.customer, deleted: true },
      { id: added, deleted: false },
    ]);
    expect(await made.billing.summary('ada')).toMatchObject({ features: ['themes'] });
    expect(await made.attemptKeys()).toHaveLength(1);
  }

  test(`${name}: refresh held while ensureCustomer replaces a deleted customer`, async () => {
    const interleavings = await atEveryAwait({
      world: deleted,
      slow: (made, hold) =>
        made
          .connect({
            storage: hold.storage(made.storage),
            fetch: hold.fetch(made.standIn.fetch),
          })
          .billing.refresh('ada'),
      fast: (made) => made.customers.ensureCustomer({ id: 'ada' }),
      check: (made, { fast }) => keepsNewCustomer(made, fast),
    });
    expect(interleavings).toBeGreaterThan(6);
  });

  test(`${name}: ensureCustomer replacing a deleted customer held during a refresh`, async () => {
    const interleavings = await atEveryAwait({
      world: deleted,
      slow: (made, hold) =>
        made
          .connect({
            storage: hold.storage(made.storage),
            fetch: hold.fetch(made.standIn.fetch),
          })
          .customers.ensureCustomer({ id: 'ada' }),
      fast: (made) => made.billing.refresh('ada'),
      check: (made, { slow }) => keepsNewCustomer(made, slow),
    });
    expect(interleavings).toBeGreaterThan(6);
  });

  /** Writes a part of the record `refresh` does not own, as another writer would. */
  async function changeGrants(made: Shop) {
    const key = made.keys.account('ada');
    const bytes = (await made.storage.get(key))!;
    const record = await made.record('ada');
    const grant = { id: 'g1', feature: 'export', reason: 'Beta tester', expiresAt: null };
    const value = encodeRecord({ ...record, grants: [grant] });
    const written = await made.storage.conditionalBatch!(
      [{ key, expectedValue: bytes }],
      [{ type: 'put', key, value }],
    );
    expect(written).toBe(true);
  }

  test(`${name}: refresh with a change to another part of the record`, async () => {
    const reads = await requestsOfOneRefresh();
    const interleavings = await atEveryAwait({
      world: bought,
      slow: async (made, hold) => {
        const requests: string[] = [];
        const counted: Fetch = (input, init) => {
          requests.push(requestOf(input, init));
          return made.standIn.fetch(input, init);
        };
        await made
          .connect({ storage: hold.storage(made.storage), fetch: hold.fetch(counted) })
          .billing.refresh('ada');
        return requests.length;
      },
      fast: changeGrants,
      check: async (made, { slow }) => {
        // Stripe is not read again.
        expect(slow).toBe(reads);
        const record = await made.record('ada');
        expect(record.grants.map(({ id }) => id)).toEqual(['g1']);
        expect(record.facts!.readNumber).toBe(2);
      },
    });
    expect(interleavings).toBeGreaterThan(8);
  });

  test(`${name}: a write that keeps losing gives up after five tries`, async () => {
    const made = await bought();
    const before = await made.storage.get(made.keys.account('ada'));
    let writes = 0;
    const losing: Storage = {
      capabilities: () => made.storage.capabilities(),
      get: (key) => made.storage.get(key),
      put: (key, value) => made.storage.put(key, value),
      delete: (key) => made.storage.delete(key),
      batch: (operations) => made.storage.batch(operations),
      scan: (prefix, options) => made.storage.scan(prefix, options),
      conditionalBatch: async () => {
        writes += 1;
        return false;
      },
      [Symbol.dispose]: () => {},
    };
    const refused = await made
      .connect({ storage: losing })
      .billing.refresh('ada')
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refused).toMatchObject({ name: 'BillingError', code: 'write-conflict' });
    expect(writes).toBe(5);
    expect(made.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['write-conflict', 'ada'],
    ]);
    expect(await made.storage.get(made.keys.account('ada'))).toEqual(before);
  });
}
