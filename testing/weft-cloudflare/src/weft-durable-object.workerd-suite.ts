import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { evictDurableObject, runInDurableObject } from '@lostgradient/workerd-testing/runtime';

import type { EngineHost } from './weft-durable-object.workerd-fixture.ts';

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string): Promise<Response> };
};

let objectCount = 0;

/** The name of an object no other case has touched, so every case starts on empty storage. */
function freshName(): string {
  objectCount += 1;
  return `engine-host-${objectCount}`;
}

/** A stub taken per call: workerd breaks every stub of an object once it has been evicted. */
function stubOf(name: string) {
  const namespace = env['ENGINE_HOST'] as Namespace;
  return namespace.get(namespace.idFromName(name));
}

function inHost<Result>(name: string, callback: (host: EngineHost) => Result | Promise<Result>) {
  return runInDurableObject<EngineHost, Result>(stubOf(name), (host) => callback(host));
}

function begin(name: string, type: 'sleeper' | 'greeter', input: unknown): Promise<string> {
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
