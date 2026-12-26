/**
 * The sandbox script against the stand-in. It shows the script runs, compares and cleans up; only
 * the run against Stripe itself shows that Stripe behaves this way.
 */

import { expect, test } from 'bun:test';
import { clientFor, readState, SECRET_KEY } from '../src/push.test-support.ts';
import { sandboxAccount } from './sandbox.test-support.ts';
import { runSandbox } from './sandbox.ts';

const wait = async () => {};

test('runs every case, and deletes or archives what it made and nothing else', async () => {
  const { standIn, calls, fetch } = sandboxAccount();
  const stripe = clientFor(standIn.fetch);
  const other = await stripe.products.create({ name: 'Other test data' });
  // The test account already has a default portal configuration, which must stay as it is.
  await stripe.billingPortal.configurations.create({
    features: { invoice_history: { enabled: true } },
  });
  const lines: string[] = [];
  const code = await runSandbox({
    environment: { STRIPE_SECRET_KEY: SECRET_KEY },
    write: (line) => void lines.push(line),
    fetch,
    wait,
  });
  expect(lines.filter((line) => line.startsWith('failed') || line.includes('cleanup'))).toEqual([]);
  expect(code).toBe(0);
  expect(lines.join('\n')).toContain('the subscription is still on the old price');
  expect(lines.join('\n')).toContain('the retired product sells again');
  // A case's line compares a summary at each stage, joined by `>`.
  const cases = lines.filter((line) => line.startsWith('ok: ') && line.includes(' > '));
  expect(cases.map((line) => line.split(': ')[1])).toEqual([
    'a renewal that fails and later succeeds',
    'a renewal that ends in canceled',
    'cancelling at the end of a period',
    'a slow one-time payment that succeeds',
    'a slow one-time payment that fails',
    'a slow subscription payment that succeeds',
    'a slow subscription payment that fails',
    'a won dispute',
    'a refund after the customer is deleted',
    'a free one-time purchase',
    'a one-time purchase at half price',
    'a subscription whose first month is free',
    'a subscription at half price for three months',
    'two presses at once for one price',
    'two presses at once for two prices',
    'a press for another price while a session is open',
    'an event destination for the webhook route',
  ]);
  expect(calls).toContain('DELETE /v2/core/event_destinations/ed_1');
  expect(lines.join('\n')).not.toContain(SECRET_KEY);
  expect(calls).toContain('DELETE /v1/subscriptions/sub_1');
  expect(calls.filter((call) => call.startsWith('DELETE /v1/test_helpers/'))).toHaveLength(3);
  // A slow payment shows as processing before the money arrives.
  const slow = lines.filter((line) => line.startsWith('ok: a slow '));
  expect(slow.map((line) => line.split(': ')[2]!.split(', ')[0])).toEqual([
    'purchase processing',
    'purchase processing',
    'plan processing',
    'plan processing',
  ]);
  const customers = await stripe.customers.list({ limit: 100 });
  expect(customers.data).toEqual([]);
  const state = await readState(stripe);
  expect(state.products.filter(({ active }) => active).map(({ name }) => name)).toEqual([
    other.name,
  ]);
  expect(state.prices.filter(({ active }) => active)).toEqual([]);
  expect(state.portals.filter(({ active }) => active).map(({ isDefault }) => isDefault)).toEqual([
    true,
  ]);
});

test('says which case does not match, and fails the run', async () => {
  const account = sandboxAccount();
  // Stripe that never takes a dispute away.
  const fetch: typeof account.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === '/v1/refunds') return Response.json({ id: 're_0' });
    return account.fetch(request);
  };
  const lines: string[] = [];
  const code = await runSandbox({
    environment: { STRIPE_SECRET_KEY: SECRET_KEY },
    write: (line) => void lines.push(line),
    fetch,
    wait,
  });
  expect(code).toBe(1);
  expect(lines.filter((line) => line.startsWith('failed'))).toEqual([
    'failed: a refund after the customer is deleted: expected purchase owned, features [export] > ' +
      'purchase owned, features [export] > purchase refunded, features []; got purchase owned, ' +
      'features [export] > purchase owned, features [export] > purchase owned, features [export]',
  ]);
});

test.each([
  ['a live key', 'sk_live_51NeverPrinted'],
  ['a restricted live key', 'rk_live_51NeverPrinted'],
  ['no key', undefined],
])('refuses %s before any request', async (_case, key) => {
  const { standIn, fetch } = sandboxAccount();
  const lines: string[] = [];
  const code = await runSandbox({
    environment: { STRIPE_SECRET_KEY: key },
    write: (line) => void lines.push(line),
    fetch,
    wait,
  });
  expect([code, standIn.requests]).toEqual([1, []]);
  if (key) expect(lines.join('\n')).not.toContain(key);
});
