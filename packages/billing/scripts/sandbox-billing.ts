/**
 * What an account paid for, checked on real payments: each case buys through a Checkout Session,
 * does to the purchase what only a bank, a buyer or Stripe can, and compares the package's summary
 * with the one expected. One line each.
 *
 * A session that isn't Managed Payments can be confirmed without a browser. A renewal needs a test
 * clock, and the package is given the clock's time as its own.
 */

import { MemoryStorage } from '@lostgradient/storage';
import type { Stripe } from 'stripe';
import { billingContext, billingFor, type Billing } from '../src/billing.ts';
import type { Catalog } from '../src/catalog.ts';
import { createCustomers } from '../src/customers.ts';
import type { BillingSummary } from '../src/summary.ts';
import { webhookEventTypes } from '../src/webhook.ts';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface BillingRun {
  stripe: Stripe;
  secretKey: string;
  fetch: Fetch;
  /** The catalog as the account now holds it. */
  catalog: Catalog<'export'>;
  write(line: string): void;
  wait(milliseconds: number): Promise<void>;
}

/** The application's address, which no request goes to. */
const ORIGIN = 'https://example.com';
/** Who buys. */
const BUYER = { name: 'Sandbox Buyer', email: 'sandbox@example.com' };
const POLL_MILLISECONDS = 5000;
/** Ten minutes at that pace, which is longer than a test bank payment takes to settle. */
const POLLS = 120;
const DAY = 24 * 60 * 60;
/** Weeks of retries after a renewal fails, which covers the longest schedule Stripe offers. */
const RETRY_WEEKS = 8;

const idOf = (value: string | { id: string } | null | undefined): string | undefined =>
  typeof value === 'string' ? value : value?.id;

