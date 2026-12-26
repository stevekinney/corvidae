/**
 * What an account has paid for. `refresh` reads Stripe and saves what it says; `has` and `summary`
 * read what was saved and work out features from the catalog each time they are asked.
 */

import type { Storage } from '@lostgradient/storage';
import { Stripe } from 'stripe';
import { defineCatalog, type Catalog, type Product } from './catalog.ts';
import { cancelSubscriptions, createClosing } from './close-account.ts';
import { BillingError, reporterFor } from './errors.ts';
import { readStripe, unrecognized, type Reading, type SessionRead } from './facts.ts';
import { createGrants, type GrantRequest } from './grants.ts';
import {
  assertAccountId,
  createStore,
  isClosed,
  recordKeys,
  WRITE_ATTEMPTS,
  type AccountRecord,
  type ChargeFact,
  type HookState,
} from './records.ts';
import { checkSite, createRoutes, type BillingService, type Site } from './routes.ts';
import { refreshStale, type RefreshStaleResult } from './stale.ts';
import {
  productNameOfPrice,
  purchaseStatus,
  subscriptionsOf,
  summarize,
  type BillingSummary,
  type GrantState,
} from './summary.ts';

/** A paid Checkout Session, as `onPurchase` is told of it. */
export interface Purchase {
  /** The account that bought. */
  accountId: string;
  /** The id of the Checkout Session, the same each time one purchase is told of. */
  purchaseId: string;
  /** The product's name in the catalog, such as `pro`. */
  product: string;
  /** The price's name when it was bought, such as `pro.monthly`. */
  price: string;
}

/** Options of `createBilling`. */
export interface BillingOptions<Feature extends string = string> {
  /** What the application sells, as `defineCatalog` returns it. */
  catalog: Catalog<Feature, Readonly<Record<string, Product<Feature>>>>;
  /** Where billing keeps what it knows. It must support `conditionalBatch`. */
  storage: Storage;
  /** The application's address: exactly an HTTPS origin, or an HTTP loopback one. */
  origin: string;
  /** The path the routes are served under. `/billing` unless given. */
  basePath?: string;
  /** Who a request is from, or `null` when nobody is signed in. */
  account: Site['account'];
  /**
   * A path on the same origin where someone signs in. It gets `returnTo` as a query parameter.
   * Without it, a request with no account is answered 401.
   */
  signInPage?: string;
  /** Whether Stripe's checkout has a field for a promotion code. `true` unless given. */
  promotionCodes?: boolean;
  /** How to reach the application's Stripe account. */
  stripe: {
    /** A Stripe secret or restricted key, test or live. */
    secretKey: string;
    /** The signing secret of the event destination that sends to the webhook route. */
    webhookSecret: string;
    /** Replaces the network, for tests. */
    fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  };
  /**
   * Told of each paid Checkout Session at least once, and never of a renewal or a plan switch. A
   * call that throws is made again by the next `refresh`. Within one process, whatever finds a
   * call running for a purchase waits for it instead of making another. Telling of a purchase,
   * reading and saving included, is waited for 60 seconds: what is unfinished then is reported,
   * and the next `refresh` tries again, while a call that had begun goes on. Two processes can
   * both call too, so make it safe to repeat for one `purchaseId`. Don't call `refresh` for the
   * same account from inside it.
   */
  onPurchase?: (purchase: Purchase) => void | Promise<void>;
  /** Told of what went wrong, whether or not the call rejects. It can change no result. */
  onError?: (error: BillingError) => void;
  /** The time in milliseconds. `Date.now` unless given. */
  now?: () => number;
}

