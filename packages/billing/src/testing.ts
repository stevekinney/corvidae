/**
 * A stand-in for Stripe that answers the SDK's own requests from memory, on Web APIs alone, so it
 * runs in Bun and in workerd.
 *
 * It covers products, prices, lookup keys, customer portal configurations, idempotency keys and
 * Stripe's errors for them. It refuses a path or a parameter it does not cover, so a test cannot
 * pass on behaviour it only appears to have.
 *
 * ```typescript
 * import { createStripeStandIn } from '@lostgradient/billing/testing';
 * import Stripe from 'stripe';
 *
 * const standIn = createStripeStandIn();
 * const stripe = new Stripe('sk_test_stand_in', {
 *   httpClient: Stripe.createFetchHttpClient(standIn.fetch),
 * });
 * await stripe.products.create({ name: 'Pro' });
 * ```
 */

/** One request the stand-in received. */
export interface StandInRequest {
  /** The HTTP method, such as `POST`. */
  readonly method: string;
  /** The path without its query, such as `/v1/products`. */
  readonly path: string;
}

/** An in-memory Stripe account. */
export interface StripeStandIn {
  /** Give this to `Stripe.createFetchHttpClient`. */
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** Every request received, in order. */
  readonly requests: readonly StandInRequest[];
  /** Drops the saved responses, as Stripe does a day after a request. */
  forgetIdempotencyKeys(): void;
}

/** Options of `createStripeStandIn`. */
export interface StripeStandInOptions {
  /** Accept only this key. Any secret or restricted key is accepted without it. */
  readonly secretKey?: string;
}

type Parameters_ = Record<string, unknown>;

interface Product {
  id: string;
  object: 'product';
  active: boolean;
  created: number;
  default_price: string | null;
  metadata: Record<string, string>;
  name: string;
  tax_code: string | null;
}

interface Price {
  id: string;
  object: 'price';
  active: boolean;
  created: number;
  currency: string;
  lookup_key: string | null;
  metadata: Record<string, string>;
  product: string;
  recurring: { interval: string; interval_count: number } | null;
  type: 'one_time' | 'recurring';
  unit_amount: number;
}

interface Portal {
  id: string;
  object: 'billing_portal.configuration';
  active: boolean;
  created: number;
  is_default: boolean;
  metadata: Record<string, string>;
  features: {
    subscription_cancel: { enabled: boolean; mode: string; proration_behavior: string };
    payment_method_update: { enabled: boolean };
    invoice_history: { enabled: boolean };
    customer_update: { enabled: boolean; allowed_updates: string[] };
    subscription_update: {
      enabled: boolean;
      default_allowed_updates: string[];
      proration_behavior: string;
      products: { product: string; prices: string[] }[];
    };
  };
}

class StripeFailure extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code?: string,
    readonly type = 'invalid_request_error',
  ) {
    super(message);
  }
}

const missing = (kind: string, id: string) =>
  new StripeFailure(`No such ${kind}: '${id}'`, 404, 'resource_missing');

type Tree = Map<string, Tree | string>;

/** `a[b][0]=c` as `{ a: { b: ['c'] } }`. */
function decode(query: URLSearchParams): Parameters_ {
  const root: Tree = new Map();
  for (const [key, value] of query) {
    const path = key.replaceAll(']', '').split('[');
    const last = path.pop()!;
    let node = root;
    for (const segment of path) {
      let child = node.get(segment);
      if (!(child instanceof Map)) node.set(segment, (child = new Map() as Tree));
      node = child;
    }
    node.set(last === '' ? String(node.size) : last, value);
  }
  return Object.fromEntries([...root].map(([key, value]) => [key, plain(value)]));
}

/** A branch whose keys are all numbers is a list. */
function plain(value: Tree | string): unknown {
  if (typeof value === 'string') return value;
  const entries = [...value].map(([key, child]) => [key, plain(child)] as const);
  if (entries.length > 0 && entries.every(([key]) => /^\d+$/.test(key))) {
    return entries.toSorted(([a], [b]) => Number(a) - Number(b)).map(([, child]) => child);
  }
  return Object.fromEntries(entries);
}

function only(parameters: Parameters_, allowed: readonly string[]): void {
  for (const key of Object.keys(parameters)) {
    if (!allowed.includes(key)) {
      throw new StripeFailure(`Received unknown parameter: ${key}`, 400, 'parameter_unknown');
    }
  }
}

