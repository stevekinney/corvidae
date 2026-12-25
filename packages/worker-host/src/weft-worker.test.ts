/**
 * The Weft adapter's criteria (COR-3258), against a loopback server with both of Weft's clients.
 * AC12 is the issue's binding outcome table, one test per row and transport.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing';

import type { WorkerHostPorts } from './types.ts';
import {
  createEngineRig,
  createEnrolledMachine,
  createHostRig,
  createTap,
  heldHeartbeats,
  PROVIDER_CREDENTIAL,
  SERVER_KEY,
  TRANSPORTS,
  type EngineRig,
  type EngineRigOptions,
  type EnrolledMachine,
  type HostRig,
  type HostRigOptions,
  type Transport,
} from './weft-worker.test-support.ts';
import { WEFT_CLAIM_HEADER, WEFT_WORKER_FAILURE_MESSAGES } from './weft-worker.ts';
import { barrier, OWNER, SCOPE } from './worker-host.test-support.ts';

const tap = createTap();
const cleanups: (() => Promise<unknown>)[] = [];
const logs: unknown[] = [];
const spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  tap.state.partitioned = false;
  tap.state.dropAcknowledgement = false;
  tap.state.dropped = 0;
  tap.state.tasks = 0;
  tap.state.rewrite = undefined;
  tap.install();
  logs.length = 0;
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(spyOn(console, method).mockImplementation((...args) => void logs.push(args)));
  }
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  for (const spy of spies.splice(0)) spy.mockRestore();
  tap.restore();
});

async function world(options: EngineRigOptions = {}) {
  const rig = await createEngineRig(options);
  cleanups.push(() => rig.stop());
  const machine = await createEnrolledMachine();
  return { rig, machine };
}

function serve(options: HostRigOptions): HostRig {
  const host = createHostRig(options);
  cleanups.push(() => host.stop());
  return host;
}

async function connected(
  transport: Transport,
  rig: EngineRig,
  machine: EnrolledMachine,
  options: Partial<HostRigOptions> = {},
) {
  const host = serve({ transport, rig, machine, ...options });
  await host.ready();
  return host;
}

const modelInput = { model: 'model-one', tools: [], input: { prompt: 'hello' } };

/** Starts a plain Activity with a sound claim and waits for its task. */
async function startEcho(rig: EngineRig, machine: EnrolledMachine, retry = false) {
  rig.claims.header = machine.claim();
  const handle = await rig.start('synthetic', { value: 1 }, retry);
  const [operationId] = await rig.dispatched();
  return { handle, operationId: operationId! };
}

async function startModel(rig: EngineRig, machine: EnrolledMachine) {
  rig.claims.header = machine.connectionClaim();
  const handle = await rig.start('model', modelInput);
  const [operationId] = await rig.dispatched();
  return { handle, operationId: operationId! };
}

async function failureOf(handle: { result(): Promise<unknown> }): Promise<string> {
  return handle.result().then(
    () => 'completed',
    (error: Error) => error.message,
  );
}