/** The routes billing serves, and what an application asks about what its accounts paid for. */
export interface Billing<Feature extends string = string> extends BillingService {
  /** Reads Stripe for the account, saves what it says and returns it. */
  refresh(accountId: string): Promise<BillingSummary<Feature>>;
  /** Whether the account has the feature, from what was last saved. */
  has(accountId: string, feature: Feature): Promise<boolean>;
  /** Everything the account has, from what was last saved. */
  summary(accountId: string): Promise<BillingSummary<Feature>>;
  /** Gives the account a feature without a purchase. */
  grant(accountId: string, request: GrantRequest<Feature>): Promise<GrantState>;
  /** Takes a grant away, and says whether there was one. */
  removeGrant(accountId: string, grantId: string): Promise<boolean>;
  /**
   * Closes an account for good: it has no features or grants, can start no checkout, and its
   * subscriptions are canceled at once, with no refund and no last invoice. One Stripe refuses
   * to cancel does not stop the others, and the call rejects once all have been tried. Run it
   * again if it rejects, but not after `foreign-object`, which needs a person: it keeps rejecting
   * until the customer's metadata is repaired in Stripe or the customer is deleted there. The
   * account's invoices stay reachable through the portal.
   *
   * A call to `onPurchase` that had begun when the account closed can still run or finish
   * afterwards, for a purchase that was really paid, so the application's hook should check that
   * its own account still exists.
   */
  closeAccount(accountId: string): Promise<void>;
  /**
   * Refreshes the accounts tried longest ago, at most `limit` of them. Call it from a schedule to
   * put right what a missed webhook left wrong.
   *
   * Only an account last tried before `before`, a time in milliseconds, is tried, and `more` says
   * whether one remains. It is the time the call began unless given, and never later than that.
   * To go through every account, set it once ahead of the loop.
   */
  refreshStale(options: { limit: number; before?: number }): Promise<RefreshStaleResult>;
}

const KEY = /^(?:sk|rk)_(test|live)_/;
const WEBHOOK_SECRET = /^whsec_.{16}/s;

/**
 * What every part of billing works with, checked and copied from the options.
 *
 * @internal The package does not export it.
 */
export function billingContext<Feature extends string>(
  options: BillingOptions<Feature>,
  { pause = wait }: { pause?: (milliseconds: number) => Promise<void> } = {},
) {
  const { storage, onError, onPurchase, now = Date.now } = options;
  const { secretKey, webhookSecret, fetch } = options.stripe;
  const catalog = defineCatalog(options.catalog);
  if (!storage.conditionalBatch || !storage.capabilities().conditionalBatch) {
    throw new BillingError('invalid-input', 'Billing needs storage with conditionalBatch.');
  }
  const mode = KEY.exec(secretKey)?.[1];
  if (mode !== 'test' && mode !== 'live') {
    throw new BillingError(
      'invalid-input',
      'The Stripe key must start with sk_test_, rk_test_, sk_live_ or rk_live_.',
    );
  }
  if (typeof webhookSecret !== 'string' || !WEBHOOK_SECRET.test(webhookSecret)) {
    throw new BillingError(
      'invalid-input',
      'The webhook secret must start with whsec_ and have at least 16 characters after it.',
    );
  }
  const report = reporterFor(onError);
  const client = (limits: { timeout?: number; maxNetworkRetries?: number }) =>
    new Stripe(secretKey, {
      apiVersion: Stripe.API_VERSION,
      telemetry: false,
      // `fetch` in workerd too, where the SDK's default client may not be.
      httpClient: Stripe.createFetchHttpClient(fetch as typeof globalThis.fetch | undefined),
      ...limits,
    });
  return {
    catalog,
    report,
    onPurchase,
    /** The `onPurchase` calls running now, by purchase and account. */
    telling: new Map<string, Promise<void>>(),
    pause,
    webhookSecret,
    site: checkSite(options),
    now: () => Math.floor(now()),
    store: createStore(storage, recordKeys(catalog.application, mode), report),
    stripe: client({}),
    /** For a person who is waiting: one try of each request, given up on after ten seconds. */
    routeStripe: client({ timeout: ROUTE_TIMEOUT, maxNetworkRetries: 0 }),
  };
}

const ROUTE_TIMEOUT = 10_000;

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export type BillingContext<Feature extends string = string> = ReturnType<
  typeof billingContext<Feature>
>;

const readNumberOf = (record: AccountRecord): number => record.facts?.readNumber ?? 0;

const isPaid = (session: SessionRead): boolean => {
  if (session.subscription !== null) return session.firstInvoice?.paid === true;
  // With no charge and a total of nothing, nothing had to be paid.
  return session.charge === null ? session.total === 0 : session.charge.status === 'succeeded';
};

/**
 * A purchase that starts waiting for `onPurchase` waits until it has been told of. One refunded in
 * full or lost to a dispute before then is not due, since nothing is owed for it, until it is owned
 * again. With no `onPurchase` set, a purchase paid now is done, so a hook added later is not told of
 * it.
 */
