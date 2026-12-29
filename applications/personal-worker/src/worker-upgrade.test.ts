/**
 * COR-3286: what this program does with a home a newer one wrote to, for each record a home holds.
 * Every command runs in process on a fresh copy of the frozen home, with one record made newer. The
 * issuer and the provider answer from memory, and the engine is a real one over loopback.
 *
 * An issue that adds a file or a record to the home adds its row here.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { ENROLLMENT_STORAGE_KEY, WORKER_POSITION_STORAGE_KEY } from '@lostgradient/worker-host';

import { API_KEY } from './connection-installation.test-support.ts';
import { createProviderWorld } from './connection.test-support.ts';
import {
  changeDatabase,
  makeEnvelopeNewer,
  makeRecordNewer,
  putRow,
  rewriteJson,
  writeFrozenHome,
  type SealedRecordName,
} from './home-fixture.test-support.ts';
import { createPairingController, scopeId } from './pairing-controller.test-support.ts';
import {
  expectUntouched,
  nothingLive,
  picture,
  reportSchema,
} from './worker-doctor.test-support.ts';
import {
  ANSWER,
  answered,
  claimOf,
  cleanups,
  createEngine,
  ENGINE_KEY,
  modelOf,
  PROMPT,
  type Provider,
} from './worker-run.test-support.ts';
import {
  freshDirectory,
  invoke,
  personalMachine,
  removeFreshDirectories,
} from './worker.test-support.ts';

const origin = 'http://127.0.0.1:9';
const responses = 'https://api.openai.com/v1/responses';
/** Long after the home was frozen, so its access token is always one to renew. */
const later = () => Date.parse('2028-02-01T00:00:00.000Z');

const engine = await createEngine();
// The frozen home holds the calls of the first two workflows, which are never sent again. These two
// take their names, and no Worker serves them.
for (let taken = 0; taken < 2; taken += 1) await engine.ask('other', {}, {});
afterAll(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  removeFreshDirectories();
});

/** The commands each row is held to, `run` included. */
const commands = {
  init: ['init'],
  status: ['status'],
  pair: ['pair', '--origin', origin, '--scope', scopeId, '--code-stdin', '--yes'],
  'pairing status': ['pairing', 'status'],
  unpair: ['unpair', '--code-stdin'],
  connections: ['connections', '--json'],
  'connect openai': ['connect', '--provider', 'openai', '--key-stdin'],
  'connect chatgpt': ['connect', '--provider', 'chatgpt'],
  'models openai': ['models', '--provider', 'openai'],
  'models chatgpt': ['models', '--provider', 'chatgpt'],
  refresh: ['refresh', '--provider', 'chatgpt'],
  'capability --share': ['capability', '--share'],
  'disconnect openai': ['disconnect', '--provider', 'openai'],
  'disconnect chatgpt': ['disconnect', '--provider', 'chatgpt'],
  'run openai': ['run', '--provider', 'openai'],
  'run chatgpt': ['run', '--provider', 'chatgpt'],
  doctor: ['doctor', '--json'],
} as const satisfies Record<string, readonly string[]>;
type CommandName = keyof typeof commands;
const commandNames = Object.keys(commands) as CommandName[];

/** The commands that only read, which change nothing whatever they find. */
const readers = new Set<CommandName>(['init', 'status', 'pairing status', 'connections', 'doctor']);