function text(parameters: Parameters_, key: string): string {
  const value = Object.hasOwn(parameters, key) ? parameters[key] : undefined;
  if (typeof value !== 'string' || value === '') {
    throw new StripeFailure(`Missing required param: ${key}.`, 400, 'parameter_missing');
  }
  return value;
}

const flag = (value: unknown): boolean => value === 'true';

function metadata(current: Record<string, string>, update: unknown): Record<string, string> {
  return { ...current, ...(update as Record<string, string> | undefined) };
}

/** Newest first, one page at a time, as Stripe lists. */
function page<T extends { id: string }>(items: T[], parameters: Parameters_) {
  const newest = items.toReversed();
  const after = parameters['starting_after'];
  const start = typeof after === 'string' ? newest.findIndex((item) => item.id === after) + 1 : 0;
  const limit = Number(parameters['limit'] ?? 10);
  return {
    object: 'list',
    data: newest.slice(start, start + limit),
    has_more: newest.length > start + limit,
  };
}

/** Creates an empty in-memory Stripe account. */
export function createStripeStandIn(options: StripeStandInOptions = {}): StripeStandIn {
  const products = new Map<string, Product>();
  const prices = new Map<string, Price>();
  const portals = new Map<string, Portal>();
  const saved = new Map<string, { request: string; status: number; body: string }>();
  const requests: StandInRequest[] = [];
  let count = 0;
  const next = (prefix: string) => ({ id: `${prefix}_${++count}`, created: count });

  function found<T>(map: Map<string, T>, kind: string, id: string): T {
    const item = map.get(id);
    if (item === undefined) throw missing(kind, id);
    return item;
  }

  function createProduct(parameters: Parameters_): Product {
    only(parameters, ['name', 'tax_code', 'active', 'metadata']);
    const product: Product = {
      ...next('prod'),
      object: 'product',
      name: text(parameters, 'name'),
      active: parameters['active'] !== 'false',
      default_price: null,
      tax_code: (parameters['tax_code'] as string | undefined) ?? null,
      metadata: metadata({}, parameters['metadata']),
    };
    products.set(product.id, product);
    return product;
  }

  function updateProduct(id: string, parameters: Parameters_): Product {
    only(parameters, ['name', 'tax_code', 'active', 'metadata', 'default_price']);
    const product = found(products, 'product', id);
    const defaultPrice = parameters['default_price'] as string | undefined;
    if (defaultPrice) {
      const price = found(prices, 'price', defaultPrice);
      if (price.product !== id || !price.active) {
        throw new StripeFailure('The default price must be an active price of this product.');
      }
    }
    if (defaultPrice !== undefined) product.default_price = defaultPrice || null;
    if (parameters['name'] !== undefined) product.name = text(parameters, 'name');
    if (parameters['tax_code'] !== undefined) product.tax_code = text(parameters, 'tax_code');
    if (parameters['active'] !== undefined) product.active = flag(parameters['active']);
    product.metadata = metadata(product.metadata, parameters['metadata']);
    return product;
  }

  /** Gives `price` the lookup key, taking it from its holder only when told to. */
  function takeLookupKey(price: Price, key: string, transfer: boolean): void {
    for (const holder of prices.values()) {
      if (holder === price || holder.lookup_key !== key) continue;
      if (!transfer) {
        throw new StripeFailure(`A price (\`${holder.id}\`) already uses that lookup key.`);
      }
      holder.lookup_key = null;
    }
    price.lookup_key = key;
  }

  function createPrice(parameters: Parameters_): Price {
    only(parameters, [
      'product',
      'currency',
      'unit_amount',
      'recurring',
      'lookup_key',
      'transfer_lookup_key',
      'metadata',
    ]);
    const product = found(products, 'product', text(parameters, 'product'));
    const amount = Number(text(parameters, 'unit_amount'));
    if (!Number.isInteger(amount) || amount < 0) {
      throw new StripeFailure('Invalid integer: unit_amount', 400, 'parameter_invalid_integer');
    }
    const recurring = parameters['recurring'] as Parameters_ | undefined;
    const price: Price = {
      ...next('price'),
      object: 'price',
      active: true,
      currency: text(parameters, 'currency'),
      lookup_key: null,
      metadata: metadata({}, parameters['metadata']),
      product: product.id,
      recurring: recurring
        ? { interval: text(recurring, 'interval'), interval_count: 1 }
        : null,
      type: recurring ? 'recurring' : 'one_time',
      unit_amount: amount,
    };
    const key = parameters['lookup_key'] as string | undefined;
    if (key) takeLookupKey(price, key, flag(parameters['transfer_lookup_key']));
    prices.set(price.id, price);
    return price;
  }

  function updatePrice(id: string, parameters: Parameters_): Price {
    only(parameters, ['active', 'metadata', 'lookup_key', 'transfer_lookup_key']);
    const price = found(prices, 'price', id);
    const active = parameters['active'];
    if (active === 'false' && products.get(price.product)?.default_price === id) {
      throw new StripeFailure('You cannot archive the default price of its product.');
    }
    const key = parameters['lookup_key'] as string | undefined;
    if (key) takeLookupKey(price, key, flag(parameters['transfer_lookup_key']));
    if (active !== undefined) price.active = flag(active);
    price.metadata = metadata(price.metadata, parameters['metadata']);
    return price;
  }

  function listPrices(parameters: Parameters_) {
    only(parameters, ['product', 'active', 'lookup_keys', 'limit', 'starting_after']);
    const keys = parameters['lookup_keys'] as string[] | undefined;
    if (keys && keys.length > 10) throw new StripeFailure('Too many lookup_keys: at most 10.');
    // Only active prices, unless asked for the others.
    const active = parameters['active'] !== 'false';
    return page(
      [...prices.values()].filter(
        (price) =>
          price.active === active &&
          (parameters['product'] === undefined || price.product === parameters['product']) &&
          (keys === undefined || (price.lookup_key !== null && keys.includes(price.lookup_key))),
      ),
      parameters,
    );
  }

  function offeredProducts(value: unknown): { product: string; prices: string[] }[] {
    const entries = (value ?? []) as { product: string; prices: string[] }[];
    if (entries.length > 10) {
      throw new StripeFailure('subscription_update.products takes up to 10 products.');
    }
    for (const entry of entries) {
      found(products, 'product', entry.product);
      const intervals = new Set<string>();
      for (const id of entry.prices) {
        const price = found(prices, 'price', id);
        if (price.product !== entry.product || !price.active || !price.recurring) {
          throw new StripeFailure(`Price ${id} is not an active recurring price of its product.`);
        }
        if (intervals.has(price.recurring.interval)) {
          throw new StripeFailure('A product offers one price for each recurring interval.');
        }
        intervals.add(price.recurring.interval);
      }
    }
    return entries;
  }

  function applyFeatures(portal: Portal, value: unknown): void {
    const features = (value ?? {}) as Record<string, Parameters_>;
    only(features, [
      'subscription_cancel',
      'payment_method_update',
      'invoice_history',
      'subscription_update',
    ]);
    const { subscription_cancel, payment_method_update, invoice_history, subscription_update } =
      features;
    const current = portal.features;
    if (subscription_cancel) {
      current.subscription_cancel.enabled = flag(subscription_cancel['enabled']);
      current.subscription_cancel.mode =
        (subscription_cancel['mode'] as string | undefined) ?? current.subscription_cancel.mode;
    }
    if (payment_method_update) {
      current.payment_method_update.enabled = flag(payment_method_update['enabled']);
    }
    if (invoice_history) current.invoice_history.enabled = flag(invoice_history['enabled']);
    if (!subscription_update) return;
    only(subscription_update, [
      'enabled',
      'default_allowed_updates',
      'proration_behavior',
      'products',
    ]);
    const update = current.subscription_update;
    update.enabled = flag(subscription_update['enabled']);
    update.default_allowed_updates =
      (subscription_update['default_allowed_updates'] as string[] | undefined) ??
      update.default_allowed_updates;
    update.proration_behavior =
      (subscription_update['proration_behavior'] as string | undefined) ??
      update.proration_behavior;
    if (subscription_update['products'] !== undefined) {
      update.products = offeredProducts(subscription_update['products']);
    }
    if (update.enabled && (!update.default_allowed_updates.length || !update.products.length)) {
      throw new StripeFailure('Subscription updates need allowed updates and products.');
    }
  }

  function writePortal(id: string | undefined, parameters: Parameters_): Portal {
    only(parameters, ['features', 'metadata', 'expand', ...(id ? ['active'] : [])]);
    const portal: Portal = id
      ? structuredClone(found(portals, 'configuration', id))
      : {
          ...next('bpc'),
          object: 'billing_portal.configuration',
          active: true,
          is_default: false,
          metadata: {},
          features: {
            subscription_cancel: {
              enabled: false,
              mode: 'at_period_end',
              proration_behavior: 'none',
            },
            payment_method_update: { enabled: false },
            invoice_history: { enabled: false },
            customer_update: { enabled: false, allowed_updates: [] },
            subscription_update: {
              enabled: false,
              default_allowed_updates: [],
              proration_behavior: 'none',
              products: [],
            },
          },
        };
    if (!id && !parameters['features']) {
      throw new StripeFailure('Missing required param: features.', 400, 'parameter_missing');
    }
    applyFeatures(portal, parameters['features']);
    if (parameters['active'] !== undefined) portal.active = flag(parameters['active']);
    portal.metadata = metadata(portal.metadata, parameters['metadata']);
    portals.set(portal.id, portal);
    return portal;
  }

  /** Stripe leaves the offered products out unless the request expands them. */
  function shown(portal: Portal, expanded: boolean) {
    const copy = structuredClone(portal);
    if (!expanded) delete (copy.features.subscription_update as { products?: unknown }).products;
    return copy;
  }

  const OFFERED = 'features.subscription_update.products';

  function route(method: string, path: string, parameters: Parameters_): unknown {
    const [, resource, id, extra] =
      /^\/v1\/(products|prices|billing_portal\/configurations)(?:\/([^/]+))?(\/.*)?$/.exec(path) ??
      [];
    const post = method === 'POST';
    if (resource === undefined || extra !== undefined || (!post && method !== 'GET')) {
      throw new StripeFailure(`Unrecognized request URL (${method}: ${path}).`, 404);
    }
    if (resource === 'products') {
      if (post) return id ? updateProduct(id, parameters) : createProduct(parameters);
      if (id) return found(products, 'product', id);
      only(parameters, ['active', 'limit', 'starting_after']);
      const { active } = parameters;
      return page(
        [...products.values()].filter(
          (product) => active === undefined || product.active === flag(active),
        ),
        parameters,
      );
    }
    if (resource === 'prices') {
      if (post) return id ? updatePrice(id, parameters) : createPrice(parameters);
      return id ? found(prices, 'price', id) : listPrices(parameters);
    }
    const expand = (parameters['expand'] as string[] | undefined) ?? [];
    if (post) return shown(writePortal(id, parameters), expand.includes(OFFERED));
    if (id) return shown(found(portals, 'configuration', id), expand.includes(OFFERED));
    only(parameters, ['active', 'is_default', 'limit', 'starting_after', 'expand']);
    const { active, is_default: isDefault } = parameters;
    const listed = page(
      [...portals.values()].filter(
        (portal) =>
          (active === undefined || portal.active === flag(active)) &&
          (isDefault === undefined || portal.is_default === flag(isDefault)),
      ),
      parameters,
    );
    return {
      ...listed,
      data: listed.data.map((portal) => shown(portal, expand.includes(`data.${OFFERED}`))),
    };
  }

  function authorize(header: string | null): void {
    const key = header?.replace(/^Bearer /, '') ?? '';
    const accepted = options.secretKey
      ? key === options.secretKey
      : /^(?:sk|rk)_(?:live|test)_/.test(key);
    if (!accepted) {
      // Stripe's message shows the ends of the key it was given.
      const shownKey = `${key.slice(0, 8)}****${key.slice(-4)}`;
      throw new StripeFailure(`Invalid API Key provided: ${shownKey}`, 401);
    }
  }

  const answer = (status: number, body: string) =>
    new Response(body, {
      status,
      headers: { 'content-type': 'application/json', 'request-id': `req_${requests.length}` },
    });

  return {
    requests,
    forgetIdempotencyKeys: () => saved.clear(),
    async fetch(input, init) {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = await request.text();
      requests.push({ method: request.method, path: url.pathname });
      try {
        authorize(request.headers.get('authorization'));
        const key = request.method === 'POST' ? request.headers.get('idempotency-key') : null;
        const fingerprint = `${url.pathname}?${body}`;
        const earlier = key === null ? undefined : saved.get(key);
        if (earlier !== undefined) {
          if (earlier.request !== fingerprint) {
            throw new StripeFailure(
              'Keys for idempotent requests can only be used with the same parameters.',
              400,
              undefined,
              'idempotency_error',
            );
          }
          return answer(earlier.status, earlier.body);
        }
        const parameters = decode(
          request.method === 'POST' ? new URLSearchParams(body) : url.searchParams,
        );
        const result = JSON.stringify(route(request.method, url.pathname, parameters));
        if (key !== null) saved.set(key, { request: fingerprint, status: 200, body: result });
        return answer(200, result);
      } catch (error) {
        if (!(error instanceof StripeFailure)) throw error;
        const { message, code, type } = error;
        return answer(error.status, JSON.stringify({ error: { type, message, code } }));
      }
    },
  };
}
