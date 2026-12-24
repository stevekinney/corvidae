/**
 * Makes a Stripe account match a catalog.
 *
 * A push is a plan computed from what Stripe holds now, then applied. It keeps no local state and
 * derives no idempotency key, so a run stopped anywhere is finished by planning again: every object
 * is found by its metadata or its lookup key. Lists are read rather than searched, because Stripe's
 * search lags behind its writes.
 *
 * Writes go in one order: products, prices (which move lookup keys), the portal configuration, and
 * only then archives, so the portal never offers an archived price. A retired product is archived
 * before its prices, because Stripe refuses to archive the default price of an active product.
 */

import type Stripe from 'stripe';
import type { Catalog, Interval, Price, Product } from './catalog.ts';

/** The products one portal configuration can offer (Stripe: "up to 10 products"). */
export const MAXIMUM_PORTAL_PRODUCTS = 10;
/** Stripe's page size limit, and the most lookup keys one list request takes. */
const PAGE_SIZE = 100;
const LOOKUP_KEY_BATCH = 10;

/** A push that changes nothing, because what Stripe holds cannot be made to match safely. */
export class PushRefusedError extends Error {
  override readonly name = 'PushRefusedError';
}

/** One write a push makes. */
export type Change =
  | { kind: 'create-product'; product: string }
  | { kind: 'update-product'; product: string; id: string; differences: string[] }
  | {
      kind: 'create-price';
      product: string;
      price: string;
      replaces: number | undefined;
      /** Whether this application's own price holds the lookup key, to be taken from it. */
      transfer: boolean;
    }
  | { kind: 'create-portal' }
  | { kind: 'update-portal'; id: string }
  | { kind: 'set-default-price'; product: string; id: string; price: string }
  | { kind: 'archive-price'; product: string; id: string; label: string }
  | { kind: 'archive-product'; product: string; id: string };

/** What a push would do, and the Stripe identifiers it already knows. */
export interface PushPlan {
  readonly catalog: Catalog;
  readonly changes: readonly Change[];
  /** Stripe product ids by product name. */
  readonly products: ReadonlyMap<string, string>;
  /** Stripe price ids of the current prices, by `<product>.<price>`. */
  readonly prices: ReadonlyMap<string, string>;
}

type Portal = Stripe.BillingPortal.Configuration;

async function collect<T>(list: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const item of list) found.push(item);
  return found;
}

/** Active and inactive objects: Stripe's price list returns only active ones unless asked. */
async function both<T>(list: (active: boolean) => AsyncIterable<T>): Promise<T[]> {
  const current = await collect(list(true));
  const archived = await collect(list(false));
  return [...current, ...archived];
}

const owns = (application: string, object: { metadata: Stripe.Metadata | null }): boolean =>
  object.metadata?.['application'] === application;

const idOf = (value: string | { id: string } | null | undefined): string | undefined =>
  typeof value === 'string' ? value : value?.id;

function matches(current: Stripe.Price, price: Price, currency: string): boolean {
  if (current.currency !== currency || current.unit_amount !== price.amount) return false;
  if (price.interval === 'once') return current.type === 'one_time';
  return (
    current.recurring?.interval === (price.interval === 'monthly' ? 'month' : 'year') &&
    current.recurring.interval_count === 1
  );
}

function productNamed(catalog: Catalog, name: string): Product {
  const product = Object.hasOwn(catalog.products, name) ? catalog.products[name] : undefined;
  if (product === undefined) throw new Error(`The catalog has no product "${name}"`);
  return product;
}

const pricesOf = (catalog: Catalog, product: string): [string, Price][] =>
  Object.entries(productNamed(catalog, product).prices);

function priceNamed(catalog: Catalog, product: string, name: string): Price {
  const price = pricesOf(catalog, product).find(([candidate]) => candidate === name)?.[1];
  if (price === undefined) throw new Error(`The catalog has no price "${product}.${name}"`);
  return price;
}

const repeats = (prices: [string, Price][]): boolean =>
  prices.some(([, price]) => price.interval !== 'once');

/** The products the portal lets a subscriber switch between. */
function switchable(catalog: Catalog): string[] {
  return Object.keys(catalog.products).filter(
    (name) => !productNamed(catalog, name).retired && repeats(pricesOf(catalog, name)),
  );
}

