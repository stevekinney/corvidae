/** COR-3679: a Worker connected to one of several hosts, and the tasks queued for it at any of them. */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { spyOn } from 'bun:test';

import {
  peer,
  ROWS,
  type Peer,
  type SharedStorage,
  type World,
} from './worker-enrollment.test-support.ts';
import { announcement, itself, program } from './worker-presence.test-support.ts';

/** Longer than a Bureau's process lease, and than the lease of a task. */
export const PAST_A_LEASE = 45_000;

/**
 * What `open` answers, and the periodic work begun meanwhile, which a test can start by the interval
 * it runs at: all that of a host `open` starts, or what a host begins for a run `open` starts.
 */
export async function withTicks<Opened extends object>(open: () => Promise<Opened>) {
  const periodic: { every: number; run: () => void }[] = [];
  const schedule = globalThis.setInterval;
  const intervals = spyOn(globalThis, 'setInterval').mockImplementation(((
    run: () => void,
    every: number,
    ...rest: unknown[]
  ) => {
    periodic.push({ every, run });
    return schedule(run, every, ...(rest as []));
  }) as typeof setInterval);
  try {
    return Object.assign(await open(), {
      /** Runs what is done every `every` milliseconds. */
      tick: (every: number) => {
        for (const entry of periodic) if (entry.every === every) entry.run();
      },
    });
  } finally {
    intervals.mockRestore();
  }
}

/** Starts the host again, whose periodic work the test then drives in place of the old one's. */
export const again = (world: World, whileClosed?: () => Promise<void>): Promise<unknown> =>
  withTicks(async () => {
    await world.restart(undefined, whileClosed);
    return world;
  });

export async function changeRow(
  storage: SharedStorage,
  key: string,
  change: (row: { record: Record<string, unknown> }) => void,
): Promise<void> {
  const row = JSON.parse(new TextDecoder().decode((await storage.get(key))!)) as {
    record: Record<string, unknown>;
  };
  change(row);
  await storage.put(key, new TextEncoder().encode(JSON.stringify(row)));
}

/** The same installation, spoken for at `world`, with its stored pairing at that host's address. */
export async function movedTo(world: World, storage: SharedStorage, own: Peer): Promise<Peer> {
  await changeRow(storage, `${ROWS}pairing:${own.installationId}`, ({ record }) => {
    record['origin'] = world.origin();
  });
  const { installationId, attemptId, key } = own;
  return Object.assign(peer(world, own.destination().scopeId), { installationId, attemptId, key });
}

/** A Worker's program, connected, which counts the tasks it is given and answers when it may. */
export async function connectedWorker(
  world: World,
  own: Peer,
  execute: () => Promise<unknown> = async () => 1,
) {
  const tasks = { sent: 0 };
  const worker = program(world, {
    ...itself(own),
    capabilities: announcement(own.destination().scopeId, ['kept-model']),
    execute: async () => {
      tasks.sent += 1;
      return execute();
    },
  });
  await worker.connect();
  return {
    worker,
    tasks,
    dropped: () =>
      waitUntil(() => !worker.connected, { message: 'the host to close the Worker’s socket' }),
  };
}

/** Queues one task at `world`, as a workflow there would, and answers its identifier. */
export async function queueTask(world: World, queue: string): Promise<string> {
  const operationId = crypto.randomUUID();
  await world.host().server.dispatchTask({
    operationId,
    activityName: 'probe.noop',
    workflowType: 'probe',
    input: {},
    queue,
    retryPolicy: { maxAttempts: 5, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
  });
  return operationId;
}

/** What is stored of a task: the state it waits in, or how it ended. */
export async function taskState(world: World, operationId: string): Promise<string | undefined> {
  const view = await world.host().server.getTaskResult(operationId);
  return view?.status === 'pending' ? view.state : view?.status;
}
