/** The tables: what saved facts, a catalog and the time make of an account. */

import { expect, test } from 'bun:test';
import { defineCatalog, monthly, once, yearly } from './catalog.ts';
import { emptyRecord, type ChargeFact, type SubscriptionFact } from './records.ts';
import { summarize, type PlanStatus, type PurchaseStatus } from './summary.ts';

const catalog = defineCatalog({
  application: 'shop',
  currency: 'usd',
  features: ['export', 'themes', 'priority'],
  products: {
    pro: {
      name: 'Pro',
      taxCode: 'txcd_10103001',
      features: ['export', 'priority'],
      prices: { monthly: monthly(1200), yearly: yearly(12_000) },
    },
    basic: {
      name: 'Basic',
      taxCode: 'txcd_10103001',
      features: ['export'],
      prices: { monthly: monthly(500) },
    },
    themes: {
      name: 'Theme pack',
      taxCode: 'txcd_10302000',
      features: ['themes'],
      prices: { lifetime: once(2500) },
    },
  },
});

const NOW = Date.UTC(2027, 0, 15);
const DAY = 24 * 60 * 60 * 1000;
const iso = (time: number) => new Date(time).toISOString();

const subscription = (changes: Partial<SubscriptionFact> = {}): SubscriptionFact => ({
  id: 'sub_1',
  customer: 'cus_1',
  product: 'pro',
  amount: 900,
  currency: 'usd',
  interval: 'monthly',
  status: 'active',
  createdAt: NOW - 30 * DAY,
  periodEndsAt: NOW + 10 * DAY,
  endsAt: null,
  endedAt: null,
  ...changes,
});

const session = (id: string, changes: object = {}) => ({
  id,
  customer: 'cus_1',
  price: 'themes.lifetime',
  createdAt: NOW - 20 * DAY,
  subscription: null as string | null,
  firstInvoice: null as { id: string; paid: boolean } | null,
  charge: null as ChargeFact | null,
  hook: 'done' as const,
  ...changes,
});

const firstPayment = (subscriptionId: string, paid: boolean) =>
  session(`cs_${subscriptionId}`, {
    price: 'pro.monthly',
    subscription: subscriptionId,
    firstInvoice: { id: `in_${subscriptionId}`, paid },
  });

const charge = (changes: Partial<ChargeFact> = {}): ChargeFact => ({
  id: 'ch_1',
  status: 'succeeded',
  refunded: false,
  disputes: [],
  ...changes,
});

function record(
  subscriptions: SubscriptionFact[],
  sessions: ReturnType<typeof session>[],
  deleted = false,
) {
  return {
    ...emptyRecord(),
    customers: [{ id: 'cus_1', deleted }],
    facts: { readNumber: 1, readStartedAt: NOW - DAY, subscriptions, sessions },
  };
}

interface SubscriptionRow {
  row: string;
  facts?: Partial<SubscriptionFact>;
  deleted?: boolean;
  paid?: boolean;
  status: PlanStatus;
  features: boolean;
}

/** AC4, in the order of its table: the first row that matches wins. */
const SUBSCRIPTION_ROWS: SubscriptionRow[] = [
  { row: 'its customer was deleted', deleted: true, status: 'ended', features: false },
  { row: 'canceled', facts: { status: 'canceled' }, status: 'ended', features: false },
  {
    row: 'incomplete_expired',
    facts: { status: 'incomplete_expired' },
    status: 'ended',
    features: false,
  },
  {
    row: 'set to end, at that time',
    facts: { endsAt: NOW },
    status: 'ended',
    features: false,
  },
  {
    row: 'set to end, after that time, and unpaid',
    facts: { endsAt: NOW - DAY, status: 'unpaid' },
    status: 'ended',
    features: false,
  },
  {
    row: "a status we don't know",
    facts: { status: 'on_hold' },
    status: 'payment-problem',
    features: false,
  },
  { row: 'unpaid', facts: { status: 'unpaid' }, status: 'payment-problem', features: false },
  { row: 'paused', facts: { status: 'paused' }, status: 'payment-problem', features: false },
  {
    row: 'first invoice not paid, and past_due',
    facts: { status: 'past_due' },
    paid: false,
    status: 'payment-problem',
    features: false,
  },
  { row: 'first invoice not paid, active', paid: false, status: 'processing', features: false },
  {
    row: 'first invoice not paid, trialing and set to end later',
    facts: { status: 'trialing', endsAt: NOW + DAY },
    paid: false,
    status: 'processing',
    features: false,
  },
  { row: 'incomplete', facts: { status: 'incomplete' }, status: 'processing', features: false },
  { row: 'past_due', facts: { status: 'past_due' }, status: 'payment-problem', features: true },
  {
    row: 'trialing, set to end later',
    facts: { status: 'trialing', endsAt: NOW + 1 },
    status: 'ending',
    features: true,
  },
  { row: 'active, set to end later', facts: { endsAt: NOW + 1 }, status: 'ending', features: true },
  { row: 'trialing', facts: { status: 'trialing' }, status: 'active', features: true },
  { row: 'active', status: 'active', features: true },
];

