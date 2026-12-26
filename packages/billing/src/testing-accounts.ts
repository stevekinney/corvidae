/**
 * The part of the Stripe stand-in that holds what buyers did: customers, Checkout Sessions,
 * subscriptions, invoices, charges and disputes. It answers the requests the package sends and
 * gives a test the things only a buyer, a bank or Stripe itself can do.
 *
 * It copies what a test account showed from 2026-12-23 to 2026-12-25: a session still says `paid`
 * after a refund or a dispute, and can still say `unpaid` after a slow payment succeeded; a
 * subscription whose first payment is slow is `active` before the money arrives and `past_due` if
 * it fails; a disputed charge stays `disputed` after the dispute is won; a deleted customer comes
 * back as `{ deleted: true }` with no metadata, fails a list of its sessions with
 * `resource_missing`, leaves an open session reading `open` that cannot be completed, and still has
 * charges that can be read and refunded; a session made free has no payment intent and no charge;
 * a completed session cannot be expired; and a discount never changes a price, only what the next
 * invoice comes to.
 */

import { amountOff, createDiscounts, type Coupon } from './testing-discounts.ts';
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

interface Discount {
  id: string;
  coupon: Coupon;
  /** When a repeating discount stops, in seconds. */
  ends: number | null;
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
  /** The discounts still on it. */
  discounts: Discount[];
}

