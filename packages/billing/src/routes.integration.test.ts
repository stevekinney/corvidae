/** Billing mounted in a Velveteen application, at its root and under a base path. */

import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { createApplication } from '@lostgradient/velveteen/server';
import { describe, expect, test } from 'bun:test';
import { createShop, ORIGIN, type Shop } from './billing.test-support.ts';
import type { Billing } from './billing.ts';
import { destination, get, isCheckout, post, statusFor } from './checkout.test-support.ts';

/** An application with no pages of its own, under `base`, with `billing` mounted at /billing. */
function application(billing: Billing<string>, base: string) {
  const routing = { version: 1 as const, nodes: [], routes: [] };
  return createApplication({
    publicOrigin: ORIGIN,
    generation: {
      directory: '.',
      manifest: {
        version: 1,
        basePath: base,
        routing,
        client: { file: 'client.js', url: `${base}/client.js`, stylesheets: [], nodes: {} },
        server: { file: 'server.js', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    },
    registry: {
      manifest: routing,
      nodes: [],
      Root: {},
      render: () => ({ body: '', head: '' }),
    } as never,
    mounts: { '/billing': billing },
  });
}

/** The same request at another path. */
const under = (base: string, request: Request) =>
  new Request(request.url.replace(ORIGIN, `${ORIGIN}${base}`), request);

describe('billing mounted in Velveteen', () => {
  for (const base of ['', '/app']) {
    test(`serves its routes at ${base}/billing`, async () => {
      const shop: Shop = await createShop();
      const { billing } = shop.connect({ basePath: `${base}/billing` });
      const app = await application(billing, base);
      try {
        const fields = { price: 'pro.monthly', returnTo: '/settings' };
        const pressed = await app.fetch(under(base, post('/checkout', fields)));
        expect(isCheckout(destination(pressed))).toBe(true);
        const { customers } = await shop.record('ada');
        const { data } = await shop.stripe.checkout.sessions.list({ customer: customers[0]!.id });
        expect(data[0]!.cancel_url).toBe(`${ORIGIN}${base}/billing/return?cancelled=1`);
        const back = await app.fetch(under(base, get('/return?cancelled=1')));
        expect(destination(back)).toBe(`${ORIGIN}/settings?billing=cancelled`);
        expect(await statusFor(app.fetch(under(base, get('/nothing'))))).toBe(404);
        expect(await statusFor(app.fetch(under(base, get('/checkout'))))).toBe(405);
        const elsewhere = post(
          '/checkout',
          { price: 'pro.monthly' },
          {
            'sec-fetch-site': 'cross-site',
          },
        );
        expect(await statusFor(app.fetch(under(base, elsewhere)))).toBe(403);
      } finally {
        await app.dispose();
      }
    });
  }

  test('refuses to mount at another path than its basePath', async () => {
    const shop = await createShop();
    const { billing } = shop.connect({});
    const refused = await throwingRejectionOf(application(billing, '/app'));
    expect(refused).toThrow('another path');
  });
});
