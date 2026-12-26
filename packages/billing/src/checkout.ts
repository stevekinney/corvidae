/**
 * Starting a checkout, so that an account has at most one that can be paid.
 *
 * A checkout is saved with its idempotency key before Stripe is asked for its session, and another
 * replaces it only after its session is settled: expired, or found paid. So the one saved last
 * wins, and a press that stops partway is finished by the next one, which sends the same key.
 *
 * The package does not export this: the checkout route and closing an account call it.
 */

import { Stripe } from 'stripe';
import type { BillingContext } from './billing.ts';
import type { Price } from './catalog.ts';
import { createCustomers, RESEND_FOR } from './customers.ts';
import { namesAccount, type Reading } from './facts.ts';
import { isClosed, type AccountRecord, type CheckoutState } from './records.ts';
import { productNameOfPrice, productOf, subscriptionsOf, summarize } from './summary.ts';

const INTEGRATION_IDENTIFIER = 'lostgradient-billing-qmzktwrv';
/** How often a key another request is using is tried again. */
const IN_USE_RETRIES = 5;
const IN_USE_PAUSE = 100;
/** How often one press reads the record again before it gives up. */
const TURNS = 8;

/** The `billing` outcomes a press can send a person back with. */
type PressOutcome = 'processing' | 'owned' | 'disputed' | 'failed';

/** Where a press ends: Stripe's checkout, its portal for a customer, or back. */
export type Pressed = { url: string } | { portal: string } | { back: PressOutcome };

/** The price of the catalog with a name such as `pro.monthly`, and its product. */
export function catalogPrice(context: BillingContext, name: string) {
  const [productName, priceName, extra] = name.split('.');
  const product = productOf(context.catalog, productName!);
  if (product === undefined || priceName === undefined || extra !== undefined) return undefined;
  const prices = product.prices as Readonly<Record<string, Price>>;
  if (!Object.hasOwn(prices, priceName)) return undefined;
  return { product, price: prices[priceName]! };
}

const isMissing = (error: unknown): boolean =>
  error instanceof Stripe.errors.StripeError && error.code === 'resource_missing';

const isInUse = (error: unknown): boolean =>
  error instanceof Stripe.errors.StripeError && error.code === 'idempotency_key_in_use';

/** An answer that the same key would be given again, so the key is spent. */
const isSpent = (error: unknown): boolean =>
  error instanceof Stripe.errors.StripeError &&
  (error.statusCode === 400 || error.statusCode === 500);

/** The record with `changes` put in its checkout, if it is still the one with this key. */
function withCheckout(
  record: AccountRecord,
  key: string,
  changes: Partial<CheckoutState>,
): AccountRecord | undefined {
  const { checkout } = record;
  if (checkout?.idempotencyKey !== key) return undefined;
  return { ...record, checkout: { ...checkout, ...changes } };
}

