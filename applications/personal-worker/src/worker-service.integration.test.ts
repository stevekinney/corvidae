/**
 * COR-3287: the agent `service install` writes, started as launchd starts it: the installed
 * launcher with the file's own arguments, environment and standard input, and nothing else. A real
 * Weft server stands for the engine and, on the paired controller's origin, for Interborough. No
 * agent is loaded and `launchctl` is never run.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Engine, serve } from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import { WEFT_CLAIM_HEADER } from '@lostgradient/worker-host/weft';
import { describe, expect, test } from 'bun:test';

import { agentFileText } from './launch-agent.ts';
import { scopeId } from './pairing-controller.test-support.ts';
import { agentStrings, installedLayout } from './service.test-support.ts';
import {
  answered,
  claimOf,
  cleanups,
  createWorld,
  ENGINE_KEY,
  modelOf,
  PROMPT,
  scenario,
} from './worker-run.test-support.ts';
import { freshDirectory, invoke } from './worker.test-support.ts';

const applicationDirectory = join(import.meta.dir, '..');
const runEntry = join(import.meta.dir, 'run-entry.test-support.ts');
const API_KEY = 'sk-synthetic-KEY-ALPHA-0000000000';

/**
 * One address for the controller and the worker stream, as Interborough has, each of which can be
 * unreachable by itself.
 */
