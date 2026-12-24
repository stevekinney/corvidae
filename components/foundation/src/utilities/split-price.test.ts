import { describe, expect, test } from 'bun:test';

import { splitPrice } from './split-price.ts';

describe('splitPrice', () => {
  test.each([
    ['$9/mo', '$9', '/mo'],
    ['$29 / month', '$29', ' / month'],
    ['29 € / par mois', '29 €', ' / par mois'],
    [' $29/month ', ' $29', '/month '],
  ])('splits %p, keeping every character', (price, amount, unit) => {
    expect(splitPrice(price)).toEqual({ amount, unit });
  });

  test.each([
    '1/2 off',
    '24/7 support',
    '$10/$12',
    '$1/2 weeks',
    'Free',
    'Contact us',
    'km/h',
    '$29 per month',
  ])('leaves %p whole, since it names no period', (price) => {
    expect(splitPrice(price)).toEqual({ amount: price, unit: '' });
  });

  test('takes a given period as written and does not split the price', () => {
    expect(splitPrice('$5/seat', ' / month')).toEqual({ amount: '$5/seat', unit: ' / month' });
  });
});