/** A frozen home whose Worker stopped cleanly, and what answers its commands. */
async function createHome() {
  const home = join(freshDirectory('upgrade'), 'home');
  const controller = createPairingController();
  controller.identity.origin = origin;
  controller.adopt(writeFrozenHome(home, origin));
  // A stale guard is cleared by the next writer, which would hide that it changed nothing else.
  rmSync(join(home, 'instance.lock'));
  writeFileSync(join(home, 'model-connections', 'lock'), '');

  const world = await createProviderWorld({ now: later });
  // This issuer did not hand out the frozen refresh token, and renews it as the one that did would.
  world.issuer.state.onToken = (form) =>
    form.get('grant_type') === 'refresh_token'
      ? Response.json({
          access_token: 'access-token-renewed',
          refresh_token: 'refresh-token-renewed',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: world.issuer.state.scope,
          earliest_refresh_at: later() / 1000 + 3000,
        })
      : undefined;
  const calls: string[] = [];

  /** Runs one command. `whileReady` is given what `run` printed, and `run` is stopped after it. */
  async function run(name: CommandName, whileReady?: (output: string) => Promise<void>) {
    const [command, ...rest] = commands[name];
    const running = command === 'run';
    const provider = running ? (rest[1] as Provider) : undefined;
    let stopRequested: (() => void) | undefined;
    let output = '';
    const real = createDefaultRuntimeServices().timers;
    const finished = invoke(
      [
        command,
        ...rest,
        ...(provider === undefined
          ? []
          : ['--engine', engine.address, '--model', modelOf[provider], '--key-stdin']),
        '--home',
        home,
      ],
      {
        transport: controller.handle,
        input: {
          isTerminal: false,
          readTerminal: () => Promise.reject(new Error('No command should prompt.')),
          readProtected: () =>
            Promise.resolve(
              `${running ? ENGINE_KEY : name === 'unpair' ? controller.issue('revoke') : name === 'pair' ? controller.issue('pair') : API_KEY}\n`,
            ),
          end: () => undefined,
        },
        connections: {
          fetch: (input, init) => {
            calls.push(input);
            return input === responses
              ? Promise.resolve(answered(JSON.parse(init!.body as string) as { stream?: boolean }))
              : world.fetch(input, init);
          },
          openPage: (page) => world.openPage(page),
          wait: () => Promise.resolve(),
          now: later,
          probes: personalMachine,
        },
        foreground: {
          signalSource: {
            on: (_signal, listener) => {
              stopRequested = listener;
            },
          },
          timers: {
            ...real,
            // The look at whether it is ready, which is otherwise four times a second.
            setTimeout: (callback, milliseconds) =>
              real.setTimeout(callback, milliseconds === 250 ? 5 : milliseconds),
          },
        },
        writeOutput: (text) => {
          output += text;
        },
      },
    );
    let ended = false;
    void finished.then(() => (ended = true));
    if (running) {
      const isReady = () => /^Ready\.$/m.test(output);
      await waitUntil(() => ended || isReady(), { message: `${name} to be ready or to end` });
      try {
        if (isReady()) await whileReady?.(output);
      } finally {
        stopRequested?.();
      }
    }
    const { code, errors } = await finished;
    return { code, output, errors };
  }

  const ask = (provider: Provider, claim: unknown) =>
    engine.ask('model', { model: modelOf[provider], tools: [], input: { prompt: PROMPT } }, claim);

  return { home, calls, run, ask };
}
type Home = Awaited<ReturnType<typeof createHome>>;

const newer = /newer version/;
const unknownLock = /is not a lock this version wrote/;

type Row = {
  readonly name: string;
  readonly change: (home: string) => unknown;
  /** The commands that refuse with exit 3, and what each says. Every other one does its work. */
  readonly refused?: Partial<Record<CommandName, RegExp>>;
  /** What `run` ends with, exit 3, once it has said what it serves and before it is ready. */
  readonly ended?: RegExp;
  /** What `connections` reports for a provider that is not `connected`. */
  readonly states?: Partial<Record<Provider, string>>;
  readonly findings?: readonly string[];
  /** What else holds once `name` has ended. */
  readonly holds?: (name: CommandName, home: string, output: string) => void;
};

/** A position only a newer program writes. */
const newerPosition = '{"version":2,"note":"written by a newer program"}';

/** One row of the home's database, or `undefined` when there is none. */
function rowText(home: string, key: string): string | undefined {
  let text: string | undefined;
  changeDatabase(home, (database) => {
    const row = database
      .query<{ value: Uint8Array }, [string]>('SELECT value FROM kv WHERE key = ?')
      .get(key);
    text = row === null ? undefined : new TextDecoder().decode(row.value);
  });
  return text;
}

/** A record only a newer program writes. */
const newerLive = `{"version":2,"note":"written by a newer program"}\n`;
const writeNewerLive = (home: string) =>
  writeFileSync(join(home, 'live.json'), newerLive, { mode: 0o600 });

/** `doctor` refused the newer record: it read nothing from it and left its bytes. */
function expectLiveRefused(home: string, output: string): void {
  expect(reportSchema.parse(JSON.parse(output)).live).toEqual(nothingLive);
  expect(readFileSync(join(home, 'live.json'), 'utf8')).toBe(newerLive);
}

/** `run` replaced the newer record with its own, which it left saying it had stopped. */
function expectLiveReplaced(home: string): void {
  expect(JSON.parse(readFileSync(join(home, 'live.json'), 'utf8'))).toMatchObject({
    version: 1,
    state: 'stopped',
  });
}

const refuse = (says: RegExp, ...names: CommandName[]) =>
  Object.fromEntries(names.map((name) => [name, says])) as Partial<Record<CommandName, RegExp>>;

/** Every command that uses the connections, but not `connections`, which can report them. */
const users = [
  'connect openai',
  'connect chatgpt',
  'models openai',
  'models chatgpt',
  'refresh',
  'capability --share',
  'disconnect openai',
  'disconnect chatgpt',
  'run openai',
  'run chatgpt',
] as const satisfies readonly CommandName[];

