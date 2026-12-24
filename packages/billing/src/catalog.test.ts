import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { defineCatalog, monthly, once, yearly, type Catalog } from './catalog.ts';

const product = {
  name: 'Pro',
  taxCode: 'txcd_10103001',
  features: ['export'],
  prices: { monthly: monthly(1200), yearly: yearly(12_000) },
} as const;

const catalog = {
  application: 'demo',
  currency: 'usd',
  features: ['export'],
  products: { pro: product },
} as const;

/** `catalog` with its one product changed. */
const withProduct = (change: object, name = 'pro') => ({
  ...catalog,
  products: { [name]: { ...product, ...change } },
});

test('returns a frozen catalog with Stripe as the seller', () => {
  const defined = defineCatalog(catalog);
  expect(defined.seller).toBe('stripe');
  expect(defined.products.pro.prices).toEqual({
    monthly: { interval: 'monthly', amount: 1200 },
    yearly: { interval: 'yearly', amount: 12_000 },
  });
  expect(Object.isFrozen(defined.products.pro.prices)).toBe(true);
  expect(defineCatalog({ ...catalog, seller: 'self' }).seller).toBe('self');
  expect(defineCatalog(defined)).toEqual(defined);
});

describe('refuses, naming the entry,', () => {
  const amount = (value: number) => withProduct({ prices: { monthly: monthly(value) } });
  test.each([
    ['a zero amount', amount(0), 'products.pro.prices.monthly'],
    ['a negative amount', amount(-5), 'products.pro.prices.monthly'],
    ['a fractional amount', amount(12.5), 'products.pro.prices.monthly'],
    ['an amount that is not a number', amount(Number.NaN), 'products.pro.prices.monthly'],
    ['an empty feature', { ...catalog, features: ['export', ''] }, 'features'],
    ['a repeated feature', { ...catalog, features: ['export', 'export'] }, 'features lists'],
    ['an empty product feature', withProduct({ features: [''] }), 'products.pro.features'],
    [
      'a repeated product feature',
      withProduct({ features: ['export', 'export'] }),
      'products.pro.features',
    ],
    ['an unknown feature', withProduct({ features: ['other'] }), 'products.pro.features'],
    ['a product with no price', withProduct({ prices: {} }), 'products.pro.prices has no price'],
    ['an upper-case application', { ...catalog, application: 'Demo' }, 'application'],
    ['an application starting with a digit', { ...catalog, application: '1demo' }, 'application'],
    ['a product name with a dot', withProduct({}, 'pro.max'), 'products.pro.max'],
    ['a product name with an underscore', withProduct({}, 'pro_max'), 'products.pro_max'],
    [
      'a price name that starts with a hyphen',
      withProduct({ prices: { '-monthly': monthly(1) } }),
      'products.pro.prices.-monthly',
    ],
    [
      'a price name with a space',
      withProduct({ prices: { 'per month': monthly(1) } }),
      'products.pro.prices.per month',
    ],
    [
      'a once price beside a repeating one',
      withProduct({ prices: { monthly: monthly(1), lifetime: once(2) } }),
      'products.pro.prices mixes',
    ],
    ['an upper-case currency', { ...catalog, currency: 'USD' }, 'currency'],
    ['a missing tax code', withProduct({ taxCode: undefined }), 'products.pro.taxCode'],
    ['an empty display name', withProduct({ name: ' ' }), 'products.pro.name'],
    ['no products', { ...catalog, products: undefined }, 'products must be an object'],
    ['a product that is no object', { ...catalog, products: { pro: null } }, 'products.pro must'],
    ['an unknown seller', { ...catalog, seller: 'other' }, 'seller'],
    [
      'a lookup key over 200 characters',
      withProduct({}, 'p'.repeat(200)),
      'lookup key longer than 200',
    ],
  ])('%s', (_case, definition, entry) => {
    expect(() => defineCatalog(definition as unknown as Catalog)).toThrow(entry);
  });
});

test('types refuse an unknown feature, a missing tax code and mixed prices', () => {
  // These calls are checked by `typecheck`; each would also throw if run.
  const unused = () => {
    defineCatalog({
      application: 'demo',
      currency: 'usd',
      features: ['export'],
      // @ts-expect-error `sharing` is not one of the catalog's features.
      products: { pro: { ...product, features: ['sharing'] } },
    });
    defineCatalog({
      application: 'demo',
      currency: 'usd',
      features: ['export'],
      // @ts-expect-error A product needs a tax code.
      products: { pro: { name: 'Pro', features: ['export'], prices: { monthly: monthly(1) } } },
    });
    defineCatalog({
      application: 'demo',
      currency: 'usd',
      features: ['export'],
      products: {
        pro: {
          name: 'Pro',
          taxCode: 'txcd_10103001',
          features: ['export'],
          // @ts-expect-error A product's prices either all repeat or are all paid once.
          prices: { monthly: monthly(1), lifetime: once(2) },
        },
      },
    });
  };
  expect(unused).toBeInstanceOf(Function);
});

test('the catalog entry point imports nothing, so a browser gets no SDK', async () => {
  const source = await Bun.file(join(import.meta.dir, 'catalog.ts')).text();
  expect(new Bun.Transpiler({ loader: 'ts' }).scanImports(source)).toEqual([]);
  // `scanImports` drops type-only imports, which cost a browser nothing but are absent too.
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'catalog.ts')],
    target: 'browser',
  });
  expect(built.success).toBe(true);
  expect(await built.outputs[0]!.text()).not.toContain('stripe.com');
});
