/**
 * COR-3267: the connection commands as processes of their own, so every command is a restart. A
 * process is killed after each of its durable writes, and the next command finishes or removes what
 * it left. The issuer and the provider are fakes in this process.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import {
  createProviderWorld,
  offeredModels,
  quotaExhausted,
  secretsOf,
} from './connection.test-support.ts';
import {
  freshDirectory,
  invoke,
  personalMachine,
  removeFreshDirectories,
  snapshot,
} from './worker.test-support.ts';

const entry = join(import.meta.dir, 'connect-entry.test-support.ts');
const main = join(import.meta.dir, 'main.ts');
const API_KEY = 'sk-synthetic-KEY-ALPHA-0000000000';
const OTHER_API_KEY = 'sk-synthetic-KEY-BRAVO-1111111111';
const servers: { stop: (force?: boolean) => unknown }[] = [];

// The scenarios start processes, so they run at module scope, where no per-test timeout applies.
function scenario(body: () => Promise<void>): Promise<unknown> {
  return outcomeOf(async () => {
    try {
      await body();
    } finally {
      for (const server of servers.splice(0)) server.stop(true);
      removeFreshDirectories();
    }
  });
}

type Run = { code: number; output: string; errors: string; killed: boolean };

/** One issuer and provider, serving any number of installations. */
async function createServer() {
  const world = await createProviderWorld();
  const browser = { open: (page: string) => world.openPage(page), visits: [] as Promise<void>[] };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === '/browser') {
        browser.visits.push(browser.open(await request.text()));
        return new Response('');
      }
      const headers = new Headers(request.headers);
      const target = headers.get('x-target')!;
      headers.delete('x-target');
      return world.fetch(target, {
        method: request.method,
        headers,
        body: await request.text(),
      });
    },
  });
  servers.push(server);
  return { world, browser, address: `http://127.0.0.1:${server.port}` };
}

type Server = Awaited<ReturnType<typeof createServer>>;

async function installation(server: Server) {
  const root = freshDirectory('connect-process');
  const home = join(root, 'home');
  const transcript: string[] = [];
  const argumentLists: string[] = [];
  const environment = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: freshDirectory('connect-user'),
    TMPDIR: root,
  };

  function start(
    argumentList: readonly string[],
    options: { key?: string; dieAfter?: number | 'answer' } = {},
  ) {
    const full = [...argumentList, '--home', home];
    const command = [
      process.execPath,
      entry,
      server.address,
      String(options.dieAfter ?? 0),
      ...full,
    ];
    argumentLists.push(command.join(' '));
    const child = spawnWithHangGuard(command, {
      cwd: root,
      env: environment,
      stdin: options.key === undefined ? 'ignore' : new Blob([`${options.key}\n`]),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const finished: Promise<Run> = Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).then(([code, output, errors]) => {
      transcript.push(
        `$ corvidae-worker ${argumentList.join(' ')}\n${output}${errors}[exit ${code}]`,
      );
      return { code, output, errors, killed: child.signalCode === 'SIGKILL' };
    });
    return { child, finished };
  }
  const run = (argumentList: readonly string[], options?: Parameters<typeof start>[1]) =>
    start(argumentList, options).finished;
  async function code(
    argumentList: readonly string[],
    options?: Parameters<typeof start>[1],
  ): Promise<number> {
    const result = await run(argumentList, options);
    return result.code;
  }
  async function states(): Promise<string> {
    const result = await run(['connections']);
    return result.output;
  }
  expect(await code(['init'])).toBe(0);
  return { home, start, run, code, states, transcript, argumentLists };
}

const connectChatgpt = ['connect', '--provider', 'chatgpt'];
const connectOpenai = ['connect', '--provider', 'openai', '--key-stdin'];
const disconnect = (provider: string) => ['disconnect', '--provider', provider];
const models = (provider: string) => ['models', '--provider', provider];

