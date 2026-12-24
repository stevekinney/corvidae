/**
 * The part of the Stripe stand-in that holds what buyers did: customers, Checkout Sessions,
 * subscriptions, invoices, charges and disputes. It answers the requests the package sends and
 * gives a test the things only a buyer, a bank or Stripe itself can do.
 *
 * It copies what a test account showed on 2026-12-23 and 2026-12-24: a session still says `paid`
 * after a refund or a dispute, and can still say `unpaid` after a slow payment succeeded; a
 * subscription whose first payment is slow is `active` before the money arrives and `past_due` if
 * it fails; a disputed charge stays `disputed` after the dispute is won; and a deleted customer
 * comes back as `{ deleted: true }` with no metadata, fails a list of its sessions with
 * `resource_missing`, and still has charges that can be read and refunded.
 */

import { merged, missing, page, required } from './testing-page.ts';
import {
  boolean,
  decode,
  integer,
  list,
  metadata,
  object,
  oneOf,
  read,
  StripeFailure,
  text,
  type Parameters_,
} from './testing-parameters.ts';

/** A price, as much of it as a checkout needs. */
export interface StandInPrice {
  id: string;
  active: boolean;
  currency: string;
  metadata: Record<string, string>;
  product: string;
  recurring: { interval: string; interval_count: number } | null;
  unit_amount: number;
}

interface Customer {
  id: string;
  object: 'customer';
  created: number;
  email: string | null;
  metadata: Record<string, string>;
  deleted: boolean;
}

interface Subscription {
  id: string;
  object: 'subscription';
  created: number;
  customer: string;
  status: string;
  metadata: Record<string, string>;
  cancel_at: number | null;
  cancel_at_period_end: boolean;
  canceled_at: number | null;
  ended_at: number | null;
  price: StandInPrice;
  periodStart: number;
  periodEnd: number;
}

interface Session {
  id: string;
  object: 'checkout.session';
  created: number;
  customer: string;
  mode: 'payment' | 'subscription';
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid';
  metadata: Record<string, string>;
  payment_intent: string | null;
  subscription: string | null;
  invoice: string | null;
  amount_total: number;
  url: string | null;
  price: StandInPrice;
  subscriptionMetadata: Record<string, string>;
  /** The charge that paid, or is paying, this session. Not part of Stripe's answer. */
  charge: string | null;
}

interface Charge {
  id: string;
  object: 'charge';
  created: number;
  customer: string;
  payment_intent: string;
  status: 'succeeded' | 'pending' | 'failed';
  amount: number;
  amount_refunded: number;
  refunded: boolean;
  disputed: boolean;
}

interface Invoice {
  id: string;
  object: 'invoice';
  created: number;
  customer: string;
  status: 'open' | 'paid';
  subscription: string;
}

interface Dispute {
  id: string;
  object: 'dispute';
  created: number;
  charge: string;
  status: string;
  amount: number;
}

/** What completing a session left behind. */
export interface CompletedSession {
  /** The charge, which a slow payment leaves `pending`. */
  readonly charge: string;
  /** The subscription a subscription session made. */
  readonly subscription?: string;
  /** The first invoice of that subscription. */
  readonly invoice?: string;
}

/** What a test can do that the API the package calls cannot. */
export interface StripeStandInActions {
  /**
   * Completes a Checkout Session as a buyer would. `processing` is a slow bank payment, which
   * `settlePayment` finishes. `declinedFirst` adds a failed charge before the one that pays.
   */
  completeSession(
    session: string,
    options?: { payment?: 'paid' | 'processing'; declinedFirst?: boolean },
  ): CompletedSession;
  /** Finishes a slow payment. */
  settlePayment(session: string, outcome: 'succeeded' | 'failed'): void;
  /** Renews a subscription and pays its invoice. */
  renewSubscription(subscription: string): { charge: string };
  /** Fails a renewal: the subscription becomes `past_due`. */
  failSubscription(subscription: string): void;
  /** Cancels a subscription now, or at the end of its period. */
  endSubscription(subscription: string, options?: { atPeriodEnd?: boolean }): void;
  /** Puts a subscription in any status, including one Stripe has not invented yet. */
  setSubscriptionStatus(subscription: string, status: string): void;
  /** Moves a subscription to another price, as the customer portal does. */
  switchSubscription(subscription: string, price: string): void;
  /** Refunds a charge, all of it unless an amount is given. */
  refund(charge: string, amount?: number): void;
  /** Opens a dispute on a charge, `needs_response` unless a status is given. */
  openDispute(charge: string, status?: string): string;
  /** Moves a dispute to a status, such as `won` or `lost`. */
  settleDispute(dispute: string, status: string): void;
  /** Deletes a customer, cancelling its subscriptions. */
  deleteCustomer(customer: string): void;
  /** Replaces the metadata of a customer, subscription or session. */
  setMetadata(id: string, metadata: Record<string, string>): void;
}