for (const { row, facts, deleted, paid = true, status, features } of SUBSCRIPTION_ROWS) {
  test(`a subscription: ${row}`, () => {
    const made = record([subscription(facts)], [firstPayment('sub_1', paid)], deleted);
    const summary = summarize(made, catalog, NOW);
    expect(summary.plan?.status).toBe(status);
    expect(summary.features).toEqual(features ? ['export', 'priority'] : []);
  });
}

test('a subscription with no completed session counts as not paid', () => {
  const summary = summarize(record([subscription()], []), catalog, NOW);
  expect([summary.plan?.status, summary.features]).toEqual(['processing', []]);
});

test('a plan says what the subscriber pays, and when it renews', () => {
  const made = record([subscription({ interval: 'yearly' })], [firstPayment('sub_1', true)]);
  expect(summarize(made, catalog, NOW).plan).toEqual({
    product: 'pro',
    name: 'Pro',
    price: { amount: 900, currency: 'usd', interval: 'yearly' },
    status: 'active',
    renewsAt: iso(NOW + 10 * DAY),
  });
});

test('a plan that is ending or ended says when', () => {
  const sessions = [firstPayment('sub_1', true)];
  const ending = summarize(record([subscription({ endsAt: NOW + DAY })], sessions), catalog, NOW);
  expect(ending.plan).toMatchObject({ status: 'ending', endsAt: iso(NOW + DAY) });
  expect(ending.plan).not.toHaveProperty('renewsAt');
  const over = subscription({ status: 'canceled', endsAt: NOW + DAY, endedAt: NOW - DAY });
  const ended = summarize(record([over], sessions), catalog, NOW);
  expect(ended.plan).toMatchObject({ status: 'ended', endsAt: iso(NOW - DAY) });
});

test('the time since a subscription was set to end needs no refresh', () => {
  const made = record([subscription({ endsAt: NOW })], [firstPayment('sub_1', true)]);
  expect(summarize(made, catalog, NOW - 1).features).toEqual(['export', 'priority']);
  expect(summarize(made, catalog, NOW).features).toEqual([]);
});

test('features come from every subscription that gives them', () => {
  const made = record(
    [
      subscription({ id: 'sub_old', product: 'pro', createdAt: NOW - 90 * DAY }),
      subscription({ id: 'sub_new', product: 'basic', createdAt: NOW - DAY }),
    ],
    [firstPayment('sub_old', true), firstPayment('sub_new', true)],
  );
  const summary = summarize(made, catalog, NOW);
  expect(summary.features).toEqual(['export', 'priority']);
  // The newest that has not ended is the plan.
  expect(summary.plan?.product).toBe('basic');
});

test('after buying again, the plan is the one that has not ended', () => {
  const made = record(
    [
      subscription({ id: 'sub_new', product: 'basic', createdAt: NOW - DAY, status: 'canceled' }),
      subscription({ id: 'sub_old', product: 'pro', createdAt: NOW - 90 * DAY }),
    ],
    [firstPayment('sub_old', true), firstPayment('sub_new', true)],
  );
  expect(summarize(made, catalog, NOW).plan).toMatchObject({ product: 'pro', status: 'active' });
});

