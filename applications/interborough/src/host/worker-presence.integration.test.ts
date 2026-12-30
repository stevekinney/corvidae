/**
 * COR-3273: the real `corvidae-worker run`, as a process from a temporary home with an empty `HOME`
 * and a fake provider on loopback, connects to a real host with its pairing key and nothing else. It
 * comes back by itself after a restart and a directory that could not answer, and ends when its
 * access is removed.
 */
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { outcomeOf, rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { WEFT_CLAIM_HEADER } from '@lostgradient/worker-host/weft';
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createWorld, loseStanding, pluck, proof } from './worker-enrollment.test-support.ts';
import {
  deploymentOf,
  itself,
  pairedPeer,
  program,
  queueOf,
  upgradeAnswer,
} from './worker-presence.test-support.ts';

/** The command as shipped, with only its provider and its machine check pointed at this test. */
const entry = join(import.meta.dir, '../../../personal-worker/src/run-entry.test-support.ts');
const PROVIDER_KEY = 'sk-synthetic-KEY-PRESENCE-0000000000';

/** What a task has to claim, from the facts `run` printed as it started. */
function claimOf(output: string) {
  const fact = (label: string) => new RegExp(`^${label}: (.+)$`, 'm').exec(output)![1]!;
  const [scope, id] = fact('Connection').split('/');
  return {
    version: 1,
    principal: fact('Owner'),
    scope: fact('Scope'),
    installationId: fact('Installation'),
    expectedGeneration: Number(fact('Generation')),
    connection: { reference: { scope, id }, revision: Number(fact('Revision')) },
    billingIntent: fact('Billing'),
  };
}

