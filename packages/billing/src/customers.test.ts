/** Making a customer once, whatever stops it, and finding the account from a customer. */

import { expect, test } from 'bun:test';
import {
  createShop,
  DAY,
  HOUR,
  START,
  stripeFailure,
  watched,
  type Fetch,
  type Shop,
} from './billing.test-support.ts';

const failureOf = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (error: unknown) => error,
  );

const customersIn = async (shop: Shop) => {
  const { data } = await shop.stripe.customers.list({ limit: 100 });
  return data.map(({ id }) => id);
};

/** The idempotency key and body of each request that made a customer. */
function creations(standIn: Shop['standIn']) {
  const made: { key: string | null; body: string }[] = [];
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'POST' && new URL(request.url).pathname === '/v1/customers') {
      made.push({
        key: request.headers.get('idempotency-key'),
        body: await request.clone().text(),
      });
    }
    return standIn.fetch(request);
  };
  return { made, fetch };
}

/** A caller that stops as it records the customer, after Stripe has made it. */
async function stopped(shop: Shop, fetch: Fetch, email?: string) {
  let writes = 0;
  const storage: Shop['storage'] = {
    capabilities: () => shop.storage.capabilities(),
    get: (key) => shop.storage.get(key),
    put: (key, value) => shop.storage.put(key, value),
    delete: (key) => shop.storage.delete(key),
    batch: (operations) => shop.storage.batch(operations),
    scan: (prefix, options) => shop.storage.scan(prefix, options),
    conditionalBatch: (conditions, operations) => {
      // The first write saves the request; the second records the customer.
      if (++writes === 2) return Promise.reject(new Error('stopped'));
      return shop.storage.conditionalBatch!(conditions, operations);
    },
    [Symbol.dispose]: () => {},
  };
  const caller = shop.connect({ storage, fetch });
  await failureOf(caller.customers.ensureCustomer({ id: 'ada', ...(email ? { email } : {}) }));
}

test('saves the request before it calls Stripe, and removes it once recorded', async () => {
  const shop = await createShop();
  const during: unknown[] = [];
  const fetch: Fetch = async (input, init) => {
    if (new Request(input, init).method === 'POST') {
      const { customerRequest } = await shop.record('ada');
      during.push(customerRequest);
    }
    return shop.standIn.fetch(input, init);
  };
  const { customers } = shop.connect({ fetch });
  const id = await customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' });
  expect(during).toEqual([
    { idempotencyKey: expect.any(String), email: 'ada@example.com', startedAt: START },
  ]);
  expect(await shop.record('ada')).toMatchObject({ customerRequest: null });
  const made = await shop.stripe.customers.retrieve(id);
  expect(made).toMatchObject({
    email: 'ada@example.com',
    metadata: { application: 'shop', account: 'ada' },
  });
});

test('returns the recorded customer without asking Stripe', async () => {
  const shop = await createShop();
  const id = await shop.customers.ensureCustomer({ id: 'ada' });
  const { fetch, requests } = watched(shop.standIn);
  expect(await shop.connect({ fetch }).customers.ensureCustomer({ id: 'ada' })).toBe(id);
  expect(requests).toEqual([]);
});

test('stopped less than 23 hours ago: sends the same request again', async () => {
  const shop = await createShop();
  const { made, fetch } = creations(shop.standIn);
  await stopped(shop, fetch, 'ada@example.com');
  shop.clock.advance(23 * HOUR - 1);
  const caller = shop.connect({ fetch });
  // The saved request is sent as it was, not with the address given now.
  const id = await caller.customers.ensureCustomer({ id: 'ada', email: 'new@example.com' });
  expect(made).toHaveLength(2);
  expect(made[1]).toEqual(made[0]);
  expect(await customersIn(shop)).toEqual([id]);
  expect(await shop.record('ada')).toMatchObject({ customers: [{ id, deleted: false }] });
});

