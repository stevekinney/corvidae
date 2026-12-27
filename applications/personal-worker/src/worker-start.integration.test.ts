/**
 * COR-3268: `run` as a process of its own, against a real Weft server on loopback, a throwaway
 * controller and a counting fake provider. No test reaches a real account or the network.
 */
import { mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';

import { SemanticEventV2Schema } from '@lostgradient/backchannel/semantic-events-v2';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { rethrow } from '@lostgradient/testing/module-scope-scenario';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { ENROLLMENT_STORAGE_KEY } from '@lostgradient/worker-host';
import { describe, expect, test } from 'bun:test';

import { alterRecords, emptySealingKey, put } from './connection-installation.test-support.ts';
import { scopeId } from './pairing-controller.test-support.ts';
import {
  ANSWER,
  answered,
  billingOf,
  cleanups,
  createWorld,
  ENGINE_KEY,
  modelOf,
  PROMPT,
  providers,
  readyWorld,
  runHere,
  scenario,
  stop,
  type Answer,
  type Finished,
  type ModelInput,
  type Provider,
  type Worker,
  type World,
} from './worker-run.test-support.ts';
import { invoke, personalMachine } from './worker.test-support.ts';

const BLOCKED = 'Connection blocked. Stop, run connect, then run again.\n';
const UNREGISTERED = 'Cannot register with the engine; retrying.\n';

/** An answer that breaks off after its first bytes. */
const dropped: Answer = (body) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body.stream ? 'event: response.cre' : '{"id"'));
      },
      pull(controller) {
        controller.error(new Error('the connection was lost'));
      },
    }),
    { headers: { 'content-type': body.stream ? 'text/event-stream' : 'application/json' } },
  );

const refusedWith =
  (status: number, code: string): Answer =>
  () =>
    Response.json({ error: { code, message: 'Refused.' } }, { status });

/** A pause that a test releases. `entered` settles when a request reaches it. */
function gate() {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: () => released.resolve(),
    async pass(): Promise<void> {
      entered.resolve();
      await released.promise;
    },
  };
}

const completed = { status: 'completed', dispatched: true, output: { text: ANSWER } };
const denied = { status: 'denied', dispatched: false };
const spent = { status: 'quota', dispatched: true };
const ambiguous = { status: 'ambiguous', dispatched: true };

// AC1 to AC4, AC7, AC8, the idle and in-flight stops of AC10, and AC16.
const failures: readonly [string, Answer][] = [
  ['quota', refusedWith(429, 'insufficient_quota')],
  ['a refusal', (body) => answered(body, { refusal: 'No.' })],
  [
    'a content filter',
    (body) => answered(body, { status: 'incomplete', reason: 'content_filter' }),
  ],
  [
    'an output limit',
    (body) => answered(body, { status: 'incomplete', reason: 'max_output_tokens' }),
  ],
  ['a dropped response', dropped],
  ['a 503', refusedWith(503, 'server_error')],
];

