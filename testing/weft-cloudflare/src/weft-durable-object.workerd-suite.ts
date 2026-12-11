import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { evictDurableObject, runInDurableObject } from '@lostgradient/workerd-testing/runtime';

import type { BeginnableType, EngineHost } from './weft-durable-object.workerd-fixture.ts';

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string): Promise<Response> };
};

let objectCount = 0;

/**
 * The name of an object no other case has touched, so every case starts on empty storage. A name
 * that starts with `maintenance-` addresses the host that keeps checkpoint history and retention.
 */
function freshName(prefix = 'engine-host'): string {
  objectCount += 1;
  return `${prefix}-${objectCount}`;
}

/** A stub taken per call: workerd breaks every stub of an object once it has been evicted. */
function stubOf(name: string) {
  const binding = name.startsWith('maintenance-') ? 'MAINTENANCE_HOST' : 'ENGINE_HOST';
  const namespace = env[binding] as Namespace;
  return namespace.get(namespace.idFromName(name));
}

function inHost<Result>(name: string, callback: (host: EngineHost) => Result | Promise<Result>) {
  return runInDurableObject<EngineHost, Result>(stubOf(name), (host) => callback(host));
}

function begin(name: string, type: BeginnableType, input: unknown): Promise<string> {
  return inHost(name, (host) => host.begin(type, input));
}

function statusOf(name: string, id: string): Promise<string | undefined> {
  return inHost(name, async (host) => {
    const state = await host.engine.get(id);
    return state?.status;
  });
}

function resultOf(name: string, id: string): Promise<unknown> {
  return inHost(name, (host) => host.engine.getHandle(id).result());
}

/** Wait for the runtime's own alarms to finish the run: this suite never fires one itself. */
function completion(name: string, id: string) {
  return waitUntil(async () => (await statusOf(name, id)) === 'completed', {
    message: `workflow ${id} to complete through the object's alarm`,
  });
}

/** Wait until the engine records that a run is parked on a signal, so the signal is for a live wait. */
function parkedOnSignal(name: string, id: string) {
  return waitUntil(
    async () => {
      const state = await inHost(name, (host) => host.engine.get(id));
      return state?.waitingForSignals?.includes('go') === true;
    },
    { message: `workflow ${id} to wait for its signal` },
  );
}

/** Wait until the engine records that a run's activity failed and is in its retry backoff. */
function retrying(name: string, id: string) {
  return waitUntil(
    async () => {
      const running = await inHost(name, (host) => host.engine.list({ status: ['running'] }));
      return running.items.some((run) => run.id === id && run.retrying !== undefined);
    },
    { message: `workflow ${id} to wait in its retry backoff` },
  );
}

describe('waiting work resumes after the object is evicted', () => {
  test('a run waiting on a signal completes with the payload of a signal sent after eviction', async () => {
    const name = freshName();
    const id = await begin(name, 'signaller', null);
    await parkedOnSignal(name, id);
    await evictDurableObject(stubOf(name));
    await inHost(name, (host) => host.engine.signal(id, 'go', 'after eviction'));
    await completion(name, id);
    expect(await resultOf(name, id)).toBe('after eviction');
  });

  test('an activity that fails once completes after its durable backoff, having run twice', async () => {
    const name = freshName();
    const id = await begin(name, 'retrier', 'Steve');
    await retrying(name, id);
    await evictDurableObject(stubOf(name));
    await completion(name, id);
    expect(await resultOf(name, id)).toBe('recovered Steve');
    expect(await inHost(name, (host) => host.attempts())).toBe(2);
  });
});

describe('explicit maintenance on the Durable Object host', () => {
  test('an alarm-driven maintenance run sweeps a completed run past its retention window', async () => {
    const name = freshName('maintenance');
    const { id, status } = await inHost(name, (host) => host.complete('retained', 'Steve'));
    expect(status).toBe('completed');
    await evictDurableObject(stubOf(name));
    await waitUntil(async () => (await statusOf(name, id)) === undefined, {
      message: `the retention sweep to remove completed workflow ${id} through the object's alarm`,
    });
  });

  test('pruneCheckpoints and purge succeed against Durable Object storage', async () => {
    const name = freshName('maintenance');
    const { id } = await inHost(name, (host) =>
      host.complete('sequence', { name: 'Steve', steps: 3 }),
    );
    // The run is accepted and finished; the object is evicted before anything maintains it. Both
    // calls below are explicit requests from the caller on the freshly woken object, so they need
    // no alarm: no wake-up is armed or awaited for them.
    await evictDurableObject(stubOf(name));
    const before = await inHost(name, (host) => host.engine.listCheckpoints(id));
    expect(before.length).toBeGreaterThan(1);

    const pruned = await inHost(name, (host) => host.engine.pruneCheckpoints(id, { keepLast: 1 }));
    expect(pruned).toEqual({ removed: before.length - 1, retained: 1 });
    expect(await inHost(name, (host) => host.engine.listCheckpoints(id))).toHaveLength(1);

    const purged = await inHost(name, (host) => host.engine.purge({ type: 'sequence' }));
    expect(purged.deleted).toBe(1);
    expect(await statusOf(name, id)).toBeUndefined();
  });
});

