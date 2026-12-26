/**
 * The `billing` command. `bin.ts` runs it against the process; tests run it against their own
 * environment, terminal and network.
 */

import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Stripe } from 'stripe';
import { defineCatalog, type Catalog } from './catalog.ts';
import { applyPush, describeChange, planPush, type PushPlan } from './push.ts';

const USAGE = `Usage: billing push --catalog <file> [--yes] [--live]

  --catalog <file>  a module whose default export is a catalog
  --yes             apply without asking
  --live            required with a live key, and refused with a test key

The Stripe secret or restricted key is read from STRIPE_SECRET_KEY.`;

/** What the command reads from its host. */
export interface CommandHost {
  /** `STRIPE_SECRET_KEY` is removed from it before the catalog module runs. */
  environment: Record<string, string | undefined>;
  /** Whether someone can answer a question. */
  isTerminal: boolean;
  confirm(question: string): Promise<boolean>;
  write(line: string): void;
  writeError(line: string): void;
  /** Replaces the network, for tests. */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

/** Removes anything shaped like a Stripe key, and the key itself, from a line. */
export function redact(line: string, key: string | undefined): string {
  const without = key ? line.replaceAll(key, '[key]') : line;
  return without.replaceAll(/(?:sk|rk)_(?:live|test|org)_[A-Za-z0-9*_]+/g, '[key]');
}

function loadCatalog(file: string): Catalog {
  // `require` rather than `import`: the packer publishes only imports it can name.
  const loaded = createRequire(import.meta.url)(resolve(file)) as { default?: unknown };
  if (typeof loaded.default !== 'object' || loaded.default === null) {
    throw new Error(`${file} has no default export. Export the result of defineCatalog.`);
  }
  return defineCatalog(loaded.default as Catalog);
}

/** The key's mode, refusing a key that does not agree with `--live`. */
function checkKey(key: string | undefined, live: boolean): asserts key is string {
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set.');
  const mode = /^(?:sk|rk)_(live|test)_/.exec(key)?.[1];
  if (mode === undefined) {
    throw new Error('STRIPE_SECRET_KEY is not a Stripe secret or restricted key.');
  }
  if (mode === 'live' && !live) {
    throw new Error('STRIPE_SECRET_KEY is a live key. Pass --live to change live data.');
  }
  if (mode === 'test' && live) throw new Error('--live was given with a test key.');
}

/** Which Stripe account the key is for, so that nobody agrees to change the wrong one. */
async function describeAccount(stripe: Stripe): Promise<string> {
  try {
    const { id, settings, business_profile: business } = await stripe.accounts.retrieveCurrent();
    const name = settings?.dashboard?.display_name || business?.name;
    return `Stripe account: ${id}${name ? ` (${name})` : ''}`;
  } catch {
    // A restricted key need not be allowed to read it, and a push does not depend on it.
    return 'Stripe account: it couldn’t be read with this key.';
  }
}

/** Everything of a plan that decides what applying it writes. */
const writesOf = ({ changes, products, prices }: PushPlan): string =>
  JSON.stringify([changes, [...products], [...prices]]);

async function push(
  options: { catalog: string; yes: boolean; live: boolean },
  key: string | undefined,
  host: CommandHost,
  write: (line: string) => void,
): Promise<number> {
  const catalog = loadCatalog(options.catalog);
  checkKey(key, options.live);
  const stripe = new Stripe(key, {
    apiVersion: Stripe.API_VERSION,
    telemetry: false,
    ...(host.fetch ? { httpClient: Stripe.createFetchHttpClient(host.fetch as typeof fetch) } : {}),
  });
  let plan = await planPush(stripe, catalog);
  const account = `the Stripe ${options.live ? 'LIVE' : 'test'} account`;
  if (plan.changes.length === 0) {
    write(`Nothing to change: ${account} matches ${catalog.application}.`);
    return 0;
  }
  write(await describeAccount(stripe));
  write(`Changes to ${account} for ${catalog.application}:`);
  for (const change of plan.changes) write(`  ${describeChange(change, catalog)}`);
  if (!options.yes) {
    if (!host.isTerminal) {
      write('Nothing changed: this is not a terminal. Pass --yes to apply.');
      return 1;
    }
    if (!(await host.confirm('Apply these changes?'))) {
      write('Nothing changed.');
      return 1;
    }
    // Someone may have taken minutes to answer, and only the plan they read was agreed to.
    const fresh = await planPush(stripe, catalog);
    if (writesOf(fresh) !== writesOf(plan)) {
      write('Nothing changed: the account changed since the plan was shown. Run the push again.');
      return 1;
    }
    plan = fresh;
  }
  const { defaultPortal } = await applyPush(stripe, plan);
  write(`Applied ${plan.changes.length} changes.`);
  if (defaultPortal !== undefined) {
    write(
      `Portal configuration ${defaultPortal} is this account's default: portal sessions that ` +
        'name no configuration use it.',
    );
  }
  return 0;
}

/** Runs the command and returns its exit code. No line it writes contains the key. */
export async function runBillingCommand(
  arguments_: readonly string[],
  host: CommandHost,
): Promise<number> {
  const key = host.environment['STRIPE_SECRET_KEY'];
  // The catalog is someone's module running in this process, so it finds no key to print.
  delete host.environment['STRIPE_SECRET_KEY'];
  const write = (line: string) => host.write(redact(line, key));
  const writeError = (line: string) => host.writeError(redact(line, key));
  try {
    const { values, positionals } = parseArgs({
      args: [...arguments_],
      allowPositionals: true,
      options: {
        catalog: { type: 'string' },
        yes: { type: 'boolean', default: false },
        live: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    });
    if (values.help) {
      write(USAGE);
      return 0;
    }
    if (positionals.length !== 1 || positionals[0] !== 'push' || values.catalog === undefined) {
      writeError(USAGE);
      return 2;
    }
    const options = { catalog: values.catalog, yes: values.yes, live: values.live };
    return await push(options, key, host, write);
  } catch (error) {
    // The message alone: an error object can carry request headers.
    writeError(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
