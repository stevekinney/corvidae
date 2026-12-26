/**
 * What Stripe tells billing. An event only says that something about a customer changed: it is
 * checked to be Stripe's, and then the account is read from Stripe again. Nothing is copied from it.
 */

import { Stripe } from 'stripe';
import type { BillingContext } from './billing.ts';
import { createCustomers } from './customers.ts';

/** The thin events an event destination has to send to the webhook route. */
export const webhookEventTypes: readonly string[] = Object.freeze(
  [
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed',
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'customer.subscription.paused',
    'customer.subscription.resumed',
    'customer.deleted',
    'invoice.paid',
    'invoice.payment_failed',
    'charge.succeeded',
    'charge.refunded',
    'charge.dispute.created',
    'charge.dispute.updated',
    'charge.dispute.closed',
  ].map((type) => `v1.${type}`),
);

const LIMIT = 256 * 1024;

/** The bytes of a body, or `undefined` once it is longer than the limit, leaving the rest. */
async function bytesOf(request: Request): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get('content-length')) > LIMIT) {
    await request.body?.cancel();
    return undefined;
  }
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMIT) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

interface Notification {
  object?: unknown;
  type?: unknown;
  related_object?: { id?: unknown } | null;
}

export function createWebhook(
  context: BillingContext,
  refresh: (accountId: string) => Promise<unknown>,
) {
  const { report, stripe, webhookSecret } = context;
  const { accountForCustomer } = createCustomers(context);
  const crypto = Stripe.createSubtleCryptoProvider();
  /** The refresh each account has running, and the one more that waits for it. */
  const refreshing = new Map<string, { running: Promise<unknown>; next?: Promise<unknown> }>();

  function start(accountId: string): Promise<unknown> {
    const entry: { running: Promise<unknown>; next?: Promise<unknown> } = {
      running: refresh(accountId),
    };
    refreshing.set(accountId, entry);
    const forget = () => {
      if (refreshing.get(accountId) === entry && !entry.next) refreshing.delete(accountId);
    };
    void entry.running.then(forget, forget);
    return entry.running;
  }

  /** A refresh of the account that begins after this call. */
  function refreshAfterNow(accountId: string): Promise<unknown> {
    const entry = refreshing.get(accountId);
    if (entry === undefined) return start(accountId);
    // One that is running may have read Stripe before the change, so one more follows it.
    const then = () => start(accountId);
    entry.next ??= entry.running.then(then, then);
    return entry.next;
  }

  /** The customer of what an event is about, read from Stripe. */
  async function customerOf(type: string, id: string): Promise<string | undefined> {
    const idOf = (value: string | { id: string } | null | undefined) =>
      typeof value === 'string' ? value : value?.id;
    if (type === 'v1.customer.deleted') return id;
    if (type.startsWith('v1.customer.subscription.')) {
      const { customer } = await stripe.subscriptions.retrieve(id);
      return idOf(customer);
    }
    if (type.startsWith('v1.checkout.session.')) {
      const { customer } = await stripe.checkout.sessions.retrieve(id);
      return idOf(customer);
    }
    if (type.startsWith('v1.invoice.')) {
      const { customer } = await stripe.invoices.retrieve(id);
      return idOf(customer);
    }
    let charge = id;
    if (type.startsWith('v1.charge.dispute.')) {
      const dispute = await stripe.disputes.retrieve(id);
      charge = idOf(dispute.charge)!;
    }
    const { customer } = await stripe.charges.retrieve(charge);
    return idOf(customer);
  }

  /** The status for a notification whose signature holds. */
  async function act({ type, related_object: related }: Notification): Promise<number> {
    if (typeof type !== 'string' || !webhookEventTypes.includes(type)) return 200;
    const id = related?.id;
    if (typeof id !== 'string' || !/^\w+$/.test(id)) return 200;
    let accountId: string | null = null;
    try {
      let customer: string | undefined;
      try {
        customer = await customerOf(type, id);
      } catch (error) {
        const gone =
          error instanceof Stripe.errors.StripeError && error.code === 'resource_missing';
        if (!gone) throw error;
      }
      if (!customer) return 200;
      accountId = await accountForCustomer(customer);
      if (accountId === null) return 200;
      await refreshAfterNow(accountId);
      return 200;
    } catch {
      report(
        'refresh-failed',
        'An event could not be acted on, so Stripe has to send it again.',
        accountId ?? undefined,
      );
      return 500;
    }
  }

  /** The status for a request to the webhook route. */
  return async function receive(request: Request): Promise<number> {
    const signature = request.headers.get('stripe-signature');
    let payload: string;
    try {
      const bytes = await bytesOf(request);
      if (bytes === undefined) return 413;
      if (signature === null) return 400;
      // Exactly the bytes that were signed: nothing replaced, and a byte order mark kept.
      payload = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      await stripe.webhooks.signature!.verifyHeaderAsync(
        payload,
        signature,
        webhookSecret,
        Stripe.webhooks.DEFAULT_TOLERANCE,
        crypto,
      );
    } catch {
      return 400;
    }
    let event: Notification | null = null;
    try {
      event = JSON.parse(payload) as Notification | null;
    } catch {
      // Signed by Stripe and not JSON: reported below with any other that is not thin.
    }
    if (event?.object !== 'v2.core.event') {
      report(
        'webhook-misconfigured',
        'An event that is not a thin one reached the webhook. Send it thin events.',
      );
      return 400;
    }
    return act(event);
  };
}