/** Reasons to refuse that the catalog alone shows. */
function catalogRefusals(catalog: Catalog): string[] {
  const refusals: string[] = [];
  const offered = switchable(catalog);
  if (offered.length > MAXIMUM_PORTAL_PRODUCTS) {
    refusals.push(
      `The catalog sells ${offered.length} subscription products, and one Stripe customer portal ` +
        `configuration offers at most ${MAXIMUM_PORTAL_PRODUCTS}. Retire some of them.`,
    );
  }
  for (const name of offered) {
    const intervals = new Set<Interval>();
    for (const [, price] of pricesOf(catalog, name)) {
      if (intervals.has(price.interval)) {
        refusals.push(
          `Product "${name}" has two ${price.interval} prices, and the Stripe customer portal ` +
            'offers one price for each interval.',
        );
      }
      intervals.add(price.interval);
    }
  }
  return refusals;
}

/** The catalog name of each of this application's products, refusing what cannot be matched. */
function productsByName(
  catalog: Catalog,
  products: Stripe.Product[],
  refusals: string[],
): Map<string, Stripe.Product> {
  const found = new Map<string, Stripe.Product>();
  for (const product of products) {
    const name = product.metadata['product'];
    if (name === undefined || !Object.hasOwn(catalog.products, name)) {
      refusals.push(
        `Stripe has product "${name ?? product.name}" (${product.id}) for this application, and ` +
          'the catalog no longer has it. Put it back, with `retired: true` to stop selling it.',
      );
      continue;
    }
    const other = found.get(name);
    if (other !== undefined) {
      refusals.push(
        `Stripe has two products for "${name}": ${other.id} and ${product.id}. Clear the ` +
          '`application` metadata of the one that is not in use.',
      );
    }
    found.set(name, product);
  }
  return found;
}

async function lookupKeyHolders(stripe: Stripe, keys: string[]): Promise<Stripe.Price[]> {
  const holders: Stripe.Price[] = [];
  for (let start = 0; start < keys.length; start += LOOKUP_KEY_BATCH) {
    const lookupKeys = keys.slice(start, start + LOOKUP_KEY_BATCH);
    const found = await both((active) =>
      stripe.prices.list({ lookup_keys: lookupKeys, active, limit: PAGE_SIZE }),
    );
    holders.push(...found);
  }
  return holders;
}

const sorted = (values: readonly string[]): string => values.toSorted().join(',');

/** Whether the portal configuration already offers exactly these prices and features. */
function portalMatches(portal: Portal, offered: ReadonlyMap<string, string[]>): boolean {
  const { subscription_cancel, payment_method_update, invoice_history, subscription_update } =
    portal.features;
  if (
    !portal.active ||
    !subscription_cancel.enabled ||
    subscription_cancel.mode !== 'at_period_end' ||
    !payment_method_update.enabled ||
    !invoice_history.enabled ||
    subscription_update.enabled !== offered.size > 0
  ) {
    return false;
  }
  if (offered.size === 0) return true;
  const current = subscription_update.products ?? [];
  return (
    sorted(subscription_update.default_allowed_updates) === 'price' &&
    subscription_update.proration_behavior === 'always_invoice' &&
    current.length === offered.size &&
    current.every((entry) => {
      const prices = offered.get(idOf(entry.product) ?? '');
      return prices !== undefined && sorted(prices) === sorted(entry.prices);
    })
  );
}

/**
 * The portal's offer: the current price ids of each switchable product, by product id. `undefined`
 * while one of them does not exist yet.
 */
function portalOffer(
  catalog: Catalog,
  products: ReadonlyMap<string, string>,
  prices: ReadonlyMap<string, string>,
): Map<string, string[]> | undefined {
  const offer = new Map<string, string[]>();
  for (const name of switchable(catalog)) {
    const product = products.get(name);
    const ids = pricesOf(catalog, name).map(([price]) => prices.get(`${name}.${price}`));
    if (product === undefined || ids.includes(undefined)) return undefined;
    offer.set(product, ids as string[]);
  }
  return offer;
}

/**
 * Reads this application's objects and returns the writes that would make them match the catalog.
 * Objects with another `application`, or none, never enter the plan.
 *
 * @throws PushRefusedError when a push would take something away from a buyer, or cannot finish.
 */