const lifecycle = await scenario(async () => {
  const server = await createServer();
  const worker = await installation(server);
  const { world } = server;
  const calls: [string, number, number][] = [];
  async function step(argumentList: readonly string[], expected: number, key?: string) {
    const before = [world.providerCalls.length, world.issuer.requestsTo('/oauth/token').length];
    const result = await worker.run(argumentList, key === undefined ? {} : { key });
    expect(result.code).toBe(expected);
    calls.push([
      argumentList.join(' '),
      world.providerCalls.length - before[0]!,
      world.issuer.requestsTo('/oauth/token').length - before[1]!,
    ]);
    return result;
  }

  await step(connectChatgpt, 0);
  await step(connectOpenai, 0, API_KEY);
  await step(['connections'], 0);
  await step(models('chatgpt'), 0);
  await step(models('openai'), 0);
  await step(['capability', '--share'], 0);
  const before = await step(['capability'], 0);
  await step(['refresh', '--provider', 'chatgpt'], 0);
  const after = await step(['capability'], 0);
  expect(after.output).not.toBe(before.output);
  world.provider.answer = quotaExhausted;
  await step(models('chatgpt'), 7);
  world.provider.answer = offeredModels;
  await step(disconnect('chatgpt'), 0);
  await step(models('chatgpt'), 5);
  await step(['capability'], 3);
  await step(disconnect('openai'), 0);
  await step(['connections'], 0);
  // The approval of the first sign-in, sent again with its listener long gone.
  const first = world.authorizations[0]!;
  const replay = new URL(first.searchParams.get('redirect_uri')!);
  replay.search = String(new URLSearchParams({ state: first.searchParams.get('state')! }));
  const replayed = await fetch(replay).catch(() => undefined);
  expect(replayed).toBeUndefined();

  // Provider calls and issuer token requests per command.
  expect(calls).toEqual([
    ['connect --provider chatgpt', 0, 1],
    ['connect --provider openai --key-stdin', 0, 0],
    ['connections', 0, 0],
    ['models --provider chatgpt', 1, 0],
    ['models --provider openai', 1, 0],
    ['capability --share', 0, 0],
    ['capability', 0, 0],
    ['refresh --provider chatgpt', 0, 1],
    ['capability', 0, 0],
    ['models --provider chatgpt', 1, 0],
    ['disconnect --provider chatgpt', 0, 0],
    ['models --provider chatgpt', 0, 0],
    ['capability', 0, 0],
    ['disconnect --provider openai', 0, 0],
    ['connections', 0, 0],
  ]);
  const written = [
    ...worker.transcript,
    ...worker.argumentLists,
    ...Object.values(snapshot(dirname(worker.home))),
  ].join('\n');
  const secrets = [...secretsOf(world), API_KEY];
  expect(secrets.filter((secret) => written.includes(secret))).toEqual([]);
});

test('connect, restart, renewal, quota, replay and disconnect, with the calls each made', () =>
  rethrow(lifecycle));

const twoInstallations = await scenario(async () => {
  const server = await createServer();
  const alpha = await installation(server);
  const bravo = await installation(server);
  expect(await alpha.code(connectOpenai, { key: API_KEY })).toBe(0);
  expect(await bravo.code(connectOpenai, { key: OTHER_API_KEY })).toBe(0);
  expect(await alpha.code(connectChatgpt)).toBe(0);

  expect(await bravo.states()).toBe('chatgpt: not_connected\nopenai: connected\n');
  expect(await bravo.code(models('openai'))).toBe(0);
  expect(await alpha.code(models('openai'))).toBe(0);
  expect(server.world.providerCalls).toEqual([OTHER_API_KEY, API_KEY]);
});

test('two installations hold their own accounts and keys', () => rethrow(twoInstallations));

