/** An `onPurchase` call that does not finish is waited for only so long. */

import { quietFor } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { createShop, DAY, overriding, type Shop } from './billing.test-support.ts';

const LIMIT = 60_000;

/** A shop whose first `onPurchase` call ends only when the test ends it. */
async function hanging(later: () => void | Promise<void> = () => {}) {
  const first = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const calls: string[] = [];
  const shop = await createShop({
    onPurchase: ({ accountId }) => {
      calls.push(accountId);
      if (calls.length > 1) return later();
      entered.resolve();
      return first.promise;
    },
  });
  return { shop, calls, first, entered: entered.promise };
}

/** Starts a refresh whose call hangs, and lets the limit pass with no real waiting. */
async function pastTheLimit(shop: Shop, entered: Promise<void>) {
  jest.useFakeTimers();
  const refreshed = shop.billing.refresh('ada');
  await entered;
  jest.advanceTimersByTime(LIMIT);
  await refreshed;
  jest.useRealTimers();
}

const hooksOf = async (shop: Shop, account = 'ada') => {
  const sessions = await shop.sessions(account);
  return sessions.map(({ hook }) => hook);
};

afterEach(() => void jest.useRealTimers());

describe('an onPurchase call that does not finish', () => {
  test('is waited for 60 seconds, reported, and made again by the next refresh', async () => {
    const { shop, calls, entered } = await hanging();
    await shop.buy('ada', 'themes.lifetime');
    jest.useFakeTimers();
    const refreshed = shop.billing.refresh('ada');
    await entered;
    // The limit reports from inside its timer, so nothing has to be waited for to see it.
    jest.advanceTimersByTime(LIMIT - 1);
    expect(shop.errors).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(shop.errors.map(({ code }) => code)).toEqual(['purchase-hook-failed']);
    await refreshed;
    jest.useRealTimers();
    expect(shop.errors[0]!.message).toContain('did not finish within 60 seconds');
    expect(await hooksOf(shop)).toEqual(['waiting']);
    await shop.billing.refresh('ada');
    expect(calls).toHaveLength(2);
    expect(await hooksOf(shop)).toEqual(['done']);
  });

  test('does not keep refreshStale from the accounts behind it', async () => {
    const { shop, calls, entered } = await hanging();
    await shop.buy('ada', 'themes.lifetime');
    shop.clock.advance(DAY);
    await shop.buy('grace', 'themes.lifetime');
    shop.clock.advance(DAY);
    jest.useFakeTimers();
    const swept = shop.billing.refreshStale({ limit: 10 });
    await entered;
    jest.advanceTimersByTime(LIMIT);
    await swept;
    expect(calls).toEqual(['ada', 'grace']);
    expect(await hooksOf(shop, 'grace')).toEqual(['done']);
  });

  test('marks the purchase told of if it succeeds late', async () => {
    const { shop, calls, first, entered } = await hanging();
    await shop.buy('ada', 'themes.lifetime');
    await pastTheLimit(shop, entered);
    first.resolve();
    await quietFor(20);
    expect(await hooksOf(shop)).toEqual(['done']);
    await shop.billing.refresh('ada');
    expect(calls).toHaveLength(1);
  });

  test('that fails late is not reported again and leaves a newer call shared', async () => {
    const second = Promise.withResolvers<void>();
    const again = Promise.withResolvers<void>();
    const { shop, calls, first, entered } = await hanging(() => {
      again.resolve();
      return second.promise;
    });
    await shop.buy('ada', 'themes.lifetime');
    await pastTheLimit(shop, entered);
    const running = shop.billing.refresh('ada');
    await again.promise;
    first.reject(new Error('late'));
    await quietFor(20);
    const sharing = shop.billing.refresh('ada');
    await quietFor(20);
    expect(calls).toHaveLength(2);
    second.resolve();
    await Promise.all([running, sharing]);
    expect(shop.errors.map(({ code }) => code)).toEqual(['purchase-hook-failed']);
    expect(await hooksOf(shop)).toEqual(['done']);
  });

  /** A shop, and a caller of it for which one operation on the store is held until released. */
  async function holding(operation: 'load' | 'mark') {
    const calls: string[] = [];
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    async function hold() {
      entered.resolve();
      await release.promise;
    }
    // The read is saved first. Then the closed check loads, and then the shared call does.
    let loads: number | undefined;
    let marking = false;
    const storage = overriding(shop.storage, {
      get: async (key) => {
        if (operation === 'load' && loads !== undefined && ++loads === 2) await hold();
        return shop.storage.get(key);
      },
      conditionalBatch: async (conditions, operations) => {
        if (marking) {
          marking = false;
          await hold();
        }
        const written = await shop.storage.conditionalBatch!(conditions, operations);
        loads ??= 0;
        return written;
      },
    });
    const { billing } = shop.connect({
      storage,
      onPurchase: ({ accountId }) => {
        calls.push(accountId);
        marking = operation === 'mark' && calls.length === 1;
      },
    });
    /** Starts the refresh that hangs and lets the limit pass. */
    async function giveUp() {
      jest.useFakeTimers();
      const refreshed = billing.refresh('ada');
      await entered.promise;
      jest.advanceTimersByTime(LIMIT);
      await refreshed;
      jest.useRealTimers();
    }
    return { shop, billing, calls, giveUp, release: release.resolve };
  }

  test.each([
    ['load', 0],
    ['mark', 1],
  ] as const)(
    'because the store’s %s hangs is given up on, and the next refresh tells it',
    async (operation, called) => {
      const { shop, billing, calls, giveUp } = await holding(operation);
      await giveUp();
      expect(calls).toHaveLength(called);
      expect(await hooksOf(shop)).toEqual(['waiting']);
      expect(shop.errors.map(({ code }) => code)).toEqual(['purchase-hook-failed']);
      expect(shop.errors[0]!.message).not.toContain('onPurchase failed');
      await billing.refresh('ada');
      expect(calls).toHaveLength(called + 1);
      expect(await hooksOf(shop)).toEqual(['done']);
    },
  );

  test('during its load calls no onPurchase when the load ends', async () => {
    const { shop, calls, giveUp, release } = await holding('load');
    await giveUp();
    release();
    await quietFor(20);
    expect(calls).toEqual([]);
    expect(await hooksOf(shop)).toEqual(['waiting']);
  });

  test('leaves no timer behind when it ends in time', async () => {
    const shop = await createShop({ onPurchase: () => {} });
    await shop.buy('ada', 'themes.lifetime');
    jest.useFakeTimers();
    await shop.billing.refresh('ada');
    expect(jest.getTimerCount()).toBe(0);
  });
});
