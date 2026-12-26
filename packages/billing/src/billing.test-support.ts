/**
 * A shop with a Stripe stand-in, a store and a clock, and the tools to hold one caller at each of
 * its awaits while another runs. It runs in Bun and in workerd.
 */

import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { billingContext, billingFor, type BillingOptions } from './billing.ts';
import { defineCatalog, monthly, once, yearly } from './catalog.ts';
import { createCustomers } from './customers.ts';
import type { BillingError } from './errors.ts';
import { clientFor, push, SECRET_KEY } from './push.test-support.ts';
import { recordKeys, type AccountRecord } from './records.ts';
import { createStripeStandIn, type StripeStandIn } from './testing.ts';

export { SECRET_KEY };

/** Where the shop's application answers. */
export const ORIGIN = 'https://shop.test';
export const WEBHOOK_SECRET = 'whsec_stand_in_for_tests';

/** The account a request names in a header, so a test can press a button as anyone. */
export function headerAccount(request: Request) {
  const id = request.headers.get('x-account');
  if (id === null) return null;
  const canManage = request.headers.get('x-can-manage') !== 'false';
  return { id, email: `${id}@example.com`, canManage };
}

export const START = Date.UTC(2027, 0, 1);
export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

const FEATURES = ['export', 'themes', 'priority'] as const;

export function shopCatalog(application: string) {
  return defineCatalog({
    application,
    currency: 'usd',
    features: FEATURES,
    products: {
      pro: {
        name: 'Pro',
        taxCode: 'txcd_10103001',
        features: ['export', 'priority'],
        prices: { monthly: monthly(1200), yearly: yearly(12_000) },
      },
      basic: {
        name: 'Basic',
        taxCode: 'txcd_10103001',
        features: ['export'],
        prices: { monthly: monthly(500) },
      },
      themes: {
        name: 'Theme pack',
        taxCode: 'txcd_10302000',
        features: ['themes'],
        prices: { lifetime: once(2500) },
      },
    },
  });
}

export type Fetch = StripeStandIn['fetch'];
type Options = BillingOptions<(typeof FEATURES)[number]>;

