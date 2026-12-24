/** Features given without a purchase. */

import { describe, expect, test } from 'bun:test';
import {
  countedStorage,
  createShop,
  DAY,
  START,
  watched,
  type Shop,
} from './billing.test-support.ts';
import type { GrantRequest } from './grants.ts';

const failureOf = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (error: unknown) => error,
  );

const tester = { feature: 'export', reason: 'Beta tester' } as const;
const at = (time: number) => new Date(time).toISOString();

async function features(shop: Shop) {
  const summary = await shop.billing.summary('ada');
  return summary.features;
}

describe('grant', () => {
  test('gives its feature until it expires, and then summary leaves it out', async () => {
    const shop = await createShop();
    const expiresAt = at(START + DAY);
    const given = await shop.billing.grant('ada', { ...tester, expiresAt });
    expect(given).toStrictEqual({ id: expect.any(String), ...tester, expiresAt });
    expect(await shop.billing.summary('ada')).toMatchObject({
      features: ['export'],
      grants: [given],
    });
    shop.clock.advance(DAY - 1);
    expect(await shop.billing.has('ada', 'export')).toBe(true);
    shop.clock.advance(1);
    expect(await shop.billing.summary('ada')).toMatchObject({ features: [], grants: [] });
    expect(await shop.billing.has('ada', 'export')).toBe(false);
  });

  test('works for an account with no customer, and asks Stripe nothing', async () => {
    const shop = await createShop();
    const { fetch, requests } = watched(shop.standIn);
    const { billing } = shop.connect({ fetch });
    const given = await billing.grant('ada', tester);
    expect(given).toStrictEqual({ id: expect.any(String), ...tester });
    shop.clock.advance(3650 * DAY);
    expect(await billing.summary('ada')).toStrictEqual({
      plan: null,
      purchases: [],
      grants: [given],
      features: ['export'],
      checkedAt: null,
    });
    expect(requests).toEqual([]);
    expect(await shop.attemptKeys()).toEqual([]);
    expect(await shop.record('ada')).toStrictEqual({
      version: 1,
      customers: [],
      customerRequest: null,
      attemptedAt: null,
      facts: null,
      grants: [{ id: given.id, ...tester, expiresAt: null }],
    });
  });

  test('saves the time it expires in milliseconds', async () => {
    const shop = await createShop();
    await shop.billing.grant('ada', { ...tester, expiresAt: '2027-01-02T01:00:00+01:00' });
    expect(await shop.record('ada')).toMatchObject({ grants: [{ expiresAt: START + DAY }] });
  });

  test('is never removed by a refresh, a refund, a cancellation or a deletion', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    const plan = await shop.buy('ada', 'pro.monthly');
    const given = await shop.billing.grant('ada', tester);
    await shop.billing.refresh('ada');
    shop.standIn.refund(theme.charge);
    shop.standIn.endSubscription(plan.subscription);
    await shop.billing.refresh('ada');
    expect(await features(shop)).toEqual(['export']);
    shop.standIn.deleteCustomer(theme.customer);
    expect(await shop.billing.refresh('ada')).toMatchObject({
      grants: [given],
      features: ['export'],
    });
  });

  test('copies what it is given before it awaits anything', async () => {
    const shop = await createShop();
    const request = { feature: 'export' as const, reason: 'Beta tester' };
    const granting = shop.billing.grant('ada', request);
    request.reason = 'Changed after the call';
    expect(await granting).toMatchObject({ reason: 'Beta tester' });
  });

  const refused: [string, unknown][] = [
    ['no request at all', undefined],
    ['a request that is null', null],
    ['a feature the catalog does not have', { ...tester, feature: 'sharing' }],
    ['a feature that is a name every object has', { ...tester, feature: 'toString' }],
    ['no reason', { feature: 'export' }],
    ['an expiry that is now', { ...tester, expiresAt: at(START) }],
    ['an expiry in the past', { ...tester, expiresAt: at(START - 1) }],
    ['an expiry that is words', { ...tester, expiresAt: 'tomorrow' }],
    ['an expiry with no time of day', { ...tester, expiresAt: '2027-02-01' }],
    ['an expiry with no time zone', { ...tester, expiresAt: '2027-02-01T00:00:00' }],
    ['an expiry on a day that does not exist', { ...tester, expiresAt: '2027-02-30T00:00:00Z' }],
    ['an expiry at hour 24', { ...tester, expiresAt: '2027-02-01T24:00:00Z' }],
    ['an expiry in month 13', { ...tester, expiresAt: '2027-13-01T00:00:00Z' }],
    ['an expiry that is a number', { ...tester, expiresAt: START + DAY }],
    ['an expiry that is null', { ...tester, expiresAt: null }],
  ];
  for (const [what, request] of refused) {
    test(`refuses ${what} before any read or write`, async () => {
      const shop = await createShop();
      const { counted, calls } = countedStorage(shop.storage);
      const { billing } = shop.connect({ storage: counted });
      const granting = billing.grant('ada', request as GrantRequest<'export'>);
      expect(await failureOf(granting)).toMatchObject({ code: 'invalid-input' });
      expect(calls).toEqual([]);
    });
  }

  test('refuses an account id billing does not accept', async () => {
    const shop = await createShop();
    const { counted, calls } = countedStorage(shop.storage);
    const { billing } = shop.connect({ storage: counted });
    expect(await failureOf(billing.grant('', tester))).toMatchObject({ code: 'invalid-input' });
    expect(await failureOf(billing.removeGrant('', 'g1'))).toMatchObject({
      code: 'invalid-input',
    });
    expect(calls).toEqual([]);
  });
});

describe('removeGrant', () => {
  test('says whether there was one', async () => {
    const shop = await createShop();
    const first = await shop.billing.grant('ada', tester);
    const second = await shop.billing.grant('ada', { feature: 'themes', reason: 'Friend' });
    expect(await shop.billing.removeGrant('ada', first.id)).toBe(true);
    expect(await shop.billing.removeGrant('ada', first.id)).toBe(false);
    expect(await shop.billing.summary('ada')).toMatchObject({
      grants: [second],
      features: ['themes'],
    });
  });

  test('writes nothing for an account or a grant there is not', async () => {
    const shop = await createShop();
    const { counted, calls } = countedStorage(shop.storage);
    const { billing } = shop.connect({ storage: counted });
    expect(await billing.removeGrant('ada', 'g1')).toBe(false);
    expect(calls).toEqual(['get']);
  });
});
