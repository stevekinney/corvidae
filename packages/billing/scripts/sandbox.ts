/**
 * Runs billing against a real Stripe test account. First the push: push a catalog, start a
 * subscription, change an amount, push again and check that the subscription kept its price. Then
 * what an account paid for, on real payments (`sandbox-billing.ts`).
 *
 *     bun run --filter '@lostgradient/billing' test:sandbox
 *
 * The key is read from `STRIPE_SECRET_KEY` and a live one is refused. Every run uses its own
 * application name, and deletes, archives or cancels only what it created itself. It takes some
 * minutes, because a test bank payment does.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Stripe } from 'stripe';
import {
  defineCatalog,
  monthly,
  once,
  type CatalogDefinition,
  type Product,
} from '../src/catalog.ts';
import { redact, runBillingCommand } from '../src/command.ts';
import { processEnvironment } from '../src/environment-configuration.ts';
import { billingCases } from './sandbox-billing.ts';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SandboxHost {
  environment: Readonly<Record<string, string | undefined>>;
  write(line: string): void;
  fetch: Fetch;
  /** How the run waits for Stripe to catch up. */
  wait: (milliseconds: number) => Promise<void>;
}

/** The identifiers this run created, by the collection that created each. */
const COLLECTIONS = [
  '/v1/test_helpers/test_clocks',
  '/v1/checkout/sessions',
  '/v1/subscriptions',
  '/v1/customers',
  '/v1/billing_portal/configurations',
  '/v1/coupons',
  '/v1/prices',
  '/v1/products',
  '/v2/core/event_destinations',
] as const;
type Created = Record<(typeof COLLECTIONS)[number], Set<string>>;

const emptyRecord = (): Created =>
  Object.fromEntries(COLLECTIONS.map((path) => [path, new Set<string>()])) as Created;

/** A `fetch` that notes the identifier of every object a create request made. */
function recording(fetch: Fetch, created: Created): Fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const collection = COLLECTIONS.find((path) => path === pathname);
    const response = await fetch(request);
    if (request.method === 'POST' && collection !== undefined && response.ok) {
      const { id } = (await response.clone().json()) as { id: string };
      created[collection].add(id);
    }
    return response;
  };
}

function catalogOf(
  application: string,
  amount: number,
  retired: boolean,
): CatalogDefinition<'export', Record<string, Product<'export'>>> {
  return {
    application,
    currency: 'usd',
    seller: 'self',
    features: ['export'],
    products: {
      pro: {
        name: 'Sandbox Pro',
        taxCode: 'txcd_10103001',
        features: ['export'],
        prices: { monthly: monthly(amount) },
      },
      pack: {
        name: 'Sandbox pack',
        taxCode: 'txcd_10103001',
        features: ['export'],
        prices: { lifetime: once(2500) },
        retired,
      },
    },
  };
}

function check(condition: boolean, statement: string, write: (line: string) => void): void {
  if (!condition) throw new Error(`Expected that ${statement}`);
  write(`ok: ${statement}`);
}

async function defaultPortal(stripe: Stripe): Promise<string> {
  const { data } = await stripe.billingPortal.configurations.list({ is_default: true });
  return data.map((portal) => `${portal.id} updated ${portal.updated}`).join(', ') || 'none';
}

async function priceFor(stripe: Stripe, lookupKey: string): Promise<Stripe.Price> {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey] });
  if (data[0] === undefined) throw new Error(`No price holds ${lookupKey}`);
  return data[0];
}

async function scenario(
  stripe: Stripe,
  application: string,
  /** Pushes the catalog and returns what the command printed. */
  push: (amount: number, retired: boolean) => Promise<string>,
  write: (line: string) => void,
): Promise<void> {
  const before = await defaultPortal(stripe);
  await push(1200, false);
  const old = await priceFor(stripe, `${application}.pro.monthly`);
  const pack = await priceFor(stripe, `${application}.pack.lifetime`);
  const metadata = { application, account: 'sandbox' };
  const customer = await stripe.customers.create({ metadata });
  const method = await stripe.paymentMethods.attach('pm_card_visa', { customer: customer.id });
  const subscription = await stripe.subscriptions.create({
    customer: customer.id,
    default_payment_method: method.id,
    items: [{ price: old.id }],
    metadata: { ...metadata, price: 'pro.monthly' },
  });
  check(subscription.status === 'active', 'the subscription is active', write);

  // A push assumes a price made through the API does not become its product's default.
  const made = await stripe.products.retrieve(old.product as string);
  check(!made.default_price, 'a pushed product has no default price', write);

  // As someone would in the Dashboard. Stripe then refuses to archive the price until the
  // product is archived.
  const packProduct = pack.product as string;
  await stripe.products.update(packProduct, { default_price: pack.id });

  await push(1500, true);
  const current = await priceFor(stripe, `${application}.pro.monthly`);
  check(
    current.id !== old.id && current.unit_amount === 1500,
    'the lookup key moved to the new price',
    write,
  );
  const archived = await stripe.prices.retrieve(old.id);
  check(!archived.active, 'the old price is archived', write);
  const kept = await stripe.subscriptions.retrieve(subscription.id);
  const item = kept.items.data[0];
  check(
    kept.status === 'active' && item?.price.id === old.id && item.price.unit_amount === 1200,
    'the subscription is still on the old price',
    write,
  );
  const retired = await stripe.products.retrieve(packProduct);
  check(!retired.active, 'the retired product is archived', write);
  const retiredPrice = await stripe.prices.retrieve(pack.id);
  check(!retiredPrice.active, "the retired product's default price is archived", write);

  await push(1500, false);
  const resold = await stripe.products.retrieve(packProduct);
  const lifetime = await priceFor(stripe, `${application}.pack.lifetime`);
  check(resold.active && lifetime.id !== pack.id, 'the retired product sells again', write);
  // Whether Stripe kept the archived default, for the push to move, or had cleared it.
  write(
    `note: the default price of the pack is now ${JSON.stringify(resold.default_price ?? null)}`,
  );
  check(resold.default_price !== pack.id, 'its default price is not the archived one', write);

  const again = await push(1500, false);
  check(again.includes('Nothing to change'), 'a second push changes nothing', write);
  const after = await defaultPortal(stripe);
  // An account with no default makes the first configuration pushed to it the default.
  check(before === 'none' || after === before, 'the default portal is unchanged', write);
}