test('stopped 23 hours ago or more: records the oldest customer Stripe lists for it', async () => {
  const shop = await createShop();
  const metadata = { application: 'shop', account: 'ada' };
  // Made before the window opened, and for another account: neither is this request's.
  shop.clock.advance(-5 * 60_000 - 1000);
  await shop.stripe.customers.create({ metadata });
  shop.clock.advance(5 * 60_000 + 1000);
  await shop.stripe.customers.create({ metadata: { application: 'shop', account: 'grace' } });
  await shop.stripe.customers.create({ metadata: { application: 'other', account: 'ada' } });
  await stopped(shop, shop.standIn.fetch);
  const [fromTheRequest] = await customersIn(shop);
  // A newer one for the same account, which is not the one to record.
  shop.clock.advance(60_000);
  await shop.stripe.customers.create({ metadata });
  shop.clock.advance(23 * HOUR);
  shop.standIn.forgetIdempotencyKeys();
  const { fetch, requests } = watched(shop.standIn);
  const id = await shop.connect({ fetch }).customers.ensureCustomer({ id: 'ada' });
  expect(id).toBe(fromTheRequest!);
  const kept = { customers: [{ id, deleted: false }], customerRequest: null };
  expect(await shop.record('ada')).toMatchObject(kept);
  // From 5 minutes before the saved time to 24 hours after it.
  const listed = new URL(`https://stripe.test${requests[0]!.split(' ')[1]!}`);
  expect([
    listed.searchParams.get('created[gte]'),
    listed.searchParams.get('created[lte]'),
  ]).toEqual([String((START - 5 * 60_000) / 1000), String((START + DAY) / 1000)]);
  expect(requests.every((request) => request.startsWith('GET '))).toBe(true);
});

/** The saved request's key and time, or `undefined` once there is none. */
async function savedRequest(shop: Shop) {
  const { customerRequest } = await shop.record('ada');
  return customerRequest ?? undefined;
}

test('that list has no match: makes a customer with a new idempotency key', async () => {
  const shop = await createShop();
  const { made, fetch } = creations(shop.standIn);
  const refused: Fetch = async (input, init) => {
    const request = new Request(input, init);
    made.push({ key: request.headers.get('idempotency-key'), body: await request.text() });
    return stripeFailure(429);
  };
  await failureOf(shop.connect({ fetch: refused }).customers.ensureCustomer({ id: 'ada' }));
  expect(await customersIn(shop)).toEqual([]);
  shop.clock.advance(23 * HOUR);
  const id = await shop.connect({ fetch }).customers.ensureCustomer({ id: 'ada' });
  expect(made).toHaveLength(2);
  expect(made[1]!.key).not.toBe(made[0]!.key);
  expect(await customersIn(shop)).toEqual([id]);
});

test('Stripe answered 500 and made no customer: a new key, so the next call works', async () => {
  const shop = await createShop();
  const { made, fetch } = creations(shop.standIn);
  const { customers } = shop.connect({ fetch });
  shop.standIn.failNextPost();
  const failed = await failureOf(customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }));
  expect(failed).toMatchObject({ statusCode: 500 });
  const saved = await savedRequest(shop);
  expect(saved).toMatchObject({ email: 'ada@example.com', startedAt: START });
  expect(saved!.idempotencyKey).not.toBe(made[0]!.key!);
  shop.clock.advance(HOUR);
  const id = await customers.ensureCustomer({ id: 'ada' });
  expect(made.at(-1)!.key).toBe(saved!.idempotencyKey);
  expect(await customersIn(shop)).toEqual([id]);
  expect(await savedRequest(shop)).toBeUndefined();
});

test('Stripe answered 500 after making the customer: records the one it lists', async () => {
  const shop = await createShop();
  shop.standIn.failNextPost({ afterTheWork: true });
  const id = await shop.customers.ensureCustomer({ id: 'ada' });
  expect(await customersIn(shop)).toEqual([id]);
  expect(await shop.record('ada')).toMatchObject({
    customers: [{ id, deleted: false }],
    customerRequest: null,
  });
});

/** A network where making a customer gets `answer`, and everything else reaches Stripe. */
function failingCreation(shop: Shop, answer: () => Response, list?: () => Response) {
  const keys: (string | null)[] = [];
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== '/v1/customers') return shop.standIn.fetch(request);
    if (request.method !== 'POST') return list ? list() : shop.standIn.fetch(request);
    keys.push(request.headers.get('idempotency-key'));
    return answer();
  };
  return { fetch, keys };
}

