/** Closing an account, and what a closed one can still do. */

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { createShop, DAY, type Shop } from './billing.test-support.ts';
import {
  destination,
  isPortal,
  outcome,
  post,
  press,
  sessionWatch,
} from './checkout.test-support.ts';

/** A shop whose account has paid for the theme pack and subscribes to Pro. */
async function customer() {
  const told: string[] = [];
  const shop = await createShop({ onPurchase: ({ purchaseId }) => void told.push(purchaseId) });
  const pack = await shop.buy('ada', 'themes.lifetime');
  const pro = await shop.buy('ada', 'pro.monthly');
  await shop.billing.refresh('ada');
  return { shop, told, pack, pro };
}

const writes = (shop: Shop) =>
  shop.standIn.requests
    .filter(({ method }) => method !== 'GET')
    .map(({ method, path }) => `${method} ${path}`);

describe('closeAccount', () => {
  test('removes features, grants and the email address, and cancels without charging', async () => {
    const { shop, pro } = await customer();
    await shop.billing.grant('ada', { feature: 'themes', reason: 'Beta tester' });
    const before = writes(shop).length;
    await shop.billing.closeAccount('ada');
    expect(await shop.billing.summary('ada')).toMatchObject({
      plan: { status: 'ended' },
      grants: [],
      features: [],
    });
    expect(writes(shop).slice(before)).toEqual([`DELETE /v1/subscriptions/${pro.subscription}`]);
    const record = await shop.record('ada');
    expect(record.closedAt).toBe(Date.UTC(2027, 0, 1));
    expect(record.customers).toHaveLength(1);
  });

  test('takes no saved email address with it', async () => {
    const shop = await createShop();
    shop.standIn.failNextPost({ afterTheWork: false });
    await shop.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }).catch(() => {});
    await shop.billing.closeAccount('ada');
    const record = await shop.record('ada');
    expect(record.customerRequest?.email ?? null).toBeNull();
  });

  test('works for an account billing has never seen, and again', async () => {
    const shop = await createShop();
    await shop.billing.closeAccount('ada');
    const first = await shop.record('ada');
    shop.clock.advance(DAY);
    await shop.billing.closeAccount('ada');
    expect(await shop.record('ada')).toEqual(first);
    expect(writes(shop).filter((call) => !call.includes('/v1/products'))).not.toContain(
      'POST /v1/customers',
    );
    expect(await shop.billing.summary('ada')).toMatchObject({ plan: null, features: [] });
  });

  test('expires every open session of this application, and no other', async () => {
    const shop = await createShop();
    const watch = sessionWatch(shop);
    const { billing } = watch.caller();
    await press(billing, 'themes.lifetime');
    const { customers } = await shop.record('ada');
    const { id: price } = await shop.priceId('themes.lifetime');
    const session = { customer: customers[0]!.id, mode: 'payment' as const };
    const line_items = [{ price, quantity: 1 }];
    const stray = await shop.stripe.checkout.sessions.create({
      ...session,
      line_items,
      metadata: { application: 'shop' },
    });
    const foreign = await shop.stripe.checkout.sessions.create({
      ...session,
      line_items,
      metadata: { application: 'other' },
    });
    await billing.closeAccount('ada');
    expect(await watch.statusOf(watch.made[0]!)).toBe('expired');
    expect(await watch.statusOf(stray.id)).toBe('expired');
    expect(await watch.statusOf(foreign.id)).toBe('open');
  });

  test('refuses an account id that is none', async () => {
    const shop = await createShop();
    expect(await rejectionOf(shop.billing.closeAccount(''))).toMatchObject({
      code: 'invalid-input',
    });
  });
});

describe('a closed account', () => {
  async function closed() {
    const made = await customer();
    await made.shop.billing.closeAccount('ada');
    return made;
  }

  test('gets failed from checkout, and Stripe’s portal', async () => {
    const { shop } = await closed();
    for (const price of ['themes.lifetime', 'pro.monthly']) {
      expect(outcome(await press(shop.billing, price))).toBe('failed');
    }
    const response = await shop.billing.fetch(post('/portal', {}));
    expect(isPortal(destination(response))).toBe(true);
    expect(shop.errors).toEqual([]);
  });

  test('cannot be given a grant', async () => {
    const { shop } = await closed();
    const given = shop.billing.grant('ada', { feature: 'export', reason: 'Beta tester' });
    expect(await rejectionOf(given)).toMatchObject({ code: 'account-closed' });
    expect(await shop.billing.removeGrant('ada', 'none')).toBe(false);
  });

  test('has no email address saved for a new customer', async () => {
    const shop = await createShop();
    await shop.billing.closeAccount('ada');
    const made = shop.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' });
    expect(await rejectionOf(made)).toMatchObject({ code: 'account-closed' });
    const { customerRequest } = await shop.record('ada');
    expect(customerRequest).toBeNull();
  });

  test('is not reopened by refresh or refreshStale, and onPurchase hears no more', async () => {
    const { shop, told } = await closed();
    const heard = told.length;
    await shop.buy('ada', 'themes.lifetime');
    shop.clock.advance(DAY);
    await shop.billing.refreshStale({ limit: 10 });
    expect(await shop.billing.refresh('ada')).toMatchObject({ features: [] });
    expect(told).toHaveLength(heard);
    expect(shop.errors.map(({ code }) => code)).toEqual(['paid-after-closing']);
    const { closedAt } = await shop.record('ada');
    expect(closedAt).toBe(Date.UTC(2027, 0, 1));
  });

  test('has a subscription made later canceled by the next refresh', async () => {
    const { shop } = await closed();
    const later = await shop.buy('ada', 'basic.monthly');
    await shop.billing.refresh('ada');
    const subscription = await shop.stripe.subscriptions.retrieve(later.subscription);
    expect(subscription.status).toBe('canceled');
    expect(shop.errors.map(({ code }) => code)).toEqual(['paid-after-closing']);
  });
});
