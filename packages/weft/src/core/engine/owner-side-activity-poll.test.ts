/**
 * COR-3679: a workflow held at one engine hears the answer a Worker gave another engine's server.
 *
 * Two real engines share one storage, as two hosts do. `backgroundTasks: 'manual'` leaves the owner's
 * maintenance pass as the only thing that can look, and the answer goes through the result path of
 * the other engine's server, which has no parked workflow to tell.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { createDeferred } from '@lostgradient/testing/fake-timers';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import type { ServeOptions } from '../../server/index.ts';
import { applyWorkerTaskResult } from '../../server/runtime/task-result-application.ts';
import { KEYS } from '../../storage/keys.ts';
import { commitTaskLedgerTransition } from '../task-ledger/task-ledger-runtime.ts';
import { claimQueued } from '../task-ledger/task-ledger-transitions.ts';
import { decodeRemoteTaskRecord, type RemoteTaskRecord } from '../task-ledger/task-ledger.ts';
import { activity, workflow } from '../types.ts';
import { buildAsyncActivityResolutionWrite } from './async-activity-records.ts';
import { Engine } from './index.ts';
import { runOwnerSideActivityPoll } from './owner-side-activity-poll.ts';

const engines: AsyncDisposable[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0).toReversed()) await engine[Symbol.asyncDispose]();
});

type SharedEngine = Awaited<ReturnType<ReturnType<typeof createWorld>['open']>>;
type Answer = { status: 'completed'; value: unknown } | { status: 'failed'; error: string };

/** What the workflows did, counted where they did it. */
function createWorld() {
  const storage = new MemoryStorage();
  const ranOnHost: string[] = [];
  const resumed: unknown[] = [];
  const answer = activity({
    name: 'answer',
    execute: async (input: string) => {
      ranOnHost.push(input);
      return 'from the host';
    },
  });
  const asking = workflow({ name: 'asking' })
    .activities({ answer })
    .execute(async function* (context, input: string) {
      const given = yield* context.run(answer, input);
      resumed.push(given);
      return given;
    });
  return {
    storage,
    ranOnHost,
    resumed,
    async open() {
      const engine = await Engine.create({
        storage,
        workflows: { asking },
        ownership: 'workflow-lease',
        activityExecution: { mode: 'remote' },
        backgroundTasks: 'manual',
        startScheduler: false,
      });
      engines.push(engine);
      return engine;
    },
  };
}

async function tasks(storage: MemoryStorage): Promise<RemoteTaskRecord[]> {
  const records: RemoteTaskRecord[] = [];
  for await (const [, value] of storage.scan('task-ledger:')) {
    const record = decodeRemoteTaskRecord(value);
    if (record !== null) records.push(record);
  }
  return records;
}

async function queuedTask(storage: MemoryStorage): Promise<RemoteTaskRecord> {
  let queued: RemoteTaskRecord | undefined;
  await waitUntil(
    async () => {
      const records = await tasks(storage);
      queued = records.find(({ state }) => state === 'queued');
      return queued !== undefined;
    },
    { message: 'the Activity to wait for a Worker' },
  );
  return queued!;
}

/** Claim the task as a Worker does, and give its answer to the server of `engine`. */
async function answerAt(engine: SharedEngine, operationId: string, answer: Answer): Promise<void> {
  const attemptToken = crypto.randomUUID();
  const claimed = await commitTaskLedgerTransition(engine.storage, operationId, (current, now) => {
    if (current?.state !== 'queued') throw new Error(`"${operationId}" is not queued`);
    return claimQueued(
      current,
      {
        expectedGeneration: current.generation,
        attemptToken,
        workerSessionId: 'session-at-the-other-host',
        leaseDurationMilliseconds: 30_000,
      },
      now,
    );
  });
  if (!claimed.ok) throw new Error(claimed.reason);
  const applied = await applyWorkerTaskResult(
    { engine } as unknown as ServeOptions,
    undefined,
    { operationId, attemptToken, ...answer },
    'worker',
  );
  if (!applied.ok) throw new Error(applied.reason);
}

