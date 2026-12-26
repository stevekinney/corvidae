/**
 * An account has at most one open checkout, on any store: each overlap with the slower side held
 * at each of its awaits. `describeBillingContract` runs these wherever it runs.
 */

import type { Storage } from '@lostgradient/storage';
import { expect, test } from 'bun:test';
import { atEveryAwait, createShop, type Shop } from './billing.test-support.ts';
import {
  atEveryStop,
  destination,
  expectNothingLost,
  isCheckout,
  isPortal,
  outcome,
  press,
  sessionWatch,
} from './checkout.test-support.ts';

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

  /** What must hold after two presses for different prices, whichever was saved last. */
  async function expectTheLastSavedToWin(
    { shop, watch }: World,
    slowPrice: string,
    slow: Response,
  ) {
    const saved = (await checkoutOf(shop))!;
    expect(await watch.open()).toEqual([saved.session!]);
    const location = destination(slow);
    if (saved.price === slowPrice) expect(isCheckout(location)).toBe(true);
    // A press that lost was told so, unless it had already been given its address.
    else expect(isCheckout(location) || outcome(slow) === 'failed').toBe(true);
    await expectNothingLost(shop, watch);
  }

  for (const [slowPrice, fastPrice] of [
    ['pro.monthly', 'pro.yearly'],
    ['themes.lifetime', 'pro.monthly'],
    ['pro.monthly', 'themes.lifetime'],
  ] as const) {
    test(`${name}: a press for ${fastPrice} while one for ${slowPrice} is being made`, async () => {
      const interleavings = await atEveryAwait({
        world,
        slow: ({ watch }, hold) => press(watch.held(hold).billing, slowPrice),
        fast: ({ watch }) => press(watch.caller().billing, fastPrice),
        check: (made, { slow }) => expectTheLastSavedToWin(made, slowPrice, slow),
      });
      expect(interleavings).toBeGreaterThan(10);
    });
  }

  test(`${name}: two presses for other prices while a session is open`, async () => {
    const interleavings = await atEveryAwait({
      world: () => opened('pro.monthly'),
      slow: ({ watch }, hold) => press(watch.held(hold).billing, 'themes.lifetime'),
      fast: ({ watch }) => press(watch.caller().billing, 'basic.monthly'),
      check: async (made, { slow }) => {
        expect(await made.watch.statusOf(made.session)).toBe('expired');
        await expectTheLastSavedToWin(made, 'themes.lifetime', slow);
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
      fast: pay(false),
      check: async (made, { slow, fast: paid }) => {
        if (paid) {
          // Plans change in Stripe's portal. A read that straddled the payment says `processing`.
          expect(isPortal(destination(slow)) || outcome(slow) === 'processing').toBe(true);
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
