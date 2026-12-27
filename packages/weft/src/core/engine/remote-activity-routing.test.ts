/**
 * COR-3668: `activityExecution.workflowTypes` sends only the named workflow types' Activities to
 * the task ledger, and `ctx.run(activity, input, { queue })` chooses the queue one task waits on.
 *
 * The second half walks a restart. For a named type, an enqueue is one step of a longer one:
 * the pending token is stored, then the task. Each test stops the engine at one point of that and
 * checks that the next engine leaves exactly one task and delivers exactly one answer.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { ServeOptions } from '../../server/index.ts';
import { applyWorkerTaskResult } from '../../server/runtime/task-result-application.ts';
import { KEYS } from '../../storage/keys.ts';
import { ActivityCompletedEvent } from '../events.ts';
import type { RemoteActivityBroker } from '../remote-activity-broker.ts';
import { commitTaskLedgerTransition } from '../task-ledger/task-ledger-runtime.ts';
import { claimQueued } from '../task-ledger/task-ledger-transitions.ts';
import { decodeRemoteTaskRecord, type RemoteTaskRecord } from '../task-ledger/task-ledger.ts';
import {
  activity,
  workflow,
  type ActivityCallOptions,
  type ActivityContext,
  type ActivityExecutionOptions,
} from '../types.ts';
import { Engine, type WorkflowHandle } from './index.ts';
import type { EngineInternals } from './internals.ts';
import { runsActivitiesRemotely } from './remote-activity-routing.ts';
import { decodeWorkflowState, isTerminalWorkflowStatus } from './validation.ts';

const engines: Engine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine[Symbol.dispose]();
});

type RemoteOptions = Omit<Extract<ActivityExecutionOptions, { mode: 'remote' }>, 'mode'>;

/** One Activity that notes which workflows ran it on this host. */
function createHost() {
  const ranOnHost: string[] = [];
  const answer = activity({
    name: 'answer',
    execute: async (input: string) => {
      ranOnHost.push(input);
      return `host:${input}`;
    },
  });
  const asking = (name: string, options?: ActivityCallOptions) =>
    workflow({ name })
      .activities({ answer })
      .execute(async function* (context, input: string) {
        // `run` refuses an options argument that is there but undefined.
        return options === undefined
          ? yield* context.run(answer, input)
          : yield* context.run(answer, input, options);
      });

  return {
    ranOnHost,
    open(storage: MemoryStorage, remote: RemoteOptions, options?: ActivityCallOptions): Engine {
      const engine = new Engine({ storage, activityExecution: { mode: 'remote', ...remote } });
      engines.push(engine);
      engine.register(asking('model', options));
      engine.register(asking('digest', options));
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

async function countKeys(storage: MemoryStorage, prefix: string): Promise<number> {
  let count = 0;
  for await (const _entry of storage.scan(prefix)) count += 1;
  return count;
}

/** Whether a stored run can still enqueue a task. */
async function hasLiveRun(storage: MemoryStorage): Promise<boolean> {
  for await (const [key, value] of storage.scan('wf:')) {
    const isRunRecord = key.split(':').length === 2;
    if (isRunRecord && !isTerminalWorkflowStatus(decodeWorkflowState(value).status)) return true;
  }
  return false;
}

/** Waits for `count` tasks, and fails as soon as every run has ended without them. */
async function waitForTasks(storage: MemoryStorage, count: number): Promise<RemoteTaskRecord[]> {
  let records: RemoteTaskRecord[] = [];
  await waitUntil(
    async () => {
      const isLive = await hasLiveRun(storage);
      records = await tasks(storage);
      if (records.length > count || (records.length < count && !isLive)) {
        throw new Error(
          `Expected ${count} task(s) for a Worker and found ${records.length}: ` +
            (records.length > count
              ? 'an Activity was enqueued that should not be'
              : 'the Activity ran on the host'),
        );
      }
      return records.length === count;
    },
    { message: `${count} task(s) in the ledger` },
  );
  return records;
}

/** A run's result, for one whose Activities run on this host. Fails as soon as one is enqueued. */
async function hostResult(storage: MemoryStorage, handle: WorkflowHandle): Promise<unknown> {
  let ended = false;
  const result = handle.result().finally(() => {
    ended = true;
  });
  await waitUntil(
    async () => {
      const records = await tasks(storage);
      if (records.some((record) => record.workflowId === handle.id)) {
        throw new Error(`"${handle.id}" sent its Activity to a Worker instead of running it here`);
      }
      return ended;
    },
    { message: `"${handle.id}" to end` },
  );
  return result;
}

/** Claims the task as a Worker does and hands its answer to the server's own result path. */
async function answerAsWorker(engine: Engine, operationId: string, value: string): Promise<void> {
  const attemptToken = crypto.randomUUID();
  const claimed = await commitTaskLedgerTransition(engine.storage, operationId, (current, now) => {
    if (current?.state !== 'queued') throw new Error(`"${operationId}" is not queued`);
    return claimQueued(
      current,
      {
        expectedGeneration: current.generation,
        attemptToken,
        workerSessionId: 'test-session',
        leaseDurationMilliseconds: 30_000,
      },
      now,
    );
  });
  if (!claimed.ok) throw new Error(claimed.reason);
  const applied = await applyWorkerTaskResult(
    { engine } as unknown as ServeOptions,
    undefined,
    { operationId, attemptToken, status: 'completed', value },
    'test-worker',
  );
  if (!applied.ok) throw new Error(applied.reason);
}

describe('activityExecution.workflowTypes', () => {
  it('enqueues the named type and runs another on the host', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const engine = host.open(storage, { workflowTypes: ['model'] });

    const digest = await engine.start('digest', 'digest-input', { id: 'digest-1' });
    expect(await hostResult(storage, digest)).toBe('host:digest-input');
    expect(await tasks(storage)).toEqual([]);

    const model = await engine.start('model', 'model-input', { id: 'model-1' });
    const [task] = await waitForTasks(storage, 1);
    expect(task).toMatchObject({ state: 'queued', workflowId: 'model-1', input: 'model-input' });
    expect(host.ranOnHost).toEqual(['digest-input']);

    await answerAsWorker(engine, task!.operationId, 'worker answer');
    expect(await model.result()).toBe('worker answer');
    expect(host.ranOnHost).toEqual(['digest-input']);
  });

  it('enqueues every type when left out', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const engine = host.open(storage, {});
    await engine.start('digest', 'one', { id: 'digest-1' });
    await engine.start('model', 'two', { id: 'model-1' });

    const records = await waitForTasks(storage, 2);
    expect(records.map((record) => record.workflowType).toSorted()).toEqual(['digest', 'model']);
    expect(host.ranOnHost).toEqual([]);
  });

  it('keeps the list it was created with when the caller changes the array', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const workflowTypes = ['model'];
    const engine = host.open(storage, { workflowTypes });
    workflowTypes.push('digest');
    workflowTypes.shift();

    const digest = await engine.start('digest', 'one');
    expect(await hostResult(storage, digest)).toBe('host:one');
    await engine.start('model', 'two', { id: 'model-1' });
    const [task] = await waitForTasks(storage, 1);
    expect(task?.workflowType).toBe('model');
  });

  it('refuses an empty list and an empty name, with a broker of its own or not', () => {
    const broker: RemoteActivityBroker = { enqueue: async () => {} };
    for (const remote of [{}, { broker }]) {
      expect(() =>
        createHost().open(new MemoryStorage(), { ...remote, workflowTypes: [] }),
      ).toThrow('workflowTypes must name at least one workflow type');
      for (const name of ['', '  ']) {
        expect(() =>
          createHost().open(new MemoryStorage(), { ...remote, workflowTypes: ['model', name] }),
        ).toThrow('workflowTypes must not hold an empty name');
      }
    }
  });

  it('still bounds one attempt of a type that is not named by its own timeout', async () => {
    const waits = activity({
      name: 'waits',
      execute: async (_input: null, context?: ActivityContext): Promise<string> => {
        // Ends only when the per-attempt timeout aborts it.
        const { promise, resolve } = Promise.withResolvers<string>();
        context?.signal.addEventListener('abort', () => resolve('late'), { once: true });
        return promise;
      },
    });
    const storage = new MemoryStorage();
    const engine = new Engine({
      storage,
      activityExecution: { mode: 'remote', workflowTypes: ['model'] },
    });
    engines.push(engine);
    engine.register(
      workflow({ name: 'bounded' })
        .activities({ waits })
        .execute(async function* (context) {
          try {
            // A timeout counts as an option only beside another one.
            return yield* context.run(waits, null, { timeout: 5, queue: 'unused' });
          } catch (error) {
            return (error as Error).name;
          }
        }),
    );
    const handle = await engine.start('bounded', null);
    expect(await hostResult(storage, handle)).toBe('ActivityPerAttemptTimeoutError');
  });

  it('counts a run whose type this process has not recorded as remote', () => {
    const internals = {
      remoteActivityBroker: { enqueue: async () => {} },
      remoteActivityWorkflowTypes: new Set(['model']),
      workflowTypeByWorkflowId: new Map([['digest-1', { type: 'digest' }]]),
    } as unknown as EngineInternals;
    expect(runsActivitiesRemotely(internals, 'digest-1')).toBe(false);
    expect(runsActivitiesRemotely(internals, 'unrecorded')).toBe(true);
  });

  it('still reports a completed Activity of a type that is not named', async () => {
    const storage = new MemoryStorage();
    const engine = createHost().open(storage, { workflowTypes: ['model'] });
    const completed: string[] = [];
    engine.addEventListener(ActivityCompletedEvent.type, (event) => {
      completed.push(`${event.workflowId}:${event.activityName}`);
    });
    const digest = await engine.start('digest', 'one', { id: 'digest-1' });
    await hostResult(storage, digest);
    await waitUntil(() => completed.length > 0, { message: 'the completion event' });
    expect(completed).toEqual(['digest-1:answer']);
  });
});