describe('an answer given at another engine', () => {
  it('completes the workflow in the next maintenance pass, after one execution', async () => {
    const world = createWorld();
    const other = await world.open();
    const owner = await world.open();
    const handle = await owner.start('asking', 'question', { id: 'one' });
    const { operationId } = await queuedTask(world.storage);

    await owner.runMaintenance();
    expect(world.resumed).toEqual([]);

    await answerAt(other, operationId, { status: 'completed', value: 'from the Worker' });
    expect(world.resumed).toEqual([]);

    await owner.runMaintenance();
    expect(await handle.result()).toBe('from the Worker');
    expect(world.resumed).toEqual(['from the Worker']);
    expect(world.ranOnHost).toEqual([]);
    expect(await tasks(world.storage)).toHaveLength(1);
  });

  it('fails the workflow in the next maintenance pass, after one execution', async () => {
    const world = createWorld();
    const other = await world.open();
    const owner = await world.open();
    const handle = await owner.start('asking', 'question', { id: 'one' });
    const { operationId } = await queuedTask(world.storage);

    await answerAt(other, operationId, { status: 'failed', error: 'the Worker could not' });
    const failure = rejectionOf(handle.result());
    await owner.runMaintenance();

    expect(String(await failure)).toContain('the Worker could not');
    expect(world.resumed).toEqual([]);
    expect(world.ranOnHost).toEqual([]);
    expect(await tasks(world.storage)).toHaveLength(1);
  });

  it('never delivers the answer recorded for an earlier run with the same ID', async () => {
    const world = createWorld();
    const other = await world.open();
    const owner = await world.open();
    const handle = await owner.start('asking', 'question', { id: 'one' });
    const { operationId } = await queuedTask(world.storage);

    const stale = { status: 'completed', value: 'from an earlier run' } as const;
    await world.storage.batch([
      buildAsyncActivityResolutionWrite('one', operationId, stale, operationId, 'an-earlier-run'),
    ]);
    await owner.runMaintenance();
    expect(world.resumed).toEqual([]);

    await answerAt(other, operationId, { status: 'completed', value: 'from this run' });
    await owner.runMaintenance();
    expect(await handle.result()).toBe('from this run');
    expect(world.resumed).toEqual(['from this run']);
  });

  it('resumes the workflow once when another delivery lands while the poll reads', async () => {
    const world = createWorld();
    const other = await world.open();
    const owner = await world.open();
    const handle = await owner.start('asking', 'question', { id: 'one' });
    const { operationId } = await queuedTask(world.storage);
    await answerAt(other, operationId, { status: 'completed', value: 'from the Worker' });

    const reading = createDeferred();
    const release = createDeferred();
    const read = world.storage.get.bind(world.storage);
    world.storage.get = async (key) => {
      const value = await read(key);
      if (key === KEYS.asyncActivityResolution('one', operationId)) {
        reading.resolve();
        await release.promise;
      }
      return value;
    };
    const pass = owner.runMaintenance();
    await reading.promise;
    await owner.completeAsyncActivity(operationId, 'from the Worker');
    release.resolve();
    await pass;

    expect(await handle.result()).toBe('from the Worker');
    expect(world.resumed).toEqual(['from the Worker']);
  });

  it('leaves a workflow that another engine holds to that engine', async () => {
    const world = createWorld();
    const other = await world.open();
    const owner = await world.open();
    const handle = await owner.start('asking', 'question', { id: 'one' });
    const { operationId } = await queuedTask(world.storage);
    // A restarted engine loads every stored token, those of workflows it does not hold included.
    await other.recoverAll();
    const reported = spyOn(console, 'error').mockImplementation(() => {});
    await answerAt(other, operationId, { status: 'completed', value: 'from the Worker' });
    const reports = reported.mock.calls.length;
    reported.mockRestore();
    expect(reports).toBe(0);

    await other.runMaintenance();
    expect(world.resumed).toEqual([]);
    await owner.runMaintenance();
    expect(await handle.result()).toBe('from the Worker');
    expect(world.resumed).toEqual(['from the Worker']);
  });

  it('delivers the other answers of a pass in which one cannot be read', async () => {
    const world = createWorld();
    const other = await world.open();
    const owner = await world.open();
    await owner.start('asking', 'question', { id: 'damaged' });
    const damaged = await queuedTask(world.storage);
    await answerAt(other, damaged.operationId, { status: 'completed', value: 'lost' });
    await world.storage.put(
      KEYS.asyncActivityResolution('damaged', damaged.operationId),
      new Uint8Array([0xc1]),
    );
    const handle = await owner.start('asking', 'question', { id: 'whole' });
    const { operationId } = await queuedTask(world.storage);
    await answerAt(other, operationId, { status: 'completed', value: 'from the Worker' });

    await owner.runMaintenance();
    expect(await handle.result()).toBe('from the Worker');
    expect(world.resumed).toEqual(['from the Worker']);
  });
});

describe('runOwnerSideActivityPoll', () => {
  it('reports each Activity and continues past one that fails', async () => {
    const pendingFor = (token: string) => ({
      token,
      workflowId: `workflow of ${token}`,
      activityName: 'answer',
      operationId: token,
      step: 0,
      attempt: 1,
      createdAt: 0,
    });
    const broken = new Error('storage is gone');
    let now = 0;
    const result = await runOwnerSideActivityPoll({
      getNow: () => (now += 1),
      target: {
        listPendingActivities: () => ['broken', 'waiting', 'answered'].map(pendingFor),
        deliverRecordedAnswer: async ({ token }) => {
          if (token === 'broken') throw broken;
          return token === 'answered';
        },
      },
    });
    expect(result).toEqual({
      startedAt: 1,
      finishedAt: 2,
      deliveredCount: 1,
      outcomes: [
        { workflowId: 'workflow of broken', token: 'broken', status: 'failed', error: broken },
        { workflowId: 'workflow of waiting', token: 'waiting', status: 'no-answer' },
        { workflowId: 'workflow of answered', token: 'answered', status: 'delivered' },
      ],
    });
  });
});