function hookState(
  before: HookState | undefined,
  session: SessionRead,
  hooked: boolean,
): HookState {
  if (before === 'done') return before;
  if (session.subscription === null && purchaseStatus(session) === 'refunded') {
    return hooked ? 'not-due' : 'done';
  }
  if (before === 'waiting') return before;
  if (!isPaid(session)) return 'not-due';
  return hooked ? 'waiting' : 'done';
}

/**
 * A saved fact with what was read put over it, so that a field it has and the read does not is
 * kept. A fact of another id starts fresh.
 */
function over<Read extends { id: string }>(saved: Read | null | undefined, read: Read): Read;
function over<Read extends { id: string }>(
  saved: Read | null | undefined,
  read: Read | null,
): Read | null;
function over<Read extends { id: string }>(
  saved: Read | null | undefined,
  read: Read | null,
): Read | null {
  return read !== null && saved?.id === read.id ? { ...saved, ...read } : read;
}

function chargeOver(saved: ChargeFact | null | undefined, read: ChargeFact | null) {
  const charge = over(saved, read);
  if (charge === null) return null;
  // A dispute is its own id's, whichever charge object it came back in.
  const disputes = new Map(saved?.disputes.map((dispute) => [dispute.id, dispute]));
  return {
    ...charge,
    disputes: charge.disputes.map((dispute) => over(disputes.get(dispute.id), dispute)),
  };
}

/**
 * The record with what was read put in it. Everything `refresh` does not own is kept, including
 * what another caller changed while Stripe was being read.
 */
function withReading(
  record: AccountRecord,
  reading: Reading,
  startedAt: number,
  hooked: boolean,
): AccountRecord {
  const { facts } = record;
  const subscriptions = new Map(facts?.subscriptions.map((entry) => [entry.id, entry]));
  const sessions = new Map(facts?.sessions.map((entry) => [entry.id, entry]));
  return {
    ...record,
    customers: record.customers.map((customer) =>
      reading.deleted.has(customer.id) ? { ...customer, deleted: true } : customer,
    ),
    attemptedAt: startedAt,
    facts: {
      ...facts,
      readNumber: readNumberOf(record) + 1,
      readStartedAt: startedAt,
      subscriptions: reading.subscriptions.map((entry) => over(subscriptions.get(entry.id), entry)),
      sessions: reading.sessions.map((entry) => {
        const before = sessions.get(entry.id);
        return {
          ...over(before, entry),
          firstInvoice: over(before?.firstInvoice, entry.firstInvoice),
          charge: chargeOver(before?.charge, entry.charge),
          hook: hookState(before?.hook, entry, hooked),
        };
      }),
    },
  };
}

/** Tells `onError` of what a saved read showed. */
function reportRead(
  context: BillingContext,
  accountId: string,
  reading: Reading,
  record: AccountRecord,
): void {
  const { catalog, now, report } = context;
  for (const { code, message } of [...reading.problems, ...unrecognized(catalog, reading)]) {
    report(code, message, accountId);
  }
  const live = subscriptionsOf(record, now()).filter(({ status }) => status !== 'ended');
  if (live.length > 1) {
    report(
      'multiple-subscriptions',
      `The account has ${live.length} subscriptions that have not ended.`,
      accountId,
    );
  }
}

/** The record with one waiting purchase marked as told of, if it still waits. */
function told(record: AccountRecord, sessionId: string): AccountRecord | undefined {
  const { facts } = record;
  const waiting = facts?.sessions.find(({ id, hook }) => id === sessionId && hook === 'waiting');
  if (!facts || !waiting) return undefined;
  const sessions = facts.sessions.map((session) =>
    session === waiting ? { ...session, hook: 'done' as const } : session,
  );
  return { ...record, facts: { ...facts, sessions } };
}

const isWaiting = (record: AccountRecord, sessionId: string): boolean =>
  told(record, sessionId) !== undefined;

/** Marks a waiting purchase as told of. */
function markTold(context: BillingContext, accountId: string, sessionId: string): Promise<void> {
  return context.store.update(accountId, (current) => {
    const marked = told(current, sessionId);
    return marked ? { record: marked, result: undefined } : { result: undefined };
  });
}

