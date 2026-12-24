/** `onPurchase`: told at least once of each purchase that was paid. */

import type { Purchase } from '@lostgradient/billing';
import type { Storage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import {
  createShop,
  overriding,
  shopCatalog,
  type Shop,
  type ShopOptions,
} from './billing.test-support.ts';
import { defineCatalog } from './catalog.ts';

/** A shop whose hook notes each call, and throws while `failing` says so. */
async function hooked(options: ShopOptions = {}) {
  const told: Purchase[] = [];
  const hook = { failing: false };
  async function onPurchase(purchase: Purchase) {
    told.push(purchase);
    if (hook.failing) throw new Error('could not send to card@example.com');
  }
  const shop = await createShop({ ...options, onPurchase });
  return { ...shop, told, hook, onPurchase };
}

const hooks = async (shop: Awaited<ReturnType<typeof hooked>>) => {
  const sessions = await shop.sessions('ada');
  return sessions.map(({ hook }) => hook);
};

/** A store whose first write lands, and whose caller then never hears of it. */
function stopsAfterTheFirstWrite(storage: Storage): Storage {
  let stopped = false;
  return {
    capabilities: () => storage.capabilities(),
    get: (key) => storage.get(key),
    put: (key, value) => storage.put(key, value),
    delete: (key) => storage.delete(key),
    batch: (operations) => storage.batch(operations),
    scan: (prefix, options) => storage.scan(prefix, options),
    async conditionalBatch(conditions, operations) {
      const written = await storage.conditionalBatch!(conditions, operations);
      if (stopped) return written;
      stopped = true;
      throw new Error('The process stopped');
    },
    [Symbol.dispose]: () => {},
  };
}

describe('onPurchase', () => {
  test('is told once of each paid session, with its product and price', async () => {
    const shop = await hooked();
    const theme = await shop.buy('ada', 'themes.lifetime');
    const plan = await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    await shop.billing.refresh('ada');
    expect(shop.told.toSorted((a, b) => a.price.localeCompare(b.price))).toStrictEqual([
      { accountId: 'ada', purchaseId: plan.session, product: 'pro', price: 'pro.monthly' },
      {
        accountId: 'ada',
        purchaseId: theme.session,
        product: 'themes',
        price: 'themes.lifetime',
      },
    ]);
    expect(await hooks(shop)).toEqual(['done', 'done']);
  });

  test('is not told of a renewal or a plan switch', async () => {
    const shop = await hooked();
    const plan = await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    shop.standIn.renewSubscription(plan.subscription);
    await shop.billing.refresh('ada');
    const yearly = await shop.priceId('pro.yearly');
    shop.standIn.switchSubscription(plan.subscription, yearly.id);
    await shop.billing.refresh('ada');
    expect(shop.told).toHaveLength(1);
  });

  for (const price of ['themes.lifetime', 'pro.monthly']) {
    for (const [outcome, count] of [
      ['succeeded', 1],
      ['failed', 0],
    ] as const) {
      test(`waits for a slow payment for ${price} that ${outcome}`, async () => {
        const shop = await hooked();
        const bought = await shop.buy('ada', price, { payment: 'processing' });
        await shop.billing.refresh('ada');
        expect(shop.told).toEqual([]);
        expect(await hooks(shop)).toEqual(['not-due']);
        shop.standIn.settlePayment(bought.session, outcome);
        await shop.billing.refresh('ada');
        expect(shop.told).toHaveLength(count);
      });
    }
  }

  test('is told of a price the catalog has since dropped', async () => {
    const shop = await hooked();
    await shop.buy('ada', 'themes.lifetime');
    const { themes: _, ...products } = shopCatalog('shop').products;
    const catalog = defineCatalog({ ...shopCatalog('shop'), products });
    await shop.connect({ catalog }).billing.refresh('ada');
    expect(shop.told).toMatchObject([{ product: 'themes', price: 'themes.lifetime' }]);
  });

  test('has to run is saved with the payment, so the next refresh runs it', async () => {
    const shop = await hooked();
    const theme = await shop.buy('ada', 'themes.lifetime');
    const stopped = shop.connect({ storage: stopsAfterTheFirstWrite(shop.storage) });
    expect(await rejectionOf(stopped.billing.refresh('ada'))).toMatchObject({
      message: 'The process stopped',
    });
    expect(shop.told).toEqual([]);
    expect(await hooks(shop)).toEqual(['waiting']);
    await shop.billing.refresh('ada');
    expect(shop.told).toMatchObject([{ purchaseId: theme.session }]);
    expect(await hooks(shop)).toEqual(['done']);
  });

  test('that throws is tried once by each later refresh until it succeeds', async () => {
    const shop = await hooked();
    await shop.buy('ada', 'themes.lifetime');
    shop.hook.failing = true;
    for (const calls of [1, 2, 3]) {
      expect(await shop.billing.refresh('ada')).toMatchObject({ features: ['themes'] });
      expect(shop.told).toHaveLength(calls);
    }
    expect(await hooks(shop)).toEqual(['waiting']);
    expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual(
      Array.from({ length: 3 }, () => ['purchase-hook-failed', 'ada']),
    );
    expect(shop.errors[0]!.message).not.toContain('card@example.com');
    expect(shop.errors[0]).not.toHaveProperty('cause');
    shop.hook.failing = false;
    await shop.billing.refresh('ada');
    await shop.billing.refresh('ada');
    expect(shop.told).toHaveLength(4);
    expect(await hooks(shop)).toEqual(['done']);
  });

  test('that fails for one purchase is still told of the next', async () => {
    const told: string[] = [];
    const shop = await createShop({
      onPurchase: ({ price }) => {
        told.push(price);
        if (price === 'pro.monthly') throw new Error('No');
      },
    });
    await shop.buy('ada', 'themes.lifetime');
    await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    expect(told.toSorted()).toEqual(['pro.monthly', 'themes.lifetime']);
    const sessions = await shop.sessions('ada');
    const states = sessions.map(({ price, hook }) => [price, hook]);
    expect(states.toSorted(([a], [b]) => a!.localeCompare(b!))).toEqual([
      ['pro.monthly', 'waiting'],
      ['themes.lifetime', 'done'],
    ]);
  });

  for (const [what, failing] of [
    ['', false],
    [', even if it then throws', true],
  ] as const) {
    test(`can grant, and refresh returns what it saved${what}`, async () => {
      const shop: Shop = await createShop({
        onPurchase: async ({ accountId }) => {
          await shop.billing.grant(accountId, { feature: 'priority', reason: 'Bonus' });
          if (failing) throw new Error('No');
        },
      });
      await shop.buy('ada', 'themes.lifetime');
      const returned = await shop.billing.refresh('ada');
      expect(returned.features).toEqual(['themes', 'priority']);
      expect(returned).toEqual(await shop.billing.summary('ada'));
    });
  }

  test('does not fail `refresh` when the record cannot be read back afterwards', async () => {
    const shop = await hooked();
    await shop.buy('ada', 'themes.lifetime');
    let marked = false;
    const storage = overriding(shop.storage, {
      get: async (key) => {
        if (marked) throw new Error('The store is down');
        return shop.storage.get(key);
      },
      conditionalBatch: async (conditions, operations) => {
        const written = await shop.storage.conditionalBatch!(conditions, operations);
        // The first write after the hook ran is the one that marks its purchase.
        marked = shop.told.length > 0;
        return written;
      },
    });
    const returned = await shop.connect({ storage }).billing.refresh('ada');
    expect(marked).toBe(true);
    expect(returned.features).toEqual(['themes']);
    expect(await hooks(shop)).toEqual(['done']);
  });

  test('added later is not told of purchases already saved', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    const told: Purchase[] = [];
    const later = shop.connect({ onPurchase: (purchase) => void told.push(purchase) });
    await later.billing.refresh('ada');
    expect(told).toEqual([]);
  });

  test('keeps waiting while a caller with no hook refreshes', async () => {
    const shop = await hooked();
    await shop.buy('ada', 'themes.lifetime');
    shop.hook.failing = true;
    await shop.billing.refresh('ada');
    const hookless = shop.connect({ onPurchase: undefined as never });
    await hookless.billing.refresh('ada');
    expect(await hooks(shop)).toEqual(['waiting']);
    expect(shop.told).toHaveLength(1);
    shop.hook.failing = false;
    await shop.billing.refresh('ada');
    expect(shop.told).toHaveLength(2);
  });
});