const serving = new Map<Provider, unknown>();
for (const provider of providers)
  serving.set(
    provider,
    await scenario(async () => {
      const world = await readyWorld(provider);
      const idle = await world.ready(provider);
      const { installationId } = await world.pairing();
      const header = idle.seen.output;
      expect(header).toMatch(
        new RegExp(
          [
            `^Installation: ${installationId}`,
            'Owner: \\S+',
            `Scope: ${scopeId}`,
            'Generation: 1',
            `Connection: ${scopeId}/${provider}`,
            'Revision: \\d+',
            `Billing: ${billingOf[provider]}`,
            `Model: ${modelOf[provider]}`,
            'Not ready\\.',
            'Ready\\.\n$',
          ].join('\n'),
        ),
      );
      const claim = world.claimOf(header);
      expect(world.engine.workers()).toHaveLength(1);
      expect(await stop(idle)).toMatchObject({ code: 0, errors: '' });
      expect(world.locked()).toBe(false);
      await waitUntil(() => world.engine.workers().length === 0, { message: 'the disconnect' });

      // Queued before the Worker starts, and the key on a descriptor.
      const first = await world.ask(provider, claim);
      const keyFile = join(world.root, 'engine-key');
      writeFileSync(keyFile, `${ENGINE_KEY}\n`, { mode: 0o600 });
      const worker = world.start([...world.runArguments(provider), '--key-fd', '3'], { keyFile });
      expect(await first.result).toEqual(completed);
      expect(world.requests).toHaveLength(1);
      expect(world.requests[0]!.body.model).toBe(modelOf[provider]);
      expect(JSON.stringify(world.requests[0]!.body)).toContain(PROMPT);
      await worker.shows(
        `Receipt ${first.operationId}: succeeded, ${provider}, ${modelOf[provider]}, billed to ${billingOf[provider]}\n`,
      );
      expect(statSync(world.receiptsPath).mode & 0o777).toBe(0o600);
      const [event] = world.receipts();
      expect(event).toMatchObject({
        kind: 'model',
        observationId: first.operationId,
        identity: { run: { kind: 'agent-run', scope: scopeId, id: first.operationId } },
        observation: {
          outcome: 'succeeded',
          billing: billingOf[provider],
          purpose: 'model-inference',
          usage: {
            inputTokens: { source: 'provider-reported', tokens: 11 },
            outputTokens: { source: 'provider-reported', tokens: 7 },
            cachedInputTokens: { source: 'provider-reported', tokens: 4 },
          },
        },
      });
      expect(JSON.stringify(event)).not.toMatch(/charge|cost/i);

      for (const input of [{ prompt: 1 }, { prompt: PROMPT, more: true }, PROMPT, null]) {
        const refused = await world.ask(provider, claim, { input });
        expect(await refused.result).toEqual(denied);
      }
      const { connection } = claim;
      const other = await world.engine.ask('other', { value: 1 }, claim);
      const strangers: [unknown, Partial<ModelInput>][] = [
        [{ ...claim, scope: 'another-scope' }, {}],
        [{ ...claim, principal: 'another-principal' }, {}],
        [{ ...claim, expectedGeneration: 2 }, {}],
        [{ ...claim, billingIntent: provider === 'openai' ? 'plan' : 'api-key' }, {}],
        [
          { ...claim, connection: { ...connection, reference: { scope: scopeId, id: 'other' } } },
          {},
        ],
        [claim, { model: 'another-model' }],
        [claim, { tools: ['shell'] }],
      ];
      for (const [stranger, changes] of strangers) {
        const refused = await world.ask(provider, stranger, changes);
        // Refused as a value or as a failed task, and never with an answer.
        const ending = await refused.result.catch((error: Error) => error.message);
        expect(JSON.stringify(ending)).not.toMatch(/completed|"dispatched":true/);
      }
      expect(world.requests).toHaveLength(1);
      expect(world.receipts()).toHaveLength(1);

      // None of those blocked anything, and neither does any of these.
      for (const [name, answer] of failures) {
        const before = world.requests.length;
        world.state.answer = answer;
        const failed = await world.ask(provider, claim);
        const quota = name === 'quota';
        expect([name, await failed.result]).toEqual([name, quota ? spent : ambiguous]);
        await worker.shows(`Receipt ${failed.operationId}: ${quota ? 'failed' : 'started'}, `);
        world.state.answer = answered;
        const next = await world.ask(provider, claim);
        expect([name, await next.result]).toEqual([name, completed]);
        expect([name, world.requests.length - before]).toEqual([name, 2]);
      }
      expect(await world.engine.state(other.operationId)).toBe('queued');

      // The first stop lets the call finish.
      const held = gate();
      world.state.answer = async (body) => {
        await held.pass();
        return answered(body);
      };
      const last = await world.ask(provider, claim);
      await held.entered;
      worker.child.kill('SIGINT');
      held.release();
      expect(await last.result).toEqual(completed);
      expect(await worker.finished).toMatchObject({ code: 0, errors: '' });
      expect(world.locked()).toBe(false);
      expect(world.receipts().at(-1)).toMatchObject({ observationId: last.operationId });
      // The scan reads every one of these places: what is meant to be there is found.
      const places = world.placesOf([last.operationId]).join('\n');
      for (const place of ['printed', 'receipts.jsonl', 'enrollment.sqlite'])
        expect(places).toContain(place);
      expect(world.leaked()).toEqual([]);
    }),
  );

// AC9.
const rejected = new Map<string, unknown>();
for (const provider of providers)
  for (const status of [401, 403])
    rejected.set(
      `${provider} ${status}`,
      await scenario(async () => {
        const world = await readyWorld(...providers);
        const worker = await world.ready(provider);
        const claim = world.claimOf(worker.seen.output);
        world.state.answer = refusedWith(status, status === 401 ? 'unauthorized' : 'forbidden');
        const first = await world.ask(provider, claim);
        expect(await first.result).toEqual({ status: 'reauthentication', dispatched: true });
        await worker.shows(BLOCKED, 'errors');
        world.state.answer = answered;
        for (let later = 0; later < 2; later += 1) {
          const next = await world.ask(provider, claim);
          expect(await next.result).toEqual(denied);
        }
        expect(await stop(worker)).toMatchObject({ code: 0, errors: BLOCKED });
        expect(world.requests).toHaveLength(1);

        // Both are blocked, and connecting one clears that one alone.
        for (const each of providers)
          expect(await world.run(each).finished).toMatchObject({ code: 6, output: '' });
        expect(await world.connect(provider)).toMatchObject({ code: 0 });
        const another = provider === 'openai' ? 'chatgpt' : 'openai';
        expect(await world.run(another).finished).toMatchObject({ code: 6, output: '' });
        const again = await world.ready(provider);
        const asked = await world.ask(provider, world.claimOf(again.seen.output));
        expect(await asked.result).toEqual(completed);
        expect(await stop(again)).toMatchObject({ code: 0 });
        expect(world.leaked()).toEqual([]);
      }),
    );