describe('the queue of a remote task', () => {
  it("is the call's, on the first attempt and on a retry", async () => {
    const storage = new MemoryStorage();
    const engine = createHost().open(
      storage,
      { queue: 'engine-queue' },
      {
        queue: 'call-queue',
        // No backoff: `new Engine()` leaves its scheduler stopped, so a stored timer never fires.
        retry: { maxAttempts: 2, initialBackoff: 0, backoffMultiplier: 1, maxBackoff: 0 },
      },
    );
    await engine.start('model', 'one', { id: 'model-1' });
    const [first] = await waitForTasks(storage, 1);
    expect(first).toMatchObject({ queue: 'call-queue' });

    await engine.failAsyncActivity(first!.operationId, new Error('try again'));
    const both = await waitForTasks(storage, 2);
    expect(both.map((record) => record.operationId).toSorted()).toEqual([
      'async-act:v1:model-1:0:1',
      'async-act:v1:model-1:0:2',
    ]);
    expect(both.map((record) => record.queue)).toEqual(['call-queue', 'call-queue']);
  });

  it("is the call's when the queue is the only option", async () => {
    const storage = new MemoryStorage();
    const engine = createHost().open(storage, { queue: 'engine-queue' }, { queue: 'call-queue' });
    await engine.start('model', 'one');
    const [task] = await waitForTasks(storage, 1);
    expect(task).toMatchObject({ queue: 'call-queue' });
  });

  it("is the engine's without one, then default", async () => {
    const queues: unknown[] = [];
    for (const remote of [{ queue: 'engine-queue' }, {}]) {
      const storage = new MemoryStorage();
      await createHost().open(storage, remote).start('model', 'one');
      const [task] = await waitForTasks(storage, 1);
      queues.push(task?.queue);
    }
    expect(queues).toEqual(['engine-queue', 'default']);
  });
});