/** Sends, learns and ends the Checkout Sessions of saved checkouts. */
export function createSettlement(context: BillingContext) {
  const { catalog, now, pause, site, store, stripe } = context;
  const { application, seller } = catalog;

  /**
   * What Stripe is asked for. It comes from the saved checkout and the settings alone, because a
   * key is sent again only with exactly the same parameters.
   */
  function parameters(
    accountId: string,
    checkout: CheckoutState,
    interval: Price['interval'],
  ): Stripe.Checkout.SessionCreateParams {
    const metadata = { application, account: accountId, price: checkout.price };
    const way = `${site.origin}${site.basePath === '/' ? '' : site.basePath}/return`;
    return {
      customer: checkout.customer,
      mode: interval === 'once' ? 'payment' : 'subscription',
      line_items: [{ price: checkout.stripePrice, quantity: 1 }],
      metadata,
      ...(interval === 'once' ? {} : { subscription_data: { metadata } }),
      success_url: `${way}?session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${way}?cancelled=1`,
      integration_identifier: INTEGRATION_IDENTIFIER,
      ...(seller === 'stripe' ? { managed_payments: { enabled: true } } : {}),
      ...(site.promotionCodes ? { allow_promotion_codes: true } : {}),
    };
  }

  /** Sends a checkout's key, waiting while another request is using it. */
  async function send(accountId: string, checkout: CheckoutState, interval: Price['interval']) {
    for (let retry = 0; ; retry += 1) {
      try {
        const made = await stripe.checkout.sessions.create(
          parameters(accountId, checkout, interval),
          { idempotencyKey: checkout.idempotencyKey },
        );
        return made.id;
      } catch (error) {
        if (!isInUse(error) || retry === IN_USE_RETRIES) throw error;
        await pause(IN_USE_PAUSE * 2 ** retry);
      }
    }
  }

  /** Ends a session, and says whether it had already been paid for. */
  async function expire(session: string): Promise<'expired' | 'complete'> {
    try {
      await stripe.checkout.sessions.expire(session);
      return 'expired';
    } catch (error) {
      if (isMissing(error)) return 'expired';
      // Only an open session can be expired, so its own status says why this failed.
      const { status } = await stripe.checkout.sessions.retrieve(session);
      if (status === 'open') throw error;
      return status === 'complete' ? 'complete' : 'expired';
    }
  }

  /**
   * Expires every open session this application has for a customer, but not one that names another
   * account, which a customer that changed hands can have.
   */
  async function expireOpen(customer: string, accountId: string): Promise<void> {
    try {
      for await (const session of stripe.checkout.sessions.list({ customer, limit: 100 })) {
        if (session.status !== 'open') continue;
        const { application: from, account: owner = accountId } = session.metadata ?? {};
        if (from === application && owner === accountId) await expire(session.id);
      }
    } catch (error) {
      // A deleted customer's sessions cannot be listed.
      if (!isMissing(error)) throw error;
    }
  }

  /**
   * The session of a checkout saved without one, found by sending its key again, which also covers
   * one still being made. A key that cannot be sent again leaves `undefined`, once every open
   * session it could have made is expired.
   */
  async function learn(accountId: string, checkout: CheckoutState): Promise<string | undefined> {
    const interval = catalogPrice(context, checkout.price)?.price.interval;
    if (interval !== undefined && now() - checkout.startedAt < RESEND_FOR) {
      try {
        return await send(accountId, checkout, interval);
      } catch (error) {
        if (!isSpent(error)) throw error;
      }
    }
    await expireOpen(checkout.customer, accountId);
    return undefined;
  }

  /** Saves what was learned, if its checkout is still the account's and it is open. */
  function keep(accountId: string, key: string, changes: Partial<CheckoutState>) {
    return store.update(accountId, (record) => {
      const changed = isClosed(record) ? undefined : withCheckout(record, key, changes);
      return changed ? { record: changed, result: true } : { result: false };
    });
  }

  /**
   * Ends a saved checkout, so that nothing can be paid for it. `refresh` means Stripe may hold a
   * payment that has not been read.
   */
  async function settle(accountId: string, checkout: CheckoutState) {
    let { session } = checkout;
    if (session === null) {
      session = (await learn(accountId, checkout)) ?? null;
      if (session === null) return 'refresh';
      // Saved so that the session of a deleted customer can still be read by its id. A closed
      // account saves no session.
      await keep(accountId, checkout.idempotencyKey, { session });
    }
    return (await expire(session)) === 'complete' ? 'refresh' : 'ended';
  }

  return { send, expire, expireOpen, keep, learn, settle };
}