async function front(controller: string) {
  const down = { controller: false, stream: false };
  const ports = { stream: 0 };
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    sockets.add(client);
    client.on('error', () => undefined);
    client.once('data', (first) => {
      const kind = first.toString('latin1').startsWith('GET /v1/tasks/') ? 'stream' : 'controller';
      if (down[kind]) return void client.destroy();
      const port = kind === 'stream' ? ports.stream : Number(new URL(controller).port);
      const upstream = connect(port, '127.0.0.1');
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
      upstream.write(first);
      client.pipe(upstream).pipe(client);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { down, ports, address };
}

/** A Weft server that takes these keys, and hands a task to whichever queue it names. */
async function engineFor(keys: string[]) {
  const engine = await Engine.create({
    recover: false,
    activityExecution: { mode: 'remote', visibilityTimeoutMilliseconds: 60_000 },
  });
  const server = serve({
    host: bunServerHost,
    engine,
    port: 0,
    auth: { apiKeys: keys, defaultApiKeyScopes: ['workers:write', 'system:read'] },
    visibilityPollIntervalMs: 20,
    workerReconnectGracePeriodMs: 100,
  });
  cleanups.push(async () => {
    await server.stop();
    engine[Symbol.dispose]();
  });
  return { server, port: Number(new URL(server.url).port) };
}

async function agentRuns(form: 'paired' | 'engine') {
  const world = await createWorld();
  const gateway = await front(world.address);
  const origin = `http://${gateway.address}`;
  world.controller.identity.origin = origin;
  const code = world.controller.issue('pair');
  expect(
    await world.command(
      ['pair', '--origin', origin, '--scope', scopeId, '--code-stdin', '--yes'],
      `${code}\n`,
    ),
  ).toMatchObject({ code: 0 });
  expect(await world.connect('openai')).toMatchObject({ code: 0 });
  const [secretName] = [...new Bun.Glob('*').scanSync(join(world.home, 'secrets'))];
  const secret = readFileSync(join(world.home, 'secrets', secretName!), 'utf8');
  const engine = await engineFor([ENGINE_KEY, secret]);
  gateway.ports.stream = engine.port;

  // What the launcher runs: the command as `main.ts` makes it, but for the provider.
  const installed = installedLayout(
    freshDirectory('service-installed'),
    `process.execve(process.execPath, [process.execPath, ${JSON.stringify(runEntry)}, ${JSON.stringify(world.address)}, ...process.argv.slice(2)], process.env);\n`,
    readFileSync(join(applicationDirectory, 'bin', 'corvidae-worker'), 'utf8').replace(
      '@REQUIRED_BUN_VERSION@',
      '1.0.0',
    ),
  );

  gateway.down.controller = true;
  gateway.down.stream = true;
  const userHome = freshDirectory('service-user');
  const install = await invoke(
    [
      'service',
      'install',
      '--provider',
      'openai',
      '--model',
      modelOf.openai,
      ...(form === 'engine'
        ? ['--engine', `ws://${gateway.address}/v1/tasks/default/stream`, '--key-stdin']
        : []),
      '--home',
      world.home,
    ],
    {
      userHome,
      input: {
        isTerminal: false,
        readTerminal: () => Promise.reject(new Error('The key comes from standard input.')),
        readProtected: () => Promise.resolve(`${ENGINE_KEY}\n`),
        end: () => undefined,
      },
      service: {
        platform: 'darwin',
        userId: 501,
        accountHomeDirectory: () => userHome,
        program: installed.program,
        findBun: () => process.execPath,
        launchctl: async (call) => (call[0] === 'print' ? 113 : 0),
        wait: () => Promise.resolve(),
      },
    },
  );
  expect(install).toMatchObject({ code: 0, errors: '' });
  const installationId = JSON.parse(
    readFileSync(join(world.home, 'installation.json'), 'utf8'),
  ) as { installationId: string };
  const file = join(
    userHome,
    'Library',
    'LaunchAgents',
    `com.lostgradient.corvidae-worker.${installationId.installationId}.plist`,
  );
  const plist = readFileSync(file, 'utf8');
  const [standardInput] = agentStrings(plist, 'StandardInPath');
  const printed: string[] = [plist, install.output];
  const [path] = agentStrings(plist, 'EnvironmentVariables');

  /** Starts the agent's process as launchd does: from `/`, with the file's environment and `HOME`. */
  function start() {
    const child = spawnWithHangGuard(agentStrings(plist, 'ProgramArguments'), {
      cwd: '/',
      env: { PATH: path!, HOME: world.environment['HOME']! },
      stdin: standardInput === undefined ? 'ignore' : Bun.file(standardInput),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    cleanups.push(async () => {
      child.kill('SIGKILL');
      await child.exited;
    });
    const seen = { output: '', errors: '' };
    async function read(stream: ReadableStream<Uint8Array>, into: 'output' | 'errors') {
      const decoder = new TextDecoder();
      for await (const chunk of stream) seen[into] += decoder.decode(chunk, { stream: true });
    }
    const finished = Promise.all([
      child.exited,
      read(child.stdout, 'output'),
      read(child.stderr, 'errors'),
    ]).then(([exit]) => {
      printed.push(seen.output, seen.errors);
      return { code: exit, ...seen };
    });
    async function shows(text: string, where: 'output' | 'errors' = 'output') {
      await waitUntil(() => seen[where].includes(text) || child.exitCode !== null, {
        message: text,
      });
      expect(seen[where]).toContain(text);
    }
    return { child, seen, finished, shows };
  }

  const agent = start();
  await agent.shows('Not ready.\n');
  expect(agent.child.exitCode).toBeNull();
  gateway.down.controller = false;
  await agent.shows('Cannot register with', 'errors');
  expect(agent.seen.output).not.toContain('Ready.\n');
  expect(agent.child.exitCode).toBeNull();
  gateway.down.stream = false;
  await agent.shows('Ready.\n');

  const second = await start().finished;
  expect(second.code).toBe(3);
  expect(second.errors).toContain('is held by running process');

  const held = Promise.withResolvers<void>();
  world.state.answer = async (body) => {
    await held.promise;
    return answered(body);
  };
  const claim = claimOf(agent.seen.output);
  expect(
    await engine.server.dispatchTask({
      operationId: 'held-call',
      workflowType: 'model',
      activityName: 'model.generate',
      queue: form === 'paired' ? `worker-${claim.installationId}` : 'default',
      input: { model: modelOf.openai, tools: [], input: { prompt: PROMPT } },
      headers: { [WEFT_CLAIM_HEADER]: JSON.stringify(claim) },
    }),
  ).toBe(true);
  await waitUntil(() => world.requests.length === 1, { message: 'the call to reach the provider' });
  agent.child.kill('SIGTERM');
  const liveState = () =>
    (JSON.parse(readFileSync(join(world.home, 'live.json'), 'utf8')) as { state: string }).state;
  await waitUntil(() => liveState() === 'draining', { message: 'the drain' });
  held.resolve();
  expect(await agent.finished).toMatchObject({ code: 0 });
  expect(world.receipts().at(-1)).toMatchObject({ observation: { outcome: 'succeeded' } });

  const again = start();
  await again.shows('Ready.\n');
  await world.controller.ownerRevokes(claim.installationId);
  expect(await again.finished).toMatchObject({ code: 3 });
  const before = world.requests.length;
  expect(await start().finished).toMatchObject({ code: 3 });
  expect(world.requests.length).toBe(before);

  const written = [...printed, readFileSync(join(world.home, 'service', 'error.log'), 'utf8')];
  for (const marker of [ENGINE_KEY, API_KEY, secret, code])
    expect(written.filter((text) => text.includes(marker))).toEqual([]);
}

const forms = new Map<string, unknown>();
for (const form of ['paired', 'engine'] as const)
  forms.set(form, await scenario(() => agentRuns(form)));

test('the agent for the paired Interborough runs as the file says', () =>
  rethrow(forms.get('paired')));

test('the agent for another engine reads its key as standard input', () =>
  rethrow(forms.get('engine')));

/** The paths that a property list has to escape, read back by the system's own reader. */
async function roundTrip() {
  const root = join(freshDirectory('service-plist'), 'a home & <more>');
  mkdirSync(root);
  const executable = join(root, 'bin & co', 'corvidae-worker');
  const file = join(root, 'agent.plist');
  writeFileSync(
    file,
    agentFileText({
      label: 'com.lostgradient.corvidae-worker.example',
      programArguments: [executable, 'run', '--home', root],
      path: `${root}:/usr/bin:/bin`,
      standardInput: join(root, 'engine-key'),
      standardError: join(root, 'error.log'),
    }),
  );
  const child = spawnWithHangGuard(['/usr/bin/plutil', '-convert', 'json', '-o', '-', file], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exit, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return { root, executable, exit, output };
}

// `plutil` is macOS's own, and so is every machine that reads the file.
const macOS = process.platform === 'darwin';
const converted = macOS ? await roundTrip() : undefined;

describe.skipIf(!macOS)('AC1: the file through plutil', () => {
  test('paths with a space and & come back as they were', () => {
    const { root, executable, exit, output } = converted!;
    expect(exit).toBe(0);
    expect(JSON.parse(output)).toEqual({
      Label: 'com.lostgradient.corvidae-worker.example',
      ProgramArguments: [executable, 'run', '--home', root],
      EnvironmentVariables: { PATH: `${root}:/usr/bin:/bin` },
      RunAtLoad: true,
      KeepAlive: { Crashed: true },
      ExitTimeOut: 45,
      Umask: 63,
      StandardInPath: join(root, 'engine-key'),
      StandardErrorPath: join(root, 'error.log'),
    });
  });
});
