/**
 * What can go wrong around a sale: a next bill that cannot be previewed, a subscription that lost
 * its metadata, and a checkout left without its session when the account closes.
 */

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { createShop, requestOf, stripeFailure, type Shop } from './billing.test-support.ts';
import { destination, gated, get, outcome, press, sessionWatch } from './checkout.test-support.ts';

const PREVIEW = 'POST /v1/invoices/create_preview';

/** A shop whose account subscribes to Pro at half price, so that its next bill is previewed. */
async function discounted() {
  const shop = await createShop();
  const coupon = await shop.stripe.coupons.create({ percent_off: 50, duration: 'forever' });
  const promotion = { type: 'coupon' as const, coupon: coupon.id };
  const { code } = await shop.stripe.promotionCodes.create({ promotion });
  const watch = sessionWatch(shop);
  destination(await press(watch.caller().billing, 'pro.monthly'));
  const session = watch.made[0]!;
  const { subscription } = shop.standIn.completeSession(session, { promotionCode: code });
  return { shop, session, subscription: subscription! };
}

/** A caller for which Stripe refuses every preview. */
const unpreviewable = (shop: Shop) => {
  const asked: string[] = [];
  const { billing } = shop.connect({
    fetch: async (input, init) => {
      const request = requestOf(input, init);
      asked.push(request);
      return request === PREVIEW
        ? stripeFailure(400, 'customer_tax_location_invalid')
        : shop.standIn.fetch(input, init);
    },
  });
  return { billing, asked };
};

describe('a next bill that cannot be previewed', () => {
  test('keeps the buyer’s access, saves no amount and is reported without Stripe’s words', async () => {
    const { shop, session } = await discounted();
    const { billing } = unpreviewable(shop);
    const way = await billing.fetch(get(`/return?session=${session}`));
    expect(outcome(way)).toBe('paid');
    expect(await billing.summary('ada')).toMatchObject({
      plan: { status: 'active' },
      features: ['export', 'priority'],
    });
    expect(await billing.summary('ada')).not.toHaveProperty('plan.nextAmount');
    expect(shop.errors.map(({ code }) => code)).toEqual(['refresh-failed']);
    expect(shop.errors[0]!.message).not.toContain('card@example.com');
  });

  test('keeps the amount saved while the price, amount and period are unchanged', async () => {
    const { shop, subscription } = await discounted();
    await shop.billing.refresh('ada');
    const { billing } = unpreviewable(shop);
    expect(await billing.refresh('ada')).toMatchObject({ plan: { nextAmount: 600 } });
    expect(shop.errors.map(({ code }) => code)).toEqual(['refresh-failed']);
    // A renewal moves the period on, so the amount may no longer be what is billed.
    shop.standIn.renewSubscription(subscription);
    expect(await billing.refresh('ada')).not.toHaveProperty('plan.nextAmount');
  });

  test('saves no amount over one for another price', async () => {
    const { shop, subscription } = await discounted();
    await shop.billing.refresh('ada');
    const { id } = await shop.priceId('pro.yearly');
    shop.standIn.switchSubscription(subscription, id);
    const { billing } = unpreviewable(shop);
    expect(await billing.refresh('ada')).not.toHaveProperty('plan.nextAmount');
  });

  test('does not stop the account closing', async () => {
    const { shop, subscription } = await discounted();
    const { billing, asked } = unpreviewable(shop);
    await billing.closeAccount('ada');
    const after = await shop.stripe.subscriptions.retrieve(subscription);
    expect(after.status).toBe('canceled');
    expect(asked).not.toContain(PREVIEW);
  });

  test('of another close’s canceled subscription does not stop either', async () => {
    const { shop } = await discounted();
    await shop.billing.refresh('ada');
    const held = gated(shop.standIn.fetch, (request) => request === PREVIEW);
    // Read while open, so that it asks for the preview, then finds the subscription canceled.
    const refreshing = shop.connect({ fetch: held.fetch }).billing.refresh('ada');
    await held.reached;
    await shop.billing.closeAccount('ada');
    held.release();
    expect(await refreshing).toMatchObject({ features: [] });
  });
});