test('when every subscription has ended, the plan is the newest', () => {
  const made = record(
    [
      subscription({ id: 'sub_old', createdAt: NOW - 90 * DAY, status: 'canceled' }),
      subscription({ id: 'sub_new', product: 'basic', createdAt: NOW - DAY, status: 'canceled' }),
    ],
    [],
  );
  expect(summarize(made, catalog, NOW).plan?.product).toBe('basic');
});

test('a product the catalog does not have gives nothing and is left out', () => {
  const gone = subscription({ product: 'gone' });
  const sessions = [
    firstPayment('sub_1', true),
    session('cs_2', { price: 'constructor.lifetime', charge: charge() }),
  ];
  const summary = summarize(record([gone], sessions), catalog, NOW);
  expect(summary).toMatchObject({ plan: null, purchases: [], features: [] });
});

interface PurchaseRow {
  row: string;
  charge: ChargeFact | null;
  /** `null` when the purchase is left out of the summary. */
  status: PurchaseStatus | null;
}

const disputed = (...statuses: string[]) =>
  charge({ disputes: statuses.map((status, index) => ({ id: `dp_${index}`, status })) });

/** AC6, in the order of its table: the first row that matches wins. */
const PURCHASE_ROWS: PurchaseRow[] = [
  { row: 'fully refunded', charge: charge({ refunded: true }), status: 'refunded' },
  {
    row: 'fully refunded with an open dispute',
    charge: { ...disputed('needs_response'), refunded: true },
    status: 'refunded',
  },
  { row: 'a lost dispute', charge: disputed('won', 'lost'), status: 'refunded' },
  {
    row: 'a dispute that needs a response',
    charge: disputed('needs_response'),
    status: 'disputed',
  },
  { row: 'a dispute under review', charge: disputed('won', 'under_review'), status: 'disputed' },
  { row: 'succeeded', charge: charge(), status: 'owned' },
  { row: 'a won dispute', charge: disputed('won'), status: 'owned' },
  { row: 'a prevented dispute', charge: disputed('prevented'), status: 'owned' },
  {
    row: 'an inquiry that needs a response',
    charge: disputed('warning_needs_response'),
    status: 'owned',
  },
  { row: 'an inquiry under review', charge: disputed('warning_under_review'), status: 'owned' },
  { row: 'a closed inquiry', charge: disputed('warning_closed'), status: 'owned' },
  { row: 'a dispute status we do not know', charge: disputed('invented'), status: 'disputed' },
  {
    row: 'an appeal that needs a response',
    charge: disputed('appeal_needs_response'),
    status: 'disputed',
  },
  { row: 'pending', charge: charge({ status: 'pending' }), status: 'processing' },
  { row: 'no charge yet', charge: null, status: 'processing' },
  { row: 'failed', charge: charge({ status: 'failed' }), status: null },
];

for (const { row, charge: paid, status } of PURCHASE_ROWS) {
  test(`a one-time purchase: ${row}`, () => {
    const summary = summarize(record([], [session('cs_1', { charge: paid })]), catalog, NOW);
    expect(summary.purchases.map((purchase) => purchase.status)).toEqual(status ? [status] : []);
    expect(summary.features).toEqual(status === 'owned' ? ['themes'] : []);
  });
}

test('a purchase says what was bought and when', () => {
  const made = record([], [session('cs_1', { charge: charge() })]);
  expect(summarize(made, catalog, NOW).purchases).toEqual([
    {
      id: 'cs_1',
      product: 'themes',
      name: 'Theme pack',
      purchasedAt: iso(NOW - 20 * DAY),
      status: 'owned',
    },
  ]);
});

test('a subscription payment is never a purchase', () => {
  const sessions = [firstPayment('sub_1', true)];
  expect(summarize(record([subscription()], sessions), catalog, NOW).purchases).toEqual([]);
});

test('an account Stripe has not been read for says so', () => {
  expect(summarize(emptyRecord(), catalog, NOW)).toEqual({
    plan: null,
    purchases: [],
    grants: [],
    features: [],
    checkedAt: null,
  });
  expect(summarize(record([], []), catalog, NOW).checkedAt).toBe(iso(NOW - DAY));
});
