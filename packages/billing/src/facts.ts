/**
 * Reading Stripe: what one account's customers subscribed to, checked out and were charged.
 *
 * Lists are read rather than searched, because Stripe's search lags behind its writes. A Checkout
 * Session's own status is checked here, because a list filtered to completed sessions can miss one
 * that has just finished, and its `payment_status` is never read: the charge or the first invoice
 * says whether something was paid.
 */

import { Stripe } from 'stripe';
import type { Catalog } from './catalog.ts';
import type { BillingErrorCode } from './errors.ts';
import type {
  AccountRecord,
  ChargeFact,
  DisputeFact,
  SessionFact,
  SubscriptionFact,
} from './records.ts';
import {
  isKnownDisputeStatus,
  isKnownSubscriptionStatus,
  productNameOfPrice,
  productOf,
} from './summary.ts';

const PAGE_SIZE = 100;

/** A session as read. Whether the application has been told of it is not Stripe's to say. */
export type SessionRead = Omit<SessionFact, 'hook'>;

/** Something `onError` hears of once what was read is saved. */
export interface Problem {
  code: BillingErrorCode;
  message: string;
}

/** One read of Stripe for one account. */
export interface Reading {
  subscriptions: SubscriptionFact[];
  sessions: SessionRead[];
  /** Customers Stripe said were deleted. */
  deleted: ReadonlySet<string>;
  problems: Problem[];
}

async function all<T>(list: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const item of list) found.push(item);
  return found;
}

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);

const time = (seconds: number): number => seconds * 1000;

const isMissing = (error: unknown): boolean =>
  error instanceof Stripe.errors.StripeError && error.code === 'resource_missing';

const notThisAccount = (id: string): Problem => ({
  code: 'foreign-object',
  message: `Stripe's ${id} does not name this application and account, so it was not saved.`,
});

/** Whether metadata says an object is this application's and this account's. */
export const namesAccount = (
  metadata: Stripe.Metadata | null | undefined,
  application: string,
  accountId: string,
): boolean => metadata?.['application'] === application && metadata['account'] === accountId;

async function disputesOf(stripe: Stripe, charge: string): Promise<DisputeFact[]> {
  const disputes = await all(stripe.disputes.list({ charge, limit: PAGE_SIZE }));
  return disputes.map(({ id, status }) => ({ id, status }));
}

const chargeFact = (charge: Stripe.Charge, disputes: DisputeFact[]): ChargeFact => ({
  id: charge.id,
  status: charge.status,
  refunded: charge.refunded,
  disputes,
});

/** A subscription's product is that of the price it is on, which a plan switch changes. */
function subscriptionFact(
  subscription: Stripe.Subscription,
  customer: string,
  application: string,
): SubscriptionFact | undefined {
  const items = subscription.items.data;
  const item = items.find(({ price }) => price.metadata['application'] === application) ?? items[0];
  if (item === undefined) return undefined;
  const { price, current_period_end: periodEnd } = item;
  const own = price.metadata['application'] === application ? price.metadata['product'] : undefined;
  const { cancel_at: cancelAt, cancel_at_period_end: atPeriodEnd } = subscription;
  const endsAt = cancelAt ?? (atPeriodEnd ? periodEnd : null);
  return {
    id: subscription.id,
    customer,
    // A price that is not this application's names no product the catalog has.
    product: own ?? idOf(price.product) ?? '',
    amount: price.unit_amount ?? 0,
    currency: price.currency,
    interval: price.recurring?.interval === 'year' ? 'yearly' : 'monthly',
    status: subscription.status,
    createdAt: time(subscription.created),
    periodEndsAt: time(periodEnd),
    endsAt: endsAt === null ? null : time(endsAt),
    endedAt: subscription.ended_at === null ? null : time(subscription.ended_at),
  };
}

interface Source {
  stripe: Stripe;
  application: string;
  accountId: string;
  /** What was saved, for what is already settled and what a deleted customer had. */
  record: AccountRecord;
}

/** Whether the first invoice of a subscription session is paid. Once paid, it is not asked again. */
async function firstInvoice(stripe: Stripe, id: string, before: SessionFact | undefined) {
  if (before?.firstInvoice?.id === id && before.firstInvoice.paid) return { id, paid: true };
  const invoice = await stripe.invoices.retrieve(id);
  return { id, paid: invoice.status === 'paid' };
}

/** Everything one customer that still exists has. */
async function readCustomer(source: Source, customer: string, reading: Reading): Promise<void> {
  const { stripe, application, accountId, record } = source;
  const subscriptions = await all(
    stripe.subscriptions.list({ customer, status: 'all', limit: PAGE_SIZE }),
  );
  const sessions = await all(stripe.checkout.sessions.list({ customer, limit: PAGE_SIZE }));
  const charges = await all(stripe.charges.list({ customer, limit: PAGE_SIZE }));
  const before = new Map(record.facts?.sessions.map((session) => [session.id, session]));

  for (const subscription of subscriptions) {
    if (!namesAccount(subscription.metadata, application, accountId)) {
      reading.problems.push(notThisAccount(subscription.id));
      continue;
    }
    const fact = subscriptionFact(subscription, customer, application);
    if (fact !== undefined) reading.subscriptions.push(fact);
  }

  for (const session of sessions) {
    const { id, mode, status, metadata } = session;
    if (status !== 'complete' || (mode !== 'payment' && mode !== 'subscription')) continue;
    const price = metadata?.['price'];
    if (!namesAccount(metadata, application, accountId) || !price) {
      reading.problems.push(notThisAccount(id));
      continue;
    }
    const base = { id, customer, price, createdAt: time(session.created) };
    if (mode === 'subscription') {
      const subscription = idOf(session.subscription);
      const invoice = idOf(session.invoice);
      if (subscription === null) continue;
      const first = invoice === null ? null : await firstInvoice(stripe, invoice, before.get(id));
      reading.sessions.push({ ...base, subscription, firstInvoice: first, charge: null });
      continue;
    }
    const intent = idOf(session.payment_intent);
    const tries = charges.filter(
      (charge) => intent !== null && idOf(charge.payment_intent) === intent,
    );
    // The charge that succeeded, or else the newest, which Stripe lists first.
    const charge = tries.find((tried) => tried.status === 'succeeded') ?? tries[0];
    const disputes = charge?.disputed ? await disputesOf(stripe, charge.id) : [];
    reading.sessions.push({
      ...base,
      subscription: null,
      firstInvoice: null,
      charge: charge === undefined ? null : chargeFact(charge, disputes),
    });
  }
}

