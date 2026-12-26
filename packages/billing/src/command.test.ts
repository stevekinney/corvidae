import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBillingCommand, type CommandHost } from './command.ts';
import { after, before, clientFor, push, SECRET_KEY } from './push.test-support.ts';
import { createStripeStandIn, type StripeStandIn } from './testing.ts';

const directory = await mkdtemp(join(tmpdir(), 'billing-command-'));
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function catalogFile(name: string, source: string): Promise<string> {
  const file = join(directory, name);
  await Bun.write(file, source);
  return file;
}

const moduleOf = (value: unknown) => `export default ${JSON.stringify(value)};\n`;
const file = await catalogFile('billing.ts', moduleOf(before));
const changed = await catalogFile('changed.ts', moduleOf(after));
const push$ = ['push', '--catalog', file];

interface Run {
  code: number;
  output: string;
  asked: string[];
}

interface RunOptions {
  standIn?: StripeStandIn;
  key?: string | undefined;
  isTerminal?: boolean;
  answer?: boolean;
  fetch?: NonNullable<CommandHost['fetch']>;
  /** What happens to the account while the person reads the plan. */
  meanwhile?: () => Promise<unknown>;
}

async function run(
  arguments_: string[],
  {
    standIn = createStripeStandIn(),
    key = SECRET_KEY,
    isTerminal = false,
    answer = false,
    fetch = standIn.fetch,
    meanwhile,
  }: RunOptions = {},
): Promise<Run> {
  const lines: string[] = [];
  const asked: string[] = [];
  const code = await runBillingCommand(arguments_, {
    environment: { STRIPE_SECRET_KEY: key },
    isTerminal,
    confirm: async (question) => {
      asked.push(question);
      await meanwhile?.();
      return answer;
    },
    write: (line) => void lines.push(line),
    writeError: (line) => void lines.push(line),
    fetch,
  });
  return { code, output: lines.join('\n'), asked };
}

const writes = (standIn: StripeStandIn) =>
  standIn.requests.filter(({ method }) => method === 'POST').length;

describe('billing push', () => {
  test('without a terminal prints the changes and writes nothing', async () => {
    const standIn = createStripeStandIn();
    const result = await run(push$, { standIn });
    expect(result.code).toBe(1);
    expect(result.output).toContain('create product pro');
    expect(result.output).toContain('create price pro.monthly: 1200 usd monthly');
    expect(result.output).toContain('create the customer portal configuration');
    expect(result.asked).toEqual([]);
    expect(writes(standIn)).toBe(0);
  });

  test('asks, and applies only on yes', async () => {
    const standIn = createStripeStandIn();
    const declined = await run(push$, { standIn, isTerminal: true });
    expect([declined.code, declined.asked]).toEqual([1, ['Apply these changes?']]);
    expect(writes(standIn)).toBe(0);
    const accepted = await run(push$, { standIn, isTerminal: true, answer: true });
    expect(accepted.code).toBe(0);
    expect(writes(standIn)).toBeGreaterThan(0);
  });

  test('applies with --yes, then says there is nothing to change and exits 0', async () => {
    const standIn = createStripeStandIn();
    const first = await run([...push$, '--yes'], { standIn });
    expect(first.code).toBe(0);
    const again = await run(push$, { standIn, isTerminal: true });
    expect([again.code, again.asked]).toEqual([0, []]);
    expect(again.output).toContain('Nothing to change');
  });

  test('writes nothing when the plan changed while the person was reading it', async () => {
    const standIn = createStripeStandIn();
    let written = 0;
    const result = await run(push$, {
      standIn,
      isTerminal: true,
      answer: true,
      // Someone else applies the same catalog first.
      meanwhile: async () => {
        await push(clientFor(standIn.fetch), before);
        written = writes(standIn);
      },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain('changed since the plan was shown');
    expect(writes(standIn)).toBe(written);
  });

  test('says so when its portal configuration is the default, and not otherwise', async () => {
    const line = 'portal sessions that name no configuration use it';
    const fresh = await run([...push$, '--yes']);
    expect(fresh.output).toContain(line);

    const standIn = createStripeStandIn();
    await clientFor(standIn.fetch).billingPortal.configurations.create({
      features: { invoice_history: { enabled: true } },
    });
    const second = await run([...push$, '--yes'], { standIn });
    expect([second.code, second.output.includes(line)]).toEqual([0, false]);
  });

  test('shows archived prices and a retirement', async () => {
    const standIn = createStripeStandIn();
    await push(clientFor(standIn.fetch), before);
    const result = await run(['push', '--catalog', changed], { standIn });
    expect(result.output).toContain('archive price demo.pro.yearly of pro');
    expect(result.output).toContain('archive product theme');
    expect(result.output).toContain('replacing 1200');
    expect(result.output).toContain('change product pro (name, tax code)');
  });

  /** A stand-in that answers who the account is, as Stripe does at `GET /v1/account`. */
  const answering = (account: () => Response) => {
    const standIn = createStripeStandIn();
    const fetch: NonNullable<CommandHost['fetch']> = async (input, init) => {
      const request = new Request(input, init);
      return new URL(request.url).pathname === '/v1/account' ? account() : standIn.fetch(request);
    };
    return { standIn, fetch };
  };

  test.each([
    ['its name', { settings: { dashboard: { display_name: 'Hemitone' } } }, 'acct_1 (Hemitone)'],
    ['its business name', { business_profile: { name: 'Hemitone LLC' } }, 'acct_1 (Hemitone LLC)'],
    ['no name', { settings: { dashboard: { display_name: null } } }, 'acct_1'],
  ])('shows the Stripe account with %s above the changes', async (_case, fields, shown) => {
    const { fetch } = answering(() =>
      Response.json({ id: 'acct_1', object: 'account', ...fields }),
    );
    const { output } = await run(push$, { fetch });
    const lines = output.split('\n');
    expect(lines[0]).toBe(`Stripe account: ${shown}`);
    expect(lines[1]).toStartWith('Changes to the Stripe test account');
  });

  test('says when the key may not read the account, and pushes anyway', async () => {
    const { fetch } = answering(() =>
      Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 }),
    );
    const result = await run([...push$, '--yes'], { fetch });
    expect(result.code).toBe(0);
    expect(result.output).toContain('Stripe account: it couldn’t be read with this key.');
    expect(result.output).toContain('Applied ');
  });

  test('names the entry of an invalid catalog', async () => {
    const invalid = await catalogFile('invalid.ts', moduleOf({ ...before, currency: 'USD' }));
    const result = await run(['push', '--catalog', invalid]);
    expect([result.code, result.output]).toEqual([1, expect.stringContaining('currency')]);
  });

  test('prints its usage for anything else', async () => {
    const results = [await run(['--help']), await run(['pull']), await run(['push'])];
    expect(results.map(({ code }) => code)).toEqual([0, 2, 2]);
  });
});

