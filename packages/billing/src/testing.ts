/**
 * A stand-in for Stripe that answers the SDK's own requests from memory, on Web APIs alone, so it
 * runs in Bun and in workerd.
 *
 * It covers products, prices, lookup keys, customer portal configurations and sessions, customers,
 * Checkout Sessions, subscriptions, invoices and the preview of the next one, payment intents,
 * charges, disputes, coupons, promotion codes, idempotency keys and Stripe's errors for them. It
 * refuses a path or a parameter it does not model, at any depth, and
 * a value it can tell is wrong, so a test cannot pass on behaviour it only appears to have. It does
 * not know Stripe's tax codes: any string is accepted as one, as is any well-formed currency.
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

import { createAccountState, type StripeStandInActions } from './testing-accounts.ts';
import { merged, missing, page, required } from './testing-page.ts';
import {
  boolean,
  decode,
  integer,
  list,
  matching,
  metadata,
  object,
  oneOf,
  read,
  StripeFailure,
  text,
  type Parameters_,
  type Reader,
} from './testing-parameters.ts';

export type { CompletedSession, StripeStandInActions } from './testing-accounts.ts';

/** One request the stand-in received. */
export interface StandInRequest {
  /** The HTTP method, such as `POST`. */
  readonly method: string;
  /** The path without its query, such as `/v1/products`. */
  readonly path: string;
}

/** An in-memory Stripe account. */
export interface StripeStandIn extends StripeStandInActions {
  /** Give this to `Stripe.createFetchHttpClient`. */
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** Every request received, in order. */
  readonly requests: readonly StandInRequest[];
  /** Drops the saved responses, as Stripe does a day after a request. */
  forgetIdempotencyKeys(): void;
  /**
   * Answers 500 to the next `POST`, and saves that answer against its idempotency key as Stripe
   * does, so the same key is answered 500 again. With `afterTheWork`, the request is carried out
   * first, as it can be when Stripe fails.
   */
  failNextPost(options?: { afterTheWork?: boolean }): void;
}

/** Options of `createStripeStandIn`. */
export interface StripeStandInOptions {
  /** Accept only this key. Any secret or restricted key is accepted without it. */
  readonly secretKey?: string;
  /**
   * The time, in milliseconds, that customers, sessions and payments are stamped with.
   * `Date.now` unless given.
   */
  readonly now?: () => number;
}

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

const PRODUCT = { name: text, tax_code: text, active: boolean, metadata };
/** Stripe's limit on a lookup key is 200 characters. */
const lookupKey = matching(/^.{1,200}$/s);
const PRICE_CHANGE = {
  active: boolean,
  metadata,
  lookup_key: lookupKey,
  transfer_lookup_key: boolean,
};
const PRICE = {
  product: text,
  currency: matching(/^[a-z]{3}$/),
  unit_amount: integer(0),
  recurring: object({ interval: oneOf('day', 'week', 'month', 'year') }),
  lookup_key: lookupKey,
  transfer_lookup_key: boolean,
  metadata,
};
const OFFERED = 'features.subscription_update.products';
const enabled = { enabled: boolean };
const PORTAL: Record<string, Reader> = {
  features: object({
    subscription_cancel: object({ ...enabled, mode: oneOf('at_period_end', 'immediately') }),
    payment_method_update: object(enabled),
    invoice_history: object(enabled),
    subscription_update: object({
      ...enabled,
      default_allowed_updates: list(oneOf('price', 'quantity', 'promotion_code')),
      proration_behavior: oneOf('none', 'create_prorations', 'always_invoice'),
      products: list(object({ product: text, prices: list(text) })),
    }),
  }),
  metadata,
  expand: list(oneOf(OFFERED)),
};
const PAGE = { limit: integer(1, 100), starting_after: text };
const LISTS = {
  products: { active: boolean, ...PAGE },
  prices: { product: text, active: boolean, lookup_keys: list(lookupKey, 10), ...PAGE },
  portals: {
    active: boolean,
    is_default: boolean,
    expand: list(oneOf(`data.${OFFERED}`)),
    ...PAGE,
  },
};