/** The checkout route's part that decides and makes a checkout. */
export function createCheckout(
  context: BillingContext,
  refresh: (accountId: string, onSaved?: (reading: Reading) => void) => Promise<unknown>,
) {
  const { catalog, now, report, store, stripe } = context;
  const { application } = catalog;
  const { ensureCustomer } = createCustomers(context);
  const { send, expire, keep, learn, settle } = createSettlement(context);

  /** What the account already has that stands in the way of a price: the first rule that matches. */
  function standing(record: AccountRecord, name: string): Pressed | undefined {
    if (catalogPrice(context, name)!.price.interval !== 'once') {
      const live = subscriptionsOf(record, now()).filter(({ status }) => status !== 'ended');
      if (live.some(({ status }) => status === 'processing')) return { back: 'processing' };
      return live[0] === undefined ? undefined : { portal: live[0].subscription.customer };
    }
    const product = productNameOfPrice(name);
    const held = summarize(record, catalog, now())
      .purchases.filter((purchase) => purchase.product === product)
      .map(({ status }) => status);
    const found = (['owned', 'processing', 'disputed'] as const).find((status) =>
      held.includes(status),
    );
    return found === undefined ? undefined : { back: found };
  }

  /** Stripe's price for a name, which has to be what the catalog asks. */
  async function stripePrice(accountId: string, name: string): Promise<string> {
    const { price } = catalogPrice(context, name)!;
    const lookupKey = `${application}.${name}`;
    const { data } = await stripe.prices.list({ lookup_keys: [lookupKey] });
    const found = data[0];
    const recurring = found?.recurring ?? null;
    const sameInterval =
      price.interval === 'once'
        ? recurring === null
        : recurring?.interval === (price.interval === 'monthly' ? 'month' : 'year') &&
          recurring.interval_count === 1;
    if (
      !found?.active ||
      found.metadata['application'] !== application ||
      found.unit_amount !== price.amount ||
      found.currency !== catalog.currency ||
      !sameInterval
    ) {
      throw report(
        'catalog-not-pushed',
        `Stripe's price ${lookupKey} is missing or differs from the catalog. Run billing push.`,
        accountId,
      );
    }
    return found.id;
  }

  /**
   * Where a press whose session Stripe has made goes: to it if it is open and its checkout is
   * still the account's, which `changes` are then saved in.
   */
  async function arrive(
    accountId: string,
    key: string,
    session: string,
    changes: Partial<CheckoutState>,
  ): Promise<Pressed | 'complete' | 'expired'> {
    if (!(await keep(accountId, key, { session, ...changes }))) {
      await expire(session);
      return { back: 'failed' };
    }
    // Stripe can answer a repeated request with an old answer, so the session is read again.
    const { status, url } = await stripe.checkout.sessions.retrieve(session);
    if (status === 'open' && url !== null) return { url };
    return status === 'complete' ? 'complete' : 'expired';
  }

  /** Joins the checkout already saved for the same price and customer. */
  async function join(accountId: string, saved: CheckoutState, returnTo: string) {
    const session = saved.session ?? (await learn(accountId, saved));
    if (session === undefined) return 'expired';
    // Read first, so that the way back of a session that is over is left as it was.
    const { status } = await stripe.checkout.sessions.retrieve(session);
    if (status !== 'open') return status === 'complete' ? 'complete' : 'expired';
    return arrive(accountId, saved.idempotencyKey, session, { returnTo });
  }

  async function press(
    account: { id: string; email?: string },
    name: string,
    returnTo: string,
  ): Promise<Pressed> {
    const { id: accountId } = account;
    /**
     * Each key with the session known for it then, whose session can no longer be paid or was
     * paid and has been read. A session learned later is settled in its turn.
     */
    const settled = new Set<string>();
    const settlementOf = (key: string, session: string | null) => `${key} ${session}`;
    /** The key this press saved, which another press replacing it means this one lost. */
    let mine: string | undefined;
    let price: string | undefined;
    let foreign = false;
    await refresh(accountId, (reading) => {
      foreign = reading.foreign.length > 0;
    });
    // Its subscriptions are not read, so a sale could be a second one of what is being charged.
    if (foreign) return { back: 'failed' };
    for (let turn = 0; turn < TURNS; turn += 1) {
      const loaded = await store.load(accountId);
      const { record } = loaded;
      if (isClosed(record)) return { back: 'failed' };
      const blocked = standing(record, name);
      if (blocked !== undefined) return blocked;
      const saved = record.checkout ?? null;
      if (mine !== undefined && saved?.idempotencyKey !== mine) return { back: 'failed' };
      const customer = record.customers.find(({ deleted }) => !deleted)?.id;
      if (customer === undefined) {
        await ensureCustomer(account);
        continue;
      }
      price ??= await stripePrice(accountId, name);

      const settlement = saved && settlementOf(saved.idempotencyKey, saved.session);
      if (saved !== null && !settled.has(settlement!)) {
        // A session already read is complete, so there is nothing to settle.
        if (record.facts?.sessions.some(({ id }) => id === saved.session)) {
          settled.add(settlement!);
        } else if (saved.stripePrice === price && saved.customer === customer) {
          const joined = await join(accountId, saved, returnTo);
          if (typeof joined !== 'string') return joined;
          settled.add(settlement!);
          await refresh(accountId);
        } else {
          const ended = await settle(accountId, saved);
          settled.add(settlement!);
          if (ended === 'refresh') await refresh(accountId);
        }
        continue;
      }

      const checkout: CheckoutState = {
        price: name,
        stripePrice: price,
        customer,
        idempotencyKey: crypto.randomUUID(),
        startedAt: now(),
        returnTo,
        session: null,
      };
      if (!(await store.save(accountId, loaded, { ...record, checkout }))) continue;
      mine = checkout.idempotencyKey;
      const interval = catalogPrice(context, name)!.price.interval;
      const session = await send(accountId, checkout, interval);
      // Only the session is saved: a press that joined since has the newer way back.
      const arrived = await arrive(accountId, mine, session, {});
      if (arrived === 'expired') return { back: 'failed' };
      if (arrived !== 'complete') return arrived;
      settled.add(settlementOf(mine, session));
      await refresh(accountId);
    }
    report('checkout-failed', 'The account kept changing, so no checkout was started.', accountId);
    return { back: 'failed' };
  }

  /** A page of the application's own customer portal, which leads back to `returnUrl`. */
  async function portal(customer: string, returnUrl: string): Promise<string> {
    let configuration: string | undefined;
    const listed = stripe.billingPortal.configurations.list({ active: true, limit: 100 });
    for await (const { id, metadata } of listed) {
      if (metadata?.['application'] !== application) continue;
      configuration = id;
      break;
    }
    if (configuration === undefined) {
      throw new Error('The application has no portal configuration. Run billing push.');
    }
    const session = await stripe.billingPortal.sessions.create({
      customer,
      configuration,
      return_url: returnUrl,
    });
    return session.url;
  }

  /** The session of an id, if it is this application's and this account's. */
  async function sessionOf(accountId: string, id: string) {
    if (!/^\w+$/.test(id)) return undefined;
    try {
      const session = await stripe.checkout.sessions.retrieve(id);
      return namesAccount(session.metadata, application, accountId) ? session : undefined;
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  return { press, portal, sessionOf };
}