/** An Activity that runs until the test releases it, or until its signal aborts. */
function held() {
  const gate = barrier();
  const seen = { signal: undefined as AbortSignal | undefined };
  return {
    ...gate,
    seen,
    honoring: async (input: unknown, context: { signal: AbortSignal }) => {
      seen.signal = context.signal;
      const aborted = new Promise<never>((_resolve, reject) => {
        context.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
      await Promise.race([gate.pause(), aborted]);
      return input;
    },
    ignoring: async (input: unknown, context: { signal: AbortSignal }) => {
      seen.signal = context.signal;
      await gate.pause();
      return input;
    },
  };
}

async function attemptOf(rig: EngineRig, operationId: string) {
  const task = await rig.task(operationId);
  return task.attempt;
}

describe('AC1', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: a remote ctx.run() calls the intended Activity once and completes`, async () => {
      const { rig, machine } = await world();
      const attempts: unknown[] = [];
      const host = await connected(transport, rig, machine, {
        adapter: (adapter) => ({
          ...adapter,
          start: (request, attempt, context) => {
            attempts.push(attempt);
            return adapter.start(request, attempt, context);
          },
        }),
      });
      const { handle, operationId } = await startEcho(rig, machine);

      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toEqual([{ value: 1 }]);
      expect(attempts).toEqual([{ engineActivityId: operationId, attemptNumber: 1 }]);
      const receipt = (await rig.server.getTaskResult(operationId)) as { resultDigest?: string };
      expect(await rig.server.adoptTaskResult(operationId, receipt.resultDigest!)).toBe(true);
      expect(await rig.task(operationId)).toMatchObject({ state: 'terminal', attempt: 1 });
    });
  }
});

describe('AC2', () => {
  test('advertises only installed and permitted Activities, with the host slots', async () => {
    const { rig, machine } = await world();
    await connected('websocket', rig, machine, {
      permitted: ['synthetic.echo', 'synthetic.absent'],
      slots: 3,
    });
    const worker = rig.server.registry.getWorker('worker-test')!;
    expect([...worker.activities]).toEqual(['synthetic.echo']);
    expect(worker.concurrency).toBe(3);
  });

  test('refuses an installed name Weft would not take, at construction', async () => {
    const { rig, machine } = await world();
    for (const name of ['echo', 'a.b.c', 'synthetic.1st', 'synthetic:echo']) {
      expect(() =>
        createHostRig({
          transport: 'websocket',
          rig,
          machine,
          activities: { [name]: async () => null },
        }),
      ).toThrow('qualified Weft name');
    }
    expect(() =>
      createHostRig({
        transport: 'websocket',
        rig,
        machine,
        permitted: ['_private.echo'],
        activities: { '_private.echo': async () => null },
      }),
    ).toThrow('Worker contract');
  });
});

describe('AC3', () => {
  test('builds the connection request from the task and its claim, and only the call from input', async () => {
    const { rig, machine } = await world();
    const host = await connected('websocket', rig, machine);
    const { handle } = await startModel(rig, machine);

    expect(await handle.result()).toMatchObject({ status: 'completed' });
    expect(host.requests).toEqual([
      {
        version: 1,
        activity: 'model.generate',
        owner: { principal: OWNER, scope: SCOPE },
        enrollmentGeneration: machine.generation,
        connection: machine.state.grants[0]!.reference,
        billing: 'plan',
        model: 'model-one',
        tools: [],
      },
    ]);
  });
});

describe('AC4', () => {
  type Malformed = [string, (machine: EnrolledMachine) => string | undefined, string];
  const plain: Malformed[] = [
    ['a missing header', () => undefined, 'invalid_claim'],
    ['a header that is not JSON', () => 'not json', 'invalid_claim'],
    ['a wrong version', (m) => m.claim({ version: 2 }), 'invalid_claim'],
    ['an unknown field', (m) => m.claim({ requiredCapabilities: [] }), 'invalid_claim'],
    ['a missing field', (m) => m.claim({ scope: undefined }), 'invalid_claim'],
    ['a non-integer generation', (m) => m.claim({ expectedGeneration: 1.5 }), 'invalid_claim'],
  ];
  const model: Malformed[] = [
    ['no connection', (m) => m.connectionClaim({ connection: undefined }), 'invalid_claim'],
    ['no billing intent', (m) => m.connectionClaim({ billingIntent: undefined }), 'invalid_claim'],
    [
      'a foreign billing intent',
      (m) => m.connectionClaim({ billingIntent: 'free' }),
      'invalid_claim',
    ],
    [
      'a connection with no local approval',
      (m) =>
        m.connectionClaim({ connection: { reference: { scope: 'work', id: 'x' }, revision: 1 } }),
      'connection_not_verified',
    ],
  ];

  async function refuses(
    type: 'synthetic' | 'model',
    header: string | undefined,
    args: unknown,
    reason: string,
    rig: EngineRig,
    machine: EnrolledMachine,
    host: HostRig,
  ) {
    rig.claims.header = header;
    const handle = await rig.start(type, args);
    expect(await failureOf(handle)).toContain(reason);
    expect(host.calls).toHaveLength(0);
    expect(machine.state.providerCalls).toHaveLength(0);
  }

  test('fails each malformed claim with a fixed reason and no call', async () => {
    const { rig, machine } = await world();
    const host = await connected('websocket', rig, machine);
    for (const [, header, reason] of plain) {
      await refuses('synthetic', header(machine), {}, reason, rig, machine, host);
    }
    for (const [, header, reason] of model) {
      await refuses('model', header(machine), modelInput, reason, rig, machine, host);
    }
    for (const input of [
      { model: 'model-one', tools: [] },
      { ...modelInput, extra: true },
      { ...modelInput, model: 4 },
    ]) {
      await refuses('model', machine.connectionClaim(), input, 'invalid_input', rig, machine, host);
    }
    // Weft records no header over 4 KiB, so an oversized one can only be put on the wire.
    tap.state.rewrite = { headers: { [WEFT_CLAIM_HEADER]: machine.claim() + ' '.repeat(8192) } };
    await refuses('synthetic', machine.claim(), {}, 'invalid_claim', rig, machine, host);
  });
});

describe('a registration the contract cannot carry', () => {
  test('more than 32 approvals is reported to the caller and never registers', async () => {
    const { rig, machine } = await world();
    const grant = machine.state.grants[0]!;
    machine.state.grants = Array.from({ length: 33 }, (_, index) => ({
      ...grant,
      reference: { ...grant.reference, id: `connection-${index}` },
    }));
    const host = serve({ transport: 'websocket', rig, machine });
    await waitUntil(() => host.failures.length >= 1);
    expect(host.failures.join()).toContain('do not fit the Worker contract');
    expect(host.host.status().ready).toBe(false);
  });
});

describe('AC5', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: a task delivered before the first accepted heartbeat waits and runs once`, async () => {
      const { rig, machine } = await world();
      const gate = barrier();
      const host = serve({ transport, rig, machine, link: (link) => heldHeartbeats(link, gate) });
      await gate.entered;
      const { handle, operationId } = await startEcho(rig, machine);
      await rig.until(operationId, 'leased');
      expect(host.host.status().state).toBe('registered');
      expect(host.calls).toHaveLength(0);

      gate.release();
      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(1);
    });
  }
});

