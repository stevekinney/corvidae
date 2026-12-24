/**
 * Runs the push against a real Stripe test account: push a catalog, start a subscription, change
 * an amount, push again and check that the subscription kept its price.
 *
 *     bun run --filter '@lostgradient/billing' test:sandbox
 *
 * The key is read from `STRIPE_SECRET_KEY` and a live one is refused. Every run uses its own
 * application name, and archives or cancels only the objects it created itself.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Stripe } from 'stripe';
import { monthly, once, type CatalogDefinition, type Product } from '../src/catalog.ts';
import { redact, runBillingCommand } from '../src/command.ts';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SandboxHost {
  environment: Readonly<Record<string, string | undefined>>;
  write(line: string): void;
  fetch: Fetch;
}

/** The identifiers this run created, by the collection that created each. */
const COLLECTIONS = [
  '/v1/subscriptions',
  '/v1/customers',
  '/v1/billing_portal/configurations',
  '/v1/prices',
  '/v1/products',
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

function catalogSource(application: string, amount: number, retired: boolean): string {
  const catalog: CatalogDefinition<'export', Record<string, Product<'export'>>> = {
    application,
    currency: 'usd',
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
  return `export default ${JSON.stringify(catalog)};\n`;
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
  push: (amount: number, retired: boolean) => Promise<void>,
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

  // As the Dashboard does: a default price, which a push has to move or clear before archiving.
  await stripe.products.update(old.product as string, { default_price: old.id });
  await stripe.products.update(pack.product as string, { default_price: pack.id });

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
  const retired = await stripe.products.retrieve(pack.product as string);
  check(!retired.active && !retired.default_price, 'the retired product is archived', write);
  const retiredPrice = await stripe.prices.retrieve(pack.id);
  check(!retiredPrice.active, "the retired product's price is archived", write);

  await push(1500, true);
  check((await defaultPortal(stripe)) === before, `the default portal is unchanged`, write);
}

/** Archives and cancels what this run created, carrying on past a failure and reporting it. */
async function cleanUp(
  stripe: Stripe,
  created: Created,
  write: (line: string) => void,
): Promise<boolean> {
  const steps: [string, () => Promise<unknown>][] = [
    ...[...created['/v1/subscriptions']].map(
      (id) => [id, () => stripe.subscriptions.cancel(id)] as const,
    ),
    ...[...created['/v1/customers']].map((id) => [id, () => stripe.customers.del(id)] as const),
    ...[...created['/v1/billing_portal/configurations']].map(
      (id) =>
        [id, () => stripe.billingPortal.configurations.update(id, { active: false })] as const,
    ),
    // A default price cannot be archived, so it is cleared first.
    ...[...created['/v1/products']].map(
      (id) =>
        [
          id,
          async () => {
            const { default_price } = await stripe.products.retrieve(id);
            if (default_price) await stripe.products.update(id, { default_price: '' });
          },
        ] as const,
    ),
    ...[...created['/v1/prices']].map(
      (id) => [id, () => stripe.prices.update(id, { active: false })] as const,
    ),
    ...[...created['/v1/products']].map(
      (id) => [id, () => stripe.products.update(id, { active: false })] as const,
    ),
  ] as [string, () => Promise<unknown>][];
  let clean = true;
  for (const [id, step] of steps) {
    try {
      await step();
    } catch (error) {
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
  const push = async (amount: number, retired: boolean): Promise<void> => {
    // A new file each time: a module is loaded once for each path.
    const file = join(directory, `catalog-${++pushes}.mjs`);
    await Bun.write(file, catalogSource(application, amount, retired));
    const code = await runBillingCommand(['push', '--catalog', file, '--yes'], {
      environment: host.environment,
      isTerminal: false,
      confirm: async () => false,
      write,
      writeError: write,
      fetch,
    });
    if (code !== 0) throw new Error(`billing push exited ${code}`);
  };
  write(`Application: ${application}`);
  let passed = false;
  try {
    await scenario(stripe, application, push, write);
    passed = true;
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
    environment: process.env,
    write: (line) => void process.stdout.write(line + '\n'),
    fetch: globalThis.fetch,
  });
}
