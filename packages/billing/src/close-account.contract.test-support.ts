/**
 * Closing an account while something else happens to it, on any store: each overlap with the
 * slower side held at each of its awaits. `describeBillingContract` runs these wherever it runs.
 */

import type { Storage } from '@lostgradient/storage';
import { expect, test } from 'bun:test';
import { atEveryAwait, createShop, type Shop } from './billing.test-support.ts';
import {
  atEveryStop,
  destination,
  press,
  sessionWatch,
  type SessionWatch,
} from './checkout.test-support.ts';

interface World {
  shop: Shop;
  watch: SessionWatch;
  /** The purchases `onPurchase` heard of. */
  told: string[];
}

export function describeClosingContract(name: string, open: () => Promise<Storage>): void {
  /** A shop of its own application, so that every shop can use one store. */
  async function world(): Promise<World> {
    const application = `shop-${crypto.randomUUID().slice(0, 8)}`;
    const told: string[] = [];
    const onPurchase = (purchase: { purchaseId: string }) => void told.push(purchase.purchaseId);
    const shop = await createShop({ storage: await open(), application, onPurchase });
    return { shop, watch: sessionWatch(shop), told };
  }

  /** A world whose account has an open session for a price. */
  async function opened(price: string): Promise<World & { session: string }> {
    const made = await world();
    destination(await press(made.watch.caller().billing, price));
    return { ...made, session: made.watch.made[0]! };
  }

  const close = ({ watch }: World) => watch.caller().billing.closeAccount('ada');

  const recordOf = ({ shop }: World) => shop.record('ada');

  /** The customers Stripe holds for the account. */
  async function customersOf({ shop }: World): Promise<string[]> {
    const { data } = await shop.stripe.customers.list({ limit: 100 });
    return data.filter(({ metadata }) => metadata['account'] === 'ada').map(({ id }) => id);
  }

  async function liveSubscriptions(made: World): Promise<string[]> {
    const live: string[] = [];
    for (const customer of await customersOf(made)) {
      const listed = await made.shop.stripe.subscriptions.list({ customer, status: 'all' });
      live.push(...listed.data.filter(({ status }) => status !== 'canceled').map(({ id }) => id));
    }
    return live;
  }

  /** The account is closed, and nothing can be paid or is subscribed. */
  async function expectStopped(made: World) {
    const record = await recordOf(made);
    expect(record.closedAt).toEqual(expect.any(Number));
    expect(record.grants).toEqual([]);
    expect(await made.watch.open()).toEqual([]);
    expect(await liveSubscriptions(made)).toEqual([]);
    expect(await made.shop.billing.has('ada', 'themes')).toBe(false);
  }

  const starting = [
    ['nothing', world],
    ['an open session for the price', () => opened('pro.monthly')],
    ['an open session for another price', () => opened('themes.lifetime')],
  ] as const;

  for (const [had, start] of starting) {
    test(`${name}: closeAccount during a checkout, from ${had}`, async () => {
      const interleavings = await atEveryAwait({
        world: start,
        slow: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
        fast: close,
        check: expectStopped,
      });
      expect(interleavings).toBeGreaterThan(10);
    });

    test(`${name}: a checkout during closeAccount, from ${had}`, async () => {
      const interleavings = await atEveryAwait({
        world: start,
        slow: ({ watch }, hold) => watch.held(hold).billing.closeAccount('ada'),
        fast: ({ watch }) => press(watch.caller().billing, 'pro.monthly'),
        check: expectStopped,
      });
      expect(interleavings).toBeGreaterThan(5);
    });
  }

  test(`${name}: closeAccount that stops partway is closed already, and finishes again`, async () => {
    const stops = await atEveryStop({
      world: async () => {
        const made = await world();
        await made.shop.buy('ada', 'pro.monthly');
        await made.shop.billing.grant('ada', { feature: 'themes', reason: 'Beta tester' });
        destination(await press(made.watch.caller().billing, 'themes.lifetime'));
        return made;
      },
      stopping: ({ watch }, hold) => watch.held(hold).billing.closeAccount('ada'),
      check: async (made) => {
        // Nothing at Stripe changes before the account is closed.
        const { closedAt } = await recordOf(made);
        if (closedAt === null || closedAt === undefined) {
          expect(await made.watch.open()).toHaveLength(1);
          expect(await liveSubscriptions(made)).toHaveLength(1);
        }
        await close(made);
        await expectStopped(made);
      },
    });
    expect(stops).toBeGreaterThan(10);
  });

  /** Pays the open session during `closeAccount`, and says whether the mark was saved by then. */
  async function payDuring(made: World & { session: string }) {
    if ((await made.watch.statusOf(made.session)) !== 'open') return undefined;
    const bytes = await made.shop.read<{ closedAt?: number | null }>(made.shop.keys.account('ada'));
    made.shop.standIn.completeSession(made.session);
    return { afterTheMark: typeof bytes?.closedAt === 'number' };
  }

  for (const [kind, price] of [
    ['a subscription', 'pro.monthly'],
    ['a one-time product', 'themes.lifetime'],
  ] as const) {
    test(`${name}: ${kind} paid after the mark is stopped and reported`, async () => {
      let after = 0;
      await atEveryAwait({
        world: () => opened(price),
        slow: ({ watch }, hold) => watch.held(hold).billing.closeAccount('ada'),
        fast: payDuring,
        check: async (made, { fast: paid }) => {
          await made.shop.billing.refresh('ada');
          await expectStopped(made);
          const { features } = await made.shop.billing.summary('ada');
          expect(features).toEqual([]);
          if (!paid?.afterTheMark) return;
          after += 1;
          expect(made.shop.errors.map(({ code }) => code)).toContain('paid-after-closing');
          expect(made.told).toEqual([]);
        },
      });
      expect(after).toBeGreaterThan(0);
    });
  }

  test(`${name}: a payment saved and not yet reported is reported by the next refresh`, async () => {
    const stops = await atEveryStop({
      world: async () => {
        const made = await opened('themes.lifetime');
        const record = await recordOf(made);
        // Closed, and stopped before the session was expired.
        const closed = { ...record, closedAt: Date.UTC(2027, 0, 1) };
        await made.shop.put(made.shop.keys.account('ada'), closed);
        made.shop.standIn.completeSession(made.session);
        return made;
      },
      stopping: ({ watch }, hold) => watch.held(hold).billing.refresh('ada'),
      check: async (made) => {
        const reported = () => made.shop.errors.some(({ code }) => code === 'paid-after-closing');
        const stopped = await recordOf(made);
        const saved = stopped.facts?.sessions[0];
        if (!reported() && saved) expect(saved.hook).toBe('waiting');
        await made.shop.billing.refresh('ada');
        expect(reported()).toBe(true);
        const { facts } = await recordOf(made);
        expect(facts!.sessions[0]!.hook).toBe('done');
        expect(made.told).toEqual([]);
      },
    });
    expect(stops).toBeGreaterThan(5);
  });

  /** No address is saved, and every customer Stripe made is recorded. */
  async function expectNoAddress(made: World) {
    const record = await recordOf(made);
    expect(record.closedAt).toEqual(expect.any(Number));
    expect(record.customerRequest?.email ?? null).toBeNull();
    expect(record.customers.map(({ id }) => id)).toEqual(await customersOf(made));
  }

  test(`${name}: closeAccount while a customer is being made`, async () => {
    await atEveryAwait({
      world,
      slow: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
      fast: close,
      check: expectNoAddress,
    });
    await atEveryAwait({
      world,
      slow: ({ watch }, hold) => watch.held(hold).billing.closeAccount('ada'),
      fast: ({ watch }) => press(watch.caller().billing, 'pro.monthly'),
      check: expectNoAddress,
    });
    // The request for the customer was left unfinished.
    await atEveryStop({
      world,
      stopping: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
      check: async (made) => {
        await close(made);
        await expectNoAddress(made);
      },
    });
  });

  type Caller = ReturnType<SessionWatch['caller']>['billing'];
  const others = {
    refresh: (_made: World, billing: Caller) => billing.refresh('ada'),
    grant: (_made: World, billing: Caller) =>
      billing.grant('ada', { feature: 'export', reason: 'Beta tester' }),
    removeGrant: async (made: World, billing: Caller) => {
      const { grants } = await made.shop.billing.summary('ada');
      return billing.removeGrant('ada', grants[0]?.id ?? 'gone');
    },
  };

  /** A world whose account has a subscription and a grant. */
  async function subscribed() {
    const made = await world();
    await made.shop.buy('ada', 'pro.monthly');
    await made.shop.billing.grant('ada', { feature: 'themes', reason: 'Beta tester' });
    return made;
  }

  /** What a call that a closed account refuses answers, so that the overlap can go on. */
  const settled = (call: Promise<unknown>) =>
    call.then(
      () => 'done',
      (error: { code?: string }) => error.code,
    );

  for (const [called, other] of Object.entries(others)) {
    test(`${name}: closeAccount with ${called}`, async () => {
      for (const closingIsSlow of [true, false]) {
        const interleavings = await atEveryAwait({
          world: subscribed,
          slow: (made, hold) => {
            const { billing } = made.watch.held(hold);
            return settled(closingIsSlow ? billing.closeAccount('ada') : other(made, billing));
          },
          fast: (made) => {
            const { billing } = made.watch.caller();
            return settled(closingIsSlow ? other(made, billing) : billing.closeAccount('ada'));
          },
          check: async (made, results) => {
            for (const result of Object.values(results)) {
              expect(['done', 'account-closed']).toContain(result!);
            }
            await expectStopped(made);
          },
        });
        expect(interleavings).toBeGreaterThan(0);
      }
    });
  }
}