const flag = (value: unknown): boolean => value === 'true';

/** A new configuration must say of each feature it names whether it is enabled. */
function requireEnabled(features: unknown): void {
  const missingParameter = (name: string) =>
    new StripeFailure(`Missing required param: ${name}.`, 400, 'parameter_missing');
  if (features === undefined) throw missingParameter('features');
  for (const [name, given] of Object.entries(features as Record<string, Parameters_>)) {
    if (given['enabled'] === undefined) throw missingParameter(`features[${name}][enabled]`);
  }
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
    const product: Product = {
      ...next('prod'),
      object: 'product',
      name: required(parameters, 'name'),
      active: parameters['active'] !== 'false',
      default_price: null,
      tax_code: (parameters['tax_code'] as string | undefined) ?? null,
      metadata: merged({}, parameters['metadata']),
    };
    products.set(product.id, product);
    return product;
  }

  function updateProduct(id: string, parameters: Parameters_): Product {
    const product = found(products, 'product', id);
    // A default price can be moved, never cleared.
    if (parameters['default_price'] !== undefined) {
      const price = found(prices, 'price', required(parameters, 'default_price'));
      if (price.product !== id || !price.active) {
        throw new StripeFailure('The default price must be an active price of this product.');
      }
      product.default_price = price.id;
    }
    if (parameters['name'] !== undefined) product.name = required(parameters, 'name');
    if (parameters['tax_code'] !== undefined) product.tax_code = required(parameters, 'tax_code');
    if (parameters['active'] !== undefined) product.active = flag(parameters['active']);
    product.metadata = merged(product.metadata, parameters['metadata']);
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
    const product = found(products, 'product', required(parameters, 'product'));
    const recurring = parameters['recurring'] as Parameters_ | undefined;
    const price: Price = {
      ...next('price'),
      object: 'price',
      active: true,
      currency: required(parameters, 'currency'),
      lookup_key: null,
      metadata: merged({}, parameters['metadata']),
      product: product.id,
      recurring: recurring
        ? { interval: required(recurring, 'interval'), interval_count: 1 }
        : null,
      type: recurring ? 'recurring' : 'one_time',
      unit_amount: Number(required(parameters, 'unit_amount')),
    };
    const key = parameters['lookup_key'] as string | undefined;
    if (key) takeLookupKey(price, key, flag(parameters['transfer_lookup_key']));
    prices.set(price.id, price);
    return price;
  }

  function updatePrice(id: string, parameters: Parameters_): Price {
    const price = found(prices, 'price', id);
    const active = parameters['active'];
    const product = products.get(price.product);
    if (active === 'false' && product?.active && product.default_price === id) {
      throw new StripeFailure('You cannot archive the default price of its product.');
    }
    const key = parameters['lookup_key'] as string | undefined;
    if (key) takeLookupKey(price, key, flag(parameters['transfer_lookup_key']));
    if (active !== undefined) price.active = flag(active);
    price.metadata = merged(price.metadata, parameters['metadata']);
    return price;
  }

  function listPrices(parameters: Parameters_) {
    const keys = parameters['lookup_keys'] as string[] | undefined;
    // Only active prices, unless asked for the others.
    const active = parameters['active'] !== 'false';
    return page(
      prices,
      'price',
      (price) =>
        price.active === active &&
        (parameters['product'] === undefined || price.product === parameters['product']) &&
        (keys === undefined || (price.lookup_key !== null && keys.includes(price.lookup_key))),
      parameters,
    );
  }

  function offeredProducts(value: unknown): { product: string; prices: string[] }[] {
    const entries = value as Parameters_[];
    if (entries.length > 10) {
      throw new StripeFailure('subscription_update.products takes up to 10 products.');
    }
    return entries.map((entry) => {
      const product = required(entry, 'product');
      found(products, 'product', product);
      const offered = entry['prices'] as string[] | undefined;
      if (offered === undefined) {
        throw new StripeFailure('Missing required param: prices.', 400, 'parameter_missing');
      }
      const intervals = new Set<string>();
      for (const id of offered) {
        const price = found(prices, 'price', id);
        if (price.product !== product || !price.active || !price.recurring) {
          throw new StripeFailure(`Price ${id} is not an active recurring price of its product.`);
        }
        if (intervals.has(price.recurring.interval)) {
          throw new StripeFailure('A product offers one price for each recurring interval.');
        }
        intervals.add(price.recurring.interval);
      }
      return { product, prices: offered };
    });
  }

  function applyFeatures(portal: Portal, value: unknown): void {
    const features = (value ?? {}) as Record<string, Parameters_>;
    const { subscription_cancel, payment_method_update, invoice_history, subscription_update } =
      features;
    const current = portal.features;
    // A parameter an update leaves out keeps its value.
    const toggle = (target: { enabled: boolean }, given: Parameters_ | undefined) => {
      if (given?.['enabled'] !== undefined) target.enabled = flag(given['enabled']);
    };
    toggle(current.subscription_cancel, subscription_cancel);
    toggle(current.payment_method_update, payment_method_update);
    toggle(current.invoice_history, invoice_history);
    if (subscription_cancel) {
      current.subscription_cancel.mode =
        (subscription_cancel['mode'] as string | undefined) ?? current.subscription_cancel.mode;
    }
    if (!subscription_update) return;
    const update = current.subscription_update;
    toggle(update, subscription_update);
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
    const portal: Portal = id
      ? structuredClone(found(portals, 'configuration', id))
      : {
          ...next('bpc'),
          object: 'billing_portal.configuration',
          active: true,
          // Stripe makes an account's first configuration its default without being asked.
          is_default: portals.size === 0,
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
    if (!id) requireEnabled(parameters['features']);
    applyFeatures(portal, parameters['features']);
    if (parameters['active'] !== undefined) portal.active = flag(parameters['active']);
    portal.metadata = merged(portal.metadata, parameters['metadata']);
    portals.set(portal.id, portal);
    return portal;
  }

  /** Stripe leaves the offered products out unless the request expands them. */
  function shown(portal: Portal, expanded: boolean) {
    const copy = structuredClone(portal);
    if (!expanded) delete (copy.features.subscription_update as { products?: unknown }).products;
    return copy;
  }

  function productRoute(post: boolean, id: string | undefined, query: URLSearchParams): unknown {
    const tree = decode(query);
    if (post) {
      if (!id) return createProduct(read(tree, PRODUCT));
      return updateProduct(id, read(tree, { ...PRODUCT, default_price: text }));
    }
    if (id) {
      read(tree, {});
      return found(products, 'product', id);
    }
    const parameters = read(tree, LISTS.products);
    const { active } = parameters;
    return page(
      products,
      'product',
      (product) => active === undefined || product.active === flag(active),
      parameters,
    );
  }

  function priceRoute(post: boolean, id: string | undefined, query: URLSearchParams): unknown {
    const tree = decode(query);
    if (post) {
      if (!id) return createPrice(read(tree, PRICE));
      return updatePrice(id, read(tree, PRICE_CHANGE));
    }
    if (!id) return listPrices(read(tree, LISTS.prices));
    read(tree, {});
    return found(prices, 'price', id);
  }

  function portalRoute(post: boolean, id: string | undefined, query: URLSearchParams): unknown {
    const tree = decode(query);
    if (post) {
      const parameters = read(tree, id ? { ...PORTAL, active: boolean } : PORTAL);
      const expand = (parameters['expand'] as string[] | undefined) ?? [];
      return shown(writePortal(id, parameters), expand.includes(OFFERED));
    }
    if (id) {
      const { expand } = read(tree, { expand: list(oneOf(OFFERED)) });
      return shown(found(portals, 'configuration', id), expand !== undefined);
    }
    const parameters = read(tree, LISTS.portals);
    const { active, is_default: isDefault, expand } = parameters;
    const listed = page(
      portals,
      'configuration',
      (portal) =>
        (active === undefined || portal.active === flag(active)) &&
        (isDefault === undefined || portal.is_default === flag(isDefault)),
      parameters,
    );
    return { ...listed, data: listed.data.map((portal) => shown(portal, expand !== undefined)) };
  }

  const catalogRoutes = new Map([
    ['products', productRoute],
    ['prices', priceRoute],
    ['billing_portal/configurations', portalRoute],
  ]);
  const account = createAccountState({
    now: options.now ?? Date.now,
    price: (id) => prices.get(id),
    portal: (id) => portals.get(id)?.active === true,
  });
  /** The keys of requests that have arrived and not been answered. */
  const inUse = new Set<string>();

  function route(method: string, url: URL, body: string): unknown {
    const [, resource = '', id, extra] =
      /^\/v1\/(billing_portal\/(?:configurations|sessions)|checkout\/sessions|[a-z_]+)(?:\/([^/]+))?(\/.*)?$/.exec(
        url.pathname,
      ) ?? [];
    const post = method === 'POST';
    const catalog = catalogRoutes.get(resource);
    const bought = account.routes.get(resource);
    const known = catalog ? post || method === 'GET' : bought !== undefined;
    const expiry = resource === 'checkout/sessions' && extra === '/expire';
    if (!known || (extra !== undefined && !expiry)) {
      throw new StripeFailure(`Unrecognized request URL (${method}: ${url.pathname}).`, 404);
    }
    if (post && url.search !== '') {
      throw new StripeFailure(`This stand-in does not model a query on a POST: ${url.search}`);
    }
    const query = post ? new URLSearchParams(body) : url.searchParams;
    return catalog ? catalog(post, id, query) : bought!(method, id, query, url.pathname);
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
      headers: {
        'content-type': 'application/json',
        'request-id': `req_${requests.length}`,
        // Its own saved failure would only be sent back to the SDK again.
        ...(status === 500 ? { 'stripe-should-retry': 'false' } : {}),
      },
    });

  let failure: { afterTheWork: boolean } | undefined;

  /** The answer to a request, or the one saved for its idempotency key. */
  function respond(method: string, url: URL, body: string, key: string | null): Response {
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
    let status = 200;
    let result: string;
    const failing = method === 'POST' ? failure : undefined;
    if (failing !== undefined) {
      failure = undefined;
      if (failing.afterTheWork) route(method, url, body);
      status = 500;
      const error = { type: 'api_error', message: 'Stripe failed to answer.' };
      result = JSON.stringify({ error });
    } else {
      result = JSON.stringify(route(method, url, body));
    }
    if (key !== null) saved.set(key, { request: fingerprint, status, body: result });
    return answer(status, result);
  }

  return {
    ...account.actions,
    requests,
    forgetIdempotencyKeys: () => saved.clear(),
    failNextPost({ afterTheWork = false } = {}) {
      failure = { afterTheWork };
    },
    async fetch(input, init) {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const key = request.method === 'POST' ? request.headers.get('idempotency-key') : null;
      // Claimed as the request arrives, so that a second one with the key meets it in flight.
      const busy = key !== null && inUse.has(key);
      if (key !== null) inUse.add(key);
      try {
        const body = await request.text();
        requests.push({ method: request.method, path: url.pathname });
        authorize(request.headers.get('authorization'));
        if (busy) {
          throw new StripeFailure(
            'There is another in-progress request using this idempotent key.',
            409,
            'idempotency_key_in_use',
          );
        }
        return respond(request.method, url, body, key);
      } catch (error) {
        if (!(error instanceof StripeFailure)) throw error;
        const { message, code, type } = error;
        return answer(error.status, JSON.stringify({ error: { type, message, code } }));
      } finally {
        if (key !== null && !busy) inUse.delete(key);
      }
    },
  };
}
