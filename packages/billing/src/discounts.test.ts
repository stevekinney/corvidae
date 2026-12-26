/** Purchases made free or cheaper with a code, as billing reads them. */

import { describe, expect, test } from 'bun:test';
import { createShop, DAY, type Shop } from './billing.test-support.ts';
import type { Purchase } from './billing.ts';
import {
  destination,
  get,
  isCheckout,
  outcome,
  press,
  sessionWatch,
} from './checkout.test-support.ts';

/** A code that takes something off the products of these names. */
async function code(
  shop: Shop,
  discount: { percent_off: number } | { amount_off: number; currency: string },
  { duration = 'forever', only = [] }: { duration?: 'once' | 'forever'; only?: string[] } = {},
) {
  const products = await Promise.all(
    only.map(async (name) => {
      const { product } = await shop.priceId(name);
      return product as string;
    }),
  );
  const coupon = await shop.stripe.coupons.create({
    ...discount,
    duration,
    ...(products.length === 0 ? {} : { applies_to: { products } }),
  });
  const promotion = { type: 'coupon' as const, coupon: coupon.id };
  const made = await shop.stripe.promotionCodes.create({ promotion });
  return { coupon: coupon.id, code: made.code };
}

/** A shop whose purchases are noted, and a purchase through the route with a code. */
async function world() {
  const told: Purchase[] = [];
  const shop = await createShop({ onPurchase: (purchase) => void told.push(purchase) });
  const watch = sessionWatch(shop);
  const { billing } = watch.caller();
  async function buy(price: string, promotionCode?: string) {
    expect(isCheckout(destination(await press(billing, price)))).toBe(true);
    const session = watch.made.at(-1)!;
    const done = shop.standIn.completeSession(
      session,
      promotionCode === undefined ? {} : { promotionCode },
    );
    return { session, ...done, summary: await shop.billing.refresh('ada') };
  }
  const previews = () =>
    shop.standIn.requests.filter(({ path }) => path === '/v1/invoices/create_preview').length;
  return { shop, told, buy, previews };
}

describe('a free purchase', () => {
  test('of a one-time product is owned, gives its features and is told once', async () => {
    const { shop, told, buy } = await world();
    const free = await code(shop, { percent_off: 100 });
    const { summary } = await buy('themes.lifetime', free.code);
    expect(summary.purchases.map(({ status }) => status)).toEqual(['owned']);
    expect(summary.features).toEqual(['themes']);
    await shop.billing.refresh('ada');
    expect(told.map(({ product }) => product)).toEqual(['themes']);
  });

  test('comes back from checkout as paid', async () => {
    const shop = await createShop();
    const watch = sessionWatch(shop);
    const { billing } = watch.caller();
    await press(billing, 'themes.lifetime');
    const free = await code(shop, { percent_off: 100 });
    shop.standIn.completeSession(watch.made[0]!, { promotionCode: free.code });
    const way = await billing.fetch(get(`/return?session=${watch.made[0]!}`));
    expect(outcome(way)).toBe('paid');
  });

  test('stays owned when its customer is deleted after it was read', async () => {
    const { shop, buy } = await world();
    const free = await code(shop, { percent_off: 100 });
    await buy('themes.lifetime', free.code);
    const { customers } = await shop.record('ada');
    shop.standIn.deleteCustomer(customers[0]!.id);
    const summary = await shop.billing.refresh('ada');
    expect(summary.purchases.map(({ status }) => status)).toEqual(['owned']);
    expect(summary.features).toEqual(['themes']);
  });

  test('is owned when its customer is deleted before it is read', async () => {
    const shop = await createShop();
    const watch = sessionWatch(shop);
    await press(watch.caller().billing, 'themes.lifetime');
    const free = await code(shop, { percent_off: 100 });
    shop.standIn.completeSession(watch.made[0]!, { promotionCode: free.code });
    const { checkout } = await shop.record('ada');
    shop.standIn.deleteCustomer(checkout!.customer);
    const summary = await shop.billing.refresh('ada');
    expect(summary.purchases.map(({ status }) => status)).toEqual(['owned']);
    expect(summary.features).toEqual(['themes']);
  });

  test('of a first month is an active plan', async () => {
    const { shop, buy } = await world();
    const free = await code(shop, { percent_off: 100 }, { duration: 'once' });
    const { summary } = await buy('pro.monthly', free.code);
    expect(summary.plan).toMatchObject({ status: 'active', price: { amount: 1200 } });
    expect(summary.plan).not.toHaveProperty('nextAmount');
    expect(summary.features).toEqual(['export', 'priority']);
  });

  test.each([
    ['a total that is not 0', 500],
    ['no saved total', undefined],
  ])('is not claimed for a session with no charge and %s', async (_why, total) => {
    const { shop, buy } = await world();
    await buy('themes.lifetime');
    const record = await shop.record('ada');
    const sessions = record.facts!.sessions.map(({ total: _, ...session }) => ({
      ...session,
      charge: null,
      ...(total === undefined ? {} : { total }),
    }));
    await shop.put(shop.keys.account('ada'), {
      ...record,
      facts: { ...record.facts!, sessions },
    });
    const summary = await shop.billing.summary('ada');
    expect(summary.purchases.map(({ status }) => status)).toEqual(['processing']);
    expect(summary.features).toEqual([]);
  });
});

describe('the next bill of a discounted plan', () => {
  test.each([
    ['a percentage', { percent_off: 25 }, 900],
    ['an amount', { amount_off: 200, currency: 'usd' }, 1000],
  ])('is told for %s', async (_kind, discount, next) => {
    const { shop, buy } = await world();
    const made = await code(shop, discount);
    const { summary } = await buy('pro.monthly', made.code);
    expect(summary.plan).toMatchObject({ price: { amount: 1200 }, nextAmount: next });
  });

  test('is the price once a code covers another product than the plan', async () => {
    const { shop, buy } = await world();
    const made = await code(shop, { percent_off: 50 }, { only: ['pro.monthly'] });
    const { subscription } = await buy('pro.monthly', made.code);
    const basic = await shop.priceId('basic.monthly');
    shop.standIn.switchSubscription(subscription!, basic.id);
    const summary = await shop.billing.refresh('ada');
    expect(summary.plan).toMatchObject({ product: 'basic', price: { amount: 500 } });
    expect(summary.plan).not.toHaveProperty('nextAmount');
  });

  test('is still told when the coupon of the discount is deleted', async () => {
    const { shop, buy } = await world();
    const made = await code(shop, { percent_off: 50 });
    await buy('pro.monthly', made.code);
    await shop.stripe.coupons.del(made.coupon);
    shop.clock.advance(DAY);
    const summary = await shop.billing.refresh('ada');
    expect(summary.plan).toMatchObject({ price: { amount: 1200 }, nextAmount: 600 });
  });

  test('is asked of Stripe only for a discounted plan that will renew', async () => {
    const { buy, previews } = await world();
    await buy('pro.monthly');
    expect(previews()).toBe(0);

    const other = await world();
    const made = await code(other.shop, { percent_off: 50 });
    const { subscription } = await other.buy('pro.monthly', made.code);
    const asked = other.previews();
    expect(asked).toBeGreaterThan(0);
    other.shop.standIn.endSubscription(subscription!, { atPeriodEnd: true });
    const summary = await other.shop.billing.refresh('ada');
    expect(other.previews()).toBe(asked);
    expect(summary.plan).toMatchObject({ status: 'ending' });
    expect(summary.plan).not.toHaveProperty('nextAmount');
  });
});
