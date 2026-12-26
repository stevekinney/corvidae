/**
 * Presses of the billing routes, as a browser makes them, and a watch over the Checkout Sessions
 * Stripe holds while they run.
 */

import { expect } from 'bun:test';
import { ORIGIN, requestOf, type Fetch, type Hold, type Shop } from './billing.test-support.ts';
import type { Billing } from './billing.ts';

export { ORIGIN };

/** A form posted to a route from a page of the application, or from wherever `headers` say. */
export function post(
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' },
  account: string | null = 'ada',
): Request {
  return new Request(`${ORIGIN}/billing${path}`, {
    method: 'POST',
    headers: { ...headers, ...(account === null ? {} : { 'x-account': account }) },
    body: new URLSearchParams(fields),
  });
}

export const get = (path: string, account: string | null = 'ada'): Request =>
  new Request(`${ORIGIN}/billing${path}`, {
    headers: account === null ? {} : { 'x-account': account },
  });

export const press = (billing: Billing<string>, price: string, returnTo = '/settings') =>
  billing.fetch(post('/checkout', { price, returnTo }));

/** Where a 303 sends the browser. */
export function destination(response: Response): string {
  expect(response.status).toBe(303);
  return response.headers.get('location')!;
}

/** The `billing` outcome of a way back, or `undefined` for a redirect elsewhere. */
export function outcome(response: Response): string | undefined {
  const url = new URL(destination(response));
  return url.origin === ORIGIN ? (url.searchParams.get('billing') ?? undefined) : undefined;
}

export const isCheckout = (location: string) =>
  location.startsWith('https://checkout.stripe.test/');
export const isPortal = (location: string) => location.startsWith('https://billing.stripe.test/');

/**
 * Stripe as every caller of a test reaches it, noting each Checkout Session made and, after every
 * request, how many of them could still be paid.
 */
export async function statusFor(answered: Promise<Response>): Promise<number> {
  const { status } = await answered;
  return status;
}

/** A `fetch` that holds the first request `matches` accepts until it is released. */
export function gated(fetch: Fetch, matches: (request: string) => boolean) {
  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let held = false;
  const through: Fetch = async (input, init) => {
    if (!held && matches(requestOf(input, init))) {
      held = true;
      reached.resolve();
      await gate.promise;
    }
    return fetch(input, init);
  };
  return { fetch: through, reached: reached.promise, release: () => gate.resolve() };
}

export function sessionWatch(shop: Shop) {
  const made: string[] = [];
  let most = 0;
  const statusOf = async (id: string) => {
    const session = await shop.stripe.checkout.sessions.retrieve(id);
    return session.status!;
  };
  const open = async () => {
    const statuses = await Promise.all(made.map(statusOf));
    return made.filter((_, index) => statuses[index] === 'open');
  };
  const fetch: Fetch = async (input, init) => {
    const request = requestOf(input, init);
    const response = await shop.standIn.fetch(input, init);
    if (request.startsWith('POST /v1/checkout/sessions') && response.ok) {
      const { id } = (await response.clone().json()) as { id: string };
      if (!made.includes(id)) made.push(id);
    }
    const stillOpen = await open();
    most = Math.max(most, stillOpen.length);
    return response;
  };
  let told = false;
  let between = false;
  /** What the held caller has heard from Stripe so far. */
  const hearing: Fetch = async (input, init) => {
    const request = requestOf(input, init);
    const response = await fetch(input, init);
    if (request.startsWith('GET /v1/checkout/sessions?')) between = true;
    if (request.startsWith('GET /v1/subscriptions?')) between = false;
    if (/^GET \/v1\/checkout\/sessions\/\w+$/.test(request) && response.ok) {
      const { status } = (await response.clone().json()) as { status: string };
      told ||= status === 'open';
    }
    return response;
  };
  return {
    fetch,
    made,
    open,
    statusOf,
    most: () => most,
    /** Whether the held caller has read an open session, whose address it then goes to. */
    told: () => told,
    /** Whether the held caller has listed sessions and not yet the subscriptions. */
    betweenLists: () => between,
    /** A caller whose store and network stop where `hold` says. */
    held: (hold: Hold) =>
      shop.connect({ storage: hold.storage(shop.storage), fetch: hold.fetch(hearing) }),
    caller: () => shop.connect({ fetch }),
  };
}

export type SessionWatch = ReturnType<typeof sessionWatch>;

/**
 * That Stripe never held two sessions that could be paid, and that every completed one is in what
 * was saved after one more read.
 */
export async function expectNothingLost(shop: Shop, watch: SessionWatch, atOnce = 1) {
  expect(watch.most()).toBeLessThanOrEqual(atOnce);
  await shop.billing.refresh('ada');
  const { facts } = await shop.record('ada');
  const saved = facts?.sessions.map(({ id }) => id) ?? [];
  for (const id of watch.made) {
    if ((await watch.statusOf(id)) === 'complete') expect(saved).toContain(id);
  }
}

/**
 * Runs `scenario` once for each await of a caller that stops there for good: every operation from
 * that one on fails, after it has run or before. Returns how many places it could stop.
 */
export async function atEveryStop<World>(scenario: {
  world: () => Promise<World>;
  stopping: (world: World, hold: Hold) => Promise<unknown>;
  check: (world: World) => Promise<void>;
}): Promise<number> {
  let stops = 0;
  for (const moment of ['before', 'after'] as const) {
    for (let index = 0; ; index += 1) {
      const world = await scenario.world();
      let count = 0;
      let stopped = false;
      async function at<Result>(run: () => Promise<Result>): Promise<Result> {
        const mine = count++ === index;
        if (stopped || (mine && moment === 'before')) {
          stopped = true;
          throw new Error('The process stopped.');
        }
        const result = await run();
        if (mine) {
          stopped = true;
          throw new Error('The process stopped.');
        }
        return result;
      }
      await scenario.stopping(world, holdOf(at)).catch(() => {});
      if (!stopped) break;
      await scenario.check(world);
      stops += 1;
    }
  }
  return stops;
}

/** A `Hold` that puts every await through `at`. */
function holdOf(at: <Result>(run: () => Promise<Result>) => Promise<Result>): Hold {
  return {
    reached: Promise.resolve(),
    release: () => {},
    // A request that is lost answers as one Stripe says not to retry, or the SDK would sleep
    // before trying it again, which no stopped process does.
    fetch: (fetch) => async (input, init) => {
      try {
        return await at(() => fetch(input, init));
      } catch (error) {
        const body = { error: { type: 'api_error', message: (error as Error).message } };
        return Response.json(body, { status: 500, headers: { 'stripe-should-retry': 'false' } });
      }
    },
    hook: (onPurchase) => (told) => at(async () => onPurchase(told)),
    storage: (storage) => ({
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