export async function planPush(stripe: Stripe, catalog: Catalog): Promise<PushPlan> {
  const { application, currency } = catalog;
  const refusals = catalogRefusals(catalog);

  const allProducts = await both((active) => stripe.products.list({ active, limit: PAGE_SIZE }));
  const ownProducts = allProducts.filter((product) => owns(application, product));
  const existing = productsByName(catalog, ownProducts, refusals);

  const ownPrices = new Map<string, Stripe.Price[]>();
  for (const [name, product] of existing) {
    const prices = await both((active) =>
      stripe.prices.list({ product: product.id, active, limit: PAGE_SIZE }),
    );
    ownPrices.set(
      name,
      prices.filter((price) => owns(application, price)),
    );
  }

  for (const [name, prices] of ownPrices) {
    const repeating = repeats(pricesOf(catalog, name));
    if (prices.some((price) => (price.type === 'recurring') !== repeating)) {
      refusals.push(
        `Product "${name}" cannot change between a once price and a repeating price. Retire it ` +
          'and add a product with a new name.',
      );
    }
  }

  const desiredKeys = Object.keys(catalog.products)
    .filter((name) => !productNamed(catalog, name).retired)
    .flatMap((name) => pricesOf(catalog, name).map(([price]) => `${application}.${name}.${price}`));
  const holders = await lookupKeyHolders(stripe, desiredKeys);
  const heldKeys = new Set(holders.map((holder) => holder.lookup_key));
  for (const holder of holders) {
    if (!owns(application, holder)) {
      refusals.push(
        `Price ${holder.id} holds the lookup key "${holder.lookup_key}" without this ` +
          "application's metadata. Remove its lookup key in Stripe.",
      );
    }
  }

  const allPortals = await both((active) =>
    stripe.billingPortal.configurations.list({
      active,
      limit: PAGE_SIZE,
      // Stripe leaves the offered products out of a configuration unless asked for them.
      expand: ['data.features.subscription_update.products'],
    }),
  );
  const portals = allPortals.filter((portal) => owns(application, portal));
  const activePortals = portals.filter((portal) => portal.active);
  if (activePortals.length > 1) {
    refusals.push(
      `Stripe has ${activePortals.length} active portal configurations for this application: ` +
        `${activePortals.map((portal) => portal.id).join(', ')}. Deactivate all but one.`,
    );
  }

  if (refusals.length > 0) throw new PushRefusedError(refusals.join('\n'));

  const products = new Map([...existing].map(([name, product]) => [name, product.id]));
  const current = new Map<string, string>();
  const creates: Change[] = [];
  const priceCreates: Change[] = [];
  const defaults: Change[] = [];
  const priceArchives: Change[] = [];
  const productArchives: Change[] = [];

  for (const [name, definition] of Object.entries(catalog.products)) {
    const product = existing.get(name);
    const prices = ownPrices.get(name) ?? [];
    const active = prices.filter((price) => price.active);
    const kept = new Set<string>();

    if (!definition.retired) {
      if (product === undefined) {
        creates.push({ kind: 'create-product', product: name });
      } else {
        const differences = [
          ...(product.name === definition.name ? [] : ['name']),
          ...(idOf(product.tax_code) === definition.taxCode ? [] : ['tax code']),
          ...(product.active ? [] : ['active']),
        ];
        if (differences.length > 0) {
          creates.push({ kind: 'update-product', product: name, id: product.id, differences });
        }
      }
      for (const [priceName, price] of pricesOf(catalog, name)) {
        const lookupKey = `${application}.${name}.${priceName}`;
        const holder = active.find((candidate) => candidate.lookup_key === lookupKey);
        if (holder !== undefined && matches(holder, price, currency)) {
          kept.add(holder.id);
          current.set(`${name}.${priceName}`, holder.id);
        } else {
          priceCreates.push({
            kind: 'create-price',
            product: name,
            price: priceName,
            replaces: holder?.unit_amount ?? undefined,
            // Never asked for otherwise: Stripe would take the key from whoever got it since.
            transfer: heldKeys.has(lookupKey),
          });
        }
      }
    }

    // Stripe cannot clear a product's default price, only move it. A product still sold moves it
    // off a price that is archived, or about to be: one sold again still points at an old one.
    const defaultPrice = idOf(product?.default_price);
    const archived = active.filter((price) => !kept.has(price.id));
    if (
      product !== undefined &&
      !definition.retired &&
      prices.some((price) => price.id === defaultPrice && !kept.has(price.id))
    ) {
      defaults.push({
        kind: 'set-default-price',
        product: name,
        id: product.id,
        price: pricesOf(catalog, name)[0]![0],
      });
    }
    for (const price of archived) {
      priceArchives.push({
        kind: 'archive-price',
        product: name,
        id: price.id,
        label: price.lookup_key ?? `${price.unit_amount} ${price.currency}`,
      });
    }
    if (definition.retired && product?.active) {
      productArchives.push({ kind: 'archive-product', product: name, id: product.id });
    }
  }

  const portal = activePortals[0] ?? portals.toSorted((a, b) => b.created - a.created)[0];
  const offer = portalOffer(catalog, products, current);
  const portalChanges: Change[] =
    portal === undefined
      ? [{ kind: 'create-portal' }]
      : offer !== undefined && portalMatches(portal, offer)
        ? []
        : [{ kind: 'update-portal', id: portal.id }];

  return {
    catalog,
    changes: [
      ...creates,
      ...priceCreates,
      ...portalChanges,
      ...defaults,
      ...productArchives,
      ...priceArchives,
    ],
    products,
    prices: current,
  };
}

