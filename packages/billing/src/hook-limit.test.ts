/** An `onPurchase` call that does not finish is waited for only so long. */

import { quietFor } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { createShop, DAY, type Shop } from './billing.test-support.ts';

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
    let done = false;
    const refreshed = shop.billing.refresh('ada').then(() => (done = true));
    await entered;
    jest.advanceTimersByTime(LIMIT - 1);
    await quietFor(20);
    expect(done).toBe(false);
    jest.advanceTimersByTime(1);
    await refreshed;
    jest.useRealTimers();
    expect(shop.errors.map(({ code }) => code)).toEqual(['purchase-hook-failed']);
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

  test('leaves no timer behind when it ends in time', async () => {
    const shop = await createShop({ onPurchase: () => {} });
    await shop.buy('ada', 'themes.lifetime');
    jest.useFakeTimers();
    await shop.billing.refresh('ada');
    expect(jest.getTimerCount()).toBe(0);
  });
});