describe('the key', () => {
  // Assembled, so that no file holds a string a secret scanner reads as a live key.
  const live = ['sk', 'live', '51LiveKeyThatMustNeverBePrinted'].join('_');
  const restricted = 'rk_test_51RestrictedKeyThatMustNeverBePrinted';

  test.each([
    ['a live key without --live', live, [], 'Pass --live'],
    ['a restricted live key without --live', live.replace('sk', 'rk'), [], 'Pass --live'],
    ['--live with a test key', SECRET_KEY, ['--live'], '--live was given with a test key'],
    ['a publishable key', 'pk_test_51Publishable', [], 'not a Stripe secret'],
    // An empty value, as an unset variable in a shell script would give.
    ['no key', '', [], 'STRIPE_SECRET_KEY is not set'],
  ])('refuses %s before any request', async (_case, key, extra, message) => {
    const standIn = createStripeStandIn();
    const result = await run([...push$, '--yes', ...extra], { standIn, key });
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    if (key) expect(result.output).not.toContain(key);
    expect(standIn.requests).toEqual([]);
  });

  test('takes a live key with --live, and a restricted key', async () => {
    const withLiveKey = await run([...push$, '--yes', '--live'], { key: live });
    expect(withLiveKey.output).toContain('LIVE');
    const withRestrictedKey = await run([...push$, '--yes'], { key: restricted });
    expect(withRestrictedKey.code).toBe(0);
  });

  test.each<[string, RunOptions]>([
    ['success', {}],
    ['an authentication error', { standIn: createStripeStandIn({ secretKey: 'sk_test_other' }) }],
    [
      'an error that repeats the key',
      {
        fetch: async () =>
          Response.json(
            { error: { type: 'invalid_request_error', message: `bad key ${SECRET_KEY}` } },
            { status: 400 },
          ),
      },
    ],
    [
      'a network failure that names the key',
      {
        fetch: async () => {
          throw new TypeError(`could not send Bearer ${SECRET_KEY}`);
        },
      },
    ],
  ])('never appears in the output of %s', async (_case, options) => {
    const result = await run([...push$, '--yes'], options);
    expect(result.output).not.toBe('');
    expect(result.output).not.toContain(SECRET_KEY);
    expect(result.output).not.toContain(SECRET_KEY.slice(-8));
  });

  test('is not repeated when it is passed as an argument', async () => {
    const result = await run([...push$, `--${SECRET_KEY}`]);
    expect([result.code, result.output.includes(SECRET_KEY)]).toEqual([1, false]);
  });
});
