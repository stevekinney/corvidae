/**
 * The losses of COR-3260's outcome table that wait in real time, for a lease to run out or a drain
 * deadline to pass, on both transports. Each test is named for its row: the point the call had
 * reached, then what was lost.
 */
import { describe, expect, test } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing';

import {
  attemptOf,
  connected,
  createEngineRig,
  createEnrolledMachine,
  failureOf,
  heldHeartbeats,
  lose,
  recordOf,
  serve,
  shutDown,
  tap,
  TRANSPORTS,
  useRigCleanup,
  world,
  type EngineRig,
  type EnrolledMachine,
  type HostRig,
  type HostRigOptions,
  type Transport,
} from './weft-worker.test-support.ts';
import { barrier, OTHER_OWNER } from './worker-host.test-support.ts';

useRigCleanup();

const completed = { status: 'completed', dispatched: true, output: { text: 'generated' } };
const ambiguous = { status: 'ambiguous', dispatched: true };
const modelInput = { model: 'model-one', tools: [], input: { prompt: 'hello' } };
const LEASE = { leaseMilliseconds: 1500 };
const OTHER = '30000000-0000-4000-8000-000000000001';
const OTHER_SCOPE = '10000000-0000-4000-8000-000000000009';

async function startModel(rig: EngineRig, machine: EnrolledMachine, retry = false) {
  rig.claims.header = machine.connectionClaim();
  const handle = await rig.start('model', modelInput, retry);
  const [operationId] = await rig.dispatched();
  return { handle, operationId: operationId! };
}

/** The one event of the operation's one call. */
async function expectEvent(machine: EnrolledMachine, operationId: string, outcome: string) {
  await waitUntil(() => machine.state.events.length === 1);
  expect(machine.state.events).toMatchObject([
    { observationId: operationId, observation: { outcome } },
  ]);
}

/** A provider that has the call and answers only when the test says. */
function parked(machine: EnrolledMachine) {
  const gate = barrier();
  machine.state.provider = async () => {
    await gate.pause();
    return { text: 'generated' };
  };
  return gate;
}

/**
 * The Worker process dies: nothing it still does reaches its records or the server, and the server
 * gives the task up.
 */
async function die(
  transport: Transport,
  rig: EngineRig,
  machine: EnrolledMachine,
  host: HostRig,
  operationId: string,
) {
  tap.state.refused = true;
  lose(transport);
  await rig.until(operationId, 'queued');
  machine.restart();
  host.host.stop();
  tap.state.refused = false;
  tap.state.partitioned = false;
}

/** Another installation, of the same person and scope unless `change` says otherwise. */
async function secondInstallation(change: NonNullable<HostRigOptions['enrolled']> = {}): Promise<{
  other: EnrolledMachine;
  options: Partial<HostRigOptions>;
}> {
  const other = await createEnrolledMachine();
  const binding = other.installation.host();
  return {
    other: { ...other, installationId: OTHER, connections: other.connections },
    options: {
      enrolled: change,
      binding: {
        ...binding,
        async status() {
          const status = await binding.status();
          if (!status.ok) return status;
          const person = change.principal ? { principalId: change.principal } : {};
          return { ...status, installationId: OTHER, ...person };
        },
      },
    },
  };
}

/** A link whose registrations after the first wait for the test. */
function heldReconnect(gate: ReturnType<typeof barrier>): Partial<HostRigOptions> {
  let registrations = 0;
  return {
    link: (link) => ({
      connect: async (events) => {
        const connection = await link.connect(events);
        return {
          ...connection,
          register: async (request) => {
            if ((registrations += 1) > 1) await gate.pause();
            return connection.register(request);
          },
        };
      },
    }),
  };
}