describe('work accepted while no run is open', () => {
  test('a schedule starts its first run when it is due, after the object was evicted', async () => {
    const name = freshName();
    const scheduleId = await inHost(name, (host) => host.scheduleTicker('3s'));
    // The schedule is accepted and nothing is open: the next wake-up has to come from the schedule.
    expect(
      await inHost(name, (host) => host.engine.list({ status: ['pending', 'running'] })),
    ).toMatchObject({
      items: [],
    });
    await evictDurableObject(stubOf(name));
    await waitUntil(
      async () => {
        const started = await inHost(name, (host) =>
          host.engine.list({ scheduleId, status: ['completed'] }),
        );
        return started.items.length > 0;
      },
      { message: `schedule ${scheduleId} to start a run through the object's alarm` },
    );
    // Cancelled, so the object has no work left to wake for.
    await inHost(name, (host) => host.engine.cancelSchedule(scheduleId));
    const runs = await inHost(name, (host) => host.engine.list({ scheduleId }));
    expect(runs.items.every((run) => run.type === 'ticker')).toBe(true);
  });

  test('a start delayed into the future begins when it is due, after the object was evicted', async () => {
    const name = freshName();
    const id = await inHost(name, (host) => host.beginLater('ticker', null, '3s'));
    await evictDurableObject(stubOf(name));
    await completion(name, id);
    expect(await resultOf(name, id)).toBe('tick');
  });
});

describe('a Weft engine in a Durable Object driven by alarms', () => {
  test('a workflow that sleeps returns its result after alarms the runtime delivers', async () => {
    const name = freshName();
    const id = await begin(name, 'sleeper', '1s');
    await completion(name, id);
    expect(await resultOf(name, id)).toBe('awake');
  });

  test('an activity and then a sleep completes with the activity recorded once', async () => {
    const name = freshName();
    const id = await begin(name, 'greeter', { name: 'Steve', sleep: '1s' });
    await completion(name, id);
    expect(await resultOf(name, id)).toBe('hello Steve');
    const timeline = await inHost(name, (host) => host.engine.getTimeline(id));
    const activities = timeline.filter((entry) => entry.operationType === 'activity');
    expect(activities).toHaveLength(1);
    expect(activities[0]?.operationLabel).toBe('greet');
    expect(activities[0]?.status).toBe('completed');
  });

  test('a run survives the object being evicted before its timer fires', async () => {
    const name = freshName();
    const id = await begin(name, 'sleeper', '1s');
    await evictDurableObject(stubOf(name));
    await completion(name, id);
    expect(await resultOf(name, id)).toBe('awake');
  });

  test('two timers on one object fire in their own time', async () => {
    const name = freshName();
    const shortId = await begin(name, 'sleeper', '1s');
    const longId = await begin(name, 'sleeper', '3s');
    await completion(name, shortId);
    await completion(name, longId);
    // Order comes from the recorded state, never from observing a run mid-flight.
    const [short, long] = await Promise.all([
      inHost(name, async (host) => host.engine.get(shortId)),
      inHost(name, async (host) => host.engine.get(longId)),
    ]);
    expect(short).toBeTruthy();
    expect(long).toBeTruthy();
    if (!short || !long) return;
    const shortElapsed = short.updatedAt - short.createdAt;
    const longElapsed = long.updatedAt - long.createdAt;
    expect({
      shortElapsed,
      longElapsed,
      shortAtLeastOneSecond: shortElapsed >= 1000,
      longAtLeastThreeSeconds: longElapsed >= 3000,
      shortFinishedFirst: short.updatedAt <= long.updatedAt,
    }).toEqual({
      shortElapsed,
      longElapsed,
      shortAtLeastOneSecond: true,
      longAtLeastThreeSeconds: true,
      shortFinishedFirst: true,
    });
  });
});