function createClock() {
  let time = START;
  return {
    now: () => time,
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}

export interface ShopOptions {
  storage?: Storage;
  /** A name no other test uses, so that tests can share a store. */
  application?: string;
  standIn?: StripeStandIn;
  clock?: ReturnType<typeof createClock>;
  secretKey?: string;
  onError?: (error: BillingError) => void;
  onPurchase?: Options['onPurchase'];
}

/** A store that notes what is asked of it. */
export function countedStorage(storage: Storage) {
  const calls: string[] = [];
  const note = <Result>(name: string, result: Result): Result => {
    calls.push(name);
    return result;
  };
  const counted: Storage = {
    capabilities: () => storage.capabilities(),
    get: (key) => note('get', storage.get(key)),
    put: (key, value) => note('put', storage.put(key, value)),
    delete: (key) => note('delete', storage.delete(key)),
    batch: (operations) => note('batch', storage.batch(operations)),
    conditionalBatch: (conditions, operations) =>
      note('conditionalBatch', storage.conditionalBatch!(conditions, operations)),
    scan: (prefix, options) => note('scan', storage.scan(prefix, options)),
    [Symbol.dispose]: () => {},
  };
  return { counted, calls };
}

/** A store that does some operations its own way, and hands the rest to `storage`. */
export const overriding = (storage: Storage, changes: Partial<Storage>): Storage => ({
  capabilities: () => storage.capabilities(),
  get: (key) => storage.get(key),
  put: (key, value) => storage.put(key, value),
  delete: (key) => storage.delete(key),
  batch: (operations) => storage.batch(operations),
  conditionalBatch: (conditions, operations) => storage.conditionalBatch!(conditions, operations),
  scan: (prefix, options) => storage.scan(prefix, options),
  [Symbol.dispose]: () => {},
  ...changes,
});

export async function createShop(options: ShopOptions = {}) {
  const clock = options.clock ?? createClock();
  const standIn = options.standIn ?? createStripeStandIn({ now: clock.now });
  const storage = options.storage ?? new MemoryStorage();
  const application = options.application ?? 'shop';
  const secretKey = options.secretKey ?? SECRET_KEY;
  const catalog = shopCatalog(application);
  const stripe = clientFor(standIn.fetch, secretKey);
  await push(stripe, catalog);
  const errors: BillingError[] = [];
  const keys = recordKeys(application, secretKey.includes('_live_') ? 'live' : 'test');

  /** A caller of its own over the same store and account, as another process would be. */
  function connect(changes: Partial<Options> & { fetch?: Fetch } = {}) {
    const { fetch = standIn.fetch, ...rest } = changes;
    const settings: Options = {
      catalog,
      storage,
      stripe: { secretKey, webhookSecret: WEBHOOK_SECRET, fetch },
      origin: ORIGIN,
      account: headerAccount,
      now: clock.now,
      ...(options.onPurchase ? { onPurchase: options.onPurchase } : {}),
      onError: (error) => {
        errors.push(error);
        // Returned, so that a rejection reaches whatever called this.
        return options.onError?.(error);
      },
      ...rest,
    };
    // Waiting for a key in use takes no time here.
    const context = billingContext(settings, { pause: async () => {} });
    return { billing: billingFor(context), customers: createCustomers(context) };
  }
  const { billing, customers } = connect();

  async function priceId(name: string) {
    const { data } = await stripe.prices.list({ lookup_keys: [`${application}.${name}`] });
    return data[0]!;
  }

  /** Makes a Checkout Session for a price as the checkout route will, and completes it. */
  async function buy(
    accountId: string,
    name: string,
    { complete = true, ...payment }: CheckoutOptions = {},
  ) {
    const customer = await customers.ensureCustomer({ id: accountId });
    const price = await priceId(name);
    const metadata = { application, account: accountId, price: name };
    const session = await stripe.checkout.sessions.create({
      customer,
      mode: price.recurring ? 'subscription' : 'payment',
      line_items: [{ price: price.id, quantity: 1 }],
      metadata,
      ...(price.recurring ? { subscription_data: { metadata } } : {}),
    });
    const done = complete ? standIn.completeSession(session.id, payment) : undefined;
    return {
      customer,
      session: session.id,
      charge: done?.charge ?? '',
      subscription: done?.subscription ?? '',
      invoice: done?.invoice ?? '',
    };
  }

  async function read<Value = AccountRecord>(key: string): Promise<Value | null> {
    const bytes = await storage.get(key);
    return bytes === null ? null : (JSON.parse(new TextDecoder().decode(bytes)) as Value);
  }

  async function record(accountId: string) {
    const found = await read(keys.account(accountId));
    return found!;
  }
  /** The sessions of the last saved read. */
  async function sessions(accountId: string) {
    const { facts } = await record(accountId);
    return facts!.sessions;
  }
  async function keysUnder(prefix: string) {
    const entries = await Array.fromAsync(storage.scan(prefix));
    return entries.map(([key]) => key);
  }
  const attemptKeys = () => keysUnder(keys.attempts);
  const put = (key: string, value: unknown) =>
    storage.put(
      key,
      new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
    );

  return {
    application,
    attemptKeys,
    billing,
    buy,
    catalog,
    clock,
    connect,
    customers,
    errors,
    keys,
    keysUnder,
    priceId,
    put,
    read,
    record,
    sessions,
    standIn,
    storage,
    stripe,
  };
}

export interface CheckoutOptions {
  complete?: boolean;
  payment?: 'paid' | 'processing';
  declinedFirst?: boolean;
}

export type Shop = Awaited<ReturnType<typeof createShop>>;

/** The name of each request, such as `GET /v1/charges`, with the query of a list. */
export function requestOf(input: Parameters<Fetch>[0], init?: RequestInit): string {
  const request = new Request(input, init);
  const url = new URL(request.url);
  return `${request.method} ${url.pathname}${url.search}`;
}

/** A `fetch` that notes each request and answers those `answer` has an answer for itself. */
export function watched(
  standIn: StripeStandIn,
  answer: (request: string) => Response | undefined = () => undefined,
) {
  const requests: string[] = [];
  const fetch: Fetch = async (input, init) => {
    const request = requestOf(input, init);
    requests.push(request);
    return answer(request) ?? standIn.fetch(input, init);
  };
  return { fetch, requests };
}

/** Stripe's answer to a request it fails, which the SDK is told not to send again. */
export const stripeFailure = (status: number, code?: string): Response =>
  Response.json(
    { error: { type: 'api_error', message: 'Failed for card@example.com', code } },
    { status, headers: { 'stripe-should-retry': 'false' } },
  );

/**
 * One caller held at one of its awaits, before the operation runs or after it has and before the
 * caller hears of it.
 */
function holdingAt(index: number, moment: 'before' | 'after') {
  let count = 0;
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();

  async function at<Result>(run: () => Promise<Result>): Promise<Result> {
    const mine = count++ === index;
    const hold = async () => {
      reached.resolve();
      await gate.promise;
    };
    if (mine && moment === 'before') await hold();
    const result = await run();
    if (mine && moment === 'after') await hold();
    return result;
  }

  return {
    reached: reached.promise,
    release: () => gate.resolve(),
    fetch:
      (fetch: Fetch): Fetch =>
      (input, init) =>
        at(() => fetch(input, init)),
    hook:
      <Told>(onPurchase: (told: Told) => void) =>
      (told: Told) =>
        at(async () => onPurchase(told)),
    storage: (storage: Storage): Storage => ({
      capabilities: () => storage.capabilities(),
      get: (key) => at(() => storage.get(key)),
      put: (key, value) => at(() => storage.put(key, value)),
      delete: (key) => at(() => storage.delete(key)),
      batch: (operations) => at(() => storage.batch(operations)),
      conditionalBatch: (conditions, operations) =>
        at(() => storage.conditionalBatch!(conditions, operations)),
      async *scan(prefix, options) {
        yield* await at(() => Array.fromAsync(storage.scan(prefix, options)));
      },
      [Symbol.dispose]: () => {},
    }),
  };
}

export type Hold = ReturnType<typeof holdingAt>;

/**
 * Runs `slow` once for each of its awaits, held there while `fast` runs to the end, and then lets
 * it finish. Returns how many interleavings there were.
 */
export async function atEveryAwait<World, Slow, Fast>(scenario: {
  world: () => Promise<World>;
  slow: (world: World, hold: Hold) => Promise<Slow>;
  fast: (world: World) => Promise<Fast>;
  check: (world: World, results: { slow: Slow; fast: Fast }) => Promise<void>;
}): Promise<number> {
  let interleavings = 0;
  for (const moment of ['before', 'after'] as const) {
    for (let index = 0; ; index += 1) {
      const world = await scenario.world();
      const hold = holdingAt(index, moment);
      const slow = scenario.slow(world, hold);
      const finished = () => 'finished' as const;
      const first = await Promise.race([
        hold.reached.then(() => 'held' as const),
        slow.then(finished, finished),
      ]);
      if (first === 'finished') {
        await slow;
        break;
      }
      const fast = await scenario.fast(world);
      hold.release();
      await scenario.check(world, { slow: await slow, fast });
      interleavings += 1;
    }
  }
  return interleavings;
}