/*
 * What a deleted customer had comes from the saved record, so only the fields `refresh` owns are
 * taken from it. The rest is kept as it is when the read is saved, not as it was when it began.
 */
function savedSubscription(saved: SubscriptionFact): SubscriptionFact {
  return {
    id: saved.id,
    customer: saved.customer,
    product: saved.product,
    amount: saved.amount,
    currency: saved.currency,
    interval: saved.interval,
    status: saved.status,
    createdAt: saved.createdAt,
    periodEndsAt: saved.periodEndsAt,
    endsAt: saved.endsAt,
    endedAt: saved.endedAt,
  };
}

function savedSession(saved: SessionRead): SessionRead {
  const { firstInvoice: first, charge } = saved;
  return {
    id: saved.id,
    customer: saved.customer,
    price: saved.price,
    createdAt: saved.createdAt,
    subscription: saved.subscription,
    firstInvoice: first && { id: first.id, paid: first.paid },
    charge: charge && {
      id: charge.id,
      status: charge.status,
      refunded: charge.refunded,
      disputes: charge.disputes.map(({ id, status }) => ({ id, status })),
    },
  };
}

/**
 * A purchase of a deleted customer, whose lists can no longer be asked for, read by id. What Stripe
 * no longer has keeps its last state.
 */
async function reread(source: Source, session: SessionFact, reading: Reading) {
  const { stripe } = source;
  async function unlessMissing<Value>(
    id: string,
    read: () => Promise<Value>,
    kept: Value,
  ): Promise<Value> {
    try {
      return await read();
    } catch (error) {
      if (!isMissing(error)) throw error;
      reading.problems.push({
        code: 'charge-unavailable',
        message: `Stripe no longer has ${id}, or what belongs to it, so its last state was kept.`,
      });
      return kept;
    }
  }

  const { charge, firstInvoice: first } = session;
  if (session.subscription === null && charge !== null) {
    const fact = await unlessMissing(
      charge.id,
      async () => {
        const found = await stripe.charges.retrieve(charge.id);
        const disputes = found.disputed
          ? await unlessMissing(found.id, () => disputesOf(stripe, found.id), charge.disputes)
          : [];
        return chargeFact(found, disputes);
      },
      charge,
    );
    return { ...session, charge: fact };
  }
  if (session.subscription !== null && first !== null && !first.paid) {
    const invoice = await unlessMissing(
      first.id,
      () => firstInvoice(stripe, first.id, session),
      first,
    );
    return { ...session, firstInvoice: invoice };
  }
  return session;
}

/**
 * Reads Stripe for one account: every page of each of its customers' subscriptions, Checkout
 * Sessions and charges, and by id what a deleted customer had. Any other failure of Stripe fails
 * the whole read.
 */
export async function readStripe(source: Source): Promise<Reading> {
  const { stripe, application, accountId, record } = source;
  const deleted = new Set(
    record.customers.filter((customer) => customer.deleted).map((customer) => customer.id),
  );
  const reading: Reading = { subscriptions: [], sessions: [], deleted, problems: [] };

  for (const { id } of record.customers) {
    if (deleted.has(id)) continue;
    const customer = await stripe.customers.retrieve(id);
    // A deleted customer has no metadata left to check.
    if (customer.deleted) deleted.add(id);
    else if (!namesAccount(customer.metadata, application, accountId)) {
      reading.problems.push(notThisAccount(id));
    } else await readCustomer(source, id, reading);
  }

  for (const subscription of record.facts?.subscriptions ?? []) {
    if (deleted.has(subscription.customer)) {
      reading.subscriptions.push(savedSubscription(subscription));
    }
  }
  for (const session of record.facts?.sessions ?? []) {
    if (deleted.has(session.customer)) {
      reading.sessions.push(savedSession(await reread(source, session, reading)));
    }
  }
  return reading;
}

/** What was read that billing cannot make sense of. */
export function unrecognized(catalog: Catalog, reading: Reading): Problem[] {
  const problems: Problem[] = [];
  const product = (name: string, id: string) => {
    if (productOf(catalog, name) !== undefined) return;
    problems.push({
      code: 'unknown-product',
      message: `Stripe's ${id} is for a product the catalog does not have, so it gives nothing.`,
    });
  };
  const status = (known: boolean, id: string) => {
    if (known) return;
    problems.push({
      code: 'unknown-status',
      message: `Stripe's ${id} has a status billing does not know.`,
    });
  };
  for (const subscription of reading.subscriptions) {
    product(subscription.product, subscription.id);
    status(isKnownSubscriptionStatus(subscription.status), subscription.id);
  }
  for (const session of reading.sessions) {
    if (session.subscription !== null) continue;
    product(productNameOfPrice(session.price), session.id);
    for (const dispute of session.charge?.disputes ?? []) {
      status(isKnownDisputeStatus(dispute.status), dispute.id);
    }
  }
  return problems;
}