const bothNewer = { openai: 'newer_version', chatgpt: 'newer_version' } as const;

/** What a record stops: every connection command, both providers, or its own provider. */
const stops = {
  everything: { refused: refuse(newer, 'connections', ...users) },
  bothProviders: { refused: refuse(newer, ...users), states: bothNewer },
  openai: {
    refused: refuse(
      newer,
      'connect openai',
      'models openai',
      'run openai',
      'disconnect openai',
      'disconnect chatgpt',
    ),
    states: { openai: 'newer_version' },
  },
  chatgpt: {
    refused: refuse(
      newer,
      'connect chatgpt',
      'models chatgpt',
      'refresh',
      'run chatgpt',
      'disconnect openai',
      'disconnect chatgpt',
    ),
    states: { chatgpt: 'newer_version' },
  },
} as const satisfies Record<string, Pick<Row, 'refused' | 'states'>>;

/** Each sealed record, what a newer one stops, and whether `doctor` unseals it. */
const sealed: readonly [string, SealedRecordName, keyof typeof stops, boolean][] = [
  ['connection state', 'state', 'everything', true],
  ['eligibility record', 'eligibility', 'bothProviders', true],
  ['connection list', 'list', 'bothProviders', true],
  ['API key record', 'apiKey', 'openai', false],
  ['ChatGPT host record', 'host', 'chatgpt', false],
  ['ChatGPT account pointer', 'pointer', 'chatgpt', false],
  ['ChatGPT account', 'account', 'chatgpt', false],
];

const rows: readonly Row[] = [
  { name: 'nothing newer', change: () => undefined },
  {
    name: 'a newer installation.json',
    change: (home) =>
      rewriteJson(join(home, 'installation.json'), (value) => ({ ...value, version: 2 })),
    refused: refuse(newer, ...commandNames.filter((name) => name !== 'doctor')),
    findings: ['installation_newer'],
  },
  {
    name: 'a newer instance.lock',
    change: (home) =>
      writeFileSync(
        join(home, 'instance.lock'),
        `${JSON.stringify({ version: 2, pid: 1, startedAt: 'then', token: 't' })}\n`,
        { mode: 0o600 },
      ),
    refused: refuse(unknownLock, 'status', 'pair', 'unpair', ...users),
    findings: ['lock_unreadable'],
  },
  {
    name: 'a newer enrollment',
    change: (home) =>
      changeDatabase(home, (database) => putRow(database, ENROLLMENT_STORAGE_KEY, '{"version":2}')),
    refused: refuse(newer, 'pair', 'pairing status', 'unpair', 'run openai', 'run chatgpt'),
    findings: ['pairing_newer'],
  },
  {
    name: 'a newer position',
    change: (home) =>
      changeDatabase(home, (database) =>
        putRow(database, WORKER_POSITION_STORAGE_KEY, newerPosition),
      ),
    ended: newer,
    findings: ['pairing_newer'],
    holds: (name, home) => {
      // Only the end of the pairing takes it away.
      const left = name === 'unpair' ? undefined : newerPosition;
      expect(rowText(home, WORKER_POSITION_STORAGE_KEY)).toBe(left);
    },
  },
  {
    name: 'a newer database schema',
    change: (home) =>
      changeDatabase(home, (database) => {
        database.run('PRAGMA user_version = 9');
        database.run('ALTER TABLE kv ADD COLUMN newer TEXT');
        database.run('CREATE TABLE newer (value TEXT)');
      }),
  },
  {
    name: 'a newer sealing key',
    change: (home) =>
      rewriteJson(join(home, 'model-connections', 'secrets', 'worker-connection-key'), (value) => ({
        ...value,
        version: 2,
      })),
    ...stops.everything,
    findings: ['connections_newer'],
  },
  ...sealed.flatMap(([name, record, stopped, unsealed]): Row[] => [
    {
      name: `a newer ${name}`,
      change: (home) => makeRecordNewer(home, record),
      ...stops[stopped],
      findings: unsealed ? ['connections_newer'] : [],
    },
    {
      name: `a newer envelope of the ${name}`,
      change: (home) => makeEnvelopeNewer(home, record),
      ...stops[stopped],
      findings: ['connections_newer'],
    },
  ]),
  {
    name: 'a newer live.json',
    change: writeNewerLive,
    holds: (name, home, output) => {
      if (name === 'doctor') expectLiveRefused(home, output);
      else if (name.startsWith('run ')) expectLiveReplaced(home);
    },
  },
  {
    name: 'a newer line in receipts.jsonl',
    change: (home) => appendFileSync(join(home, 'receipts.jsonl'), '{"version":3}\n'),
  },
  {
    name: 'files no program here knows',
    change: (home) => {
      writeFileSync(join(home, 'newer.json'), '{"version":2}');
      mkdirSync(join(home, 'newer'));
      writeFileSync(join(home, 'model-connections', 'newer.json'), '{"version":2}');
    },
  },
];

