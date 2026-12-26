/**
 * A test account for the sandbox script: the stand-in, with what only Stripe does answered here by
 * calling the stand-in's actions. It shows the script runs, compares and cleans up; only the run
 * against Stripe itself shows that Stripe behaves this way.
 */

import { clientFor } from '../src/push.test-support.ts';
import { createStripeStandIn } from '../src/testing.ts';

const DAY = 24 * 60 * 60;

/** A payment as `payment_pages/<session>/confirm` started it. */
interface Payment {
  session: string;
  charge: string;
  invoice: string | undefined;
  status: string;
  /** What the bank will say, for a slow payment. */
  outcome: 'succeeded' | 'failed';
}

interface Subscribed {
  clock: string;
  cardFails: boolean;
  failedAt: number | undefined;
}

export function sandboxAccount() {
  let frozen: number | undefined;
  const standIn = createStripeStandIn({
    now: () => (frozen === undefined ? Date.now() : frozen * 1000),
  });
  const stripe = clientFor(standIn.fetch);
  const calls: string[] = [];
  let oldPrice = '';
  let count = 0;
  const methods = new Map<string, string>();
  /** The methods made with a name and an email address, which Stripe confirms no other with. */
  const billed = new Set<string>();
  const payments = new Map<string, Payment>();
  /** The code typed on each session's page. */
  const typed = new Map<string, string>();
  const clockOfCustomer = new Map<string, string>();
  const subscribed = new Map<string, Subscribed>();
  const sessions = new Map<string, { customer: string; mode: string }>();

  async function subscriptionOf(id: string) {
    for (const [customer] of clockOfCustomer) {
      const { data } = await stripe.subscriptions.list({ customer, status: 'all' });
      const found = data.find((subscription) => subscription.id === id);
      if (found) return found;
    }
    throw new Error(`No subscription ${id}`);
  }

  /** Does what falls due on a clock: renewals, the end of a plan, and Stripe giving up. */
  async function advance(clock: string, to: number) {
    frozen = to;
    for (const [id, state] of subscribed) {
      if (state.clock !== clock) continue;
      const subscription = await subscriptionOf(id);
      if (subscription.status === 'canceled') continue;
      const due = to >= subscription.items.data[0]!.current_period_end;
      if (state.failedAt !== undefined) {
        if (to - state.failedAt >= 14 * DAY) standIn.endSubscription(id);
      } else if (due && subscription.cancel_at_period_end) {
        standIn.endSubscription(id);
      } else if (due && state.cardFails) {
        state.failedAt = to;
        standIn.failSubscription(id);
      }
    }
  }

  async function confirm(session: string, method: string) {
    const { customer, mode } = sessions.get(session)!;
    const kind = methods.get(method)!;
    const bank = kind.startsWith('000');
    const code = typed.get(session);
    const done = standIn.completeSession(session, {
      payment: bank ? 'processing' : 'paid',
      ...(code === undefined ? {} : { promotionCode: code }),
    });
    let intent = `pi_of_${session}`;
    if (mode === 'payment') {
      const { data } = await stripe.checkout.sessions.list({ customer });
      // A free session has no intent.
      intent = (data.find(({ id }) => id === session)!.payment_intent as string | null) ?? intent;
    }
    payments.set(intent, {
      session,
      charge: done.charge,
      invoice: done.invoice,
      status: bank ? 'requires_action' : 'succeeded',
      outcome: kind === '000123456789' ? 'succeeded' : 'failed',
    });
    const clock = clockOfCustomer.get(customer);
    if (clock && done.subscription) {
      subscribed.set(done.subscription, { clock, cardFails: false, failedAt: undefined });
    }
    if (kind === 'tok_createDispute') standIn.openDispute(done.charge);
  }

  /** The body of an answer, or a promise of it. */
  type Answer = (id: string, body: URLSearchParams, query: URLSearchParams) => unknown;

  /** What the stand-in does not answer, by method and path with `*` for an id. */
  const routes: Record<string, Answer> = {
    'POST /v1/subscriptions': (_, body) => {
      oldPrice = body.get('items[0][price]')!;
      return oldSubscription();
    },
    'GET /v1/subscriptions/sub_1': () => oldSubscription(),
    'DELETE /v1/subscriptions/sub_1': () => oldSubscription(),
    'POST /v1/subscriptions/*': (id, body) => {
      const card = body.get('default_payment_method');
      if (card !== null) subscribed.get(id)!.cardFails = methods.get(card) === 'fails';
      if (body.get('cancel_at_period_end') === 'true') {
        standIn.endSubscription(id, { atPeriodEnd: true });
      }
      return { id };
    },
    'POST /v1/payment_methods': (_, body) => {
      const id = `pm_${++count}`;
      methods.set(id, body.get('card[token]') ?? body.get('us_bank_account[account_number]')!);
      if (body.has('billing_details[name]') && body.has('billing_details[email]')) billed.add(id);
      return { id };
    },
    'POST /v1/payment_methods/*/attach': (card) => {
      const id = `pm_${++count}`;
      methods.set(id, card === 'pm_card_chargeCustomerFail' ? 'fails' : 'pays');
      return { id };
    },
    'POST /v1/payment_pages/*/confirm': async (session, body) => {
      const method = body.get('payment_method')!;
      if (!billed.has(method)) {
        const error = { type: 'invalid_request_error', message: 'Billing details are required.' };
        return Response.json({ error }, { status: 400 });
      }
      await confirm(session, method);
      return { id: session };
    },
    'POST /v1/payment_pages/*': (session, body) => {
      typed.set(session, body.get('promotion_code')!);
      return { id: session };
    },
    'GET /v1/payment_intents/*': (id) => {
      const { status, charge } = payments.get(id)!;
      return { id, status, latest_charge: charge };
    },
    'POST /v1/payment_intents/*/verify_microdeposits': (id) => {
      const payment = payments.get(id)!;
      standIn.settlePayment(payment.session, payment.outcome);
      payment.status = payment.outcome === 'succeeded' ? 'succeeded' : 'requires_payment_method';
      return { id };
    },
    'GET /v1/invoice_payments': (_, __, query) => {
      const invoice = query.get('invoice');
      const [intent] = [...payments].find(([, payment]) => payment.invoice === invoice)!;
      return { data: [{ payment: { type: 'payment_intent', payment_intent: intent } }] };
    },
    'GET /v1/invoices': (_, __, query) => ({
      data: [{ id: `renewal_of_${query.get('subscription')!}` }],
    }),
    'POST /v1/invoices/*/pay': (invoice) => {
      const subscription = invoice.slice('renewal_of_'.length);
      standIn.setSubscriptionStatus(subscription, 'active');
      subscribed.get(subscription)!.failedAt = undefined;
      return { id: invoice };
    },
    'POST /v1/disputes/*': (id) => {
      standIn.settleDispute(id, 'won');
      return { id };
    },
    'POST /v1/refunds': (_, body) => {
      standIn.refund(body.get('charge')!);
      return { id: `re_${++count}` };
    },
    'POST /v1/test_helpers/test_clocks': (_, body) => {
      frozen = Number(body.get('frozen_time'));
      return { id: `clock_${++count}`, status: 'ready' };
    },
    'POST /v1/test_helpers/test_clocks/*/advance': async (clock, body) => {
      await advance(clock, Number(body.get('frozen_time')));
      return { id: clock, status: 'advancing' };
    },
    'GET /v1/test_helpers/test_clocks/*': (id) => ({ id, status: 'ready' }),
    'DELETE /v1/test_helpers/test_clocks/*': (id) => ({ id, deleted: true }),
    'DELETE /v2/core/event_destinations/*': (id) => ({ id }),
  };

  const oldSubscription = () => ({
    id: 'sub_1',
    status: 'active',
    items: { data: [{ price: { id: oldPrice, unit_amount: 1200 } }] },
  });

  function route(method: string, pathname: string): [Answer, string] | undefined {
    for (const [pattern, answer] of Object.entries(routes)) {
      const [verb, path] = pattern.split(' ') as [string, string];
      if (verb !== method) continue;
      const match = new RegExp(`^${path.replace('*', '([^/]+)')}$`).exec(pathname);
      if (match) return [answer, match[1] ?? ''];
    }
    return undefined;
  }

  const fetch: typeof standIn.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    calls.push(`${request.method} ${pathname}`);
    // Stripe's newer API takes JSON rather than a form.
    if (request.method === 'POST' && pathname === '/v2/core/event_destinations') {
      const { enabled_events } = (await request.clone().json()) as { enabled_events: string[] };
      return Response.json({ id: 'ed_1', enabled_events });
    }
    const found = route(request.method, pathname);
    if (found) {
      const [answer, id] = found;
      const body = new URLSearchParams(await request.clone().text());
      const answered = await answer(id, body, searchParams);
      return answered instanceof Response ? answered : Response.json(answered);
    }
    if (request.method === 'POST' && pathname === '/v1/customers') {
      // The stand-in has no clocks, so it is not told of one.
      const body = new URLSearchParams(await request.text());
      const clock = body.get('test_clock');
      body.delete('test_clock');
      const headers = new Headers(request.headers);
      headers.delete('content-length');
      const made = await standIn.fetch(request.url, {
        method: 'POST',
        headers,
        body: body.toString(),
      });
      if (clock !== null) {
        const { id } = (await made.clone().json()) as { id: string };
        clockOfCustomer.set(id, clock);
      }
      return made;
    }
    const response = await standIn.fetch(request.clone());
    if (request.method === 'POST' && pathname === '/v1/checkout/sessions' && response.ok) {
      const { id, customer, mode } = (await response.clone().json()) as {
        id: string;
        customer: string;
        mode: string;
      };
      sessions.set(id, { customer, mode });
    }
    return response;
  };

  return { standIn, calls, fetch };
}