/** One line for each change, as `billing push` prints it. */
export function describeChange(change: Change, catalog: Catalog): string {
  const { application, currency } = catalog;
  switch (change.kind) {
    case 'create-product':
      return `create product ${change.product}`;
    case 'update-product':
      return `change product ${change.product} (${change.differences.join(', ')})`;
    case 'create-price': {
      const price = priceNamed(catalog, change.product, change.price);
      const was = change.replaces === undefined ? '' : `, replacing ${change.replaces}`;
      return (
        `create price ${change.product}.${change.price}: ${price.amount} ${currency} ` +
        `${price.interval}${was}`
      );
    }
    case 'create-portal':
      return `create the customer portal configuration for ${application}`;
    case 'update-portal':
      return `change the customer portal configuration ${change.id}`;
    case 'set-default-price':
      return `change product ${change.product} (default price becomes ${change.price})`;
    case 'archive-price':
      return `archive price ${change.label} of ${change.product} (${change.id})`;
    case 'archive-product':
      return `archive product ${change.product} (${change.id})`;
  }
}

function portalFeatures(offer: ReadonlyMap<string, string[]>) {
  return {
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
    subscription_update:
      offer.size === 0
        ? { enabled: false }
        : {
            enabled: true,
            default_allowed_updates: ['price'],
            // A switch is billed when it is made, so an upgrade is never free until renewal.
            proration_behavior: 'always_invoice',
            products: [...offer].map(([product, prices]) => ({ product, prices })),
          },
  } satisfies Stripe.BillingPortal.ConfigurationCreateParams['features'];
}

/** What the writes of a push left behind. */
export interface PushResult {
  /** The portal configuration it wrote, when that one is the account's default. */
  readonly defaultPortal: string | undefined;
}

/** Makes the writes of a plan, in order. It never touches a subscription. */
export async function applyPush(stripe: Stripe, plan: PushPlan): Promise<PushResult> {
  let defaultPortal: string | undefined;
  // Stripe decides which configuration is the default; a push never asks to be it.
  const noteDefault = (portal: Portal) => {
    if (portal.is_default) defaultPortal = portal.id;
  };
  const { catalog } = plan;
  const { application, currency } = catalog;
  const products = new Map(plan.products);
  const prices = new Map(plan.prices);
  const offer = (): Map<string, string[]> => {
    const complete = portalOffer(catalog, products, prices);
    if (complete === undefined) throw new Error('The plan does not create every offered price');
    return complete;
  };

  for (const change of plan.changes) {
    switch (change.kind) {
      case 'create-product': {
        const definition = productNamed(catalog, change.product);
        const created = await stripe.products.create({
          name: definition.name,
          tax_code: definition.taxCode,
          metadata: { application, product: change.product },
        });
        products.set(change.product, created.id);
        break;
      }
      case 'update-product': {
        const definition = productNamed(catalog, change.product);
        await stripe.products.update(change.id, {
          name: definition.name,
          tax_code: definition.taxCode,
          active: true,
        });
        break;
      }
      case 'create-price': {
        const price = priceNamed(catalog, change.product, change.price);
        const created = await stripe.prices.create({
          product: products.get(change.product)!,
          currency,
          unit_amount: price.amount,
          ...(price.interval === 'once'
            ? {}
            : { recurring: { interval: price.interval === 'monthly' ? 'month' : 'year' } }),
          lookup_key: `${application}.${change.product}.${change.price}`,
          ...(change.transfer ? { transfer_lookup_key: true } : {}),
          metadata: { application, product: change.product },
        });
        prices.set(`${change.product}.${change.price}`, created.id);
        break;
      }
      case 'create-portal':
        noteDefault(
          await stripe.billingPortal.configurations.create({
            features: portalFeatures(offer()),
            metadata: { application },
          }),
        );
        break;
      case 'update-portal':
        noteDefault(
          await stripe.billingPortal.configurations.update(change.id, {
            active: true,
            features: portalFeatures(offer()),
          }),
        );
        break;
      case 'set-default-price':
        await stripe.products.update(change.id, {
          default_price: prices.get(`${change.product}.${change.price}`)!,
        });
        break;
      case 'archive-price':
        await stripe.prices.update(change.id, { active: false });
        break;
      case 'archive-product':
        await stripe.products.update(change.id, { active: false });
        break;
    }
  }
  return { defaultPortal };
}