const renewal = await scenario(async () => {
  const world = await createWorld();
  await world.pair();
  // Signed in with a token that is due for renewal at once.
  world.world.issuer.state.onExchanged = (body) => ({
    ...body,
    expires_in: 1,
    earliest_refresh_at: undefined,
  });
  expect(await world.connect('chatgpt')).toMatchObject({ code: 0 });
  expect(await world.connect('openai')).toMatchObject({ code: 0 });
  const worker = await world.ready('chatgpt');
  const claim = world.claimOf(worker.seen.output);
  world.world.issuer.state.onToken = () =>
    Response.json({ error: 'invalid_grant' }, { status: 400 });
  for (let task = 0; task < 2; task += 1) {
    const asked = await world.ask('chatgpt', claim);
    expect(await asked.result).toEqual({ status: 'reauthentication', dispatched: false });
  }
  expect(await stop(worker)).toMatchObject({ code: 0, errors: BLOCKED });
  expect(world.requests).toEqual([]);
  expect(world.receipts()).toEqual([]);
  // The rejection is recorded with the sign-in, so the next start says so at once.
  expect(await world.run('chatgpt').finished).toMatchObject({ code: 6, output: '' });
  // It is no block, which would hold for both.
  expect(await stop(await world.ready('openai'))).toMatchObject({ code: 0, errors: '' });
});

// AC5. Nothing here may reach the engine.
const unready = await scenario(async () => {
  const world = await createWorld();
  let connections = 0;
  const closed = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      connections += 1;
      return new Response(null, { status: 503 });
    },
  });
  cleanups.push(() => closed.stop(true));
  const engine = `ws://127.0.0.1:${closed.port}/v1/tasks/default/stream`;
  const exit = async (provider: Provider = 'openai') => {
    const result = await world.run(provider, { engine }).finished;
    expect(result.output).toBe('');
    expect(world.locked()).toBe(false);
    return result;
  };

  const unpaired = await exit();
  expect(unpaired.code).toBe(3);
  expect(unpaired.errors).toContain('Pairing: not paired');
  await world.pair();
  expect(await exit()).toMatchObject({ code: 5 });
  expect(await world.connect('openai')).toMatchObject({ code: 0 });
  expect(await exit('chatgpt')).toMatchObject({ code: 5 });

  // A machine that may not hold a model account, judged before anything is read.
  const container = await invoke(
    [...world.runArguments('openai', engine), '--key-stdin', '--home', world.home],
    {
      // Never this process's own signals, which would then no longer end it.
      foreground: { signalSource: { on: () => undefined } },
      connections: {
        fetch: () => Promise.reject(new Error('No request should be made.')),
        openPage: () => Promise.reject(new Error('No browser should open.')),
        probes: { ...personalMachine, environment: { container: 'docker' } },
      },
    },
  );
  expect(container).toMatchObject({ code: 9, output: '' });

  const missing = await invoke(
    [...world.runArguments('openai', engine), '--key-stdin', '--home', join(world.root, 'none')],
    {},
  );
  expect(missing).toMatchObject({ code: 1, output: '' });

  await alterRecords(world.home, (opened) => opened.writeApiKey(''));
  expect(await exit()).toMatchObject({ code: 6 });
  expect(await world.connect('openai')).toMatchObject({ code: 0 });
  expect(await world.connect('chatgpt')).toMatchObject({ code: 0 });
  await put(world.home, () => 'chatgpt-account', { version: 1, junk: true });
  expect(await exit('chatgpt')).toMatchObject({ code: 6 });
  await put(world.home, () => 'chatgpt-account', { version: 2 });
  expect(await exit('chatgpt')).toMatchObject({ code: 3 });
  await alterRecords(world.home, (opened) => opened.save({ version: 2 } as never));
  expect(await exit()).toMatchObject({ code: 3 });

  const sealed = await readyWorld('openai');
  await emptySealingKey(sealed.home);
  const unsealed = await sealed.run('openai', { engine }).finished;
  expect(unsealed).toMatchObject({ code: 3, output: '' });

  // The pairing record of a newer version, then one that is no record at all.
  for (const stored of ['{"version":2}', 'no record']) {
    {
      using storage = new BunSQLiteStorage(join(sealed.home, 'enrollment.sqlite'));
      await storage.put(ENROLLMENT_STORAGE_KEY, new TextEncoder().encode(stored));
    }
    const refused = await sealed.run('openai', { engine }).finished;
    expect(refused).toMatchObject({ code: 3, output: '' });
  }
  expect(connections).toBe(0);
  expect(world.requests).toEqual([]);
});