describe('closing an account', () => {
  test('cancels a subscription of its customer that no longer names the account', async () => {
    const shop = await createShop();
    const { subscription } = await shop.buy('ada', 'pro.monthly');
    shop.standIn.setMetadata(subscription, {});
    await shop.billing.closeAccount('ada');
    const after = await shop.stripe.subscriptions.retrieve(subscription);
    expect(after.status).toBe('canceled');
    expect(await shop.billing.summary('ada')).toMatchObject({ plan: null });
    // Its session was paid and never read before the close, so that is said too.
    expect(shop.errors.map(({ code }) => code)).toEqual(['foreign-object', 'paid-after-closing']);
  });

  test('has such a subscription made later canceled by the next refresh', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.closeAccount('ada');
    const { subscription } = await shop.buy('ada', 'pro.monthly');
    shop.standIn.setMetadata(subscription, {});
    await shop.billing.refresh('ada');
    const after = await shop.stripe.subscriptions.retrieve(subscription);
    expect(after.status).toBe('canceled');
  });

  /** An account with two subscriptions, and a caller for which Stripe cancels only one. */
  async function oneRefused(refused: 'first' | 'second') {
    const shop = await createShop();
    const one = await shop.buy('ada', 'pro.monthly');
    const two = await shop.buy('ada', 'basic.monthly');
    const [bad, other] =
      refused === 'first'
        ? [one.subscription, two.subscription]
        : [two.subscription, one.subscription];
    const { billing } = shop.connect({
      fetch: async (input, init) =>
        requestOf(input, init).startsWith(`DELETE /v1/subscriptions/${bad}`)
          ? stripeFailure(400)
          : shop.standIn.fetch(input, init),
    });
    const statusOf = async (id: string) => {
      const { status } = await shop.stripe.subscriptions.retrieve(id);
      return status;
    };
    return { shop, billing, bad, other, statusOf };
  }

  test.each(['first', 'second'] as const)(
    'cancels the rest when Stripe refuses the %s, then rejects',
    async (refused) => {
      const { billing, bad, other, statusOf } = await oneRefused(refused);
      expect(await rejectionOf(billing.closeAccount('ada'))).toMatchObject({
        code: 'stripe-failed',
      });
      expect([await statusOf(bad), await statusOf(other)]).toEqual(['active', 'canceled']);
    },
  );

  test('has a refresh of the closed account do the same', async () => {
    // Stripe lists the newest first, so this one is tried before the other.
    const { shop, billing, bad, other, statusOf } = await oneRefused('second');
    await shop.customers.ensureCustomer({ id: 'ada' });
    const record = await shop.record('ada');
    await shop.put(shop.keys.account('ada'), { ...record, closedAt: 1 });
    expect(await rejectionOf(billing.refresh('ada'))).toMatchObject({ code: 'stripe-failed' });
    expect([await statusOf(bad), await statusOf(other)]).toEqual(['active', 'canceled']);
  });

  test('expires a session it learns and does not save it', async () => {
    const shop = await createShop();
    const watch = sessionWatch(shop);
    await shop.customers.ensureCustomer({ id: 'ada' });
    // The press stops once Stripe has made its session, before the session is saved.
    const { billing } = shop.connect({
      fetch: async (input, init) => {
        const response = await watch.fetch(input, init);
        if (requestOf(input, init) !== 'POST /v1/checkout/sessions') return response;
        return stripeFailure(409);
      },
    });
    await press(billing, 'pro.monthly');
    expect(await shop.record('ada')).toMatchObject({ checkout: { session: null } });
    await shop.billing.closeAccount('ada');
    expect(await shop.record('ada')).toMatchObject({ checkout: { session: null } });
    expect(await watch.statusOf(watch.made[0]!)).toBe('expired');
  });
});