test('Stripe answered 500 and the list fails too: keeps the saved key', async () => {
  const shop = await createShop();
  const fail = () => stripeFailure(500);
  const { fetch, keys } = failingCreation(shop, fail, fail);
  await failureOf(shop.connect({ fetch }).customers.ensureCustomer({ id: 'ada' }));
  expect(await savedRequest(shop)).toMatchObject({ idempotencyKey: keys[0], startedAt: START });
});

for (const status of [502, 503, 504]) {
  test(`Stripe answered ${status}: keeps the saved request, as the create may still run`, async () => {
    const shop = await createShop();
    let key: string | null = null;
    let stillRunning: (() => Promise<Response>) | undefined;
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init);
      if (stillRunning !== undefined || request.method !== 'POST') {
        return shop.standIn.fetch(request);
      }
      key = request.headers.get('idempotency-key');
      const running = request.clone();
      stillRunning = () => shop.standIn.fetch(running);
      return stripeFailure(status);
    };
    const { customers } = shop.connect({ fetch });
    await failureOf(customers.ensureCustomer({ id: 'ada' }));
    expect(await savedRequest(shop)).toEqual({
      idempotencyKey: key!,
      email: null,
      startedAt: START,
    });
    await stillRunning!();
    shop.clock.advance(HOUR);
    const id = await customers.ensureCustomer({ id: 'ada' });
    expect(await customersIn(shop)).toEqual([id]);
  });
}

test('no answer from Stripe: keeps the same key', async () => {
  const shop = await createShop();
  const { fetch, keys } = failingCreation(shop, () => {
    throw new TypeError('The network is down');
  });
  await failureOf(shop.connect({ fetch }).customers.ensureCustomer({ id: 'ada' }));
  expect(new Set(keys).size).toBe(1);
  expect(await savedRequest(shop)).toMatchObject({ idempotencyKey: keys[0], startedAt: START });
});

test('Stripe refused the request with a 400: a corrected address works next time', async () => {
  const shop = await createShop();
  const refused = await failureOf(shop.customers.ensureCustomer({ id: 'ada', email: 'nobody' }));
  expect(refused).toMatchObject({ statusCode: 400 });
  expect(await shop.record('ada')).toMatchObject({ customerRequest: null });
  const id = await shop.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' });
  expect(await shop.stripe.customers.retrieve(id)).toMatchObject({ email: 'ada@example.com' });
});

for (const status of [401, 403, 429]) {
  test(`any other failure, here a ${status}: keeps the saved request`, async () => {
    const shop = await createShop();
    const { fetch, keys } = failingCreation(shop, () => stripeFailure(status));
    const caller = shop.connect({ fetch });
    const refused = await failureOf(
      caller.customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }),
    );
    expect(refused).toMatchObject({ statusCode: status });
    expect(await savedRequest(shop)).toEqual({
      idempotencyKey: keys[0]!,
      email: 'ada@example.com',
      startedAt: START,
    });
  });
}

test('finds the account from a customer, deleted or new', async () => {
  const shop = await createShop();
  const first = await shop.customers.ensureCustomer({ id: 'ada' });
  shop.standIn.deleteCustomer(first);
  await shop.billing.refresh('ada');
  const second = await shop.customers.ensureCustomer({ id: 'ada' });
  expect(second).not.toBe(first);
  expect(await shop.record('ada')).toMatchObject({
    customers: [
      { id: first, deleted: true },
      { id: second, deleted: false },
    ],
  });
  expect(await shop.customers.accountForCustomer(first)).toBe('ada');
  expect(await shop.customers.accountForCustomer(second)).toBe('ada');
  expect(await shop.customers.accountForCustomer('cus_none')).toBeNull();
  await shop.put(shop.keys.customer('cus_bad'), { version: 2, account: 'ada' });
  expect(await failureOf(shop.customers.accountForCustomer('cus_bad'))).toMatchObject({
    code: 'invalid-record',
  });
});

test('reads the email address before its first await', async () => {
  const shop = await createShop();
  const input = { id: 'ada', email: 'ada@example.com' };
  const made = shop.customers.ensureCustomer(input);
  input.email = 'changed@example.com';
  input.id = 'grace';
  const id = await made;
  expect(await shop.stripe.customers.retrieve(id)).toMatchObject({
    email: 'ada@example.com',
    metadata: { application: 'shop', account: 'ada' },
  });
});