// AC6.
const unregistered = await scenario(async () => {
  const world = await readyWorld('openai');
  const known = await world.ready('openai');
  const claim = world.claimOf(known.seen.output);
  expect(await stop(known)).toMatchObject({ code: 0 });
  const queued = await world.ask('openai', claim);

  // An engine that refuses the key again and again: said once.
  let refusals = 0;
  const refusing = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      refusals += 1;
      return new Response(null, { status: 401 });
    },
  });
  cleanups.push(() => refusing.stop(true));
  const retrying = world.run('openai', {
    engine: `ws://127.0.0.1:${refusing.port}/v1/tasks/default/stream`,
  });
  await waitUntil(() => refusals >= 3 || retrying.child.exitCode !== null, {
    message: 'the third attempt',
  });
  expect(await stop(retrying)).toMatchObject({ code: 0, errors: UNREGISTERED });

  // The wrong key, against the real one.
  const wrong = world.run('openai', { key: 'MARKER-wrong-key' });
  await wrong.shows(UNREGISTERED, 'errors');
  expect(await world.engine.state(queued.operationId)).toBe('queued');
  expect(await stop(wrong)).toMatchObject({ code: 0, errors: UNREGISTERED });
  expect(wrong.seen.output).toEndWith('Not ready.\n');
  expect(world.locked()).toBe(false);

  // A controller that answers unreadably. It has been asked twice once the third question comes.
  let asked = 0;
  world.state.controller = () => {
    asked += 1;
    return new Response('<html>');
  };
  const unreadable = world.run('openai');
  await waitUntil(() => asked >= 2 || unreadable.child.exitCode !== null, {
    message: 'the controller to be asked again',
  });
  expect(world.engine.workers()).toEqual([]);
  expect(await stop(unreadable)).toMatchObject({ code: 0, errors: '' });
  expect(unreadable.seen.output).toEndWith('Not ready.\n');
  expect(world.requests).toEqual([]);

  // It recovers with no restart of its own, and then the owner revokes.
  world.state.controller = undefined;
  const revoked = await world.ready('openai');
  expect(await queued.result).toEqual(completed);
  await world.controller.ownerRevokes(claim.installationId);
  const ended = await revoked.finished;
  expect(ended.code).toBe(3);
  expect(ended.errors).toContain('The Worker stopped. The controller revoked');
  expect(world.locked()).toBe(false);
  expect(world.requests).toHaveLength(1);
  // The next start is refused by the record.
  expect(await world.run('openai').finished).toMatchObject({ code: 3, output: '' });
  expect(world.leaked()).toEqual([]);
});

// AC11 and AC12.
const interrupted = new Map<Provider, unknown>();
for (const provider of providers)
  interrupted.set(
    provider,
    await scenario(async () => {
      const world = await readyWorld(provider);
      const worker = await world.ready(provider);
      const claim = world.claimOf(worker.seen.output);
      const before = await world.pairing();

      const held = gate();
      world.state.answer = async (body) => {
        await held.pass();
        return answered(body);
      };
      const aborted = await world.ask(provider, claim);
      await held.entered;
      // Two signals, so that the second is not merged with the first.
      worker.child.kill('SIGTERM');
      worker.child.kill('SIGINT');
      expect(await worker.finished).toMatchObject({ code: 0, errors: '' });
      expect(await aborted.result).toEqual(ambiguous);
      expect(world.locked()).toBe(false);
      expect(worker.seen.output).toContain(`Receipt ${aborted.operationId}: started, `);
      expect(world.receipts()).toMatchObject([{ observationId: aborted.operationId }]);
      expect(await world.pairing()).toEqual(before);

      const killed = gate();
      world.state.answer = async (body) => {
        await killed.pass();
        return answered(body);
      };
      const second = await world.ready(provider);
      const cut = await world.ask(provider, claim);
      await killed.entered;
      second.child.kill('SIGKILL');
      await second.finished;
      expect(await world.pairing()).toEqual(before);
      const requests = world.requests.length;

      world.state.answer = answered;
      const third = await world.ready(provider);
      expect(await cut.result).toEqual(ambiguous);
      await third.shows(`Receipt ${cut.operationId}: started, `);
      const next = await world.ask(provider, claim);
      expect(await next.result).toEqual(completed);
      await third.shows(`Receipt ${next.operationId}: succeeded,`);
      expect(await stop(third)).toMatchObject({ code: 0, errors: '' });
      expect(world.requests).toHaveLength(requests + 1);
      expect(
        world.receipts().filter((event) => event.observationId === cut.operationId),
      ).toHaveLength(1);
      expect(await world.pairing()).toEqual(before);
      expect(world.leaked()).toEqual([]);
    }),
  );