/** `run` takes one task and calls the provider once for it. */
const completesOne = (home: Home, provider: Provider) => async (output: string) => {
  const task = await home.ask(provider, claimOf(output));
  expect(await task.result).toEqual({
    status: 'completed',
    dispatched: true,
    output: { text: ANSWER },
  });
  expect(home.calls.filter((address) => address === responses)).toHaveLength(1);
};

async function holds(row: Row, name: CommandName): Promise<void> {
  const home = await createHome();
  await row.change(home.home);
  const before = picture(home.home);
  const works = name.startsWith('run ')
    ? completesOne(home, name.slice('run '.length) as Provider)
    : undefined;
  const { code, output, errors } = await home.run(name, works);

  const refusal = row.refused?.[name];
  if (refusal !== undefined) {
    expect({ code, output, errors }).toEqual({
      code: 3,
      output: '',
      errors: expect.stringMatching(refusal),
    });
    expect(errors).not.toMatch(/damaged|disconnect/i);
    expect(home.calls).toEqual([]);
  } else if (row.ended !== undefined && name.startsWith('run ')) {
    expect({ code, errors }).toEqual({ code: 3, errors: expect.stringMatching(row.ended) });
    expect(output).not.toMatch(/^Ready\.$/m);
    expect(home.calls.filter((address) => address === responses)).toEqual([]);
  } else if (name === 'doctor') {
    const findings = row.findings ?? [];
    expect({ code, errors }).toEqual({ code: findings.length === 0 ? 0 : 3, errors: '' });
    expect((JSON.parse(output) as { findings: string[] }).findings).toEqual([...findings]);
  } else if (name === 'pair') {
    // It read the pairing, and says that there is one.
    expect({ code, errors }).toEqual({ code: 3, errors: expect.stringMatching(/already paired/) });
  } else {
    expect({ code, errors }).toMatchObject({ code: 0 });
    if (name === 'connections')
      expect(JSON.parse(output)).toEqual({
        version: 1,
        connections: (['chatgpt', 'openai'] as const).map((provider) => ({
          provider,
          state: row.states?.[provider] ?? 'connected',
        })),
      });
  }
  if (refusal !== undefined || readers.has(name)) {
    expectUntouched(before, picture(home.home));
    expect(home.calls).toEqual([]);
  }
  row.holds?.(name, home.home, output);
}

describe('a home a newer program wrote to', () => {
  for (const row of rows)
    test(row.name, async () => {
      // Every command is tried, so a failure names each one that did something else.
      const wrong: string[] = [];
      for (const name of commandNames)
        await holds(row, name).catch((error: Error) => wrong.push(`${name}: ${error.message}`));
      expect(wrong.join('\n\n')).toBe('');
    });

  test('run replaces a newer live.json that doctor refused, and serves', async () => {
    const home = await createHome();
    writeNewerLive(home.home);
    const { output } = await home.run('doctor');
    expectLiveRefused(home.home, output);

    let serving: unknown;
    const stopped = await home.run('run openai', async (output) => {
      await completesOne(home, 'openai')(output);
      serving = JSON.parse(readFileSync(join(home.home, 'live.json'), 'utf8'));
    });

    expect(serving).toMatchObject({ version: 1, state: 'admitting', ready: true });
    expect(stopped).toMatchObject({ code: 0, errors: '' });
    expectLiveReplaced(home.home);
  });

  // The row stands for a call that may have been made, so the task is never sent and never dropped.
  test.each([
    ['model-call', (operation: string) => operation],
    ['model-step', (operation: string) => operation.slice(0, operation.lastIndexOf(':'))],
  ])('a newer %s row ends its task ambiguous with no request', async (kind, keyOf) => {
    const home = await createHome();
    let claim: unknown;
    await home.run('run openai', async (output) => {
      claim = claimOf(output);
    });
    const task = await home.ask('openai', claim);
    const key = `worker-host:${kind}:${keyOf(task.operationId)}`;
    const text = '{"version":2,"note":"written by a newer program"}';
    changeDatabase(home.home, (database) => putRow(database, key, text));

    const stopped = await home.run('run openai', async () => {
      expect(await task.result).toEqual({ status: 'ambiguous', dispatched: true });
    });

    expect(stopped).toMatchObject({ code: 0, errors: '' });
    expect(home.calls).toEqual([]);
    expect(rowText(home.home, key)).toBe(text);
  });
});