describe('AC2', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: row Sent, Process: a restart is ambiguous, with no second operation`, async () => {
      const { rig, machine } = await world(LEASE);
      const host = await connected(transport, rig, machine);
      machine.state.provider = () => new Promise<never>(() => {});
      const { handle, operationId } = await startModel(rig, machine, true);
      await waitUntil(() => machine.state.providerCalls.length === 1);
      await die(transport, rig, machine, host, operationId);
      await connected(transport, rig, machine);

      expect(await handle.result()).toEqual(ambiguous);
      expect(machine.state.providerCalls).toHaveLength(1);
      expect(await rig.operations()).toEqual([operationId]);
      expect(await attemptOf(rig, operationId)).toBe(2);
      await waitUntil(() => machine.state.events.length === 1);
      expect(machine.state.events).toMatchObject([
        { observationId: operationId, observation: { outcome: 'started' } },
      ]);
    });

    test(`${transport}: row Failed before sending, Process: the next process calls once`, async () => {
      const { rig, machine } = await world(LEASE);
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
      const { handle, operationId } = await startModel(rig, machine);
      await gate.entered;
      await die(transport, rig, machine, host, operationId);
      gate.release();
      expect(await recordOf(machine, operationId)).toBeUndefined();
      await connected(transport, rig, machine);

      expect(await handle.result()).toEqual(completed);
      expect(machine.state.providerCalls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(2);
      await expectEvent(machine, operationId, 'succeeded');
    });
  }
});

describe('AC3', () => {
  /** A call that finishes while the connection is lost, and is redelivered to this process. */
  async function answeredWhileAway(transport: Transport) {
    const { rig, machine } = await world(LEASE);
    const reconnect = barrier();
    const host = await connected(transport, rig, machine, heldReconnect(reconnect));
    const gate = parked(machine);
    const { handle, operationId } = await startModel(rig, machine);
    await gate.entered;
    lose(transport);
    gate.release();
    await waitUntil(() => host.host.status().inFlight === 0);
    await rig.until(operationId, 'queued');
    return { rig, machine, host, handle, operationId, reconnect };
  }

  for (const transport of TRANSPORTS) {
    test(`${transport}: row Answered not acknowledged, Connection: no second call`, async () => {
      const { rig, machine, handle, operationId, reconnect } = await answeredWhileAway(transport);
      reconnect.release();
      tap.state.partitioned = false;

      expect(await handle.result()).toEqual(completed);
      expect(machine.state.providerCalls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(2);
    });

    for (const [row, name, change, answer, outcome] of [
      ['Answered not acknowledged', 'completed', undefined, ambiguous, 'succeeded'],
      [
        'Answered not acknowledged',
        'quota',
        'quota-exhausted',
        { status: 'quota', dispatched: true },
        'failed',
      ],
      ['Unknown', 'lost answer', 'uncertain-completion', ambiguous, 'started'],
    ] as const) {
      test(`${transport}: row ${row}, Process: a recorded ${name}`, async () => {
        const { rig, machine } = await world(LEASE);
        const host = await connected(transport, rig, machine);
        const gate = barrier();
        machine.state.provider = async () => {
          await gate.pause();
          if (change) throw Object.assign(new Error('refused'), { code: change });
          return { text: 'generated' };
        };
        const { handle, operationId } = await startModel(rig, machine);
        await gate.entered;
        tap.state.refused = true;
        lose(transport);
        gate.release();
        await waitUntil(async () => {
          const record = await recordOf(machine, operationId);
          return record?.['state'] === 'answered';
        });
        await rig.until(operationId, 'queued');
        machine.restart();
        host.host.stop();
        tap.state.refused = false;
        tap.state.partitioned = false;
        await connected(transport, rig, machine);

        expect(await handle.result()).toEqual(answer);
        expect(machine.state.providerCalls).toHaveLength(1);
        expect(await attemptOf(rig, operationId)).toBe(2);
        await expectEvent(machine, operationId, outcome);
      });
    }
  }
});

describe('AC6', () => {
  for (const transport of TRANSPORTS) {
    for (const row of [
      'Sent',
      'Failed before sending',
      'Answered not acknowledged',
      'Unknown',
    ] as const) {
      const sent = row !== 'Failed before sending';
      test(`${transport}: row ${row}, Reassigned: ambiguous, with no call there`, async () => {
        const { rig, machine } = await world(LEASE);
        const admission = barrier();
        const host = await connected(transport, rig, machine, {
          adapter: (adapter) => ({
            ...adapter,
            admit: async () => {
              if (!sent) await admission.pause();
              return { admitted: true };
            },
          }),
        });
        const gate = barrier();
        machine.state.provider = async () => {
          await gate.pause();
          if (row === 'Unknown') throw new Error('the answer was lost');
          return { text: 'generated' };
        };
        const { handle, operationId } = await startModel(rig, machine);
        if (sent) await waitUntil(() => machine.state.providerCalls.length === 1);
        else await admission.entered;
        if (row === 'Answered not acknowledged' || row === 'Unknown') {
          // The answer arrives while nothing reaches the server.
          tap.state.refused = true;
          lose(transport);
          gate.release();
          await waitUntil(() => machine.state.events.length === 1);
          expect(machine.state.events).toMatchObject([
            { observation: { outcome: row === 'Unknown' ? 'started' : 'succeeded' } },
          ]);
        }
        await die(transport, rig, machine, host, operationId);
        const { other, options } = await secondInstallation();
        await connected(transport, rig, other, options);

        expect(await handle.result()).toEqual(ambiguous);
        expect(machine.state.providerCalls).toHaveLength(sent ? 1 : 0);
        expect(other.state.providerCalls).toHaveLength(0);
        expect(other.state.events).toEqual([]);
        expect(await recordOf(other, operationId)).toBeUndefined();
        expect(await attemptOf(rig, operationId)).toBe(2);
      });
    }

    for (const [who, change] of [
      ['another person', { principal: OTHER_OWNER }],
      ['another scope', { scope: OTHER_SCOPE }],
      ['another installation', {}],
    ] as const) {
      test(`${transport}: a call taken by ${who} is ambiguous, and no retry repeats it`, async () => {
        const { rig, machine } = await world(LEASE);
        const host = await connected(transport, rig, machine);
        machine.state.provider = () => new Promise<never>(() => {});
        const { handle, operationId } = await startModel(rig, machine, true);
        await waitUntil(() => machine.state.providerCalls.length === 1);
        await die(transport, rig, machine, host, operationId);
        const { other, options } = await secondInstallation(change);
        await connected(transport, rig, other, options);

        expect(await handle.result()).toEqual(ambiguous);
        expect(await rig.operations()).toEqual([operationId]);
        expect(machine.state.providerCalls).toHaveLength(1);
        expect(other.state.providerCalls).toHaveLength(0);
      });
    }

    test(`${transport}: a second installation that was waiting answers the next attempt as ambiguous`, async () => {
      const { rig, machine } = await world(LEASE);
      const { other, options } = await secondInstallation();
      const heartbeat = barrier();
      const reconnect = barrier();
      const held = heldReconnect(reconnect);
      const host = serve({
        transport,
        rig,
        machine: other,
        ...options,
        link: (link) => heldHeartbeats(held.link!(link), heartbeat),
      });
      const { handle, operationId } = await startModel(rig, machine);
      await waitUntil(() => tap.state.tasks === 1);
      lose(transport);
      await rig.until(operationId, 'queued');
      reconnect.release();
      tap.state.partitioned = false;
      await waitUntil(() => tap.state.tasks === 2);
      heartbeat.release();
      await host.ready();

      expect(await handle.result()).toEqual(ambiguous);
      expect(await attemptOf(rig, operationId)).toBe(2);
      expect(other.state.providerCalls).toHaveLength(0);
    });

    for (const recorded of [true, false]) {
      const name = recorded ? 'gives the recorded outcome' : 'stands without a record';
      test(`${transport}: a refusal of this installation ${name}`, async () => {
        const { rig, machine } = await world(LEASE);
        const admission = barrier();
        const host = await connected(transport, rig, machine, {
          adapter: (adapter) => ({
            ...adapter,
            admit: async () => {
              if (!recorded) await admission.pause();
              return { admitted: true };
            },
          }),
        });
        machine.state.provider = () => new Promise<never>(() => {});
        const { handle, operationId } = await startModel(rig, machine);
        if (recorded) await waitUntil(() => machine.state.providerCalls.length === 1);
        else await admission.entered;
        await die(transport, rig, machine, host, operationId);
        // With no approval the next registration verifies no connection, so the host refuses.
        machine.state.grants = [];
        await connected(transport, rig, machine);

        if (recorded) expect(await handle.result()).toEqual(ambiguous);
        else expect(await failureOf(handle)).toContain('connection_not_verified');
        expect(machine.state.providerCalls).toHaveLength(recorded ? 1 : 0);
      });
    }
  }
});

describe('AC7', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: row Unknown, Connection: a drain deadline is ambiguous and a late answer is published`, async () => {
      const { rig, machine } = await world();
      const host = await connected(transport, rig, machine);
      const gate = parked(machine);
      const { handle, operationId } = await startModel(rig, machine, true);
      await gate.entered;
      void host.host.drain(1);

      expect(await handle.result()).toEqual(ambiguous);
      expect(await rig.operations()).toEqual([operationId]);
      expect(machine.state.events).toEqual([]);
      gate.release();
      await waitUntil(() => machine.state.events.length === 1);
      expect(machine.state.events).toMatchObject([{ observation: { outcome: 'succeeded' } }]);
      expect(machine.state.providerCalls).toHaveLength(1);
    });

    test(`${transport}: a drain while a restarted process reads the record is ambiguous`, async () => {
      const { rig, machine } = await world(LEASE);
      const host = await connected(transport, rig, machine);
      machine.state.provider = () => new Promise<never>(() => {});
      const { handle, operationId } = await startModel(rig, machine, true);
      await waitUntil(() => machine.state.providerCalls.length === 1);
      await die(transport, rig, machine, host, operationId);
      // As with an asynchronous adapter, the record's first read is still out when the drain ends.
      const read = machine.callFaults.hold('read');
      const second = await connected(transport, rig, machine);
      await read.entered;
      void second.host.drain(1);

      expect(await handle.result()).toEqual(ambiguous);
      expect(await rig.operations()).toEqual([operationId]);
      expect(machine.state.providerCalls).toHaveLength(1);
      read.release();
    });

    test(`${transport}: row Unknown, Connection: a revocation is ambiguous, and no retry repeats it`, async () => {
      const { rig, machine } = await world();
      await connected(transport, rig, machine);
      const gate = parked(machine);
      const { handle, operationId } = await startModel(rig, machine, true);
      await gate.entered;
      await machine.revoke();

      expect(await handle.result()).toEqual(ambiguous);
      expect(await rig.operations()).toEqual([operationId]);
      expect(machine.state.providerCalls).toHaveLength(1);
      gate.release();
    });

    test(`${transport}: row Failed before sending, Connection: the requeued task calls once`, async () => {
      const { rig, machine } = await world(LEASE);
      const reconnect = barrier();
      const admission = barrier();
      const host = await connected(transport, rig, machine, {
        ...heldReconnect(reconnect),
        adapter: (adapter) => ({
          ...adapter,
          admit: async () => {
            await admission.pause();
            return { admitted: true };
          },
        }),
      });
      const { handle, operationId } = await startModel(rig, machine);
      await admission.entered;
      lose(transport);
      admission.release();
      await waitUntil(() => host.host.status().inFlight === 0);
      await rig.until(operationId, 'queued');
      reconnect.release();
      tap.state.partitioned = false;

      // The refusal was never acknowledged, and there is no record to repeat it from.
      expect(await handle.result()).toEqual(completed);
      expect(machine.state.providerCalls).toHaveLength(1);
      expect(await attemptOf(rig, operationId)).toBe(2);
    });

    test(`${transport}: row Sent, Connection: the live run is shared`, async () => {
      const { rig, machine } = await world(LEASE);
      const reconnect = barrier();
      await connected(transport, rig, machine, heldReconnect(reconnect));
      const gate = parked(machine);
      const { handle, operationId } = await startModel(rig, machine);
      await gate.entered;
      lose(transport);
      await rig.until(operationId, 'queued');
      reconnect.release();
      tap.state.partitioned = false;
      await waitUntil(() => tap.state.tasks === 2);
      gate.release();

      expect(await handle.result()).toEqual(completed);
      expect(machine.state.providerCalls).toHaveLength(1);
    });
  }

  for (const sent of [true, false]) {
    const name = sent ? 'with a record is ambiguous' : 'without a record is unknown_outcome';
    test(`websocket: a given-up model call redelivered ${name}`, async () => {
      const { rig, machine } = await world(LEASE);
      const reconnect = barrier();
      const host = await connected('websocket', rig, machine, heldReconnect(reconnect));
      machine.state.provider = () => new Promise<never>(() => {});
      const read = sent ? undefined : machine.gate.hold('connection');
      // Only the recorded half may ask for a retry: `unknown_outcome`, unlisted, is one a retry runs.
      const { handle, operationId } = await startModel(rig, machine, sent);
      handle.result().catch(() => {});
      if (read) await read.entered;
      else await waitUntil(() => machine.state.providerCalls.length === 1);
      await shutDown(rig);
      await rig.until(operationId, 'queued');
      reconnect.release();

      if (sent) expect(await handle.result()).toEqual(ambiguous);
      else expect(await failureOf(handle)).toContain('unknown_outcome');
      expect(machine.state.providerCalls).toHaveLength(sent ? 1 : 0);
      read?.release();
      void host.host.drain(1);
    });
  }
});

