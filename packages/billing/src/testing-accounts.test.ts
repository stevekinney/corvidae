/** The stand-in's customers, sessions, payments and subscriptions, and what a test can do to them. */

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test } from 'bun:test';
import { clientFor, SECRET_KEY } from './push.test-support.ts';
import { createStripeStandIn, type StripeStandIn } from './testing.ts';

const START = Date.UTC(2027, 0, 1);

async function account() {
  let time = START;
  const standIn = createStripeStandIn({ now: () => time });
  const stripe = clientFor(standIn.fetch);
  const product = await stripe.products.create({ name: 'Pro' });
  const price = { product: product.id, currency: 'usd', unit_amount: 1200 };
  const monthly = await stripe.prices.create({ ...price, recurring: { interval: 'month' } });
  const yearly = await stripe.prices.create({ ...price, recurring: { interval: 'year' } });
  const lifetime = await stripe.prices.create(price);
  const customer = await stripe.customers.create({ metadata: { account: 'one' } });
  const open = (mode: 'payment' | 'subscription', priceId = monthly.id) =>
    stripe.checkout.sessions.create({
      customer: customer.id,
      mode,
      line_items: [{ price: mode === 'payment' ? lifetime.id : priceId, quantity: 1 }],
      metadata: { account: 'one' },
      ...(mode === 'subscription' ? { subscription_data: { metadata: { account: 'one' } } } : {}),
    });
  const sessionOf = async (id: string) => {
    const { data } = await stripe.checkout.sessions.list({ customer: customer.id, limit: 100 });
    return data.find((session) => session.id === id)!;
  };
  /** The newest subscription of the customer, canceled or not. */
  const subscribed = async () => {
    const { data } = await stripe.subscriptions.list({ customer: customer.id, status: 'all' });
    return data[0]!;
  };
  return {
    standIn,
    stripe,
    customer,
    monthly,
    yearly,
    open,
    sessionOf,
    subscribed,
    later: (milliseconds: number) => (time += milliseconds),
  };
}

test('completes a payment session, after a declined card when asked', async () => {
  const { standIn, stripe, customer, open, sessionOf } = await account();
  const session = await open('payment');
  expect([session.status, session.payment_intent]).toEqual(['open', null]);
  const done = standIn.completeSession(session.id, { declinedFirst: true });
  const paid = await sessionOf(session.id);
  expect([paid.status, paid.payment_status]).toEqual(['complete', 'paid']);
  const { data } = await stripe.charges.list({ customer: customer.id });
  expect(data.map((charge) => [charge.id, charge.status, charge.payment_intent])).toEqual([
    [done.charge, 'succeeded', paid.payment_intent as string],
    [expect.any(String), 'failed', paid.payment_intent as string],
  ]);
});

test('completes a subscription session with a subscription and a first invoice', async () => {
  const { standIn, stripe, open, sessionOf, subscribed } = await account();
  const session = await open('subscription');
  const done = standIn.completeSession(session.id);
  const subscription = await subscribed();
  const item = subscription.items.data[0]!;
  expect(item.price.unit_amount).toBe(1200);
  expect(item.current_period_end).toBe(START / 1000 + 30 * 24 * 60 * 60);
  expect(subscription.metadata).toEqual({ account: 'one' });
  expect(await stripe.invoices.retrieve(done.invoice!)).toMatchObject({ status: 'paid' });
  const paid = await sessionOf(session.id);
  expect([paid.subscription, paid.invoice, paid.payment_intent]).toEqual([
    done.subscription as string,
    done.invoice as string,
    null,
  ]);
});

test.each([
  ['succeeded', 'active', 'paid'],
  ['failed', 'past_due', 'open'],
] as const)(
  'a slow payment that %s: the subscription is active until then',
  async (outcome, status, invoiceStatus) => {
    const { standIn, stripe, open, sessionOf, subscribed } = await account();
    const session = await open('subscription');
    const done = standIn.completeSession(session.id, { payment: 'processing' });
    expect(await subscribed()).toMatchObject({ status: 'active' });
    expect(await stripe.invoices.retrieve(done.invoice!)).toMatchObject({ status: 'open' });
    standIn.settlePayment(session.id, outcome);
    expect(await subscribed()).toMatchObject({ status });
    expect(await stripe.invoices.retrieve(done.invoice!)).toMatchObject({ status: invoiceStatus });
    // Probed: the session can still say `unpaid` after the money arrived.
    expect(await sessionOf(session.id)).toMatchObject({ payment_status: 'unpaid' });
    expect(await stripe.charges.retrieve(done.charge)).toMatchObject({ status: outcome });
  },
);