describe('AC6', () => {
  const refused: [string, EngineRigOptions, string | undefined][] = [
    ['a missing key', {}, ''],
    ['a wrong key', {}, 'wk-wrong-key'],
    ['a key without workers:write', { scopes: ['workflows:read', 'system:read'] }, undefined],
  ];
  for (const transport of TRANSPORTS) {
    for (const [name, options, key] of refused) {
      test(`${transport}: ${name} leaves the host connecting and the task queued`, async () => {
        const { rig, machine } = await world(options);
        const host = serve({ transport, rig, machine, ...(key === undefined ? {} : { key }) });
        const { operationId } = await startEcho(rig, machine);

        // Twice: the host heard the refusal and tried again.
        await waitUntil(() => host.failures.length >= 2);
        expect(host.host.status()).toMatchObject({ state: 'connecting', ready: false });
        expect(await rig.stateOf(operationId)).toBe('queued');
        expect(host.calls).toHaveLength(0);
        expect(host.failures.join()).not.toContain('wk-');
        // These are refused before a `register` message, so Weft records no rejection.
        expect(await rig.rejections()).toHaveLength(0);
      });
    }
  }
});

describe('AC7', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: with no Worker the task stays queued, then runs once`, async () => {
      const { rig, machine } = await world();
      const { handle, operationId } = await startEcho(rig, machine);
      expect(await rig.stateOf(operationId)).toBe('queued');

      const host = await connected(transport, rig, machine);
      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
    });
  }
});

describe('AC8', () => {
  /** A running Activity, then the connection to the server lost. */
  async function running(transport: Transport, options: EngineRigOptions) {
    const { rig, machine } = await world(options);
    const reconnect = barrier();
    let registrations = 0;
    const host = await connected(transport, rig, machine, {
      link: (link) => ({
        connect: async (events) => {
          const connection = await link.connect(events);
          return {
            ...connection,
            register: async (request) => {
              if ((registrations += 1) > 1) await reconnect.pause();
              return connection.register(request);
            },
          };
        },
      }),
    });
    const activity = held();
    host.behaviour.echo = activity.ignoring;
    const { handle, operationId } = await startEcho(rig, machine);
    await activity.entered;
    return { rig, machine, host, activity, handle, operationId, reconnect };
  }

  function lose(transport: Transport) {
    if (transport === 'websocket') tap.cut();
    else tap.state.partitioned = true;
  }

  for (const transport of TRANSPORTS) {
    test(`${transport}: a dropped connection that resumes keeps the task`, async () => {
      const { host, activity, handle, operationId, reconnect, rig } = await running(transport, {
        graceMilliseconds: 5000,
      });
      lose(transport);
      if (transport === 'websocket') await reconnect.entered;
      reconnect.release();
      tap.state.partitioned = false;
      await host.ready();
      activity.release();

      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(1);
    });

    test(`${transport}: a redelivery of a running operation shares its run`, async () => {
      const { host, activity, handle, operationId, reconnect, rig } = await running(transport, {
        leaseMilliseconds: 1500,
      });
      lose(transport);
      await rig.until(operationId, 'queued');
      reconnect.release();
      tap.state.partitioned = false;
      await waitUntil(() => tap.state.tasks === 2);
      activity.release();

      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(2);
    });
  }
});

describe('AC9', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: a result whose acknowledgement was lost is resent and answered duplicate`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      tap.state.dropAcknowledgement = true;
      const { handle, operationId } = await startEcho(rig, machine);
      expect(await handle.result()).toEqual({ value: 1 });
      await waitUntil(() => tap.state.dropped === 1);
      // A WebSocket resends on reconnect, long-polling on its own.
      if (transport === 'websocket') tap.cut();

      await waitUntil(() => rig.deliveries(operationId).then((found) => found.length >= 2));
      const deliveries = await rig.deliveries(operationId);
      expect(deliveries.map((each) => each.disposition)).toEqual(['applied', 'duplicate']);
      expect(deliveries[1]!.attemptToken).toBe(deliveries[0]!.attemptToken);
      expect(host.calls).toHaveLength(1);
    });
  }
});

