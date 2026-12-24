/**
 * What an application sells, described in one TypeScript file.
 *
 * This module imports nothing, so a pricing page in a browser can import the catalog without
 * pulling in the Stripe SDK.
 */

/** How often a price is charged. */
export type Interval = 'monthly' | 'yearly' | 'once';

/** One price of a product. Amounts are whole numbers in the currency's smallest unit. */
export interface Price<I extends Interval = Interval> {
  /** `once` is a one-time purchase; the others repeat. */
  readonly interval: I;
  /** The amount, in the currency's smallest unit: cents for US dollars. */
  readonly amount: number;
}

/** Prices a product by the month. */
export function monthly(amount: number): Price<'monthly'> {
  return { interval: 'monthly', amount };
}

/** Prices a product by the year. */
export function yearly(amount: number): Price<'yearly'> {
  return { interval: 'yearly', amount };
}

/** Prices a product that is bought once. */
export function once(amount: number): Price<'once'> {
  return { interval: 'once', amount };
}

/** One thing an application sells. Its prices either all repeat or are all paid once. */
export interface Product<Feature extends string = string> {
  /** The name a buyer sees. */
  readonly name: string;
  /** The Stripe tax code, such as `txcd_10103001`. */
  readonly taxCode: string;
  /** The features that owning this product grants. */
  readonly features: readonly Feature[];
  /** Prices by name, such as `monthly`. */
  readonly prices:
    Readonly<Record<string, Price<'monthly' | 'yearly'>>> | Readonly<Record<string, Price<'once'>>>;
  /** A product no longer sold. It stays here so that people who bought it keep its features. */
  readonly retired?: boolean;
}

/** Who handles tax: Stripe as the seller, or the application with its own registrations. */
export type Seller = 'stripe' | 'self';

/** A validated catalog, as `defineCatalog` returns it. */
export interface Catalog<
  Feature extends string = string,
  Products extends Readonly<Record<string, Product<Feature>>> = Readonly<
    Record<string, Product<Feature>>
  >,
> {
  /** The application's name. It is part of every lookup key and all Stripe metadata. */
  readonly application: string;
  /** A three-letter ISO 4217 code in lower case, such as `usd`. */
  readonly currency: string;
  /** `stripe` unless the catalog says otherwise. */
  readonly seller: Seller;
  /** Every feature a product may grant. */
  readonly features: readonly Feature[];
  /** Products by name, such as `pro`. */
  readonly products: Products;
}

/** What `defineCatalog` accepts. */
export interface CatalogDefinition<
  Feature extends string,
  Products extends Readonly<Record<string, Product<NoInfer<Feature>>>>,
> {
  /** The application's name: lower-case letters, digits and hyphens, starting with a letter. */
  readonly application: string;
  /** A three-letter ISO 4217 code in lower case, such as `usd`. */
  readonly currency: string;
  /** `stripe` (the default) or `self`. */
  readonly seller?: Seller;
  /** Every feature a product may grant. */
  readonly features: readonly Feature[];
  /** Products by name. */
  readonly products: Products;
}

const NAME = /^[a-z][a-z0-9-]*$/;
const CURRENCY = /^[a-z]{3}$/;
const INTERVALS: ReadonlySet<string> = new Set<Interval>(['monthly', 'yearly', 'once']);
/** Stripe's limit on a price's lookup key. */
const MAXIMUM_LOOKUP_KEY_LENGTH = 200;

function fail(entry: string, problem: string): never {
  throw new Error(`Invalid catalog: ${entry} ${problem}`);
}

function checkName(entry: string, name: unknown): void {
  if (typeof name !== 'string' || !NAME.test(name)) {
    fail(entry, 'must be lower-case letters, digits and hyphens, starting with a letter');
  }
}

function checkText(entry: string, value: unknown): void {
  if (typeof value !== 'string' || value.trim() === '') fail(entry, 'must not be empty');
}

function checkFeatures(entry: string, features: unknown): asserts features is string[] {
  if (!Array.isArray(features)) fail(entry, 'must be a list');
  const seen = new Set<unknown>();
  for (const feature of features) {
    checkText(`a feature in ${entry}`, feature);
    if (seen.has(feature)) fail(entry, `lists "${String(feature)}" twice`);
    seen.add(feature);
  }
}

function copyPrices(entry: string, prices: unknown): Record<string, Price> {
  if (typeof prices !== 'object' || prices === null || Object.keys(prices).length === 0) {
    fail(entry, 'has no price');
  }
  const copy: Record<string, Price> = {};
  const kinds = new Set<boolean>();
  for (const [name, price] of Object.entries(prices as Record<string, Price | undefined>)) {
    const path = `${entry}.${name}`;
    checkName(`the price name of ${path}`, name);
    if (price === undefined || !INTERVALS.has(price.interval)) {
      fail(path, 'must be made with monthly, yearly or once');
    }
    if (!Number.isSafeInteger(price.amount) || price.amount <= 0) {
      fail(path, 'must have an amount that is a positive whole number');
    }
    kinds.add(price.interval === 'once');
    copy[name] = Object.freeze({ interval: price.interval, amount: price.amount });
  }
  if (kinds.size > 1) fail(entry, 'mixes a once price with a repeating price');
  return Object.freeze(copy);
}

/**
 * Validates a catalog and returns a frozen copy of it, with `seller` filled in.
 *
 * @throws Error naming the entry, for an amount that is not a positive whole number, an empty or
 * repeated feature, a product with no price, or a name that is not lower-case letters, digits and
 * hyphens starting with a letter.
 */
export function defineCatalog<
  const Feature extends string,
  const Products extends Readonly<Record<string, Product<NoInfer<Feature>>>>,
>(definition: CatalogDefinition<Feature, Products>): Catalog<Feature, Products> {
  const { application, currency, seller = 'stripe', features, products } = definition;
  checkName('application', application);
  if (typeof currency !== 'string' || !CURRENCY.test(currency)) {
    fail('currency', 'must be a three-letter code in lower case, such as usd');
  }
  if (seller !== 'stripe' && seller !== 'self') fail('seller', 'must be stripe or self');
  checkFeatures('features', features);
  const known = new Set<string>(features);
  const copy: Record<string, Product<Feature>> = {};
  if (typeof products !== 'object' || products === null) fail('products', 'must be an object');
  for (const [name, product] of Object.entries(products as Record<string, Product<Feature>>)) {
    const entry = `products.${name}`;
    checkName(`the product name of ${entry}`, name);
    if (typeof product !== 'object' || product === null) fail(entry, 'must be an object');
    checkText(`${entry}.name`, product.name);
    checkText(`${entry}.taxCode`, product.taxCode);
    checkFeatures(`${entry}.features`, product.features);
    for (const feature of product.features) {
      if (!known.has(feature)) fail(`${entry}.features`, `names the unknown feature "${feature}"`);
    }
    const prices = copyPrices(`${entry}.prices`, product.prices);
    for (const price of Object.keys(prices)) {
      if (`${application}.${name}.${price}`.length > MAXIMUM_LOOKUP_KEY_LENGTH) {
        fail(`${entry}.prices.${price}`, 'makes a lookup key longer than 200 characters');
      }
    }
    copy[name] = Object.freeze({
      name: product.name,
      taxCode: product.taxCode,
      features: Object.freeze([...product.features]),
      prices: prices as Product['prices'],
      ...(product.retired ? { retired: true } : {}),
    });
  }
  return Object.freeze({
    application,
    currency,
    seller,
    features: Object.freeze([...features]),
    products: Object.freeze(copy) as Products,
  });
}