const killedSignIn = await scenario(async () => {
  const server = await createServer();
  const worker = await installation(server);
  let page: string | undefined;
  server.browser.open = async (path) => {
    page = path;
  };
  const waiting = worker.start(connectChatgpt);
  await waitUntil(() => page !== undefined);
  const callback = server.world.approve(page!);

  const second = await worker.run(connectOpenai, { key: API_KEY });
  expect(second.code).toBe(3);
  expect(second.errors).toContain('is held by running process');
  waiting.child.kill('SIGKILL');
  await waiting.finished;

  expect(await fetch(callback).catch(() => undefined)).toBeUndefined();
  expect(await worker.states()).toBe('chatgpt: not_connected\nopenai: not_connected\n');
  expect(await worker.code(connectOpenai, { key: API_KEY })).toBe(0);
  expect(Object.keys(snapshot(worker.home))).not.toContain('sign-in-redirect.html');
  expect(server.world.issuer.requestsTo('/oauth/token')).toEqual([]);
});

test('a second command is refused while a sign-in waits, and a killed sign-in binds nothing', () =>
  rethrow(killedSignIn));

{
  type Scenario = {
    readonly name: string;
    readonly provider: 'chatgpt' | 'openai';
    readonly command: readonly string[];
    readonly connected: boolean;
  };

  const scenarios: Scenario[] = [
    { name: 'connect chatgpt', provider: 'chatgpt', command: connectChatgpt, connected: false },
    { name: 'connect openai', provider: 'openai', command: connectOpenai, connected: false },
    { name: 'replace a key', provider: 'openai', command: connectOpenai, connected: true },
    {
      name: 'refresh',
      provider: 'chatgpt',
      command: ['refresh', '--provider', 'chatgpt'],
      connected: true,
    },
    {
      name: 'disconnect chatgpt',
      provider: 'chatgpt',
      command: disconnect('chatgpt'),
      connected: true,
    },
    {
      name: 'disconnect openai',
      provider: 'openai',
      command: disconnect('openai'),
      connected: true,
    },
  ];

  const cases = scenarios.flatMap((each) =>
    (['connect', 'disconnect'] as const).map((recovery) => ({ ...each, recovery })),
  );

  async function killedAfterEachWrite({
    provider,
    command,
    connected,
    recovery,
  }: (typeof cases)[number]): Promise<void> {
    const server = await createServer();
    const connect = provider === 'chatgpt' ? connectChatgpt : connectOpenai;
    const keyFor = (argumentList: readonly string[], key: string) =>
      argumentList === connectOpenai ? { key } : {};
    for (let write = 1; ; write += 1) {
      const worker = await installation(server);
      if (connected) expect(await worker.code(connect, keyFor(connect, API_KEY))).toBe(0);
      const interrupted = await worker.run(command, {
        ...keyFor(command, OTHER_API_KEY),
        dieAfter: write,
      });
      if (!interrupted.killed) {
        // Fewer writes than this: every one of them has been covered.
        expect(interrupted.code).toBe(0);
        expect(write).toBeGreaterThan(1);
        return;
      }
      const report = await worker.run(['connections']);
      expect(report.code).toBe(0);
      const state = new RegExp(`^${provider}: (\\w+)$`, 'm').exec(report.output)?.[1];
      expect(['not_connected', 'connected', 'reauthorize_required']).toContain(state!);

      if (recovery === 'connect') {
        expect(await worker.code(connect, keyFor(connect, API_KEY))).toBe(0);
        expect(await worker.code(models(provider))).toBe(0);
      } else {
        expect([0, 4, 5]).toContain(await worker.code(disconnect(provider)));
        expect(await worker.states()).toContain(`${provider}: not_connected`);
        expect(await worker.code(models(provider))).toBe(5);
      }
    }
  }

  const outcomes: { name: string; recovery: string; outcome: unknown }[] = [];
  for (const each of cases) {
    const outcome = await scenario(() => killedAfterEachWrite(each));
    outcomes.push({ name: each.name, recovery: each.recovery, outcome });
  }

  describe('a process killed after each durable write', () => {
    test.each(outcomes)('$name leaves a state that $recovery finishes or removes', ({ outcome }) =>
      rethrow(outcome),
    );
  });
}