describe('AC10', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: cancellation before invocation calls nothing`, async () => {
      const { rig, machine } = await world();
      const gate = barrier();
      const host = serve({ transport, rig, machine, link: (link) => heldHeartbeats(link, gate) });
      await gate.entered;
      const { handle, operationId } = await startEcho(rig, machine);
      handle.result().catch(() => {});
      await rig.until(operationId, 'leased');

      await rig.engine.cancel(handle.id);
      await rig.until(operationId, 'terminal');
      gate.release();
      await host.ready();
      expect(host.calls).toHaveLength(0);
      expect(await rig.task(operationId)).toMatchObject({ disposition: 'cancelled', attempt: 1 });
    });

    test(`${transport}: cancellation after invocation aborts the Activity and is not requeued`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      const activity = held();
      host.behaviour.echo = activity.honoring;
      const { handle, operationId } = await startEcho(rig, machine);
      handle.result().catch(() => {});
      await activity.entered;

      await rig.engine.cancel(handle.id);
      await rig.until(operationId, 'terminal');
      expect(activity.seen.signal!.aborted).toBe(true);
      expect(await rig.task(operationId)).toMatchObject({ disposition: 'cancelled', attempt: 1 });
    });
  }

  for (const transport of TRANSPORTS) {
    test(`${transport}: a server cancellation ends a held task cancelled`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      const activity = held();
      host.behaviour.echo = activity.ignoring;
      const first = await startEcho(rig, machine);
      await activity.entered;
      void host.host.drain(60_000);
      const second = await rig.start('synthetic', { value: 2 });
      second.result().catch(() => {});
      await waitUntil(() => tap.state.tasks === 2);
      const all = await rig.operations();
      const offered = all.find((each) => each !== first.operationId)!;

      await rig.engine.cancel(second.id);
      await rig.until(offered, 'terminal');
      expect(await rig.task(offered)).toMatchObject({ disposition: 'cancelled', attempt: 1 });
      expect(await rig.deliveries(offered)).toHaveLength(1);
      activity.release();
      expect(await first.handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
    });
  }

  test('long-poll: stopping the client leaves a waiting task unsettled, so requeued', async () => {
    const { rig, machine } = await world({ leaseMilliseconds: 1500 });
    const gate = barrier();
    const host = serve({
      transport: 'long-poll',
      rig,
      machine,
      link: (link) => heldHeartbeats(link, gate),
    });
    await gate.entered;
    const { operationId } = await startEcho(rig, machine);
    await rig.until(operationId, 'leased');

    await host.stop();
    gate.release();
    await rig.until(operationId, 'queued');
    expect(host.calls).toHaveLength(0);
  });
});

describe('AC11', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: a drain finishes what runs, holds what arrives, and loses neither`, async () => {
      const { rig, machine } = await world({ leaseMilliseconds: 1500 });
      const host = await connected(transport, rig, machine);
      const activity = held();
      host.behaviour.echo = activity.ignoring;
      const first = await startEcho(rig, machine);
      await activity.entered;

      const drained = host.host.drain(60_000);
      const second = await rig.start('synthetic', { value: 2 });
      const all = await rig.dispatched(2);
      const offered = all.find((each) => each !== first.operationId)!;
      await rig.until(offered, 'leased');
      activity.release();

      expect(await first.handle.result()).toEqual({ value: 1 });
      expect(await drained).toEqual({ adapter: 'drained' });
      expect(await rig.deliveries(first.operationId)).toHaveLength(1);
      expect(await rig.deliveries(offered)).toHaveLength(0);
      expect(host.calls).toHaveLength(1);

      const next = await connected(transport, rig, machine);
      expect(await second.result()).toEqual({ value: 2 });
      expect(next.calls).toEqual([{ value: 2 }]);
    });

    test(`${transport}: a drain deadline aborts what runs and reports it unknown`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      const activity = held();
      host.behaviour.echo = activity.ignoring;
      const { handle, operationId } = await startEcho(rig, machine);
      await activity.entered;

      void host.host.drain(1);
      expect(await failureOf(handle)).toContain('unknown_outcome');
      expect(activity.seen.signal!.aborted).toBe(true);
      expect(await rig.task(operationId)).toMatchObject({ state: 'terminal', attempt: 1 });
    });
  }
});