interface Session {
  id: string;
  object: 'checkout.session';
  created: number;
  customer: string;
  mode: 'payment' | 'subscription';
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  metadata: Record<string, string>;
  integration_identifier: string | null;
  managed_payments: { enabled: boolean } | null;
  allow_promotion_codes: boolean;
  success_url: string | null;
  cancel_url: string | null;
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
  subscription: string | null;
  total: number;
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
  /** The charge, which a slow payment leaves `pending`. Empty for a free purchase, with none. */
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
   * `promotionCode` is a code the buyer types, on a session that takes one.
   */
  completeSession(
    session: string,
    options?: {
      payment?: 'paid' | 'processing';
      declinedFirst?: boolean;
      promotionCode?: string;
    },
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
  integration_identifier: text,
  managed_payments: object({ enabled: boolean }),
  allow_promotion_codes: boolean,
  allowed_payment_method_types: list(text),
};
const PORTAL_SESSION = { customer: text, configuration: text, return_url: text };
const CANCEL = { invoice_now: boolean, prorate: boolean };

const unrecognized = (method: string, path: string): StripeFailure =>
  new StripeFailure(`Unrecognized request URL (${method}: ${path}).`, 404);

/** Stripe answers 400, not 404, for a parameter of a create that names nothing. */
const noSuch = (kind: string, id: string): StripeFailure =>
  new StripeFailure(`No such ${kind}: '${id}'`, 400, 'resource_missing');

/** Stripe's month and year, near enough for a stand-in that reads no calendar. */
const PERIOD_SECONDS = { month: 30 * 24 * 60 * 60, year: 365 * 24 * 60 * 60 };

export function createAccountState(options: {
  now: () => number;
  price(id: string): StandInPrice | undefined;
  /** Whether there is an active portal configuration of this id. */
  portal(id: string): boolean;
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
  const discounts = createDiscounts(identify);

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
    const owner = required(parameters, 'customer');
    if (customers.get(owner)?.deleted !== false) throw noSuch('customer', owner);
    const mode = required(parameters, 'mode') as Session['mode'];
    const [item, extra] = (parameters['line_items'] ?? []) as Parameters_[];
    if (item === undefined || extra !== undefined) {
      throw new StripeFailure('This stand-in models a session of exactly one line item.');
    }
    const id = required(item, 'price');
    const price = options.price(id);
    if (price === undefined) throw noSuch('price', id);
    if (!price.active || (price.recurring === null) !== (mode === 'payment')) {
      throw new StripeFailure(`Price ${id} cannot be sold in ${mode} mode.`);
    }
    const data = (parameters['subscription_data'] ?? {}) as Parameters_;
    const managed = parameters['managed_payments'] as Parameters_ | undefined;
    const optional = (name: string) =>
      Object.hasOwn(parameters, name) ? (parameters[name] as string) : null;
    const session: Session = {
      id: identify('cs'),
      object: 'checkout.session',
      created: seconds(),
      customer: owner,
      mode,
      status: 'open',
      payment_status: 'unpaid',
      metadata: merged({}, parameters['metadata']),
      integration_identifier: optional('integration_identifier'),
      managed_payments: managed ? { enabled: managed['enabled'] === 'true' } : null,
      allow_promotion_codes: parameters['allow_promotion_codes'] === 'true',
      success_url: optional('success_url'),
      cancel_url: optional('cancel_url'),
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

  function invoice(
    customer: string,
    subscription: string | null,
    status: Invoice['status'],
    total: number,
  ): Invoice {
    const made: Invoice = {
      id: identify('in'),
      object: 'invoice',
      created: seconds(),
      customer,
      status,
      subscription,
      total,
    };
    invoices.set(made.id, made);
    return made;
  }

  const periodOf = (price: StandInPrice): number =>
    price.recurring?.interval === 'year' ? PERIOD_SECONDS.year : PERIOD_SECONDS.month;

  /** What each discount takes off the next bill, and what is left of it. */
  function nextBill({ price, discounts: applied }: Subscription) {
    let left = price.unit_amount;
    const taken = applied.map(({ id, coupon }) => {
      const amount = Math.min(left, amountOff(coupon, price.product, price.unit_amount));
      left -= amount;
      return { discount: id, amount };
    });
    return { taken: taken.filter(({ amount }) => amount > 0), left };
  }

  /** The discounts a new subscription keeps: one for once is used up by the first invoice. */
  function keptDiscounts(coupon: Coupon | undefined, start: number): Discount[] {
    if (coupon === undefined || coupon.duration === 'once') return [];
    const months = coupon.duration_in_months;
    const ends = months === null ? null : start + months * PERIOD_SECONDS.month;
    return [{ id: identify('di'), coupon, ends }];
  }

  function completeSession(
    id: string,
    {
      payment = 'paid',
      declinedFirst = false,
      promotionCode,
    }: { payment?: 'paid' | 'processing'; declinedFirst?: boolean; promotionCode?: string } = {},
  ): CompletedSession {
    const session = found(sessions, 'checkout.session', id);
    if (session.status !== 'open') throw new Error(`Session ${id} is not open`);
    // The session goes on reading `open`, and nobody can pay it.
    if (customers.get(session.customer)?.deleted !== false) {
      throw new Error('Cannot confirm Checkout Session for a deleted customer.');
    }
    let coupon: Coupon | undefined;
    if (promotionCode !== undefined) {
      if (!session.allow_promotion_codes) throw new Error(`Session ${id} takes no code.`);
      coupon = discounts.redeem(promotionCode);
      const { price } = session;
      session.amount_total -= amountOff(coupon, price.product, price.unit_amount);
    }
    // Nothing has to be paid for a total of nothing, so there is no intent and no charge.
    const free = session.amount_total === 0;
    const intent = free ? null : identify('pi');
    let paying: Charge | undefined;
    if (intent !== null) {
      if (declinedFirst) charge(session.customer, intent, 'failed', session.amount_total);
      const status = payment === 'paid' ? 'succeeded' : 'pending';
      paying = charge(session.customer, intent, status, session.amount_total);
    }
    session.status = 'complete';
    session.url = null;
    session.payment_status = free ? 'no_payment_required' : payment === 'paid' ? 'paid' : 'unpaid';
    session.charge = paying?.id ?? null;
    const made = { charge: paying?.id ?? '' };
    if (session.mode === 'payment') {
      session.payment_intent = intent;
      // With Stripe as the seller a free purchase still has an invoice.
      if (free && session.managed_payments?.enabled) {
        session.invoice = invoice(session.customer, null, 'paid', 0).id;
      }
      return made;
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
      discounts: keptDiscounts(coupon, start),
    };
    subscriptions.set(subscription.id, subscription);
    const status = free || payment === 'paid' ? 'paid' : 'open';
    const first = invoice(session.customer, subscription.id, status, session.amount_total);
    session.subscription = subscription.id;
    session.invoice = first.id;
    return { ...made, subscription: subscription.id, invoice: first.id };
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
    subscription.discounts = subscription.discounts.filter(
      ({ ends }) => ends === null || subscription.periodStart < ends,
    );
    const amount = nextBill(subscription).left;
    invoice(subscription.customer, subscription.id, paid ? 'paid' : 'open', amount);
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

  function expireSession(id: string): Session {
    const session = found(sessions, 'checkout.session', id);
    if (session.status !== 'open') {
      throw new StripeFailure(
        'Only Checkout Sessions with a status in ["open"] can be expired. This Session has a ' +
          `status of ${session.status}.`,
      );
    }
    session.status = 'expired';
    session.url = null;
    return session;
  }

  function cancelSubscription(id: string): Subscription {
    const subscription = found(subscriptions, 'subscription', id);
    if (subscription.status === 'canceled') {
      throw new StripeFailure(`A canceled subscription cannot be canceled again: ${id}`);
    }
    endNow(subscription);
    return subscription;
  }

  /** The next bill: the subscription's one item, less its discounts, with no tax. */
  function previewInvoice(parameters: Parameters_) {
    const subscription = found(subscriptions, 'subscription', required(parameters, 'subscription'));
    if (subscription.status === 'canceled') {
      throw new StripeFailure('A canceled subscription has no upcoming invoice.');
    }
    const { taken, left } = nextBill(subscription);
    const line = {
      id: `il_${subscription.id}`,
      object: 'line_item',
      amount: subscription.price.unit_amount,
      discount_amounts: taken,
      taxes: [],
      parent: {
        type: 'subscription_item_details',
        subscription_item_details: {
          subscription: subscription.id,
          subscription_item: `si_${subscription.id}`,
          proration: false,
        },
      },
    };
    const lines = { object: 'list', data: [line], has_more: false };
    return { id: 'upcoming_in', object: 'invoice', total: left, lines };
  }

  /** What the charges of one payment say of its intent. */
  function paymentIntent(id: string) {
    const latest = [...charges.values()].filter((tried) => tried.payment_intent === id).at(-1);
    if (latest === undefined) throw missing('payment_intent', id);
    const { customer, status } = latest;
    return { id, object: 'payment_intent', customer, status, latest_charge: latest.id };
  }

  const shownCustomer = ({ deleted, ...customer }: Customer) =>
    deleted ? { id: customer.id, object: customer.object, deleted: true } : customer;

  /** Stripe puts the period on each item, and gives each item its price whole. */
  function shownSubscription(subscription: Subscription) {
    const { price, periodStart, periodEnd, discounts: applied, ...rest } = subscription;
    const item = {
      id: `si_${subscription.id}`,
      object: 'subscription_item',
      price,
      quantity: 1,
      current_period_start: periodStart,
      current_period_end: periodEnd,
    };
    const items = { object: 'list', data: [item], has_more: false };
    return { ...rest, discounts: applied.map(({ id }) => id), items };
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

  /** A route that only reads one object by its id. */
  const byId =
    (answer: (id: string) => unknown): Route =>
    (method, id, query, path) => {
      if (method !== 'GET' || !id) throw unrecognized(method, path);
      read(decode(query), {});
      return answer(id);
    };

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
    if (id && method === 'DELETE') {
      read(tree, CANCEL);
      return shownSubscription(cancelSubscription(id));
    }
    if (method !== 'GET') throw unrecognized(method, path);
    if (id) {
      read(tree, {});
      return shownSubscription(found(subscriptions, 'subscription', id));
    }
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
    if (method === 'POST') {
      if (!id) return shownSession(createSession(read(tree, SESSION)));
      if (!path.endsWith('/expire')) throw unrecognized(method, path);
      read(tree, {});
      return shownSession(expireSession(id));
    }
    if (method !== 'GET') throw unrecognized(method, path);
    if (id) {
      read(tree, {});
      return shownSession(found(sessions, 'checkout.session', id));
    }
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
    if (method !== 'GET') throw unrecognized(method, path);
    if (id) {
      read(decode(query), {});
      return found(disputes, 'dispute', id);
    }
    const parameters = read(decode(query), { ...PAGE, charge: text });
    const disputed = found(charges, 'charge', required(parameters, 'charge')).id;
    return page(disputes, 'dispute', (dispute) => dispute.charge === disputed, parameters);
  };

  const invoiceRoute: Route = (method, id, query, path) => {
    if (method === 'POST' && id === 'create_preview') {
      return previewInvoice(read(decode(query), { customer: text, subscription: text }));
    }
    return byId((wanted) => found(invoices, 'invoice', wanted))(method, id, query, path);
  };

  const portalSessionRoute: Route = (method, id, query, path) => {
    if (method !== 'POST' || id) throw unrecognized(method, path);
    const parameters = read(decode(query), PORTAL_SESSION);
    const customer = required(parameters, 'customer');
    if (customers.get(customer)?.deleted !== false) throw noSuch('customer', customer);
    const configuration = required(parameters, 'configuration');
    if (!options.portal(configuration)) throw noSuch('configuration', configuration);
    const made = identify('bps');
    return {
      id: made,
      object: 'billing_portal.session',
      customer,
      configuration,
      return_url: parameters['return_url'] ?? null,
      url: `https://billing.stripe.test/${made}`,
    };
  };

  const discountRoute =
    (name: keyof typeof discounts.routes): Route =>
    (method, id, query, path) => {
      const answered = discounts.routes[name](method, id, query);
      if (answered === undefined) throw unrecognized(method, path);
      return answered;
    };

  const routes = new Map<string, Route>([
    ['customers', customerRoute],
    ['subscriptions', subscriptionRoute],
    ['checkout/sessions', sessionRoute],
    ['charges', chargeRoute],
    ['disputes', disputeRoute],
    ['invoices', invoiceRoute],
    ['payment_intents', byId(paymentIntent)],
    ['billing_portal/sessions', portalSessionRoute],
    ['coupons', discountRoute('coupons')],
    ['promotion_codes', discountRoute('promotion_codes')],
  ]);

  return { actions, routes };
}