describe('AC13', () => {
  /** A rig whose ledger outlives its engine, and the one that recovers it on the same port. */
  async function restartable() {
    const storage = new MemoryStorage();
    storage[Symbol.dispose] = () => {};
    const first = await createEngineRig({ ...LEASE, storage });
    const machine = await createEnrolledMachine();
    const rigs = [first];
    return {
      first,
      machine,
      async restart() {
        const port = first.server.port;
        await first.stop();
        const second = await createEngineRig({ ...LEASE, storage, port });
        rigs.push(second);
        return second;
      },
      stop: () => rigs.at(-1)!.stop(),
    };
  }

  for (const transport of TRANSPORTS) {
    for (const [row, moment] of [
      ['Failed before sending', 'before'],
      ['Sent', 'during'],
      ['Answered not acknowledged', 'after'],
      ['Unknown', 'unknown'],
    ] as const) {
      test(`${transport}: row ${row}, Engine: one provider call, and the answer or ambiguous`, async () => {
        const engine = await restartable();
        const { first, machine } = engine;
        const gate = barrier();
        const admission = barrier();
        const host = await connected(transport, first, machine, {
          adapter: (adapter) => ({
            ...adapter,
            // Held before the Activity is invoked: once it has been, a lost link refuses the call
            // as a resolved `disconnected` result, which is the Connection row.
            admit: async () => {
              if (moment === 'before') await admission.pause();
              return { admitted: true };
            },
          }),
        });
        machine.state.provider = async () => {
          if (moment === 'during' || moment === 'unknown') await gate.pause();
          if (moment === 'unknown') throw new Error('the answer was lost');
          return { text: 'generated' };
        };
        if (moment === 'after') tap.state.dropAcknowledgement = true;
        const { handle, operationId } = await startModel(first, machine);
        const id = handle.id;
        if (moment === 'before') await admission.entered;
        else if (moment === 'after') await waitUntil(() => tap.state.dropped === 1);
        else await gate.entered;

        // The server dies: the Worker hears no shutdown, so its client gives nothing up.
        tap.state.refused = true;
        lose(transport);
        const second = await engine.restart();
        try {
          tap.state.refused = false;
          admission.release();
          gate.release();
          tap.state.partitioned = false;
          const result = await second.engine.getHandle(id).result();

          expect([completed, ambiguous]).toContainEqual(result as never);
          expect(machine.state.providerCalls).toHaveLength(1);
          expect(await second.operations()).toEqual([operationId]);
          // The recovered ledger restores the lease (attempt 1) or requeues (2), whichever it finds.
          expect([1, 2] as (number | undefined)[]).toContain(await attemptOf(second, operationId));
          await expectEvent(machine, operationId, moment === 'unknown' ? 'started' : 'succeeded');
        } finally {
          await host.stop();
          await engine.stop();
        }
      });
    }
  }
});