/** Archives and cancels what this run created, carrying on past a failure and reporting it. */
async function cleanUp(
  stripe: Stripe,
  created: Created,
  write: (line: string) => void,
): Promise<boolean> {
  const steps: [string, () => Promise<unknown>][] = [
    // Its case deletes it, so this is for a run that stopped first.
    ...[...created['/v2/core/event_destinations']].map(
      (id) =>
        [
          id,
          async () => {
            try {
              await stripe.v2.core.eventDestinations.del(id);
            } catch (error) {
              // Its case deleted it, which the newer API says with a 404 and another code.
              const gone = error instanceof Stripe.errors.StripeError && error.statusCode === 404;
              if (!gone) throw error;
            }
          },
        ] as const,
    ),
    // A clock takes its customers and their subscriptions with it.
    ...[...created['/v1/test_helpers/test_clocks']].map(
      (id) => [id, () => stripe.testHelpers.testClocks.del(id)] as const,
    ),
    // A session nothing completed can still be paid until it expires.
    ...[...created['/v1/checkout/sessions']].map(
      (id) =>
        [
          id,
          async () => {
            const { status } = await stripe.checkout.sessions.retrieve(id);
            if (status === 'open') await stripe.checkout.sessions.expire(id);
          },
        ] as const,
    ),
    ...[...created['/v1/subscriptions']].map(
      (id) => [id, () => stripe.subscriptions.cancel(id)] as const,
    ),
    ...[...created['/v1/customers']].map((id) => [id, () => stripe.customers.del(id)] as const),
    ...[...created['/v1/billing_portal/configurations']].map(
      (id) =>
        [id, () => stripe.billingPortal.configurations.update(id, { active: false })] as const,
    ),
    // A deleted coupon takes its promotion codes out of use with it.
    ...[...created['/v1/coupons']].map((id) => [id, () => stripe.coupons.del(id)] as const),
    // Products first: the default price of an active product cannot be archived.
    ...[...created['/v1/products']].map(
      (id) => [id, () => stripe.products.update(id, { active: false })] as const,
    ),
    ...[...created['/v1/prices']].map(
      (id) => [id, () => stripe.prices.update(id, { active: false })] as const,
    ),
  ] as [string, () => Promise<unknown>][];
  let clean = true;
  for (const [id, step] of steps) {
    try {
      await step();
    } catch (error) {
      // Already gone: its clock took it, or a case deleted it itself.
      if (error instanceof Stripe.errors.StripeError && error.code === 'resource_missing') continue;
      clean = false;
      write(`cleanup failed for ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return clean;
}

export async function runSandbox(host: SandboxHost): Promise<number> {
  const key = host.environment['STRIPE_SECRET_KEY'];
  const write = (line: string) => host.write(redact(line, key));
  if (!key || !/^(?:sk|rk)_test_/.test(key)) {
    write('STRIPE_SECRET_KEY must name a Stripe test key. A live key is refused.');
    return 1;
  }
  const application = `sandbox-${crypto.randomUUID().slice(0, 8)}`;
  const created = emptyRecord();
  const fetch = recording(host.fetch, created);
  const stripe = new Stripe(key, {
    apiVersion: Stripe.API_VERSION,
    telemetry: false,
    httpClient: Stripe.createFetchHttpClient(fetch as typeof globalThis.fetch),
  });
  const directory = await mkdtemp(join(tmpdir(), 'billing-sandbox-'));
  let pushes = 0;
  const push = async (amount: number, retired: boolean): Promise<string> => {
    // A new file each time: a module is loaded once for each path.
    const file = join(directory, `catalog-${++pushes}.mjs`);
    const catalog = catalogOf(application, amount, retired);
    await Bun.write(file, `export default ${JSON.stringify(catalog)};\n`);
    const lines: string[] = [];
    const keep = (line: string) => {
      lines.push(line);
      write(line);
    };
    const code = await runBillingCommand(['push', '--catalog', file, '--yes'], {
      // A copy for each push: the command removes the key from the one it is given.
      environment: { STRIPE_SECRET_KEY: key },
      isTerminal: false,
      confirm: async () => false,
      write: keep,
      writeError: keep,
      fetch,
    });
    if (code !== 0) throw new Error(`billing push exited ${code}`);
    return lines.join('\n');
  };
  write(`Application: ${application}`);
  let passed = false;
  try {
    await scenario(stripe, application, push, write);
    passed = await billingCases({
      stripe,
      secretKey: key,
      fetch,
      // As the last push left the account.
      catalog: defineCatalog(catalogOf(application, 1500, false)),
      write,
      wait: host.wait,
    });
  } catch (error) {
    write(`failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    passed = (await cleanUp(stripe, created, write)) && passed;
    await rm(directory, { recursive: true, force: true });
  }
  write(passed ? 'The sandbox run passed.' : 'The sandbox run failed.');
  return passed ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = await runSandbox({
    environment: processEnvironment(),
    write: (line) => void process.stdout.write(line + '\n'),
    fetch: globalThis.fetch,
    wait: (milliseconds) => Bun.sleep(milliseconds),
  });
}
