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
/** How long a body may take to arrive. */
const BODY_TIMEOUT = 10_000;

/**
 * The bytes of a body, or the status that refuses it: 413 once it is longer than the limit, or 408
 * once it has taken too long, leaving the rest unread.
 */
async function bytesOf(request: Request): Promise<Uint8Array | 408 | 413> {
  if (Number(request.headers.get('content-length')) > LIMIT) {
    // Not waited for either: nothing promises that it settles.
    void request.body?.cancel().catch(() => {});
    return 413;
  }
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const late = Promise.withResolvers<'late'>();
  const timer = setTimeout(() => late.resolve('late'), BODY_TIMEOUT);
  /** Not waited for, since a sender that has stopped can keep it from settling. */
  const abandon = () => void reader.cancel().catch(() => {});
  try {
    for (;;) {
      const step = await Promise.race([reader.read(), late.promise]);
      if (step === 'late') {
        abandon();
        return 408;
      }
      if (step.done) break;
      size += step.value.byteLength;
      if (size > LIMIT) {
        abandon();
        return 413;
      }
      chunks.push(step.value);
    }
  } finally {
    clearTimeout(timer);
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
  refresh: (accountId: string, onSaved: () => void) => Promise<unknown>,
) {
  const { report, stripe, webhookSecret } = context;
  const { accountForCustomer } = createCustomers(context);
  const crypto = Stripe.createSubtleCryptoProvider();
  /**
   * The read each account has under way, and the one more refresh that waits for it to be saved.
   * `onPurchase` runs after that, and is not waited for by the next one.
   */
  const refreshing = new Map<string, { reading: Promise<void>; next?: Promise<unknown> }>();

  function start(accountId: string): Promise<unknown> {
    const saved = Promise.withResolvers<void>();
    const done = refresh(accountId, saved.resolve);
    // A refresh that saves nothing, or rejects, has finished its read too.
    void done.then(
      () => saved.resolve(),
      () => saved.resolve(),
    );
    const entry: { reading: Promise<void>; next?: Promise<unknown> } = { reading: saved.promise };
    refreshing.set(accountId, entry);
    const forget = () => {
      if (refreshing.get(accountId) === entry && !entry.next) refreshing.delete(accountId);
    };
    void entry.reading.then(forget);
    return done;
  }

  /** A refresh of the account that begins after this call. */
  function refreshAfterNow(accountId: string): Promise<unknown> {
    const entry = refreshing.get(accountId);
    if (entry === undefined) return start(accountId);
    // One that is running may have read Stripe before the change, so one more follows it.
    entry.next ??= entry.reading.then(() => start(accountId));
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
    // Refused before anything of the body is read.
    if (signature === null) return 400;
    let payload: string;
    try {
      const bytes = await bytesOf(request);
      if (typeof bytes === 'number') return bytes;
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