// AC13.
const stopped = await scenario(async () => {
  const world = await readyWorld('openai');

  // At the prompt, on a real terminal: by key and by signal.
  for (const interrupt of ['key', 'signal']) {
    let screen = '';
    const child = spawnWithHangGuard(
      [
        process.execPath,
        world.program,
        world.address,
        ...world.runArguments('openai'),
        '--home',
        world.home,
      ],
      {
        env: world.environment,
        terminal: {
          cols: 200,
          rows: 50,
          data: (_terminal, data) => {
            screen += Buffer.from(data).toString();
          },
        },
      },
    );
    await waitUntil(() => screen.includes('Engine key: ') || child.exitCode !== null, {
      message: 'the prompt',
    });
    child.terminal!.write('MARKER-half-typed');
    if (interrupt === 'key') child.terminal!.write('\u0003');
    else child.kill('SIGTERM');
    expect([interrupt, await child.exited]).toEqual([interrupt, 3]);
    child.terminal!.close();
    expect(screen).toContain('interrupted');
    expect(screen).not.toContain('MARKER-half-typed');
    expect(world.locked()).toBe(false);
  }

  // The key typed at the prompt, never echoed, and another command refused meanwhile.
  let screen = '';
  const typed = spawnWithHangGuard(
    [
      process.execPath,
      world.program,
      world.address,
      ...world.runArguments('openai'),
      '--home',
      world.home,
    ],
    {
      env: world.environment,
      terminal: {
        cols: 200,
        rows: 50,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString();
        },
      },
    },
  );
  await waitUntil(() => screen.includes('Engine key: ') || typed.exitCode !== null, {
    message: 'the prompt',
  });
  typed.terminal!.write(`${ENGINE_KEY}\r`);
  await waitUntil(() => /^Ready\./m.test(screen) || typed.exitCode !== null, {
    message: 'readiness',
  });
  expect(screen).toMatch(/^Ready\./m);
  expect(screen).not.toContain(ENGINE_KEY);
  expect(await world.run('openai').finished).toMatchObject({ code: 3, output: '' });
  expect(await world.connect('openai')).toMatchObject({ code: 3 });
  expect(await world.command(['disconnect', '--provider', 'openai'])).toMatchObject({ code: 3 });
  // The interrupt key is a signal again once the key has been read.
  typed.terminal!.write('\u0003');
  expect(await typed.exited).toBe(0);
  typed.terminal!.close();

  // While the controller has not answered, and while there is no engine to reach.
  const asked = gate();
  world.state.controller = async (request) => {
    await asked.pass();
    return world.controller.handle(request);
  };
  const waiting = world.run('openai');
  await asked.entered;
  expect(await stop(waiting)).toMatchObject({ code: 0, errors: '' });
  expect(world.locked()).toBe(false);
  asked.release();
  world.state.controller = undefined;
  const unreachable = world.run('openai', {
    engine: 'ws://127.0.0.1:1/v1/tasks/default/stream',
  });
  await unreachable.shows(UNREGISTERED, 'errors');
  expect(await stop(unreachable)).toMatchObject({ code: 0, errors: UNREGISTERED });
  expect(world.locked()).toBe(false);
});

const inProcess = await scenario(async () => {
  const world = await readyWorld('openai');
  // A stop between the key and the engine: the key was read, so this is a stop and not a refusal.
  const early: ReturnType<typeof runHere> = runHere(world, { onKeyRead: () => early.signal() });
  expect(await early.finished).toMatchObject({ code: 0, errors: '' });
  expect(early.seen.output).toBe('');
  expect(world.locked()).toBe(false);

  // A call that outlasts the drain deadline is aborted, as by a second stop.
  const held = gate();
  world.state.answer = async (body) => {
    await held.pass();
    return answered(body);
  };
  const slow = runHere(world, { impatient: true });
  await slow.ready();
  const task = await world.ask('openai', world.claimOf(slow.seen.output));
  await held.entered;
  slow.signal();
  expect(await task.result).toEqual(ambiguous);
  expect(await slow.finished).toMatchObject({ code: 0, errors: '' });
  expect(world.receipts()).toMatchObject([{ observationId: task.operationId }]);
  expect(world.requests).toHaveLength(1);
  expect(world.locked()).toBe(false);
  held.release();

  // A line another process left half written is not joined by the next one.
  writeFileSync(world.receiptsPath, '{"torn":');
  world.state.answer = answered;
  const after = runHere(world);
  await after.ready();
  const next = await world.ask('openai', world.claimOf(after.seen.output));
  expect(await next.result).toEqual(completed);
  after.signal();
  expect(await after.finished).toMatchObject({ code: 0 });
  const [torn, whole] = readFileSync(world.receiptsPath, 'utf8').split('\n');
  expect(torn).toBe('{"torn":');
  expect(SemanticEventV2Schema.parse(JSON.parse(whole!)).observationId).toBe(next.operationId);
});

