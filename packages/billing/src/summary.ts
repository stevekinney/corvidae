/**
 * What an account has, worked out from what was saved, the catalog and the time. It reads nothing
 * and writes nothing, so features follow the catalog that is running now.
 */

import type { Catalog, Product } from './catalog.ts';
import {
  isClosed,
  type AccountRecord,
  type Grant,
  type SessionFact,
  type SubscriptionFact,
} from './records.ts';

/** How a subscription stands. */
export type PlanStatus = 'active' | 'ending' | 'payment-problem' | 'processing' | 'ended';

/** The subscription an account has, or had last. */
export interface PlanState {
  /** The product's name in the catalog, such as `pro`. */
  product: string;
  /** The name a buyer sees. */
  name: string;
  /**
   * The full price the subscription is on, before any discount. It can differ from what the
   * catalog asks now.
   */
  price: {
    /** A whole number in the currency's smallest unit. */
    amount: number;
    currency: string;
    interval: 'monthly' | 'yearly';
  };
  /** How the subscription stands. */
  status: PlanStatus;
  /** When an `active` plan is next charged, as an ISO 8601 time. */
  renewsAt?: string;
  /**
   * What an `active` plan is next charged, before tax, in the price's currency. Left out when the
   * next bill is the price's full amount.
   */
  nextAmount?: number;
  /** When an `ending` plan ends, or an `ended` one did, as an ISO 8601 time. */
  endsAt?: string;
}

/** How a one-time purchase stands. */
export type PurchaseStatus = 'owned' | 'processing' | 'disputed' | 'refunded';

/** A one-time purchase. */
export interface PurchaseState {
  /** The id of the Checkout Session that made it. */
  id: string;
  /** The product's name in the catalog. */
  product: string;
  /** The name a buyer sees. */
  name: string;
  /** An ISO 8601 time. */
  purchasedAt: string;
  /** Only an `owned` purchase gives features. */
  status: PurchaseStatus;
}

/** A feature given without a purchase. */
export interface GrantState {
  /** What `removeGrant` takes. */
  id: string;
  /** The feature given. */
  feature: string;
  /** Why it was given. */
  reason: string;
  /** An ISO 8601 time. Left out for a grant that does not expire. */
  expiresAt?: string;
}

/** Everything an account has. */
export interface BillingSummary<Feature extends string = string> {
  /** The newest subscription that has not ended, or else the newest. */
  plan: PlanState | null;
  /** One-time purchases, newest first. */
  purchases: PurchaseState[];
  /** Grants that have not expired. */
  grants: GrantState[];
  /** The features the account has now, in the catalog's order. */
  features: Feature[];
  /** When Stripe was last read, as an ISO 8601 time, or `null` if it never was. */
  checkedAt: string | null;
}

const SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'active',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'past_due',
  'paused',
  'trialing',
  'unpaid',
]);

export const isKnownSubscriptionStatus = (status: string): boolean =>
  SUBSCRIPTION_STATUSES.has(status);

/** An inquiry takes no money, so it changes nothing. */
const isInquiry = (status: string): boolean => status.startsWith('warning_');

export const isKnownDisputeStatus = (status: string): boolean =>
  isInquiry(status) ||
  ['needs_response', 'under_review', 'won', 'lost', 'prevented'].includes(status);

/** Whether a dispute takes access away while it lasts. A status we don't know does. */
const isOpenDispute = (status: string): boolean =>
  !isInquiry(status) && !['won', 'lost', 'prevented'].includes(status);

export const productOf = (catalog: Catalog, name: string): Product | undefined =>
  Object.hasOwn(catalog.products, name) ? catalog.products[name] : undefined;

/** The product part of a price name such as `pro.monthly`. */
export const productNameOfPrice = (price: string): string => price.split('.', 1)[0]!;

const iso = (time: number): string => new Date(time).toISOString();

/** The status of a subscription and whether it gives features: the first rule that matches. */
function subscriptionState(
  subscription: SubscriptionFact,
  customerDeleted: boolean,
  firstInvoicePaid: boolean,
  now: number,
): { status: PlanStatus; gives: boolean } {
  const { status, endsAt } = subscription;
  const no = (state: PlanStatus) => ({ status: state, gives: false });
  if (customerDeleted) return no('ended');
  if (status === 'canceled' || status === 'incomplete_expired') return no('ended');
  if (endsAt !== null && now >= endsAt) return no('ended');
  if (!isKnownSubscriptionStatus(status)) return no('payment-problem');
  if (status === 'unpaid' || status === 'paused') return no('payment-problem');
  if (!firstInvoicePaid) return no(status === 'past_due' ? 'payment-problem' : 'processing');
  if (status === 'incomplete') return no('processing');
  if (status === 'past_due') return { status: 'payment-problem', gives: true };
  return { status: endsAt === null ? 'active' : 'ending', gives: true };
}