const killedAtTheAnswer = await scenario(async () => {
  const server = await createServer();
  const { world } = server;
  const newest = () =>
    world.issuer.issuedTokens.findLast((token) => token.startsWith('refresh-token-'))!;
  const refresh = ['refresh', '--provider', 'chatgpt'];

  async function killedAt(argumentList: readonly string[], connected: boolean) {
    const worker = await installation(server);
    if (connected) expect(await worker.code(connectChatgpt)).toBe(0);
    const interrupted = await worker.run(argumentList, { dieAfter: 'answer' });
    expect(interrupted.killed).toBe(true);
    return worker;
  }
  async function signsOutUnconfirmed(worker: Awaited<ReturnType<typeof installation>>) {
    const unsaved = newest();
    const removed = await worker.run(disconnect('chatgpt'));
    expect(removed.code).toBe(4);
    expect(removed.output).not.toContain('revoked at the provider');
    expect(world.issuer.revokedTokens).not.toContain(unsaved);
  }

  await signsOutUnconfirmed(await killedAt(refresh, true));
  await signsOutUnconfirmed(await killedAt(connectChatgpt, false));
  await signsOutUnconfirmed(await killedAt(connectChatgpt, true));

  // A later renewal is refused for the spent token and clears it; the sign-out still cannot claim.
  const worker = await killedAt(refresh, true);
  const unsaved = newest();
  expect(await worker.code(refresh)).toBe(6);
  expect(await worker.code(disconnect('chatgpt'))).toBe(4);
  expect(world.issuer.revokedTokens).not.toContain(unsaved);
});

test('a process killed as the issuer answers leaves no sign-out claiming a revocation', () =>
  rethrow(killedAtTheAnswer));

const killedRemovingTheKey = await scenario(async () => {
  const server = await createServer();
  const silent: number[] = [];
  for (let write = 1; ; write += 1) {
    const worker = await installation(server);
    expect(await worker.code(connectOpenai, { key: API_KEY })).toBe(0);
    const interrupted = await worker.run(disconnect('openai'), { dieAfter: write });
    if (!interrupted.killed) {
      expect(write).toBeGreaterThan(1);
      break;
    }
    const next = await worker.run(disconnect('openai'));
    // Whether this run or the next says it, the person learns that the key still works.
    if (!`${interrupted.output}${next.output}`.includes('still works')) silent.push(write);
  }
  expect(silent).toEqual([]);
});

test('an API key removal killed after any of its writes is still told', () =>
  rethrow(killedRemovingTheKey));

/**
 * The shipped command disconnecting into a pipe whose reader has gone. The home is arranged so that
 * it has nothing to send: the shipped command cannot be pointed at the fake issuer.
 */