test('renews, fails and ends a subscription', async () => {
  const { standIn, stripe, customer, open, later, subscribed } = await account();
  const session = await open('subscription');
  const done = standIn.completeSession(session.id);
  const periodEnd = async () => {
    const { items } = await subscribed();
    return items.data[0]!.current_period_end;
  };
  const first = await periodEnd();
  const { charge } = standIn.renewSubscription(done.subscription!);
  expect(await stripe.charges.retrieve(charge)).toMatchObject({ status: 'succeeded' });
  expect(await periodEnd()).toBeGreaterThan(first);
  standIn.failSubscription(done.subscription!);
  expect(await subscribed()).toMatchObject({ status: 'past_due' });
  standIn.setSubscriptionStatus(done.subscription!, 'unpaid');
  expect(await subscribed()).toMatchObject({ status: 'unpaid' });
  standIn.endSubscription(done.subscription!, { atPeriodEnd: true });
  const ending = await subscribed();
  expect([ending.cancel_at_period_end, ending.cancel_at, ending.status]).toEqual([
    true,
    ending.items.data[0]!.current_period_end,
    'unpaid',
  ]);
  later(1000);
  standIn.endSubscription(done.subscription!);
  expect(await subscribed()).toMatchObject({ status: 'canceled', ended_at: START / 1000 + 1 });
  // Canceled subscriptions are listed only when all are asked for.
  const listed = await stripe.subscriptions.list({ customer: customer.id });
  expect(listed.data).toEqual([]);
});

test("switches a subscription's price, as the portal does", async () => {
  const { standIn, stripe, customer, yearly, open } = await account();
  const session = await open('subscription');
  const done = standIn.completeSession(session.id);
  standIn.switchSubscription(done.subscription!, yearly.id);
  const { data } = await stripe.subscriptions.list({ customer: customer.id });
  expect(data[0]!.items.data[0]!.price.id).toBe(yearly.id);
});

test('refunds part or all of a charge, and the session still says paid', async () => {
  const { standIn, stripe, open, sessionOf } = await account();
  const session = await open('payment');
  const { charge } = standIn.completeSession(session.id);
  standIn.refund(charge, 500);
  expect(await stripe.charges.retrieve(charge)).toMatchObject({ refunded: false });
  standIn.refund(charge);
  const refunded = await stripe.charges.retrieve(charge);
  expect([refunded.refunded, refunded.amount_refunded]).toEqual([true, 1200]);
  // Probed: after a refund the session still says `paid`.
  expect(await sessionOf(session.id)).toMatchObject({ payment_status: 'paid' });
});

test('opens and settles a dispute, and the charge stays disputed', async () => {
  const { standIn, stripe, open, sessionOf } = await account();
  const session = await open('payment');
  const { charge } = standIn.completeSession(session.id);
  const dispute = standIn.openDispute(charge);
  expect(await stripe.disputes.list({ charge })).toMatchObject({
    data: [{ id: dispute, status: 'needs_response' }],
  });
  standIn.settleDispute(dispute, 'won');
  expect(await stripe.disputes.list({ charge })).toMatchObject({ data: [{ status: 'won' }] });
  // Probed: `disputed` stays true after the dispute is won, and the session still says `paid`.
  expect(await stripe.charges.retrieve(charge)).toMatchObject({ disputed: true });
  expect(await sessionOf(session.id)).toMatchObject({ payment_status: 'paid' });
});

test('deletes a customer and copies what Stripe then does', async () => {
  const { standIn, stripe, customer, open } = await account();
  const session = await open('subscription');
  const done = standIn.completeSession(session.id);
  standIn.deleteCustomer(customer.id);
  // Probed: `{ deleted: true }` with no metadata, and its sessions cannot be listed.
  const gone = await stripe.customers.retrieve(customer.id);
  expect(gone).toEqual({ id: customer.id, object: 'customer', deleted: true } as never);
  const sessions = stripe.checkout.sessions.list({ customer: customer.id });
  expect(await rejectionOf(Promise.resolve(sessions))).toMatchObject({ code: 'resource_missing' });
  // Its charges are still read by id and refunded, and the paid invoice stays paid.
  standIn.refund(done.charge);
  expect(await stripe.charges.retrieve(done.charge)).toMatchObject({ refunded: true });
  expect(await stripe.invoices.retrieve(done.invoice!)).toMatchObject({ status: 'paid' });
  const ended = await stripe.subscriptions.list({ status: 'all', customer: customer.id }).then(
    () => 'listed',
    () => 'refused',
  );
  expect(ended).toBe('refused');
});