/** How long one telling of a purchase is waited for, what it reads and saves included. */
const HOOK_LIMIT = 60_000;

/**
 * Calls `onPurchase` for a purchase that still waits, and marks it told of if the call succeeds.
 * A caller that finds a call for it running in this process shares that one.
 *
 * All of it is waited for `HOOK_LIMIT`. What is still running then is reported and no longer
 * shared, so the next `refresh` tries again. A call that succeeds later is still marked, and one
 * not begun by then is not made, since a newer one may be running.
 */
function tell(context: BillingContext, purchase: Purchase): Promise<void> {
  const { onPurchase, report, store, telling } = context;
  const { accountId, purchaseId } = purchase;
  // A session's id has no space, so no two purchases share a key.
  const key = `${purchaseId} ${accountId}`;
  const shared = telling.get(key);
  if (shared !== undefined) return shared;

  const waited = Promise.withResolvers<void>();
  let late = false;
  /** Only this call's own entry: a newer one may have taken its place. */
  const unshare = () => {
    if (telling.get(key) === waited.promise) telling.delete(key);
  };

  async function call() {
    // Read here, so that a call that has just ended is seen to have told of it.
    const { record } = await store.load(accountId);
    if (late || isClosed(record) || !isWaiting(record, purchaseId)) return;
    try {
      await onPurchase!(purchase);
    } catch {
      // A call that was given up on has been reported already.
      if (!late) {
        report(
          'purchase-hook-failed',
          `onPurchase failed for ${purchaseId}, so the next refresh calls it again.`,
          accountId,
        );
      }
      return;
    }
    await markTold(context, accountId, purchaseId);
  }

  telling.set(key, waited.promise);
  const timer = setTimeout(() => {
    late = true;
    unshare();
    // The store may be what hangs, so this does not say that onPurchase does.
    report(
      'purchase-hook-failed',
      `Telling of purchase ${purchaseId} did not finish within ${HOOK_LIMIT / 1000} seconds, ` +
        'so the next refresh tries again.',
      accountId,
    );
    waited.resolve();
  }, HOOK_LIMIT);
  // Once the call is given up on, what settles `waited` again changes nothing, and a store that
  // fails then has no caller to reach: the purchase still waits, and the next refresh tells of it.
  const ended = () => {
    clearTimeout(timer);
    unshare();
    waited.resolve();
  };
  const broke = (error: unknown) => {
    clearTimeout(timer);
    unshare();
    if (!late) waited.reject(error);
  };
  void call().then(ended, broke);
  return waited.promise;
}

/**
 * Tells `onPurchase` of each purchase still waiting. One that throws stays waiting for the next
 * `refresh`, and does not stop the others. A closed account's purchase is reported to `onError`
 * instead. Returns the record as it is saved afterwards, since `onPurchase` may have changed it.
 */
async function tellOfPurchases(
  context: BillingContext,
  accountId: string,
  record: AccountRecord,
): Promise<AccountRecord> {
  const { onPurchase, report, store } = context;
  const waiting = record.facts?.sessions.filter(({ hook }) => hook === 'waiting') ?? [];
  if ((onPurchase === undefined && !isClosed(record)) || waiting.length === 0) return record;
  for (const { id, price } of waiting) {
    const product = productNameOfPrice(price);
    // Read for each one, since the account can be closed while another is told of.
    const { record: latest } = await store.load(accountId);
    if (isClosed(latest)) {
      report(
        'paid-after-closing',
        `The account is closed and ${id} was paid for, so refund it in Stripe if it is owed.`,
        accountId,
      );
      await markTold(context, accountId, id);
    } else if (onPurchase !== undefined) {
      await tell(context, { accountId, purchaseId: id, product, price });
    }
  }
  try {
    const saved = await store.load(accountId);
    return saved.record;
  } catch {
    // Everything is saved by now, so this costs the answer only what `onPurchase` changed.
    return record;
  }
}

/**
 * Reads Stripe and saves what it says. A read is thrown away, and made again, if another caller
 * saved one after it began. Then `onSaved` is called and `onPurchase` is told of what is waiting
 * for it.
 */
