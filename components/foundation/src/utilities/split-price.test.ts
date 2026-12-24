import { describe, expect, test } from 'bun:test';

import { splitPrice } from './split-price.ts';

describe('splitPrice', () => {
  test.each([
    ['$9/mo', '$9', '/mo'],
    ['$29 / month', '$29', '/month'],
    ['€12 /mo', '€12', '/mo'],
    [' $29/month ', '$29', '/month'],
  ])('splits %p into its amount and period', (price, amount, unit) => {
    expect(splitPrice(price)).toEqual({ amount, unit });
  });

  test.each(['Free', '$29 per month', ' Contact us ', 'km/h and more words than a period'])(
    'leaves %p exactly as given, since it names no period',
    (price) => {
      expect(splitPrice(price)).toEqual({ amount: price, unit: '' });
    },
  );

  test('takes a given period as written and does not split the price', () => {
    expect(splitPrice('$5/seat', ' / month')).toEqual({ amount: '$5/seat', unit: ' / month' });
  });
});