async function disconnectIntoClosedPipe(
  arrange: 'a mark' | 'an unreadable home' | 'an API key',
  redirection = '',
) {
  const world = await createProviderWorld();
  const root = freshDirectory('connect-closed');
  const home = join(root, 'home');
  const connections = {
    fetch: world.fetch,
    openPage: world.openPage,
    probes: personalMachine,
    wait: () => Promise.resolve(),
  };
  const run = (argumentList: readonly string[], writeOutput?: () => unknown) =>
    invoke([...argumentList, '--home', home], {
      connections,
      input: {
        isTerminal: false,
        readTerminal: () => Promise.reject(new Error('The key comes from standard input.')),
        readProtected: () => Promise.resolve(`${API_KEY}\n`),
        end: () => undefined,
      },
      ...(writeOutput === undefined ? {} : { writeOutput }),
    });
  await run(['init']);
  const provider = arrange === 'an API key' ? 'openai' : 'chatgpt';
  const connected = await run(arrange === 'an API key' ? connectOpenai : connectChatgpt);
  expect(connected.code).toBe(0);
  if (arrange === 'a mark') {
    // A replaced sign-in the provider will not revoke, which leaves the mark.
    world.issuer.state.onRevocation = () => new Response('', { status: 503 });
    await run(connectChatgpt);
    world.issuer.state.onRevocation = undefined;
    await run(disconnect('chatgpt'), () => Promise.reject(new Error('closed')));
  } else if (arrange === 'an unreadable home')
    writeFileSync(join(home, 'model-connections', 'secrets', 'worker-connection-key'), '');

  const child = spawnWithHangGuard(
    [
      '/bin/bash',
      '-c',
      `"$@" ${redirection} | exec sleep 0; exit "\${PIPESTATUS[0]}"`,
      'closed',
      main,
      ...disconnect(provider),
      '--home',
      home,
    ],
    {
      cwd: root,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: freshDirectory('connect-user'),
        // Nothing here has anything to send; a request would fail rather than leave the machine.
        HTTPS_PROXY: 'http://127.0.0.1:9',
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [code, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  // A write that reached the pipe before its reader went would fail here, not pass unnoticed.
  expect(output).toBe('');
  const said = {
    'a mark':
      "chatgpt: removed here. No request was sent to the provider. An earlier sign-in may still be active; end the sessions in the account's settings. The next disconnect --provider chatgpt reports it again.",
    'an unreadable home':
      'The stored connections could not be read, so both were removed here. No request was sent to any provider; end the sessions and revoke the keys in each account’s settings. The next disconnect reports it again.',
    'an API key':
      'openai: removed here. Any key this home held still works until it is revoked at the provider. The next disconnect --provider openai reports it again.',
  }[arrange];
  // With standard error in the same pipe there is nobody to tell, and only the exit code is left.
  expect(errors).toBe(
    redirection === ''
      ? `corvidae-worker: The connection was removed, but the report could not be written (EPIPE). ${said}\n`
      : '',
  );
  expect(code).toBe(3);
  const again = await run(disconnect(provider));
  expect(again.code).toBe(arrange === 'an API key' ? 0 : 4);
}

const closedPipeAfterAMark = await scenario(() => disconnectIntoClosedPipe('a mark'));

test('a sign-out whose report goes to a closed pipe is reported again', () =>
  rethrow(closedPipeAfterAMark));

const closedPipeAfterARemoval = await scenario(() =>
  disconnectIntoClosedPipe('an unreadable home'),
);

test('a removal whose report goes to a closed pipe is reported again', () =>
  rethrow(closedPipeAfterARemoval));

const closedPipeAfterAKey = await scenario(() => disconnectIntoClosedPipe('an API key'));

test('an API key removed with no one to tell is said to still work, and reported again', () =>
  rethrow(closedPipeAfterAKey));

const closedPipeForBoth = await scenario(() => disconnectIntoClosedPipe('an API key', '2>&1'));

test('a closed standard error does not change the exit code', () => rethrow(closedPipeForBoth));

const shippedRefusal = await scenario(async () => {
  const root = freshDirectory('connect-shipped');
  const home = join(root, 'home');
  async function run(argumentList: readonly string[]) {
    const child = spawnWithHangGuard([main, ...argumentList, '--home', home], {
      cwd: root,
      env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: freshDirectory('connect-user'),
        container: 'docker',
      },
      stdin: new Blob([`${API_KEY}\n`]),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    return { code, errors };
  }
  const initialized = await run(['init']);
  expect(initialized.code).toBe(0);
  const before = snapshot(home);

  for (const command of [connectOpenai, connectChatgpt, ['connections']]) {
    const result = await run(command);
    expect(result.code).toBe(9);
    expect(result.errors).toContain('(reason: ineligible)');
    expect(result.errors).not.toContain(API_KEY);
  }
  expect(snapshot(home)).toEqual(before);
});

test('the shipped command refuses a container before it reads or writes anything', () =>
  rethrow(shippedRefusal));