describe('a restart over the same storage', () => {
  const remote = { workflowTypes: ['model'] };

  it('enqueues a recovered workflow of the named type and runs another on the host', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const gate = activity({ name: 'gate', execute: async (input: string) => input });
    const register = (engine: Engine): void => {
      for (const name of ['model', 'digest']) {
        engine.register(
          workflow({ name })
            .activities({ gate })
            .execute(async function* (context, input: string) {
              yield* context.waitForSignal('go');
              const answered = yield* context.run(gate, input);
              host.ranOnHost.push(answered);
              return answered;
            }),
        );
      }
    };
    const open = (): Engine => {
      const engine = new Engine({ storage, activityExecution: { mode: 'remote', ...remote } });
      engines.push(engine);
      register(engine);
      return engine;
    };

    const before = open();
    await before.start('model', 'model-input', { id: 'model-1' });
    await before.start('digest', 'digest-input', { id: 'digest-1' });
    before[Symbol.dispose]();

    const after = open();
    await after.recoverAll();
    await after.signal('digest-1', 'go', null);
    await after.signal('model-1', 'go', null);
    expect(await hostResult(storage, after.getHandle('digest-1'))).toBe('digest-input');
    const [task] = await waitForTasks(storage, 1);
    expect(task).toMatchObject({ state: 'queued', workflowType: 'model', workflowId: 'model-1' });
    expect(host.ranOnHost).toEqual(['digest-input']);
  });

  it('enqueues once when the host stopped after the token and before the task', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    // The first engine stores its token and never gets to write the task.
    let asked = false;
    const stopped: RemoteActivityBroker = {
      enqueue: () => {
        asked = true;
        return new Promise<never>(() => {});
      },
    };
    const before = host.open(storage, { ...remote, broker: stopped });
    await before.start('model', 'one', { id: 'model-1' });
    await waitUntil(
      () => {
        if (host.ranOnHost.length > 0) {
          throw new Error('The Activity ran on the host instead of being enqueued');
        }
        return asked;
      },
      { message: 'the first engine to reach its enqueue' },
    );
    expect(await countKeys(storage, 'async-act:v1:model-1:')).toBe(1);
    expect(await tasks(storage)).toEqual([]);
    before[Symbol.dispose]();

    const after = host.open(storage, remote);
    await after.recoverAll();
    const [task] = await waitForTasks(storage, 1);
    await answerAsWorker(after, task!.operationId, 'worker answer');
    expect(await after.getHandle('model-1').result()).toBe('worker answer');
    expect(await tasks(storage)).toHaveLength(1);
    expect(host.ranOnHost).toEqual([]);
  });

  it('keeps the one task when the host stopped after it was enqueued', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const before = host.open(storage, remote);
    await before.start('model', 'one', { id: 'model-1' });
    const [enqueued] = await waitForTasks(storage, 1);
    const tokenKey = KEYS.asyncActivity('model-1', enqueued!.operationId);
    const storedToken = await storage.get(tokenKey);
    before[Symbol.dispose]();

    const after = host.open(storage, remote);
    await after.recoverAll();
    // Replaying the step stores its token again, under the operation ID of this run of it.
    await waitUntil(async () => !Bun.deepEquals(await storage.get(tokenKey), storedToken), {
      message: 'the recovered workflow to ask for its Activity again',
    });
    expect(await tasks(storage)).toEqual([enqueued!]);
    await answerAsWorker(after, enqueued!.operationId, 'worker answer');
    expect(await after.getHandle('model-1').result()).toBe('worker answer');
    expect(await tasks(storage)).toHaveLength(1);
    expect(host.ranOnHost).toEqual([]);
  });

  it('delivers once an answer that arrives while the workflow is being recovered', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const before = host.open(storage, remote);
    await before.start('model', 'one', { id: 'model-1' });
    const [task] = await waitForTasks(storage, 1);
    before[Symbol.dispose]();

    // The answer lands after recovery has loaded the pending token and before the workflow has
    // replayed as far as asking for it again.
    const after = host.open(storage, remote);
    const readAll = storage.get.bind(storage);
    let answered: Promise<void> | undefined;
    storage.get = async (key) => {
      if (answered === undefined && key === KEYS.checkpoint('model-1')) {
        answered = answerAsWorker(after, task!.operationId, 'worker answer');
        await answered;
      }
      return readAll(key);
    };
    await after.recoverAll();
    expect(answered).toBeDefined();
    expect(await after.getHandle('model-1').result()).toBe('worker answer');
    expect(await tasks(storage)).toHaveLength(1);
    expect(host.ranOnHost).toEqual([]);
  });

  it('enqueues one task when two engines on one store run the same step', async () => {
    const storage = new MemoryStorage();
    const host = createHost();
    const first = host.open(storage, remote);
    await first.start('model', 'one', { id: 'model-1' });
    await waitForTasks(storage, 1);

    // The second process recovers the workflow while the first still holds it.
    const second = host.open(storage, remote);
    await second.recoverAll();
    const [task, ...others] = await tasks(storage);
    expect(others).toEqual([]);
    await answerAsWorker(second, task!.operationId, 'worker answer');
    expect(await second.getHandle('model-1').result()).toBe('worker answer');
    expect(host.ranOnHost).toEqual([]);
  });
});