// The scenario starts processes, so it runs at module scope, where no per-test timeout applies.
const presence = await outcomeOf(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-present-worker-'));
  const home = join(directory, 'home');
  await using world = await createWorld();
  /** Every provider address the Worker asked for. */
  const asked: string[] = [];
  /** Lets each call the provider has not answered end. */
  const held: (() => void)[] = [];
  using provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const target = request.headers.get('x-target') ?? request.url;
      asked.push(target);
      if (target.endsWith('/responses')) {
        await new Promise<void>((resolve) => held.push(resolve));
        return new Response('', { status: 500 });
      }
      return Response.json({
        object: 'list',
        data: [{ id: 'key-model', object: 'model', created: 1, owned_by: 'test' }],
      });
    },
  });
  const printed: string[] = [];
  const children: { kill(signal: NodeJS.Signals): void; exited: Promise<number> }[] = [];

  function start(argumentList: readonly string[], input?: string) {
    const child = spawnWithHangGuard(
      [process.execPath, entry, provider.url.origin, ...argumentList, '--home', home],
      {
        cwd: directory,
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          HOME: join(directory, 'user'),
          TMPDIR: directory,
        },
        stdin: input === undefined ? 'ignore' : new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    children.push(child);
    const seen = { output: '', errors: '' };
    const read = async (stream: ReadableStream<Uint8Array>, into: 'output' | 'errors') => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) seen[into] += decoder.decode(chunk, { stream: true });
    };
    const finished = Promise.all([
      child.exited,
      read(child.stdout, 'output'),
      read(child.stderr, 'errors'),
    ]).then(([exit]) => {
      printed.push(seen.output, seen.errors);
      return { exit, ...seen };
    });
    return { child, seen, finished };
  }
  const worker = (argumentList: readonly string[], input?: string) =>
    start(argumentList, input).finished;

  const listed = async () => {
    const workers = await world.list();
    return workers.find(({ label }) => label === 'laptop')!;
  };
  const presenceNow = () => pluck(listed(), 'presence');
  const state = () => pluck(presenceNow(), 'state');
  const becomes = (wanted: string) =>
    waitUntil(async () => (await state()) === wanted, { message: `the Worker to be ${wanted}` });

  try {
    await mkdir(join(directory, 'user'));
    expect(await worker(['init'])).toMatchObject({ exit: 0 });
    const issued = await world.code();
    expect(
      await worker(
        ['pair', '--origin', issued.origin, '--scope', issued.scopeId, '--code-stdin', '--yes'],
        `${issued.code}\n`,
      ),
    ).toMatchObject({ exit: 0 });
    expect(
      await worker(['connect', '--provider', 'openai', '--key-stdin'], `${PROVIDER_KEY}\n`),
    ).toMatchObject({ exit: 0 });
    const { installationId } = await listed();
    expect(await state()).toBe('offline');

    // No `--engine`, no key and no terminal to ask for one.
    const run = ['run', '--provider', 'openai', '--model', 'key-model'];
    const running = start(run);
    await becomes('connected');
    expect(await presenceNow()).toMatchObject({
      connections: [
        { id: 'openai', provider: 'openai', billing: 'api-key', models: ['key-model'] },
      ],
    });
    expect(world.host().server.registry.getAll()).toMatchObject([
      {
        id: installationId,
        queue: queueOf(installationId),
        // A name of its own, and a build that says what it can do (AC15).
        manifest: {
          deployment: {
            name: deploymentOf(installationId),
            buildId: expect.stringMatching(/^0\.0\.0-[\da-f]{12}$/),
          },
        },
      },
    ]);
    // Another paired Worker, which can do something else, connects beside it.
    const other = await pairedPeer(world, 'admin', 'another');
    using neighbor = program(world, itself(other));
    await neighbor.connect();
    expect(await state()).toBe('connected');
    await waitUntil(() => running.seen.output.includes('\nReady.\n'), { message: 'readiness' });

    // The pairing key, as the Worker keeps it. Its home forgets it when its access is removed.
    const names = await readdir(join(home, 'secrets'));
    const secrets = await Promise.all(
      names.map((name) => readFile(join(home, 'secrets', name), 'utf8')),
    );
    expect(secrets).toHaveLength(1);
    // Exactly the key, which the host admits, so the search below looks for the right thing.
    const { keyId } = (await world.record(installationId))!.record;
    const upgrade = await upgradeAnswer(
      world,
      `/v1/tasks/${queueOf(installationId)}/stream`,
      proof({ keyId, secret: secrets[0]! }),
    );
    // The host answers 101 to that key alone. The comparison names no secret when it fails.
    expect(upgrade.status).toBe(101);

    // The host goes away, and comes back while the member directory cannot answer.
    const restore = loseStanding(world, 'failing');
    let checks = 0;
    try {
      await world.restart();
      world.standing.before = async () => void (checks += 1);
      await waitUntil(() => checks > 1, { message: 'the Worker to try again' });
      expect(world.host().server.registry.getAll()).toEqual([]);
    } finally {
      world.standing.before = undefined;
      restore();
    }
    await becomes('connected');
    await waitUntil(() => running.seen.output.endsWith('\nNot ready.\nReady.\n'), {
      message: 'readiness again',
    });

    // Told to stop at its computer, while a call it has to finish keeps its socket open. The test
    // hands it this call itself, because no agent here is set up to use it.
    const live = async () =>
      JSON.parse(await readFile(join(home, 'live.json'), 'utf8')) as { state: string };
    const sent = await world.host().server.dispatchTask({
      operationId: 'held-call',
      workflowType: 'model',
      activityName: 'model.generate',
      queue: queueOf(installationId),
      input: {
        model: 'key-model',
        tools: [],
        input: { messages: [{ role: 'user', content: 'Wait.' }] },
      },
      headers: { [WEFT_CLAIM_HEADER]: JSON.stringify(claimOf(running.seen.output)) },
    });
    expect(sent).toBe(true);
    await waitUntil(() => held.length === 1, { message: 'the call to reach the provider' });
    running.child.kill('SIGTERM');
    await waitUntil(async () => (await pluck(live(), 'state')) === 'draining', {
      message: 'the Worker to be stopping',
    });
    expect(await presenceNow()).toMatchObject({
      state: 'connected',
      connections: [{ provider: 'openai', billing: 'api-key', models: ['key-model'] }],
    });
    held.pop()!();
    expect(await running.finished).toMatchObject({ exit: 0 });
    await becomes('offline');
    expect(await live()).toMatchObject({ state: 'stopped', lastRegistration: expect.any(String) });

    // The same home once had a program that could do something else, and starts as it is now.
    {
      using changed = program(world, {
        queue: queueOf(installationId),
        workerId: installationId,
        headers: proof({ keyId, secret: secrets[0]! }),
      });
      await changed.connect();
    }
    await becomes('offline');

    // Its access is removed while it runs.
    const again = start(run);
    await becomes('connected');
    expect(await pluck(world.revoke(installationId), 'fault')).toBeUndefined();
    expect(await listed()).toMatchObject({ state: 'revoked' });
    expect(await again.finished).toMatchObject({ exit: 3 });
    // Weft holds the session for its reconnect grace, which nothing uses.
    const { registry } = world.host().server;
    await waitUntil(() => registry.getWorker(installationId) === undefined, {
      message: 'the session to lapse',
    });

    // Neither secret is anywhere either program wrote or stored.
    const stored: string[] = [];
    for await (const [key, value] of world.storage().scan(''))
      stored.push(key, Buffer.from(value).toString('latin1'));
    const everything = [
      ...printed,
      ...asked,
      ...world.logged,
      ...stored,
      JSON.stringify(await world.audit()),
      await readFile(join(home, 'live.json'), 'utf8'),
    ].join('\n');
    expect(everything).toContain(installationId);
    expect([...secrets, PROVIDER_KEY].some((secret) => everything.includes(secret))).toBe(false);
  } finally {
    for (const child of children) child.kill('SIGKILL');
    await Promise.all(children.map(({ exited }) => exited));
    await rm(directory, { recursive: true, force: true });
  }
});

describe('the shipped command against a real host', () => {
  test('connects with its pairing key alone, comes back by itself, and ends when revoked', () => {
    rethrow(presence);
  });
});