/** Every saved subscription with how it stands, newest first. */
export function subscriptionsOf(record: AccountRecord, now: number) {
  const deleted = new Set(record.customers.filter((c) => c.deleted).map((c) => c.id));
  const sessions = record.facts?.sessions ?? [];
  const paid = new Set(
    sessions.filter((session) => session.firstInvoice?.paid).map((session) => session.subscription),
  );
  return (record.facts?.subscriptions ?? [])
    .map((subscription) => ({
      subscription,
      ...subscriptionState(
        subscription,
        deleted.has(subscription.customer),
        paid.has(subscription.id),
        now,
      ),
    }))
    .toSorted((a, b) => b.subscription.createdAt - a.subscription.createdAt);
}

/**
 * How a one-time purchase stands, or `undefined` for one that is left out. With no charge and a
 * total of nothing, nothing had to be paid.
 */
export function purchaseStatus({
  charge,
  total,
}: Pick<SessionFact, 'charge' | 'total'>): PurchaseStatus | undefined {
  if (charge === null) return total === 0 ? 'owned' : 'processing';
  if (charge.refunded || charge.disputes.some((dispute) => dispute.status === 'lost')) {
    return 'refunded';
  }
  if (charge.disputes.some((dispute) => isOpenDispute(dispute.status))) return 'disputed';
  if (charge.status === 'succeeded') return 'owned';
  return charge.status === 'failed' ? undefined : 'processing';
}

function planState(
  catalog: Catalog,
  { subscription, status }: ReturnType<typeof subscriptionsOf>[number],
): PlanState {
  const { product, amount, currency, interval, periodEndsAt, endsAt, endedAt } = subscription;
  const end = status === 'ended' ? (endedAt ?? endsAt) : status === 'ending' ? endsAt : null;
  const next = subscription.nextAmount ?? amount;
  return {
    product,
    name: productOf(catalog, product)!.name,
    price: { amount, currency, interval },
    status,
    ...(status === 'active' ? { renewsAt: iso(periodEndsAt) } : {}),
    ...(status === 'active' && next !== amount ? { nextAmount: next } : {}),
    ...(end === null ? {} : { endsAt: iso(end) }),
  };
}

export const grantState = ({ id, feature, reason, expiresAt }: Grant): GrantState => ({
  id,
  feature,
  reason,
  ...(expiresAt === null ? {} : { expiresAt: iso(expiresAt) }),
});

export function summarize<Feature extends string>(
  record: AccountRecord,
  catalog: Catalog<Feature>,
  now: number,
): BillingSummary<Feature> {
  const given = new Set<string>();
  const give = (product: Product) => product.features.forEach((feature) => given.add(feature));

  const subscriptions = subscriptionsOf(record, now).filter(
    ({ subscription }) => productOf(catalog, subscription.product) !== undefined,
  );
  for (const { subscription, gives } of subscriptions) {
    if (gives) give(productOf(catalog, subscription.product)!);
  }
  const current = subscriptions.find(({ status }) => status !== 'ended') ?? subscriptions[0];

  const purchases: PurchaseState[] = [];
  const oneTime = (record.facts?.sessions ?? [])
    .filter((session) => session.subscription === null)
    .toSorted((a, b) => b.createdAt - a.createdAt);
  for (const session of oneTime) {
    const name = productNameOfPrice(session.price);
    const product = productOf(catalog, name);
    const status = purchaseStatus(session);
    if (product === undefined || status === undefined) continue;
    if (status === 'owned') give(product);
    const purchasedAt = iso(session.createdAt);
    purchases.push({ id: session.id, product: name, name: product.name, purchasedAt, status });
  }

  const grants = record.grants.filter(({ expiresAt }) => expiresAt === null || now < expiresAt);
  for (const { feature } of grants) given.add(feature);

  return {
    plan: current === undefined ? null : planState(catalog, current),
    purchases,
    grants: grants.map(grantState),
    // A closed account has no features, whatever it paid for.
    features: isClosed(record) ? [] : catalog.features.filter((feature) => given.has(feature)),
    checkedAt: record.facts === null ? null : iso(record.facts.readStartedAt),
  };
}
