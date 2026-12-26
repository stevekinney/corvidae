/**
 * The criteria of `weft-worker.test.ts` that wait in real time, for a lease to run out or a drain
 * deadline to pass: the Weft engine and server take no clock for either.
 */
import { describe, expect, test } from 'bun:test';

import { quietFor, waitUntil } from '@lostgradient/testing';

import {
  attemptOf,
  connected,
  failureOf,
  held,
  heldHeartbeats,
  lose,
  running,
  serve,
  shutDown,
  startEcho,
  tap,
  useRigCleanup,
  world,
  type Transport,
} from './weft-worker.test-support.ts';
import { barrier } from './worker-host.test-support.ts';

const LONG_POLL: readonly Transport[] = ['long-poll'];

useRigCleanup();

describe('a drain whose reconnect is refused', () => {
  test('websocket: waits longer between tries and stops at its deadline', async () => {
    const { rig, machine } = await world();
    const host = await connected('websocket', rig, machine);
    const activity = held();
    host.behaviour.echo = activity.ignoring;
    const { handle } = await startEcho(rig, machine);
    handle.result().catch(() => {});
    await activity.entered;

    const drained = host.host.drain(1500);
    tap.state.refused = true;
    const before = tap.state.opened;
    tap.cut();
    await waitUntil(() => tap.state.opened > before);
    await quietFor(1000);
    // A try every 25 ms would be about forty.
    expect(tap.state.opened - before).toBeLessThanOrEqual(10);
    await drained;
    const atDeadline = tap.state.opened;
    // Longer than the longest wait between tries.
    await quietFor(1100);
    expect(tap.state.opened).toBe(atDeadline);
    activity.release();
  });
});

describe('a task redelivered while its first delivery waits', () => {
  test('long-poll: cancelling it loses no slot', async () => {
    const { rig, machine } = await world({ leaseMilliseconds: 1500 });
    const gate = barrier();
    const host = serve({
      transport: 'long-poll',
      rig,
      machine,
      slots: 2,
      link: (link) => heldHeartbeats(link, gate),
    });
    await gate.entered;
    const { handle, operationId } = await startEcho(rig, machine);
    handle.result().catch(() => {});
    await rig.until(operationId, 'leased');
    tap.state.partitioned = true;
    await rig.until(operationId, 'queued');
    tap.state.partitioned = false;
    await waitUntil(() => tap.state.tasks === 2);
    await rig.engine.cancel(handle.id);
    await rig.until(operationId, 'terminal');
    gate.release();
    await host.ready();
    // The released first delivery reports late, and the server refuses it.
    await waitUntil(() =>
      rig
        .deliveries(operationId)
        .then((found) => found.some((delivery) => delivery.outcome === 'rejected')),
    );
    expect(await rig.task(operationId)).toMatchObject({ disposition: 'cancelled' });

    const activity = held();
    host.behaviour.echo = activity.ignoring;
    const both = [
      await rig.start('synthetic', { value: 2 }),
      await rig.start('synthetic', { value: 3 }),
    ];
    await waitUntil(() => host.calls.length === 2, { message: 'both slots' });
    activity.release();
    for (const each of both) await each.result();
    expect(await host.host.drain(60_000)).toEqual({ adapter: 'drained' });
  });
});

describe('a server shutdown during a call', () => {
  test('websocket: an Activity ignoring its signal is not called again when redelivered', async () => {
    const { rig, machine } = await world({ leaseMilliseconds: 1500 });
    const host = await connected('websocket', rig, machine);
    const activity = held();
    host.behaviour.echo = activity.ignoring;
    const { handle } = await startEcho(rig, machine);
    await activity.entered;

    await shutDown(rig);
    expect(await failureOf(handle)).toContain('unknown_outcome');
    expect(host.calls).toHaveLength(1);
    activity.release();
    expect(await host.host.drain(60_000)).toEqual({ adapter: 'drained' });
  });
});

describe('AC8', () => {
  for (const transport of LONG_POLL) {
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

describe('AC10', () => {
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
  for (const transport of LONG_POLL) {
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
  }
});

describe('AC12', () => {
  for (const transport of LONG_POLL) {
    for (const finishedFirst of [false, true]) {
      const name = finishedFirst ? 'twice when the first run had finished' : 'once while it runs';
      test(`${transport}: a disconnection not resumed in time calls ${name}`, async () => {
        const { rig, machine } = await world({ leaseMilliseconds: 1500 });
        const reconnect = barrier();
        let registrations = 0;
        const attempts: number[] = [];
        const host = await connected(transport, rig, machine, {
          adapter: (adapter) => ({
            ...adapter,
            start: (request, attempt, context) => {
              attempts.push(attempt.attemptNumber);
              return adapter.start(request, attempt, context);
            },
          }),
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
        // The second run is the redelivery's, and the host is told which attempt it is.
        expect(attempts).toEqual(finishedFirst ? [1, 2] : [1]);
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
  }
});