async function refreshAccount<Feature extends string>(
  context: BillingContext<Feature>,
  accountId: string,
  onSaved?: (reading: Reading) => void,
): Promise<BillingSummary<Feature>> {
  const { catalog, now, store, stripe } = context;
  const { application } = catalog;
  let loaded = await store.load(accountId);
  if (loaded.record.customers.length === 0) return summarize(loaded.record, catalog, now());

  let latest: { reading: Reading; basedOn: number; startedAt: number } | undefined;
  for (let attempt = 1; ; attempt += 1) {
    if (latest?.basedOn !== readNumberOf(loaded.record)) {
      const basedOn = readNumberOf(loaded.record);
      const startedAt = now();
      const source = { stripe, application, accountId, record: loaded.record };
      latest = { reading: await readStripe(source), basedOn, startedAt };
      // Stripe takes a while, so the write is made against what is saved now.
      loaded = await store.load(accountId);
    }
    const { reading, basedOn, startedAt } = latest;
    if (basedOn === readNumberOf(loaded.record)) {
      const closed = isClosed(loaded.record);
      // Before the write, so that what is saved of a closed account has ended.
      if (closed) await cancelSubscriptions(stripe, reading);
      // A closed account's purchase waits, to be reported.
      const hooked = closed || context.onPurchase !== undefined;
      const record = withReading(loaded.record, reading, startedAt, hooked);
      const operations = store.moveAttempt(accountId, loaded.record.attemptedAt, startedAt);
      if (await store.save(accountId, loaded, record, operations)) {
        reportRead(context, accountId, reading, record);
        onSaved?.(reading);
        const saved = await tellOfPurchases(context, accountId, record);
        return summarize(saved, catalog, now());
      }
    }
    if (attempt === WRITE_ATTEMPTS) throw store.conflict(accountId);
    loaded = await store.load(accountId);
  }
}

/**
 * What a method of `Billing` rejects with when Stripe fails: what was being done and which request
 * failed. Stripe's message, headers and error object can repeat an email address or part of a key,
 * so none of them is passed on. Any other failure is passed on as it is.
 */
async function asBillingError<Result>(
  doing: string,
  accountId: string,
  run: () => Promise<Result>,
): Promise<Result> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeError)) throw error;
    const { rawType, type, code, requestId } = error;
    const details = [
      rawType ?? type,
      code === undefined ? '' : `code ${code}`,
      requestId === undefined ? '' : `request ${requestId}`,
    ].filter(Boolean);
    throw new BillingError(
      'stripe-failed',
      `Stripe failed while ${doing}: ${details.join(', ')}.`,
      accountId,
    );
  }
}

/**
 * The public face of a context.
 *
 * @internal The package does not export it.
 */
export function billingFor<Feature extends string>(
  context: BillingContext<Feature>,
): Billing<Feature> {
  const { catalog, now, store } = context;
  async function summary(accountId: string) {
    assertAccountId(accountId);
    const { record } = await store.load(accountId);
    return summarize(record, catalog, now());
  }
  const forRoutes = { ...context, stripe: context.routeStripe };
  const { closeAccount } = createClosing(context, (accountId, onSaved) =>
    refreshAccount(context, accountId, onSaved),
  );
  return {
    summary,
    ...createRoutes(forRoutes, (accountId, onSaved) =>
      refreshAccount(forRoutes, accountId, onSaved),
    ),
    closeAccount: (accountId) =>
      asBillingError('closing the account', accountId, () => closeAccount(accountId)),
    ...createGrants(context),
    refreshStale: (options) =>
      refreshStale(context, (accountId) => refreshAccount(context, accountId), options),
    async refresh(accountId) {
      assertAccountId(accountId);
      return asBillingError('refreshing the account', accountId, () =>
        refreshAccount(context, accountId),
      );
    },
    async has(accountId, feature) {
      if (!catalog.features.includes(feature)) {
        throw new BillingError('invalid-input', 'The catalog has no feature of that name.');
      }
      const { features } = await summary(accountId);
      return features.includes(feature);
    },
  };
}

/**
 * Billing for one application.
 *
 * @throws BillingError for storage without `conditionalBatch`, for a key that is not a Stripe
 * secret or restricted key, or for an `origin`, `basePath` or `signInPage` that is not one.
 */
export function createBilling<Feature extends string>(
  options: BillingOptions<Feature>,
): Billing<Feature> {
  return billingFor(billingContext(options));
}