const PAGE = { limit: integer(1, 100), starting_after: text };
const CUSTOMER = { email: text, metadata };
const SESSION = {
  customer: text,
  mode: oneOf('payment', 'subscription'),
  line_items: list(object({ price: text, quantity: integer(1, 1) })),
  metadata,
  subscription_data: object({ metadata }),
  success_url: text,
  cancel_url: text,
  managed_payments: object({ enabled: boolean }),
  allowed_payment_method_types: list(text),
};

const unrecognized = (method: string, path: string): StripeFailure =>
  new StripeFailure(`Unrecognized request URL (${method}: ${path}).`, 404);

/** Stripe's month and year, near enough for a stand-in that reads no calendar. */
const PERIOD_SECONDS = { month: 30 * 24 * 60 * 60, year: 365 * 24 * 60 * 60 };

export function createAccountState(options: {
  now: () => number;
  price(id: string): StandInPrice | undefined;
}) {
  const customers = new Map<string, Customer>();
  const subscriptions = new Map<string, Subscription>();
  const sessions = new Map<string, Session>();
  const charges = new Map<string, Charge>();
  const invoices = new Map<string, Invoice>();
  const disputes = new Map<string, Dispute>();
  let count = 0;
  const seconds = () => Math.floor(options.now() / 1000);
  const identify = (prefix: string) => `${prefix}_${++count}`;

  function found<T>(map: Map<string, T>, kind: string, id: string): T {
    const item = map.get(id);
    if (item === undefined) throw missing(kind, id);
    return item;
  }

  function liveCustomer(id: string): Customer {
    const customer = found(customers, 'customer', id);
    if (customer.deleted) throw missing('customer', id);
    return customer;
  }

  function createCustomer(parameters: Parameters_): Customer {
    const email = parameters['email'] as string | undefined;
    if (email !== undefined && !/^[^@\s]+@[^@\s]+$/.test(email)) {
      throw new StripeFailure(`Invalid email address: ${email}`, 400, 'email_invalid');
    }
    const customer: Customer = {
      id: identify('cus'),
      object: 'customer',
      created: seconds(),
      email: email ?? null,
      metadata: merged({}, parameters['metadata']),
      deleted: false,
    };
    customers.set(customer.id, customer);
    return customer;
  }

  function createSession(parameters: Parameters_): Session {
    const customer = liveCustomer(required(parameters, 'customer'));
    const mode = required(parameters, 'mode') as Session['mode'];
    const [item, extra] = (parameters['line_items'] ?? []) as Parameters_[];
    if (item === undefined || extra !== undefined) {
      throw new StripeFailure('This stand-in models a session of exactly one line item.');
    }
    const id = required(item, 'price');
    const price = options.price(id);
    if (price === undefined) throw missing('price', id);
    if (!price.active || (price.recurring === null) !== (mode === 'payment')) {
      throw new StripeFailure(`Price ${id} cannot be sold in ${mode} mode.`);
    }
    const data = (parameters['subscription_data'] ?? {}) as Parameters_;
    const session: Session = {
      id: identify('cs'),
      object: 'checkout.session',
      created: seconds(),
      customer: customer.id,
      mode,
      status: 'open',
      payment_status: 'unpaid',
      metadata: merged({}, parameters['metadata']),
      payment_intent: null,
      subscription: null,
      invoice: null,
      amount_total: price.unit_amount,
      url: `https://checkout.stripe.test/${count}`,
      price,
      subscriptionMetadata: merged({}, data['metadata']),
      charge: null,
    };
    sessions.set(session.id, session);
    return session;
  }

  function charge(
    customer: string,
    intent: string,
    status: Charge['status'],
    amount: number,
  ): Charge {
    const made: Charge = {
      id: identify('ch'),
      object: 'charge',
      created: seconds(),
      customer,
      payment_intent: intent,
      status,
      amount,
      amount_refunded: 0,
      refunded: false,
      disputed: false,
    };
    charges.set(made.id, made);
    return made;
  }

  function invoice(subscription: Subscription, status: Invoice['status']): Invoice {
    const made: Invoice = {
      id: identify('in'),
      object: 'invoice',
      created: seconds(),
      customer: subscription.customer,
      status,
      subscription: subscription.id,
    };
    invoices.set(made.id, made);
    return made;
  }

  const periodOf = (price: StandInPrice): number =>
    price.recurring?.interval === 'year' ? PERIOD_SECONDS.year : PERIOD_SECONDS.month;

  function completeSession(
    id: string,
    { payment = 'paid', declinedFirst = false } = {},
  ): CompletedSession {
    const session = found(sessions, 'checkout.session', id);
    if (session.status !== 'open') throw new Error(`Session ${id} is not open`);
    const status = payment === 'paid' ? 'succeeded' : 'pending';
    const intent = identify('pi');
    if (declinedFirst) charge(session.customer, intent, 'failed', session.amount_total);
    const paying = charge(session.customer, intent, status, session.amount_total);
    session.status = 'complete';
    session.payment_status = payment === 'paid' ? 'paid' : 'unpaid';
    session.charge = paying.id;
    if (session.mode === 'payment') {
      session.payment_intent = intent;
      return { charge: paying.id };
    }
    const start = seconds();
    const subscription: Subscription = {
      id: identify('sub'),
      object: 'subscription',
      created: start,
      customer: session.customer,
      // Stripe says `active` before a slow payment arrives.
      status: 'active',
      metadata: { ...session.subscriptionMetadata },
      cancel_at: null,
      cancel_at_period_end: false,
      canceled_at: null,
      ended_at: null,
      price: session.price,
      periodStart: start,
      periodEnd: start + periodOf(session.price),
    };
    subscriptions.set(subscription.id, subscription);
    const first = invoice(subscription, payment === 'paid' ? 'paid' : 'open');
    session.subscription = subscription.id;
    session.invoice = first.id;
    return { charge: paying.id, subscription: subscription.id, invoice: first.id };
  }

  function settlePayment(id: string, outcome: 'succeeded' | 'failed'): void {
    const session = found(sessions, 'checkout.session', id);
    const paying = found(charges, 'charge', session.charge ?? '');
    if (paying.status !== 'pending') throw new Error(`Session ${id} has no slow payment`);
    paying.status = outcome;
    // The session can go on saying `unpaid` for some seconds, so it is left saying it.
    if (session.subscription === null) return;
    if (outcome === 'succeeded') found(invoices, 'invoice', session.invoice!).status = 'paid';
    else found(subscriptions, 'subscription', session.subscription).status = 'past_due';
  }

  function renew(id: string, paid: boolean): Charge {
    const subscription = found(subscriptions, 'subscription', id);
    subscription.periodStart = subscription.periodEnd;
    subscription.periodEnd += periodOf(subscription.price);
    subscription.status = paid ? 'active' : 'past_due';
    invoice(subscription, paid ? 'paid' : 'open');
    const amount = subscription.price.unit_amount;
    const status = paid ? 'succeeded' : 'failed';
    return charge(subscription.customer, identify('pi'), status, amount);
  }

  function endNow(subscription: Subscription): void {
    subscription.status = 'canceled';
    subscription.canceled_at = seconds();
    subscription.ended_at = seconds();
  }

  const actions: StripeStandInActions = {
    completeSession,
    settlePayment,
    renewSubscription: (id) => ({ charge: renew(id, true).id }),
    failSubscription: (id) => void renew(id, false),
    endSubscription(id, { atPeriodEnd = false } = {}) {
      const subscription = found(subscriptions, 'subscription', id);
      if (!atPeriodEnd) return endNow(subscription);
      subscription.cancel_at_period_end = true;
      subscription.cancel_at = subscription.periodEnd;
    },
    setSubscriptionStatus(id, status) {
      found(subscriptions, 'subscription', id).status = status;
    },
    switchSubscription(id, price) {
      const next = options.price(price);
      if (next === undefined) throw missing('price', price);
      found(subscriptions, 'subscription', id).price = next;
    },
    refund(id, amount) {
      const refunded = found(charges, 'charge', id);
      refunded.amount_refunded = Math.min(
        refunded.amount,
        refunded.amount_refunded + (amount ?? refunded.amount),
      );
      refunded.refunded = refunded.amount_refunded === refunded.amount;
    },
    openDispute(id, status = 'needs_response') {
      const disputed = found(charges, 'charge', id);
      const dispute: Dispute = {
        id: identify('dp'),
        object: 'dispute',
        created: seconds(),
        charge: id,
        status,
        amount: disputed.amount,
      };
      disputes.set(dispute.id, dispute);
      // It stays true after the dispute is won.
      disputed.disputed = true;
      return dispute.id;
    },
    settleDispute(id, status) {
      found(disputes, 'dispute', id).status = status;
    },
    deleteCustomer(id) {
      liveCustomer(id).deleted = true;
      for (const subscription of subscriptions.values()) {
        if (subscription.customer === id && subscription.status !== 'canceled') {
          endNow(subscription);
        }
      }
    },
    setMetadata(id, next) {
      const target = customers.get(id) ?? subscriptions.get(id) ?? sessions.get(id);
      if (target === undefined) throw missing('object', id);
      target.metadata = { ...next };
    },
  };

  const shownCustomer = ({ deleted, ...customer }: Customer) =>
    deleted ? { id: customer.id, object: customer.object, deleted: true } : customer;

  /** Stripe puts the period on each item, and gives each item its price whole. */
  function shownSubscription(subscription: Subscription) {
    const { price, periodStart, periodEnd, ...rest } = subscription;
    const item = {
      id: `si_${subscription.id}`,
      object: 'subscription_item',
      price,
      quantity: 1,
      current_period_start: periodStart,
      current_period_end: periodEnd,
    };
    return { ...rest, items: { object: 'list', data: [item], has_more: false } };
  }

  const shownSession = ({ price: _, subscriptionMetadata, charge: __, ...session }: Session) =>
    session;

  /** The list filtered by customer, which a deleted one cannot be asked for. */
  function listedFor<T extends { id: string; customer: string }>(
    map: Map<string, T>,
    kind: string,
    parameters: Parameters_,
    matches: (item: T) => boolean = () => true,
  ) {
    const customer = liveCustomer(required(parameters, 'customer')).id;
    return page(map, kind, (item) => item.customer === customer && matches(item), parameters);
  }

  type Route = (
    method: string,
    id: string | undefined,
    query: URLSearchParams,
    path: string,
  ) => unknown;

  const customerRoute: Route = (method, id, query, path) => {
    const tree = decode(query);
    if (method === 'POST' && !id) return shownCustomer(createCustomer(read(tree, CUSTOMER)));
    if (method === 'DELETE' && id) {
      read(tree, {});
      actions.deleteCustomer(id);
      return { id, object: 'customer', deleted: true };
    }
    if (method !== 'GET') throw unrecognized(method, path);
    if (id) {
      read(tree, {});
      return shownCustomer(found(customers, 'customer', id));
    }
    const range = object({ gte: integer(0), lte: integer(0) });
    const parameters = read(tree, { ...PAGE, created: range });
    const { gte, lte } = (parameters['created'] ?? {}) as Parameters_;
    const listed = page(
      customers,
      'customer',
      (customer) =>
        !customer.deleted &&
        (gte === undefined || customer.created >= Number(gte)) &&
        (lte === undefined || customer.created <= Number(lte)),
      parameters,
    );
    return { ...listed, data: listed.data.map(shownCustomer) };
  };

  const subscriptionRoute: Route = (method, id, query, path) => {
    const tree = decode(query);
    if (method === 'DELETE' && id) {
      read(tree, {});
      actions.endSubscription(id);
      return shownSubscription(found(subscriptions, 'subscription', id));
    }
    if (method !== 'GET' || id) throw unrecognized(method, path);
    const parameters = read(tree, { ...PAGE, customer: text, status: oneOf('all') });
    // Canceled subscriptions are left out unless all are asked for.
    const listed = listedFor(
      subscriptions,
      'subscription',
      parameters,
      (subscription) => parameters['status'] === 'all' || subscription.status !== 'canceled',
    );
    return { ...listed, data: listed.data.map(shownSubscription) };
  };

  const sessionRoute: Route = (method, id, query, path) => {
    const tree = decode(query);
    if (method === 'POST' && !id) return shownSession(createSession(read(tree, SESSION)));
    if (method !== 'GET' || id) throw unrecognized(method, path);
    const listed = listedFor(sessions, 'checkout.session', read(tree, { ...PAGE, customer: text }));
    return { ...listed, data: listed.data.map(shownSession) };
  };

  const chargeRoute: Route = (method, id, query, path) => {
    if (method !== 'GET') throw unrecognized(method, path);
    const tree = decode(query);
    if (id) {
      read(tree, {});
      return found(charges, 'charge', id);
    }
    return listedFor(charges, 'charge', read(tree, { ...PAGE, customer: text }));
  };

  const disputeRoute: Route = (method, id, query, path) => {
    if (method !== 'GET' || id) throw unrecognized(method, path);
    const parameters = read(decode(query), { ...PAGE, charge: text });
    const disputed = found(charges, 'charge', required(parameters, 'charge')).id;
    return page(disputes, 'dispute', (dispute) => dispute.charge === disputed, parameters);
  };

  const invoiceRoute: Route = (method, id, query, path) => {
    if (method !== 'GET' || !id) throw unrecognized(method, path);
    read(decode(query), {});
    return found(invoices, 'invoice', id);
  };

  const routes = new Map<string, Route>([
    ['customers', customerRoute],
    ['subscriptions', subscriptionRoute],
    ['checkout/sessions', sessionRoute],
    ['charges', chargeRoute],
    ['disputes', disputeRoute],
    ['invoices', invoiceRoute],
  ]);

  return { actions, routes };
}