const overlapping = await scenario(async () => {
  const world = await readyWorld('openai');
  /** Holds the next call open. */
  const holdNext = () => {
    const held = gate();
    world.state.answer = async (body) => {
      await held.pass();
      return answered(body);
    };
    return held;
  };
  // A stop during a call: it finishes, though nothing more is taken.
  const finishing = holdNext();
  const first = runHere(world);
  await first.ready();
  const claim = world.claimOf(first.seen.output);
  const task = await world.ask('openai', claim);
  await finishing.entered;
  first.signal();
  finishing.release();
  expect(await task.result).toEqual(completed);
  expect(await first.finished).toMatchObject({ code: 0, errors: '' });

  // Stopped, and revoked while that call is still running.
  const last = holdNext();
  const stoppedFirst = runHere(world);
  await stoppedFirst.ready();
  await world.ask('openai', claim);
  await last.entered;
  stoppedFirst.signal();
  await world.controller.ownerRevokes(claim.installationId);
  last.release();
  expect(await stoppedFirst.finished).toMatchObject({ code: 0 });
  expect(world.locked()).toBe(false);

  // Revoked, and stopped before the command has looked at the host again.
  const other = await readyWorld('openai');
  const revokedFirst = runHere(other);
  await revokedFirst.ready();
  revokedFirst.holdLooks();
  await other.controller.ownerRevokes(other.claimOf(revokedFirst.seen.output).installationId);
  await waitUntil(() => other.engine.workers().length === 0, { message: 'the host to stop' });
  revokedFirst.signal();
  revokedFirst.releaseLooks();
  expect(await revokedFirst.finished).toMatchObject({ code: 3 });
  expect(other.locked()).toBe(false);
});

// AC14.
const certificate = await scenario(async () => {
  const world = await readyWorld('openai');
  const key = join(world.root, 'key.pem');
  const cert = join(world.root, 'cert.pem');
  const openssl = spawnWithHangGuard(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );
  expect(await openssl.exited).toBe(0);
  let asked = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') },
    fetch: () => {
      asked += 1;
      return new Response(null, { status: 401 });
    },
  });
  cleanups.push(() => server.stop(true));
  world.environment['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
  const worker = world.run('openai', {
    engine: `wss://localhost:${server.port}/v1/tasks/default/stream`,
  });
  await worker.shows(UNREGISTERED, 'errors');
  const ended = await stop(worker);
  expect(ended.code).toBe(0);
  expect(ended.errors).toEndWith(UNREGISTERED);
  expect(asked).toBe(0);
});

/** Stops `worker` twice, which must end it whatever the computers it talks to do. */
async function stopTwice(world: World, worker: Worker): Promise<Finished> {
  worker.child.kill('SIGTERM');
  worker.child.kill('SIGINT');
  const ended = await worker.finished;
  expect(world.locked()).toBe(false);
  return ended;
}

