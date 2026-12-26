/**
 * An account has at most one open checkout, on any store: each overlap with the slower side held
 * at each of its awaits. `describeBillingContract` runs these wherever it runs.
 */

import type { Storage } from '@lostgradient/storage';
import { expect, test } from 'bun:test';
import { atEveryAwait, createShop, HOUR, shopCatalog, type Shop } from './billing.test-support.ts';
import { defineCatalog } from './catalog.ts';
import {
  atEveryStop,
  destination,
  expectNothingLost,
  gated,
  isCheckout,
  isPortal,
  outcome,
  press,
  sessionWatch,
} from './checkout.test-support.ts';

/** The shop's catalog as a later deployment might have it, with Pro no longer in it. */
function withoutPro(shop: Shop) {
  const catalog = shopCatalog(shop.application);
  const { pro: _, ...products } = catalog.products;
  return defineCatalog({ ...catalog, products });
}

export function describeCheckoutContract(name: string, open: () => Promise<Storage>): void {
  /** A shop of its own application, so that every shop can use one store. */
  async function world() {
    const application = `shop-${crypto.randomUUID().slice(0, 8)}`;
    const shop = await createShop({ storage: await open(), application });
    return { shop, watch: sessionWatch(shop) };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** A world whose account has an open session for a price, and the address of it. */
  async function opened(price: string) {
    const made = await world();
    const url = destination(await press(made.watch.caller().billing, price, '/first'));
    return { ...made, url, session: made.watch.made[0]! };
  }

  const checkoutOf = async (shop: Shop) => {
    const { checkout } = await shop.record('ada');
    return checkout;
  };

  test(`${name}: two presses at once for one Stripe price`, async () => {
    let newer = '';
    const interleavings = await atEveryAwait({
      world,
      slow: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly', '/slow'),
      fast: async ({ shop, watch }) => {
        // The press saved last is the newer one: the other is, if the slow one saved already.
        const key = shop.keys.account('ada');
        const record = await shop.read<{ checkout?: { returnTo: string } | null }>(key);
        newer = record?.checkout?.returnTo === '/slow' ? '/fast' : '/slow';
        return press(watch.caller().billing, 'pro.monthly', '/fast');
      },
      check: async ({ shop, watch }, { slow, fast }) => {
        expect(destination(slow)).toBe(destination(fast));
        expect(isCheckout(destination(slow))).toBe(true);
        expect(watch.made).toHaveLength(1);
        expect((await checkoutOf(shop))!.returnTo).toBe(newer);
        await expectNothingLost(shop, watch);
      },
    });
    expect(interleavings).toBeGreaterThan(10);
  });

  /**
   * What must hold after two presses for different prices, whichever was saved last. `told` says
   * whether the slow press had its address before the fast one began.
   */
  async function expectTheLastSavedToWin(
    { shop, watch }: World,
    slowPrice: string,
    slow: Response,
    told: boolean,
  ) {
    const saved = (await checkoutOf(shop))!;
    expect(await watch.open()).toEqual([saved.session!]);
    if (saved.price === slowPrice || told) expect(isCheckout(destination(slow))).toBe(true);
    // A press that lost is told so.
    else expect(outcome(slow)).toBe('failed');
    await expectNothingLost(shop, watch);
  }

  /** The fast press, noting first what the slow one had heard. */
  const pressAfter = (price: string) => async (made: World) => {
    const told = made.watch.told();
    await press(made.watch.caller().billing, price);
    return told;
  };

  for (const [slowPrice, fastPrice] of [
    ['pro.monthly', 'pro.yearly'],
    ['themes.lifetime', 'pro.monthly'],
    ['pro.monthly', 'themes.lifetime'],
  ] as const) {
    test(`${name}: a press for ${fastPrice} while one for ${slowPrice} is being made`, async () => {
      const interleavings = await atEveryAwait({
        world,
        slow: ({ watch }, hold) => press(watch.held(hold).billing, slowPrice),
        fast: pressAfter(fastPrice),
        check: (made, { slow, fast }) => expectTheLastSavedToWin(made, slowPrice, slow, fast),
      });
      expect(interleavings).toBeGreaterThan(10);
    });
  }

  test(`${name}: two presses for other prices while a session is open`, async () => {
    const interleavings = await atEveryAwait({
      world: () => opened('pro.monthly'),
      slow: ({ watch }, hold) => press(watch.held(hold).billing, 'themes.lifetime'),
      fast: pressAfter('basic.monthly'),
      check: async (made, { slow, fast }) => {
        expect(await made.watch.statusOf(made.session)).toBe('expired');
        await expectTheLastSavedToWin(made, 'themes.lifetime', slow, fast);
      },
    });
    expect(interleavings).toBeGreaterThan(10);
  });

  /** Pays the first session, if a press has not expired it, and may delete its customer. */
  const pay =
    (deletion: boolean) =>
    async ({ shop, watch, session }: Awaited<ReturnType<typeof opened>>) => {
      if ((await watch.statusOf(session)) !== 'open') return false;
      shop.standIn.completeSession(session);
      const { customer } = await shop.stripe.checkout.sessions.retrieve(session);
      if (deletion) shop.standIn.deleteCustomer(customer as string);
      return true;
    };

  for (const deletion of [false, true]) {
    const gone = deletion ? ' and the customer then deleted' : '';

    test(`${name}: a press for the same one-time product while it is paid${gone}`, async () => {
      const interleavings = await atEveryAwait({
        world: () => opened('themes.lifetime'),
        slow: ({ watch }, hold) => press(watch.held(hold).billing, 'themes.lifetime'),
        fast: pay(deletion),
        check: async (made, { slow, fast: paid }) => {
          expect(paid).toBe(true);
          // Owned, or the address of the paid session, if it was read before the payment.
          expect(outcome(slow) === 'owned' || destination(slow) === made.url).toBe(true);
          expect(made.watch.made).toHaveLength(1);
          await expectNothingLost(made.shop, made.watch);
          expect(await made.shop.billing.has('ada', 'themes')).toBe(true);
        },
      });
      expect(interleavings).toBeGreaterThan(6);
    });

    test(`${name}: a press for another price while the older one is paid${gone}`, async () => {
      const interleavings = await atEveryAwait({
        world: () => opened('themes.lifetime'),
        slow: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
        fast: pay(deletion),
        check: async (made, { slow }) => {
          expect(isCheckout(destination(slow))).toBe(true);
          await expectNothingLost(made.shop, made.watch);
        },
      });
      expect(interleavings).toBeGreaterThan(6);
    });
  }

  test(`${name}: a press for another interval while the subscription is paid`, async () => {
    const interleavings = await atEveryAwait({
      world: () => opened('pro.monthly'),
      slow: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.yearly'),
      fast: async (made) => {
        const between = made.watch.betweenLists();
        return { between, paid: await pay(false)(made) };
      },
      check: async (made, { slow, fast: { between, paid } }) => {
        if (paid) {
          // Plans change in Stripe's portal. A read that straddled the payment says `processing`.
          if (between) expect(outcome(slow)).toBe('processing');
          else expect(isPortal(destination(slow))).toBe(true);
          expect(await made.watch.open()).toEqual([]);
        }
        await expectNothingLost(made.shop, made.watch);
      },
    });
    expect(interleavings).toBeGreaterThan(6);
  });

  test(`${name}: a press that stops partway is finished by the next one`, async () => {
    const stops = await atEveryStop({
      world,
      stopping: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
      check: async ({ shop, watch }) => {
        const next = await press(watch.caller().billing, 'pro.monthly');
        expect(isCheckout(destination(next))).toBe(true);
        expect(watch.made).toHaveLength(1);
        await expectNothingLost(shop, watch);
      },
    });
    expect(stops).toBeGreaterThan(10);
  });

  test(`${name}: a press for another price that stops partway is finished by the next`, async () => {
    const stops = await atEveryStop({
      world: () => opened('themes.lifetime'),
      stopping: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
      check: async (made) => {
        const next = await press(made.watch.caller().billing, 'pro.monthly');
        expect(isCheckout(destination(next))).toBe(true);
        expect(await made.watch.open()).toHaveLength(1);
        expect(await made.watch.statusOf(made.session)).toBe('expired');
        await expectNothingLost(made.shop, made.watch);
      },
    });
    expect(stops).toBeGreaterThan(10);
  });

  /** A world whose first press is held before Stripe gets its request for a session. */
  async function unsent() {
    const made = await world();
    await made.shop.customers.ensureCustomer({ id: 'ada' });
    const first = gated(made.watch.fetch, (request) => request === 'POST /v1/checkout/sessions');
    const billing = made.shop.connect({ fetch: first.fetch }).billing;
    const pressed = press(billing, 'pro.monthly');
    await first.reached;
    return { ...made, release: () => (first.release(), pressed) };
  }

  for (const [why, later, changes] of [
    ['under another catalog', 0, (shop: Shop) => ({ catalog: withoutPro(shop) })],
    ['past the 23 hours a key is sent again', 23 * HOUR, () => ({})],
  ] as const) {
    test(`${name}: a press whose session lands after its key was settled ${why}`, async () => {
      const interleavings = await atEveryAwait({
        world: unsent,
        slow: ({ shop, watch }, hold) => {
          shop.clock.advance(later);
          const { billing } = shop.connect({
            storage: hold.storage(shop.storage),
            fetch: hold.fetch(watch.fetch),
            ...changes(shop),
          });
          return press(billing, 'themes.lifetime');
        },
        fast: ({ release }) => release(),
        check: async ({ shop, watch }, { fast: first }) => {
          expect(await watch.open()).toEqual([(await checkoutOf(shop))!.session!]);
          // Stripe makes the late session however the other press got on, so it can hold two until
          // the late one is expired. Nobody was given that one's address.
          if (watch.most() > 1) expect(outcome(first)).toBe('failed');
          await expectNothingLost(shop, watch, 2);
        },
      });
      expect(interleavings).toBeGreaterThan(10);
    });
  }

  test(`${name}: a press after the session expired`, async () => {
    const interleavings = await atEveryAwait({
      world: () => opened('pro.monthly'),
      slow: ({ watch }, hold) => press(watch.held(hold).billing, 'pro.monthly'),
      fast: async ({ shop, session }) => void (await shop.stripe.checkout.sessions.expire(session)),
      check: async (made) => {
        const next = await press(made.watch.caller().billing, 'pro.monthly');
        expect(destination(next)).not.toBe(made.url);
        expect(await made.watch.open()).toHaveLength(1);
        await expectNothingLost(made.shop, made.watch);
      },
    });
    expect(interleavings).toBeGreaterThan(6);
  });
}
