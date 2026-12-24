/**
 * What an account has paid for. `refresh` reads Stripe and saves what it says; `has` and `summary`
 * read what was saved and work out features from the catalog each time they are asked.
 */

import type { Storage } from '@lostgradient/storage';
import { Stripe } from 'stripe';
import { defineCatalog, type Catalog, type Product } from './catalog.ts';
import { BillingError, reporterFor } from './errors.ts';
import { readStripe, unrecognized, type Reading, type SessionRead } from './facts.ts';
import {
  createStore,
  isAccountId,
  recordKeys,
  WRITE_ATTEMPTS,
  type AccountRecord,
  type HookState,
} from './records.ts';
import { subscriptionsOf, summarize, type BillingSummary } from './summary.ts';

/** Options of `createBilling`. */
export interface BillingOptions<Feature extends string = string> {
  /** What the application sells, as `defineCatalog` returns it. */
  catalog: Catalog<Feature, Readonly<Record<string, Product<Feature>>>>;
  /** Where billing keeps what it knows. It must support `conditionalBatch`. */
  storage: Storage;
  /** How to reach the application's Stripe account. */
  stripe: {
    /** A Stripe secret or restricted key, test or live. */
    secretKey: string;
    /** Replaces the network, for tests. */
    fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  };
  /** Told of what went wrong, whether or not the call rejects. It can change no result. */
  onError?: (error: BillingError) => void;
  /** The time in milliseconds. `Date.now` unless given. */
  now?: () => number;
}

/** What an application asks about what its accounts paid for. */
export interface Billing<Feature extends string = string> {
  /** Reads Stripe for the account, saves what it says and returns it. */
  refresh(accountId: string): Promise<BillingSummary<Feature>>;
  /** Whether the account has the feature, from what was last saved. */
  has(accountId: string, feature: Feature): Promise<boolean>;
  /** Everything the account has, from what was last saved. */
  summary(accountId: string): Promise<BillingSummary<Feature>>;
}

const KEY = /^(?:sk|rk)_(test|live)_/;

/** What every part of billing works with, checked and copied from the options. */
export function billingContext<Feature extends string>(options: BillingOptions<Feature>) {
  const { storage, onError, now = Date.now } = options;
  const { secretKey, fetch } = options.stripe;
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
  const report = reporterFor(onError);
  return {
    catalog,
    report,
    now: () => Math.floor(now()),
    store: createStore(storage, recordKeys(catalog.application, mode), report),
    stripe: new Stripe(secretKey, {
      apiVersion: Stripe.API_VERSION,
      telemetry: false,
      // `fetch` in workerd too, where the SDK's default client may not be.
      httpClient: Stripe.createFetchHttpClient(fetch as typeof globalThis.fetch | undefined),
    }),
  };
}

export type BillingContext<Feature extends string = string> = ReturnType<
  typeof billingContext<Feature>
>;

export function assertAccountId(accountId: unknown): asserts accountId is string {
  if (!isAccountId(accountId)) {
    throw new BillingError(
      'invalid-input',
      'An account id is valid Unicode of 1 to 256 bytes in UTF-8.',
    );
  }
}

const readNumberOf = (record: AccountRecord): number => record.facts?.readNumber ?? 0;

const isPaid = (session: SessionRead): boolean =>
  session.subscription === null
    ? session.charge?.status === 'succeeded'
    : session.firstInvoice?.paid === true;

const hookState = (before: HookState | undefined, session: SessionRead): HookState =>
  before === 'done' || isPaid(session) ? 'done' : 'not-due';

/**
 * The record with what was read put in it. Everything `refresh` does not own is kept, including
 * what another caller changed while Stripe was being read.
 */
function withReading(record: AccountRecord, reading: Reading, startedAt: number): AccountRecord {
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
      subscriptions: reading.subscriptions.map((entry) => ({
        ...subscriptions.get(entry.id),
        ...entry,
      })),
      sessions: reading.sessions.map((entry) => {
        const before = sessions.get(entry.id);
        return { ...before, ...entry, hook: hookState(before?.hook, entry) };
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

/**
 * Reads Stripe and saves what it says. A read is thrown away, and made again, if another caller
 * saved one after it began.
 */
export async function refreshAccount<Feature extends string>(
  context: BillingContext<Feature>,
  accountId: string,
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
      const record = withReading(loaded.record, reading, startedAt);
      const operations = store.moveAttempt(accountId, loaded.record.attemptedAt, startedAt);
      if (await store.save(accountId, loaded, record, operations)) {
        reportRead(context, accountId, reading, record);
        return summarize(record, catalog, now());
      }
    }
    if (attempt === WRITE_ATTEMPTS) throw store.conflict(accountId);
    loaded = await store.load(accountId);
  }
}

/** The public face of a context. */
export function billingFor<Feature extends string>(
  context: BillingContext<Feature>,
): Billing<Feature> {
  const { catalog, now, store } = context;
  async function summary(accountId: string) {
    assertAccountId(accountId);
    const { record } = await store.load(accountId);
    return summarize(record, catalog, now());
  }
  return {
    summary,
    async refresh(accountId) {
      assertAccountId(accountId);
      return refreshAccount(context, accountId);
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
 * @throws BillingError for storage without `conditionalBatch`, or for a key that is not a Stripe
 * secret or restricted key.
 */
export function createBilling<Feature extends string>(
  options: BillingOptions<Feature>,
): Billing<Feature> {
  return billingFor(billingContext(options));
}