/** A link to the engine that can go silent: both ends stay open and nothing more passes. */
async function relayTo(address: string) {
  const { port } = new URL(address);
  let silent = false;
  let opened = 0;
  const pairs: [Socket, Socket][] = [];
  const server = createServer((near) => {
    opened += 1;
    const far = connect(Number(port), '127.0.0.1');
    pairs.push([near, far]);
    near.on('data', (data) => void (silent || far.write(data)));
    far.on('data', (data) => void (silent || near.write(data)));
    for (const end of [near, far]) end.on('error', () => undefined);
    near.on('close', () => void (silent || far.destroy()));
    far.on('close', () => near.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const loseEngine = () => {
    for (const [, far] of pairs) far.destroy();
  };
  cleanups.push(() => {
    loseEngine();
    server.close();
  });
  return {
    address: address.replace(`:${port}/`, `:${(server.address() as AddressInfo).port}/`),
    opened: () => opened,
    silence: () => {
      silent = true;
    },
    /** What the engine sees once it gives the silent link up. */
    loseEngine,
  };
}

// AC11 and AC13 over a link that went silent, which looks the same as a good one from here.
const silentLink = await scenario(async () => {
  const world = await readyWorld('openai');
  // The provider has answered by the time of the first stop, or has not by the second.
  for (const answers of [true, false]) {
    const link = await relayTo(world.engine.address);
    const worker = world.run('openai', { engine: link.address });
    await worker.shows('\nReady.\n');
    const held = gate();
    world.state.answer = async (body) => {
      await held.pass();
      return answered(body);
    };
    const before = world.requests.length;
    const task = await world.ask('openai', world.claimOf(worker.seen.output));
    await held.entered;
    link.silence();
    const outcome = answers ? 'succeeded' : 'started';
    if (answers) {
      held.release();
      await worker.shows(`Receipt ${task.operationId}: succeeded, `);
    }
    expect(await stopTwice(world, worker)).toMatchObject({ code: 0, errors: '' });
    expect(worker.seen.output).toContain(`Receipt ${task.operationId}: ${outcome}, `);
    held.release();

    // The engine never heard the result, so it asks again and is told what the record says.
    link.loseEngine();
    world.state.answer = answered;
    const next = await world.ready('openai');
    expect(await task.result).toEqual(ambiguous);
    expect(await stop(next)).toMatchObject({ code: 0 });
    expect(world.requests).toHaveLength(before + 1);
  }

  // The end of the drain stops waiting as a second stop does.
  const link = await relayTo(world.engine.address);
  const slow = runHere(world, { impatient: true, engine: link.address });
  await slow.ready();
  const held = gate();
  world.state.answer = async (body) => {
    await held.pass();
    return answered(body);
  };
  await world.ask('openai', world.claimOf(slow.seen.output));
  await held.entered;
  link.silence();
  held.release();
  await waitUntil(() => slow.seen.output.includes('Receipt '), { message: 'the receipt' });
  slow.signal();
  expect(await slow.finished).toMatchObject({ code: 0, errors: '' });
  expect(world.locked()).toBe(false);

  // An engine that takes the connection and never says anything.
  const mute = await relayTo(world.engine.address);
  mute.silence();
  const unanswered = world.run('openai', { engine: mute.address });
  await waitUntil(() => mute.opened() > 0 || unanswered.child.exitCode !== null, {
    message: 'the connection',
  });
  expect(await stopTwice(world, unanswered)).toMatchObject({ code: 0, errors: '' });
});

/** Answers with headers and first bytes and nothing after them. `sent` settles once they left. */
function stall(type = 'application/json', start = '{') {
  const { promise: sent, resolve } = Promise.withResolvers<void>();
  const answer = () =>
    new Response(
      new ReadableStream(
        {
          start: (controller) => controller.enqueue(new TextEncoder().encode(start)),
          // Asked for more only once the first bytes were taken.
          pull: () => resolve(),
        },
        { highWaterMark: 1 },
      ),
      { headers: { 'content-type': type } },
    );
  return { sent, answer };
}

// A renewal the issuer never answers, before it renewed anything and after.
const unansweredRenewal = await scenario(async () => {
  const world = await createWorld();
  await world.pair();
  const { issuer } = world.world;
  issuer.state.onExchanged = (body) => ({
    ...body,
    expires_in: 1,
    earliest_refresh_at: undefined,
  });
  expect(await world.connect('chatgpt')).toMatchObject({ code: 0 });
  /** Runs one task, whose renewal `reached` says is out, and stops there. */
  const cutOff = async (reached: Promise<void>) => {
    const worker = await world.ready('chatgpt');
    const task = await world.ask('chatgpt', world.claimOf(worker.seen.output));
    await reached;
    expect(await stopTwice(world, worker)).toMatchObject({ code: 0, errors: '' });
    // Nothing was sent to the provider, so the task has failed and is not ambiguous.
    expect(await task.result.catch((error: Error) => error.message)).toContain('unknown_outcome');
    expect(world.requests).toEqual([]);
    expect(world.receipts()).toEqual([]);
  };

  // The issuer has the request and has renewed nothing.
  const held = gate();
  issuer.state.onToken = async () => {
    await held.pass();
    return new Response(null, { status: 503 });
  };
  await cutOff(held.entered);
  held.release();
  issuer.state.onToken = undefined;

  // The stored token still works. The issuer rotates it, and the body of its answer never comes.
  const rotated = stall();
  world.state.renewed = rotated.answer;
  await cutOff(rotated.sent);
  world.state.renewed = undefined;

  // Now it is the one the issuer retired: the next task needs a new sign-in, and a removal says
  // that a token may still be live.
  const next = await world.ready('chatgpt');
  const refused = await world.ask('chatgpt', world.claimOf(next.seen.output));
  expect(await refused.result).toEqual({ status: 'reauthentication', dispatched: false });
  expect(await stop(next)).toMatchObject({ code: 0, errors: BLOCKED });
  expect(world.requests).toEqual([]);
  const removed = await world.command(['disconnect', '--provider', 'chatgpt', '--json']);
  expect(JSON.parse(removed.output)).toMatchObject({ remoteRevocation: 'unconfirmed' });
  expect(world.leaked()).toEqual([]);
});

// The body of a provider's or a controller's answer that never ends.
const stalledBodies = await scenario(async () => {
  const world = await readyWorld(...providers);
  for (const provider of providers) {
    const worker = await world.ready(provider);
    // The plan streams and the key does not.
    const body =
      provider === 'chatgpt' ? stall('text/event-stream', 'event: response.cre') : stall();
    world.state.answer = body.answer;
    const task = await world.ask(provider, world.claimOf(worker.seen.output));
    await body.sent;
    expect(await stopTwice(world, worker)).toMatchObject({ code: 0, errors: '' });
    expect(await task.result).toEqual(ambiguous);
    expect(worker.seen.output).toContain(`Receipt ${task.operationId}: started, `);
  }

  // Asked for the pairing before a call, the controller goes quiet: the call is never made.
  world.state.answer = answered;
  const worker = await world.ready('openai');
  const before = world.requests.length;
  const quiet = stall();
  world.state.controller = quiet.answer;
  const task = await world.ask('openai', world.claimOf(worker.seen.output));
  await quiet.sent;
  expect(await stopTwice(world, worker)).toMatchObject({ code: 0, errors: '' });
  expect(world.requests).toHaveLength(before);
  world.state.controller = undefined;
  const next = await world.ready('openai');
  expect(await task.result).toEqual(completed);
  expect(await stop(next)).toMatchObject({ code: 0 });
});

// What an operator reads on standard error.
const messages = await scenario(async () => {
  const world = await readyWorld('openai');
  const hostile = '\u001b]0;title\u0007\u001b[2J\r\nReady.';
  const engine = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, server) =>
      server.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      message(socket, data) {
        const { type, protocolVersion, workerId, queue } = JSON.parse(String(data));
        if (type !== 'register') return;
        for (const frame of [
          {
            type: 'registerAck',
            protocolVersion,
            workerId,
            queue: queue ?? 'default',
            concurrency: 1,
            acceptedManifestDigest: 'sha256:synthetic',
            serverCapabilities: [],
            sessionGeneration: 1,
          },
          { type: 'protocolError', code: 'invalid_message', message: hostile },
        ])
          socket.send(JSON.stringify(frame));
      },
    },
  });
  cleanups.push(() => engine.stop(true));
  const told = world.run('openai', {
    engine: `ws://127.0.0.1:${engine.port}/v1/tasks/default/stream`,
  });
  await told.shows('title', 'errors');
  const { code, errors } = await stop(told);
  expect(code).toBe(0);
  expect(errors).toMatch(/^[\u0020-\u007e]+\n$/);
  expect(errors).toEndWith('\\u{1b}]0;title\\u{7}\\u{1b}[2J\\u{d}\\u{a}Ready.\n');

  // Receipts that cannot be written: said once, and written by the next run.
  mkdirSync(world.receiptsPath);
  const worker = await world.ready('openai');
  const tasks = [];
  for (let count = 0; count < 2; count += 1) {
    const task = await world.ask('openai', world.claimOf(worker.seen.output));
    expect(await task.result).toEqual(completed);
    tasks.push(task);
  }
  const unwritten = await stop(worker);
  expect(unwritten).toMatchObject({
    code: 0,
    errors: 'Cannot write receipts.jsonl; the next run writes the missing receipts.\n',
  });
  expect(unwritten.output).not.toContain('Receipt ');
  rmdirSync(world.receiptsPath);
  const next = await world.ready('openai');
  for (const task of tasks) await next.shows(`Receipt ${task.operationId}: succeeded, `);
  expect(await stop(next)).toMatchObject({ code: 0, errors: '' });
  expect(world.receipts()).toHaveLength(2);
  expect(world.requests).toHaveLength(2);
});

