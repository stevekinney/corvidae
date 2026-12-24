/**
 * The sandbox script against the stand-in, with the customers and subscriptions the stand-in does
 * not cover answered here. It shows the script runs and cleans up; only the run against Stripe
 * itself shows that Stripe behaves this way.
 */

import { expect, test } from 'bun:test';
import { clientFor, readState, SECRET_KEY } from '../src/push.test-support.ts';
import { createStripeStandIn } from '../src/testing.ts';
import { runSandbox } from './sandbox.ts';

function account() {
  const standIn = createStripeStandIn();
  const calls: string[] = [];
  let price = '';
  const fetch: typeof standIn.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const call = `${request.method} ${pathname}`;
    if (/customers|subscriptions|payment_methods/.test(pathname)) {
      calls.push(call);
      if (call === 'POST /v1/subscriptions') {
        price = new URLSearchParams(await request.text()).get('items[0][price]')!;
      }
      if (pathname.startsWith('/v1/customers')) return Response.json({ id: 'cus_1' });
      if (pathname.startsWith('/v1/payment_methods')) return Response.json({ id: 'pm_1' });
      return Response.json({
        id: 'sub_1',
        status: 'active',
        items: { data: [{ price: { id: price, unit_amount: 1200 } }] },
      });
    }
    return standIn.fetch(request);
  };
  return { standIn, calls, fetch };
}

test('runs the scenario and archives what it made, and nothing else', async () => {
  const { standIn, calls, fetch } = account();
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
  });
  expect(lines.filter((line) => line.startsWith('failed') || line.includes('cleanup'))).toEqual([]);
  expect(code).toBe(0);
  expect(lines.join('\n')).toContain('the subscription is still on the old price');
  expect(lines.join('\n')).toContain('the retired product sells again');
  expect(lines.join('\n')).not.toContain(SECRET_KEY);
  expect(calls).toContain('DELETE /v1/subscriptions/sub_1');
  expect(calls).toContain('DELETE /v1/customers/cus_1');
  const state = await readState(stripe);
  expect(state.products.filter(({ active }) => active).map(({ name }) => name)).toEqual([
    other.name,
  ]);
  expect(state.prices.filter(({ active }) => active)).toEqual([]);
  expect(state.portals.filter(({ active }) => active).map(({ isDefault }) => isDefault)).toEqual([
    true,
  ]);
});

test.each([
  ['a live key', 'sk_live_51NeverPrinted'],
  ['a restricted live key', 'rk_live_51NeverPrinted'],
  ['no key', undefined],
])('refuses %s before any request', async (_case, key) => {
  const { standIn, fetch } = account();
  const lines: string[] = [];
  const code = await runSandbox({
    environment: { STRIPE_SECRET_KEY: key },
    write: (line) => void lines.push(line),
    fetch,
  });
  expect([code, standIn.requests]).toEqual([1, []]);
  if (key) expect(lines.join('\n')).not.toContain(key);
});