describe('AC12', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: a task on another queue stays queued until a Worker of that queue`, async () => {
      const { rig, machine } = await world();
      const other = await connected(transport, rig, machine, { queue: 'elsewhere' });
      const { handle, operationId } = await startEcho(rig, machine);
      expect(await rig.stateOf(operationId)).toBe('queued');
      expect(other.calls).toHaveLength(0);
      await other.stop();

      await connected(transport, rig, machine);
      expect(await handle.result()).toEqual({ value: 1 });
    });

    test(`${transport}: an Activity that is not advertised stays queued until one that advertises it`, async () => {
      const { rig, machine } = await world();
      const other = await connected(transport, rig, machine, { permitted: ['model.generate'] });
      const { handle, operationId } = await startEcho(rig, machine);
      expect(await rig.stateOf(operationId)).toBe('queued');
      await other.stop();

      const host = await connected(transport, rig, machine);
      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
    });

    test(`${transport}: an Activity name the client does not host fails`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      tap.state.rewrite = { activityName: 'synthetic.stranger' };
      const { handle } = await startEcho(rig, machine);
      expect(await failureOf(handle)).toContain('Unknown activity');
      expect(host.calls).toHaveLength(0);
    });

    test(`${transport}: another principal, scope or installation, or a stale generation, fails`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      const other = '30000000-0000-4000-8000-000000000001';
      for (const [overrides, reason] of [
        [{ principal: other }, 'grant_principal_mismatch'],
        [{ scope: other }, 'scope_changed'],
        [{ installationId: other }, 'installation_changed'],
        [{ expectedGeneration: machine.generation + 1 }, 'generation_changed'],
      ] as const) {
        rig.claims.header = machine.claim(overrides);
        expect(await failureOf(await rig.start('synthetic', {}))).toContain(reason);
      }
      expect(host.calls).toHaveLength(0);
    });

    test(`${transport}: a refused registration runs once a registration is accepted`, async () => {
      const { rig, machine } = await world();
      const refused = serve({ transport, rig, machine, key: 'wk-wrong-key' });
      const { handle, operationId } = await startEcho(rig, machine);
      await waitUntil(() => refused.failures.length >= 1);
      expect(await rig.stateOf(operationId)).toBe('queued');
      await refused.stop();

      const host = await connected(transport, rig, machine);
      expect(await handle.result()).toEqual({ value: 1 });
      expect(host.calls).toHaveLength(1);
    });

    test(`${transport}: a registration the server rejects leaves the host connecting`, async () => {
      const { rig, machine } = await world();
      await connected(transport, rig, machine);
      // The same deployment build with another Activity set is one Weft will not take.
      const other = serve({
        transport,
        rig,
        machine,
        permitted: ['synthetic.echo', 'synthetic.absent'],
      });
      await waitUntil(() => other.failures.length >= 1);
      expect(other.host.status().ready).toBe(false);
      const recorded = await rig.rejections();
      if (transport === 'websocket') expect(recorded.length).toBeGreaterThan(0);
    });

    for (const finishedFirst of [false, true]) {
      const name = finishedFirst ? 'twice when the first run had finished' : 'once while it runs';
      test(`${transport}: a disconnection not resumed in time calls ${name}`, async () => {
        const { rig, machine } = await world({ leaseMilliseconds: 1500 });
        const reconnect = barrier();
        let registrations = 0;
        const host = await connected(transport, rig, machine, {
          link: (link) => ({
            connect: async (events) => {
              const connection = await link.connect(events);
              return {
                ...connection,
                register: async (request) => {
                  if ((registrations += 1) > 1) await reconnect.pause();
                  return connection.register(request);
                },
              };
            },
          }),
        });
        const activity = held();
        host.behaviour.echo = activity.ignoring;
        const { handle, operationId } = await startEcho(rig, machine);
        await activity.entered;
        if (transport === 'websocket') tap.cut();
        else tap.state.partitioned = true;
        if (finishedFirst) {
          activity.release();
          await waitUntil(() => host.host.status().inFlight === 0);
        }
        await rig.until(operationId, 'queued');
        host.behaviour.echo = async (input) => input;
        reconnect.release();
        tap.state.partitioned = false;
        if (!finishedFirst) {
          await waitUntil(() => tap.state.tasks === 2);
          activity.release();
        }

        expect(await handle.result()).toEqual({ value: 1 });
        expect(host.calls).toHaveLength(finishedFirst ? 2 : 1);
        expect(await attemptOf(rig, operationId)).toBe(2);
        if (finishedFirst) {
          // The buffered result of the first attempt token is refused, whenever it arrives.
          await waitUntil(async () =>
            rig
              .deliveries(operationId)
              .then((found) => found.some((delivery) => delivery.outcome === 'rejected')),
          );
        }
      });
    }

    test(`${transport}: a task cancelled while queued never runs`, async () => {
      const { rig, machine } = await world();
      const { handle, operationId } = await startEcho(rig, machine);
      handle.result().catch(() => {});
      await rig.engine.cancel(handle.id);
      await rig.until(operationId, 'terminal');

      const host = await connected(transport, rig, machine);
      expect(host.calls).toHaveLength(0);
      expect(await rig.task(operationId)).toMatchObject({ disposition: 'cancelled' });
    });

    test(`${transport}: a cancelled Activity that ignores its signal is recorded uncertain`, async () => {
      const { rig, machine } = await world({ cancellationGraceMilliseconds: 50 });
      const host = await connected(transport, rig, machine);
      const activity = held();
      host.behaviour.echo = activity.ignoring;
      const { handle, operationId } = await startEcho(rig, machine);
      handle.result().catch(() => {});
      await activity.entered;
      await rig.engine.cancel(handle.id);

      await rig.until(operationId, 'terminal');
      expect(await rig.stored(operationId)).toMatchObject({
        disposition: 'cancelled',
        uncertain: true,
      });
      activity.release();
      expect(host.calls).toHaveLength(1);
    });

    test(`${transport}: a task offered after the host stopped is run by the next host`, async () => {
      const { rig, machine } = await world({ leaseMilliseconds: 1500 });
      const gate = barrier();
      const first = serve({ transport, rig, machine, link: (link) => heldHeartbeats(link, gate) });
      await gate.entered;
      const { handle, operationId } = await startEcho(rig, machine);
      await rig.until(operationId, 'leased');
      first.host.stop();
      gate.release();
      await first.stop();

      const next = await connected(transport, rig, machine);
      expect(await handle.result()).toEqual({ value: 1 });
      expect(first.calls).toHaveLength(0);
      expect(next.calls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(2);
    });

    test(`${transport}: revocation while an Activity runs fails it as unknown`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      const activity = held();
      host.behaviour.echo = activity.ignoring;
      const { handle } = await startEcho(rig, machine);
      await activity.entered;
      await machine.revoke();

      expect(await failureOf(handle)).toContain('unknown_outcome');
      expect(activity.seen.signal!.aborted).toBe(true);
      expect(host.host.status().state).toBe('stopped');
      expect(host.calls).toHaveLength(1);
    });

    test(`${transport}: a check that throws fails with a fixed reason, never its message`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine, {
        adapter: (adapter) => ({
          ...adapter,
          admit: async () => {
            throw new Error('a private detail');
          },
        }),
      });
      const { handle } = await startEcho(rig, machine);
      const message = await failureOf(handle);
      expect(message).toContain('admission_failed');
      expect(message).not.toContain('private');
      expect(host.calls).toHaveLength(0);
    });

    test(`${transport}: a check that refuses fails with its reason`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine, {
        adapter: (adapter) => ({
          ...adapter,
          admit: async () => ({
            admitted: false,
            outcome: 'revoked',
            reason: 'local_permission_disabled',
          }),
        }),
      });
      const { handle } = await startEcho(rig, machine);
      expect(await failureOf(handle)).toContain('local_permission_disabled');
      expect(host.calls).toHaveLength(0);
    });

    for (const [outcome, reason] of [
      ['capacity-limited', 'no_capacity'],
      ['offline', 'heartbeat_stale'],
    ] as const) {
      test(`${transport}: ${reason} waits and is delivered to the host again`, async () => {
        const { rig, machine } = await world();
        let asked = 0;
        const host = await connected(transport, rig, machine, {
          adapter: (adapter) => ({
            ...adapter,
            admit: async () =>
              (asked += 1) === 1 ? { admitted: false, outcome, reason } : { admitted: true },
          }),
        });
        const { handle, operationId } = await startEcho(rig, machine);
        expect(await handle.result()).toEqual({ value: 1 });
        expect(asked).toBe(2);
        expect(host.calls).toHaveLength(1);
        expect(await attemptOf(rig, operationId)).toBe(1);
      });
    }

    test(`${transport}: a second operation waits for a free slot`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine, { slots: 1 });
      const activity = held();
      host.behaviour.echo = activity.ignoring;
      const first = await startEcho(rig, machine);
      await activity.entered;
      const second = await rig.start('synthetic', { value: 2 });
      host.behaviour.echo = async (input) => input;
      activity.release();
      expect(await first.handle.result()).toEqual({ value: 1 });
      expect(await second.result()).toEqual({ value: 2 });
    });

    for (const reason of ['worker_draining', 'worker_not_active'] as const) {
      test(`${transport}: a host that answers ${reason} holds the task`, async () => {
        const { rig, machine } = await world({ leaseMilliseconds: 1500 });
        const gate = barrier();
        const host = await connected(transport, rig, machine, {
          adapter: (adapter) => ({
            ...adapter,
            admit: async () => {
              await gate.pause();
              return { admitted: true };
            },
          }),
        });
        const { operationId } = await startEcho(rig, machine);
        await gate.entered;
        if (reason === 'worker_draining') await host.host.drain(60_000);
        else host.host.stop();
        gate.release();

        await rig.until(operationId, 'queued');
        expect(await rig.deliveries(operationId)).toHaveLength(0);
        expect(host.calls).toHaveLength(0);
      });
    }

    test(`${transport}: a connection check that throws inside run completes with its value`, async () => {
      const { rig, machine } = await world();
      await connected(transport, rig, machine);
      machine.faults.connectionRead = true;
      const { handle } = await startModel(rig, machine);
      expect(await handle.result()).toEqual({ status: 'disconnected', dispatched: false });
      expect(machine.state.providerCalls).toHaveLength(0);
    });

    test(`${transport}: a connection check that denies inside run completes with its value`, async () => {
      const { rig, machine } = await world();
      await connected(transport, rig, machine);
      machine.state.grants = [];
      const { handle } = await startModel(rig, machine);
      expect(await handle.result()).toEqual({ status: 'denied', dispatched: false });
      expect(machine.state.providerCalls).toHaveLength(0);
    });

    for (const listed of [true, false]) {
      const name = listed ? 'listed is not dispatched again' : 'unlisted runs again';
      test(`${transport}: under a workflow retry, a failure ${name}`, async () => {
        const { rig, machine } = await world(
          listed ? { nonRetryableErrors: WEFT_WORKER_FAILURE_MESSAGES } : {},
        );
        const host = await connected(transport, rig, machine);
        host.behaviour.echo = async () => {
          throw new Error('a private detail');
        };
        const { handle } = await startEcho(rig, machine, true);
        expect(await failureOf(handle)).toContain('activity_failed');
        expect(host.calls).toHaveLength(listed ? 1 : 2);
        expect(await rig.operations()).toHaveLength(listed ? 1 : 2);
      });
    }
  }
});

describe('AC13', () => {
  type Wait = 'readiness' | 'admission' | 'revalidation' | 'connection read' | 'credential read';
  type Event = 'cancel' | 'drain' | 'revocation';
  const waits: Wait[] = [
    'readiness',
    'admission',
    'revalidation',
    'connection read',
    'credential read',
  ];
  const events: Event[] = ['cancel', 'drain', 'revocation'];

  /** A host parked at `wait` with a model task, and the release of that pause. */
  async function parkedAt(transport: Transport, wait: Wait) {
    const { rig, machine } = await world();
    const gate = barrier();
    let armed = false;
    const binding = machine.installation.host();
    const revalidating = {
      ...binding,
      async open() {
        const opened = await binding.open();
        if (!opened.ok) return opened;
        const { session } = opened;
        return {
          ok: true as const,
          session: {
            ...session,
            async revalidate() {
              if (armed) {
                armed = false;
                await gate.pause();
              }
              return session.revalidate();
            },
          },
        };
      },
    } satisfies WorkerHostPorts['binding'];
    const options: Partial<HostRigOptions> = {
      ...(wait === 'readiness' ? { link: (link) => heldHeartbeats(link, gate) } : {}),
      ...(wait === 'admission' || wait === 'revalidation'
        ? {
            adapter: (adapter) => ({
              ...adapter,
              admit: async () => {
                if (wait === 'admission') await gate.pause();
                else armed = true;
                return { admitted: true as const };
              },
            }),
          }
        : {}),
      binding: revalidating,
    };
    const host = serve({ transport, rig, machine, ...options });
    let release = gate.release;
    let entered = gate.entered;
    if (wait === 'connection read' || wait === 'credential read') {
      await host.ready();
      const read = machine.gate.hold(wait === 'connection read' ? 'connection' : 'credential');
      release = read.release;
      entered = read.entered;
    } else if (wait !== 'readiness') {
      await host.ready();
    }
    const task = await startModel(rig, machine);
    task.handle.result().catch(() => {});
    await entered;
    if (wait === 'readiness') await rig.until(task.operationId, 'leased');
    return { rig, machine, host, release, ...task };
  }

  for (const transport of TRANSPORTS) {
    for (const wait of waits) {
      for (const event of events) {
        const eligibility = wait === 'connection read' || wait === 'credential read';
        const calls = eligibility && event === 'drain' ? 1 : 0;
        test(`${transport}: ${event} during the ${wait} finds ${calls} provider calls`, async () => {
          const { rig, machine, host, release, handle, operationId } = await parkedAt(
            transport,
            wait,
          );
          let drained: Promise<unknown> | undefined;
          if (event === 'cancel') {
            await rig.engine.cancel(handle.id);
            // An invoked Activity ends only once its read returns.
            if (!eligibility) await rig.until(operationId, 'terminal');
            else await waitUntil(() => host.signals[0]!.aborted);
          } else if (event === 'drain') {
            drained = host.host.drain(60_000);
          } else {
            await machine.revoke();
            if (wait !== 'readiness') {
              await waitUntil(() => host.host.status().state === 'stopped');
            }
          }
          release();

          if (event === 'cancel') await rig.until(operationId, 'terminal');
          // Revoked during the reads, the Activity was already invoked.
          if (event === 'revocation' && eligibility) {
            expect(await failureOf(handle)).toContain('unknown_outcome');
          }
          if (event === 'revocation') {
            await waitUntil(() => host.host.status().state === 'stopped');
          }
          await drained;
          await host.stop();
          expect(machine.state.providerCalls).toHaveLength(calls);
        });
      }
    }
  }
});

describe('AC14', () => {
  test('the canaries reach no task input, result, error, ledger record or log', async () => {
    const { rig, machine } = await world();
    const host = await connected('websocket', rig, machine);
    const { handle, operationId } = await startModel(rig, machine);
    const result = await handle.result();
    machine.state.provider = async () => {
      throw new Error(`${PROVIDER_CREDENTIAL} ${SERVER_KEY}`);
    };
    const second = await rig.start('model', modelInput);
    const failing = await second.result();
    host.behaviour.echo = async () => {
      throw new Error(`${PROVIDER_CREDENTIAL} ${SERVER_KEY}`);
    };
    rig.claims.header = machine.claim();
    const message = await failureOf(await rig.start('synthetic', {}));

    const records: unknown[] = [];
    for (const each of await rig.operations()) {
      records.push(await rig.task(each), await rig.deliveries(each));
      records.push(await rig.server.getTaskResult(each));
    }
    for await (const [key, value] of rig.engine.storage.scan('')) {
      records.push(key, Buffer.from(value).toString('latin1'));
    }
    const seen = JSON.stringify([
      host.requests,
      result,
      failing,
      message,
      records,
      logs.map((each) => String(each)),
      await rig.task(operationId),
    ]);
    expect(machine.state.providerCalls).toHaveLength(2);
    expect(seen).not.toContain(PROVIDER_CREDENTIAL);
    expect(seen).not.toContain(SERVER_KEY);
  });
});