function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Stripe gave no ${what}`);
  return value;
}

async function until<T>(
  run: BillingRun,
  what: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  for (let poll = 0; poll < POLLS; poll += 1) {
    const value = await read();
    if (done(value)) return value;
    await run.wait(POLL_MILLISECONDS);
  }
  throw new Error(`Stripe never showed ${what}`);
}

/** What a summary says, in the words a line compares. */
function describeSummary({ plan, purchases, features }: BillingSummary): string {
  return [
    ...(plan === null ? [] : [`plan ${plan.status}`]),
    ...purchases.map((purchase) => `purchase ${purchase.status}`),
    `features [${features.join()}]`,
  ].join(', ');
}

/** `POST /v1/customers` with the clock added, since the package makes its own customers. */
const onClock =
  (fetch: Fetch, clock: string): Fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (request.method !== 'POST' || pathname !== '/v1/customers') return fetch(request);
    const body = new URLSearchParams(await request.text());
    body.set('test_clock', clock);
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    return fetch(request.url, { method: 'POST', headers, body: body.toString() });
  };

/** One account of one case, with its own package and, for a renewal, its own clock. */
async function account(run: BillingRun, name: string, { clocked = false } = {}) {
  const { stripe, catalog, secretKey } = run;
  let time = Math.floor(Date.now() / 1000);
  let clock: string | undefined;
  if (clocked) {
    const made = await stripe.testHelpers.testClocks.create({
      frozen_time: time,
      name: catalog.application,
    });
    clock = made.id;
  }
  const context = billingContext({
    catalog,
    storage: new MemoryStorage(),
    stripe: {
      secretKey,
      // No event reaches this run, so any secret does.
      webhookSecret: 'whsec_unused_by_this_script',
      fetch: clock === undefined ? run.fetch : onClock(run.fetch, clock),
    },
    origin: ORIGIN,
    account: () => ({ id: name, email: BUYER.email, canManage: true }),
    ...(clock === undefined ? {} : { now: () => time * 1000 }),
  });
  const billing: Billing<'export'> = billingFor(context);
  const customer = await createCustomers(context).ensureCustomer({ id: name });
  const seen: string[] = [];

  /** Notes what the package says, after reading Stripe unless told not to. */
  async function look({ read = true } = {}) {
    const summary = await (read ? billing.refresh(name) : billing.summary(name));
    seen.push(describeSummary(summary));
  }

  /** Moves the clock on, and waits for Stripe to do what was due by then. */
  async function advanceTo(seconds: number) {
    const id = required(clock, 'test clock');
    await stripe.testHelpers.testClocks.advance(id, { frozen_time: seconds });
    await until(
      run,
      'the clock ready',
      () => stripe.testHelpers.testClocks.retrieve(id),
      ({ status }) => status === 'ready',
    );
    time = seconds;
  }

  /** Buys a price through Checkout, as the checkout route will. */
  async function buy(price: 'pro.monthly' | 'pack.lifetime', method: string) {
    const lookupKey = `${catalog.application}.${price}`;
    const prices = await stripe.prices.list({ lookup_keys: [lookupKey] });
    const mode = price === 'pro.monthly' ? 'subscription' : 'payment';
    const metadata = { application: catalog.application, account: name, price };
    const bank = method.startsWith('bank:');
    const session = await stripe.checkout.sessions.create({
      customer,
      mode,
      line_items: [{ price: required(prices.data[0], lookupKey).id, quantity: 1 }],
      metadata,
      ...(mode === 'subscription' ? { subscription_data: { metadata } } : {}),
      success_url: 'https://example.com/paid',
      ...(bank ? { allowed_payment_method_types: ['us_bank_account'] } : {}),
    });
    return confirm(session.id, method);
  }

  /** Pays for a session as its buyer would, without a browser. */
  async function confirm(session: string, method: string) {
    // Stripe confirms no payment without a name and an email address, a card's included.
    const billing_details = BUYER;
    const paying = await stripe.paymentMethods.create(
      method.startsWith('bank:')
        ? {
            type: 'us_bank_account',
            us_bank_account: {
              account_holder_type: 'individual',
              routing_number: '110000000',
              account_number: method.slice('bank:'.length),
            },
            billing_details,
          }
        : { type: 'card', card: { token: method }, billing_details },
    );
    const { amount_total } = await stripe.checkout.sessions.retrieve(session);
    await stripe.rawRequest('POST', `/v1/payment_pages/${session}/confirm`, {
      payment_method: paying.id,
      expected_amount: amount_total,
    });
    return stripe.checkout.sessions.retrieve(session);
  }

  /** The sessions of the account's customer that can still be paid. */
  async function openSessions() {
    const { data } = await stripe.checkout.sessions.list({ customer });
    return data.filter(({ status }) => status === 'open').map(({ id }) => id);
  }

  /** Presses a price on the checkout route, and returns where it redirects. */
  async function go(price: 'pro.monthly' | 'pack.lifetime', returnTo = '/') {
    const response = await billing.fetch(
      new Request(`${ORIGIN}/billing/checkout`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin' },
        body: new URLSearchParams({ price, returnTo }),
      }),
    );
    return required(response.headers.get('location'), 'address to go to');
  }

  /** Presses a price, and returns the address of its checkout. */
  async function follow(price: 'pro.monthly' | 'pack.lifetime', returnTo?: string) {
    const location = await go(price, returnTo);
    if (location.startsWith(ORIGIN)) throw new Error(`The route went back to ${location}`);
    return location;
  }

  /** Where leaving Stripe's checkout now leads, which is the saved way back. */
  async function cancelled() {
    const response = await billing.fetch(new Request(`${ORIGIN}/billing/return?cancelled=1`));
    return required(response.headers.get('location'), 'way back');
  }

  /** Presses a price, and returns the open session it leaves. */
  async function press(price: 'pro.monthly' | 'pack.lifetime') {
    await follow(price);
    // The newest session comes first.
    const open = await openSessions();
    return required(open[0], 'open session');
  }

  /** Types a code on a session's page, limited to one product and one use. */
  async function typeCode(
    session: string,
    price: 'pro.monthly' | 'pack.lifetime',
    discount: { percent_off: number; duration: 'once' | 'repeating'; duration_in_months?: number },
  ) {
    const lookupKey = `${catalog.application}.${price}`;
    const prices = await stripe.prices.list({ lookup_keys: [lookupKey] });
    const product = required(idOf(required(prices.data[0], lookupKey).product), 'product');
    const coupon = await stripe.coupons.create({
      ...discount,
      applies_to: { products: [product] },
      max_redemptions: 1,
    });
    const promotion = { type: 'coupon' as const, coupon: coupon.id };
    const { code } = await stripe.promotionCodes.create({ promotion, max_redemptions: 1 });
    await stripe.rawRequest('POST', `/v1/payment_pages/${session}`, { promotion_code: code });
  }

  async function subscription() {
    const { data } = await stripe.subscriptions.list({ customer, status: 'all' });
    return required(data[0], 'subscription');
  }

  /** Refreshes until the package says the payment is processing, which Stripe can take to show. */
  async function lookOnceProcessing() {
    const summary = await until(
      run,
      'a summary that says processing',
      () => billing.refresh(name),
      (read) => (read.plan ?? read.purchases[0])?.status === 'processing',
    );
    seen.push(describeSummary(summary));
  }

  async function periodEnd() {
    const { items } = await subscription();
    return required(items.data[0], 'subscription item').current_period_end;
  }

  /** Makes a card the one a subscription is charged to. */
  async function chargeTo(subscriptionId: string, card: string) {
    const attached = await stripe.paymentMethods.attach(card, { customer });
    await stripe.subscriptions.update(subscriptionId, { default_payment_method: attached.id });
    return attached.id;
  }

  return {
    advanceTo,
    billing,
    buy,
    chargeTo,
    confirm,
    customer,
    look,
    lookOnceProcessing,
    cancelled,
    follow,
    go,
    openSessions,
    periodEnd,
    press,
    seen,
    subscription,
    typeCode,
  };
}

type Case = [name: string, expected: string[], run: (run: BillingRun) => Promise<string[]>];

const ACTIVE = 'plan active, features [export]';
const OWNED = 'purchase owned, features [export]';
const PURCHASE_PROCESSING = 'purchase processing, features []';
const PLAN_PROCESSING = 'plan processing, features []';

/** An account subscribed by card, on a clock. */
async function subscriber(run: BillingRun, name: string) {
  const made = await account(run, name, { clocked: true });
  await made.buy('pro.monthly', 'tok_visa');
  await made.look();
  const { id } = await made.subscription();
  return { ...made, id, end: await made.periodEnd() };
}

async function renewalRecovers(run: BillingRun): Promise<string[]> {
  const made = await subscriber(run, 'renewal-recovers');
  await made.chargeTo(made.id, 'pm_card_chargeCustomerFail');
  await made.advanceTo(made.end + DAY);
  await made.look();
  const card = await made.chargeTo(made.id, 'pm_card_visa');
  const open = await run.stripe.invoices.list({ subscription: made.id, status: 'open' });
  const invoice = required(open.data[0], 'open invoice');
  await run.stripe.invoices.pay(required(invoice.id, 'invoice id'), { payment_method: card });
  await until(
    run,
    'the subscription active',
    made.subscription,
    ({ status }) => status === 'active',
  );
  await made.look();
  return made.seen;
}

async function renewalCanceled(run: BillingRun): Promise<string[]> {
  const made = await subscriber(run, 'renewal-canceled');
  await made.chargeTo(made.id, 'pm_card_chargeCustomerFail');
  let time = made.end + DAY;
  await made.advanceTo(time);
  let { status } = await made.subscription();
  for (let week = 0; week < RETRY_WEEKS && status === 'past_due'; week += 1) {
    time += 7 * DAY;
    await made.advanceTo(time);
    ({ status } = await made.subscription());
  }
  await made.look();
  // The account's retry settings decide what Stripe does in the end, so the line says which.
  return [...made.seen, `Stripe says ${status}`];
}

async function cancelAtPeriodEnd(run: BillingRun): Promise<string[]> {
  const made = await subscriber(run, 'cancel-at-period-end');
  await run.stripe.subscriptions.update(made.id, { cancel_at_period_end: true });
  await made.look();
  await made.advanceTo(made.end + DAY);
  // With no refresh, the time alone ends it.
  await made.look({ read: false });
  await made.look();
  return made.seen;
}

/** A slow bank payment, looked at before the money and after it settles. */
const slowPayment =
  (price: 'pro.monthly' | 'pack.lifetime', outcome: 'succeeds' | 'fails') =>
  async (run: BillingRun): Promise<string[]> => {
    const { stripe } = run;
    const name = `slow-${price.split('.')[0]}-${outcome}`;
    const made = await account(run, name);
    const number = outcome === 'succeeds' ? '000123456789' : '000111111113';
    const session = await made.buy(price, `bank:${number}`);
    await made.lookOnceProcessing();

    let intent = idOf(session.payment_intent);
    let invoice: string | undefined;
    if (price === 'pro.monthly') {
      invoice = idOf(session.invoice);
      if (invoice === undefined) {
        const { latest_invoice: latest } = await made.subscription();
        invoice = idOf(latest);
      }
      const payments = await stripe.invoicePayments.list({ invoice: required(invoice, 'invoice') });
      intent = idOf(payments.data[0]?.payment.payment_intent);
    }
    const id = required(intent, 'payment intent');
    const retrieve = () => stripe.paymentIntents.retrieve(id);
    await until(run, 'microdeposits to verify', retrieve, (read) => read.status !== 'processing');
    await stripe.paymentIntents.verifyMicrodeposits(id, { amounts: [32, 45] });
    const settled = outcome === 'succeeds' ? 'succeeded' : 'requires_payment_method';
    await until(run, `the payment ${settled}`, retrieve, ({ status }) => status === settled);
    if (invoice !== undefined && outcome === 'succeeds') {
      const paid = invoice;
      await until(
        run,
        'the invoice paid',
        () => stripe.invoices.retrieve(paid),
        ({ status }) => status === 'paid',
      );
    } else if (invoice !== undefined) {
      await until(run, 'the subscription past_due', made.subscription, ({ status }) => {
        return status === 'past_due';
      });
    }
    await made.look();
    return made.seen;
  };

async function wonDispute(run: BillingRun): Promise<string[]> {
  const { stripe } = run;
  const made = await account(run, 'won-dispute');
  const session = await made.buy('pack.lifetime', 'tok_createDispute');
  const intent = await stripe.paymentIntents.retrieve(
    required(idOf(session.payment_intent), 'payment intent'),
  );
  const charge = required(idOf(intent.latest_charge), 'charge');
  const disputed = () => stripe.disputes.list({ charge });
  const opened = await until(run, 'a dispute', disputed, ({ data }) => data.length > 0);
  await made.look();
  await stripe.disputes.update(opened.data[0]!.id, {
    evidence: { uncategorized_text: 'winning_evidence' },
    submit: true,
  });
  await until(run, 'the dispute won', disputed, ({ data }) => data[0]?.status === 'won');
  await made.look();
  return made.seen;
}

async function refundAfterDeletion(run: BillingRun): Promise<string[]> {
  const { stripe } = run;
  const made = await account(run, 'refund-after-deletion');
  const session = await made.buy('pack.lifetime', 'tok_visa');
  await made.look();
  const intent = await stripe.paymentIntents.retrieve(
    required(idOf(session.payment_intent), 'payment intent'),
  );
  await stripe.customers.del(made.customer);
  await made.look();
  await stripe.refunds.create({ charge: required(idOf(intent.latest_charge), 'charge') });
  await made.look();
  return made.seen;
}

/** A purchase through the route with a code, and what was paid and is next charged. */
const discounted =
  (
    name: string,
    price: 'pro.monthly' | 'pack.lifetime',
    discount: { percent_off: number; duration: 'once' | 'repeating'; duration_in_months?: number },
  ) =>
  async (run: BillingRun): Promise<string[]> => {
    const made = await account(run, name);
    const session = await made.press(price);
    await made.typeCode(session, price, discount);
    const paid = await made.confirm(session, 'tok_visa');
    await made.look();
    const { plan } = await made.billing.summary(name);
    const next = plan?.nextAmount;
    const owed = next === undefined ? [] : [`next ${next}`];
    return [...made.seen, `paid ${paid.amount_total}`, ...owed];
  };

async function twoPresses(run: BillingRun): Promise<string[]> {
  const made = await account(run, 'two-presses');
  const [first, second] = await Promise.all([
    made.follow('pack.lifetime'),
    made.follow('pack.lifetime'),
  ]);
  // A press that joins the open checkout saves its own way back over the older one.
  const third = await made.follow('pack.lifetime', '/newer');
  const open = await made.openSessions();
  const back = new URL(await made.cancelled()).pathname;
  return [
    first === second && second === third ? 'one session' : 'two sessions',
    `${open.length} open`,
    `back to ${back}`,
  ];
}

/**
 * Two presses for different prices that overlap: the first is held before Stripe gets its request
 * for a session, so that the second one wins however Stripe orders them.
 */
async function twoPrices(run: BillingRun): Promise<string[]> {
  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let held = false;
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init);
    const creates = new URL(request.url).pathname === '/v1/checkout/sessions';
    if (!held && creates && request.method === 'POST') {
      held = true;
      reached.resolve();
      await gate.promise;
    }
    return run.fetch(input, init);
  };
  const made = await account({ ...run, fetch }, 'two-prices');
  const first = made.go('pack.lifetime');
  await reached.promise;
  const second = await made.go('pro.monthly').finally(() => gate.resolve());
  const lost = new URL(await first, ORIGIN);
  const open = await made.openSessions();
  return [
    `first ${lost.searchParams.get('billing')}`,
    second.startsWith(ORIGIN) ? 'second went back' : 'second at checkout',
    `${open.length} open`,
  ];
}

async function anotherPrice(run: BillingRun): Promise<string[]> {
  const made = await account(run, 'another-price');
  const older = await made.press('pack.lifetime');
  const newer = await made.press('pro.monthly');
  const { status } = await run.stripe.checkout.sessions.retrieve(older);
  const open = await made.openSessions();
  return [`older ${status}`, open.join() === newer ? 'only the newer open' : open.join()];
}

/** Stripe takes every event type the webhook route acts on, for a destination that is deleted. */
async function eventDestination({ stripe, catalog }: BillingRun): Promise<string[]> {
  const made = await stripe.v2.core.eventDestinations.create({
    name: catalog.application,
    type: 'webhook_endpoint',
    event_payload: 'thin',
    enabled_events: [...webhookEventTypes],
    webhook_endpoint: { url: `${ORIGIN}/billing/webhook` },
  });
  const taken = new Set(made.enabled_events);
  const every = webhookEventTypes.every((type) => taken.has(type));
  await stripe.v2.core.eventDestinations.del(made.id);
  const accepted = every && taken.size === webhookEventTypes.length;
  return [accepted ? 'every name accepted' : 'not every name', 'deleted'];
}

const CASES: Case[] = [
  [
    'a renewal that fails and later succeeds',
    [ACTIVE, 'plan payment-problem, features [export]', ACTIVE],
    renewalRecovers,
  ],
  [
    'a renewal that ends in canceled',
    [ACTIVE, 'plan ended, features []', 'Stripe says canceled'],
    renewalCanceled,
  ],
  [
    'cancelling at the end of a period',
    [
      ACTIVE,
      'plan ending, features [export]',
      'plan ended, features []',
      'plan ended, features []',
    ],
    cancelAtPeriodEnd,
  ],
  [
    'a slow one-time payment that succeeds',
    [PURCHASE_PROCESSING, OWNED],
    slowPayment('pack.lifetime', 'succeeds'),
  ],
  [
    'a slow one-time payment that fails',
    [PURCHASE_PROCESSING, 'features []'],
    slowPayment('pack.lifetime', 'fails'),
  ],
  [
    'a slow subscription payment that succeeds',
    [PLAN_PROCESSING, ACTIVE],
    slowPayment('pro.monthly', 'succeeds'),
  ],
  [
    'a slow subscription payment that fails',
    [PLAN_PROCESSING, 'plan payment-problem, features []'],
    slowPayment('pro.monthly', 'fails'),
  ],
  ['a won dispute', ['purchase disputed, features []', OWNED], wonDispute],
  [
    'a refund after the customer is deleted',
    [OWNED, OWNED, 'purchase refunded, features []'],
    refundAfterDeletion,
  ],
  [
    'a free one-time purchase',
    [OWNED, 'paid 0'],
    discounted('free-pack', 'pack.lifetime', { percent_off: 100, duration: 'once' }),
  ],
  [
    'a one-time purchase at half price',
    [OWNED, 'paid 1250'],
    discounted('half-pack', 'pack.lifetime', { percent_off: 50, duration: 'once' }),
  ],
  [
    'a subscription whose first month is free',
    [ACTIVE, 'paid 0'],
    discounted('free-month', 'pro.monthly', { percent_off: 100, duration: 'once' }),
  ],
  [
    'a subscription at half price for three months',
    [ACTIVE, 'paid 750', 'next 750'],
    discounted('half-months', 'pro.monthly', {
      percent_off: 50,
      duration: 'repeating',
      duration_in_months: 3,
    }),
  ],
  ['two presses at once for one price', ['one session', '1 open', 'back to /newer'], twoPresses],
  [
    'two presses at once for two prices',
    ['first failed', 'second at checkout', '1 open'],
    twoPrices,
  ],
  [
    'a press for another price while a session is open',
    ['older expired', 'only the newer open'],
    anotherPrice,
  ],
  [
    'an event destination for the webhook route',
    ['every name accepted', 'deleted'],
    eventDestination,
  ],
];

/** Runs every case, carrying on past one that fails, and says whether all passed. */
export async function billingCases(run: BillingRun): Promise<boolean> {
  let passed = true;
  for (const [name, expected, scenario] of CASES) {
    const wanted = expected.join(' > ');
    try {
      const stages = await scenario(run);
      const got = stages.join(' > ');
      if (got === wanted) {
        run.write(`ok: ${name}: ${got}`);
        continue;
      }
      run.write(`failed: ${name}: expected ${wanted}; got ${got}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      run.write(`failed: ${name}: expected ${wanted}; ${reason}`);
    }
    passed = false;
  }
  return passed;
}