describe('one approved model call over Weft', () => {
  for (const provider of providers) {
    test(`${provider}: serves queued and later tasks, refuses what is not approved and goes on after a failure`, () => {
      rethrow(serving.get(provider));
    });

    test(`${provider}: a second stop and a kill repeat no call after a restart`, () => {
      rethrow(interrupted.get(provider));
    });
  }

  for (const [name, outcome] of rejected)
    test(`${name}: blocks both providers until connect`, () => {
      rethrow(outcome);
    });

  test('a rejected renewal answers reauthentication and is said once', () => {
    rethrow(renewal);
  });
});

describe('starting and stopping', () => {
  test('exits before the engine when the installation is not ready', () => {
    rethrow(unready);
  });

  test('a wrong key and an unreadable controller register nothing, and a revocation exits 3', () => {
    rethrow(unregistered);
  });

  test('a stop exits 0 wherever it comes, and an interrupted prompt exits 3', () => {
    rethrow(stopped);
  });

  test('a stop during startup, the drain deadline and a torn receipt', () => {
    rethrow(inProcess);
  });

  test('whichever of a stop and a revocation came first decides the exit code', () => {
    rethrow(overlapping);
  });

  test('a certificate nobody vouches for is refused whatever the environment says', () => {
    rethrow(certificate);
  });

  test('a link to the engine that went silent holds up no second stop and no drain deadline', () => {
    rethrow(silentLink);
  });

  test('a renewal that is never answered holds up no second stop, and the note of it stays', () => {
    rethrow(unansweredRenewal);
  });

  test('an answer that never ends, from a provider or the controller, holds up no second stop', () => {
    rethrow(stalledBodies);
  });

  test('text from the engine is escaped, and receipts that cannot be written are reported once', () => {
    rethrow(messages);
  });
});