test('refuses to complete a session whose customer was deleted', async () => {
  const { standIn, stripe, customer, open } = await account();
  const session = await open('payment');
  standIn.deleteCustomer(customer.id);
  expect(() => standIn.completeSession(session.id)).toThrow(
    'Cannot confirm Checkout Session for a deleted customer.',
  );
  // Probed: the session itself still reads `open`.
  expect(await stripe.checkout.sessions.retrieve(session.id)).toMatchObject({ status: 'open' });
});

test('replaces the metadata of a customer, session or subscription', async () => {
  const { standIn, stripe, customer, open, sessionOf, subscribed } = await account();
  const session = await open('subscription');
  const done = standIn.completeSession(session.id);
  for (const id of [customer.id, session.id, done.subscription!]) {
    standIn.setMetadata(id, { account: 'two' });
  }
  const metadata = { account: 'two' };
  expect(await stripe.customers.retrieve(customer.id)).toMatchObject({ metadata });
  expect(await sessionOf(session.id)).toMatchObject({ metadata });
  expect(await subscribed()).toMatchObject({ metadata });
});

test('lists customers by when they were made, a page at a time', async () => {
  const { stripe, customer, later } = await account();
  later(60_000);
  const second = await stripe.customers.create({ metadata: {} });
  later(60_000);
  await stripe.customers.create({ metadata: {} });
  const created = { gte: START / 1000, lte: START / 1000 + 60 };
  const first = await stripe.customers.list({ created, limit: 1 });
  expect([first.data.map(({ id }) => id), first.has_more]).toEqual([[second.id], true]);
  const rest = await stripe.customers.list({ created, limit: 1, starting_after: second.id });
  expect([rest.data.map(({ id }) => id), rest.has_more]).toEqual([[customer.id], false]);
});

test('refuses an email Stripe would refuse', async () => {
  const { stripe } = await account();
  const refused = Promise.resolve(stripe.customers.create({ email: 'nobody' }));
  expect(await rejectionOf(refused)).toMatchObject({ statusCode: 400, code: 'email_invalid' });
});

/** A request as written, for the parameters the SDK's types do not allow. */
async function send(standIn: StripeStandIn, method: string, path: string, query: string) {
  const post = method === 'POST';
  const response = await standIn.fetch(`https://api.stripe.com${path}${post ? '' : `?${query}`}`, {
    method,
    headers: { authorization: `Bearer ${SECRET_KEY}` },
    ...(post ? { body: query } : {}),
  });
  const body = (await response.json()) as { error?: { message: string } };
  return { status: response.status, message: body.error?.message ?? '' };
}

test('refuses every parameter and path it does not model for buyers', async () => {
  const { standIn, customer } = await account();
  const of = `customer=${customer.id}`;
  const cases: [string, string, string, string][] = [
    ['GET', '/v1/customers', 'email=a@example.com', 'email'],
    ['GET', `/v1/customers/${customer.id}`, 'expand[0]=sources', 'expand'],
    ['POST', '/v1/customers', 'name=Pat', 'name'],
    ['GET', '/v1/subscriptions', `${of}&status=active`, 'status'],
    ['GET', '/v1/checkout/sessions', `${of}&status=complete`, 'status'],
    ['GET', '/v1/charges', `${of}&payment_intent=pi_1`, 'payment_intent'],
    ['GET', '/v1/disputes', 'payment_intent=pi_1', 'payment_intent'],
    ['GET', '/v1/invoices/in_1', 'expand[0]=payments', 'expand'],
    ['POST', '/v1/checkout/sessions', `${of}&ui_mode=embedded`, 'ui_mode'],
    ['POST', '/v1/checkout/sessions', `${of}&discounts[0][coupon]=c`, 'discounts'],
    ['POST', '/v1/checkout/sessions', `${of}&managed_payments[mode]=x`, 'managed_payments'],
  ];
  for (const [method, path, query, named] of cases) {
    const { status, message } = await send(standIn, method, path, query);
    expect([path, query, status, message.includes(named)]).toEqual([path, query, 400, true]);
  }
  for (const [method, path] of [
    ['GET', '/v1/invoices'],
    ['POST', '/v1/charges'],
    ['GET', '/v1/disputes/dp_1'],
    ['POST', `/v1/customers/${customer.id}`],
    ['DELETE', '/v1/subscriptions/sub_1'],
  ] as const) {
    const { status } = await send(standIn, method, path, '');
    expect([path, status]).toEqual([path, 404]);
  }
});
