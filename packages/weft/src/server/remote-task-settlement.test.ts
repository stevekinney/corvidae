/**
 * Every way a remote task can end, each told to the workflow parked on it exactly once, by the
 * running engine and by the one that recovers when the process died before telling it. Time is
 * moved, never waited for.
 *
 * A dead letter is not an end: a retry needs the workflow still parked, so it hears nothing until
 * the retried attempt ends.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { waitForCondition } from '@lostgradient/testing/fake-timers';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { bunServerHost } from '../bun-host.ts';
import { decodeRemoteTaskRecord } from '../core/task-ledger/task-ledger.ts';
import { activity, Engine, workflow } from '../index.ts';
import { buildWorkerManifest } from '../worker/options.ts';
import { serve } from './index.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

type Task = { operationId: string; attemptToken: string };
type Answer = { status: 'completed' | 'failed' | 'cancelled'; value?: string; error?: string };

/** The workflow's own retry of the activity, apart from the ledger's retry of a lapsed task. */
const workflowRetry = { maxAttempts: 2, initialBackoff: 0, backoffMultiplier: 1, maxBackoff: 0 };

/** An engine that runs `greeting` remotely; a second one on the same storage recovers it. */
function createEngine(storage: MemoryStorage, maxAttempts: number, retry?: typeof workflowRetry) {
  const engine = new Engine({
    storage,
    activityExecution: {
      mode: 'remote',
      queue: 'default',
      retryPolicy: { maxAttempts, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
    },
  });
  const greet = activity({
    name: 'greet',
    execute: async (input: string) => input,
    ...(retry === undefined ? {} : { retry }),
  });
  engine.register(
    workflow({ name: 'greeting' })
      .activities({ greet })
      .execute(async function* (context, input: string) {
        return yield* context.run(greet, input);
      }),
  );
  cleanups.push(() => engine[Symbol.asyncDispose]());
  return engine;
}

async function createHost(
  maxAttempts: number,
  delivery: 'live' | 'recovered',
  retry?: typeof workflowRetry,
) {
  const real = Date.now.bind(Date);
  let ahead = 0;
  const clock = spyOn(Date, 'now').mockImplementation(() => real() + ahead);
  cleanups.push(() => clock.mockRestore());

  const storage = new MemoryStorage();
  const engine = createEngine(storage, maxAttempts, retry);
  // Every time the running engine is told. A recovered run's process dies before any of them.
  let told = 0;
  const complete = engine.completeAsyncActivity.bind(engine);
  const fail = engine.failAsyncActivity.bind(engine);
  spyOn(engine, 'completeAsyncActivity').mockImplementation(async (token, result) => {
    told += 1;
    if (delivery === 'live') await complete(token, result);
  });
  spyOn(engine, 'failAsyncActivity').mockImplementation(async (token, error) => {
    told += 1;
    if (delivery === 'live') await fail(token, error);
  });

  const server = serve({ host: answeringHost, engine, port: 0, visibilityPollIntervalMs: 20 });
  cleanups.push(() => server[Symbol.asyncDispose]());
  const base = `http://localhost:${String(server.port)}`;
  const sessions = `${base}/api/v1/worker-sessions`;

  /** A worker speaking the raw protocol, so that the test decides what it answers and when. */
  async function register() {
    const response = await fetch(sessions, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        manifest: buildWorkerManifest({
          serverUrl: sessions,
          deploymentName: 'settlement',
          buildId: '1',
          workflows: {
            greeting: { name: 'greeting', activities: { greet: async (input) => input } },
          },
        }),
        concurrency: 1,
        queue: 'default',
      }),
    });
    const session = (await response.json()) as { sessionId: string; sessionToken: string };
    const headers = {
      'Weft-Worker-Session-Token': session.sessionToken,
      'Content-Type': 'application/json',
    };
    const url = `${sessions}/${session.sessionId}`;
    const poll = async (): Promise<Task | null> => {
      const answer = await fetch(`${url}/tasks?timeout=50`, { headers });
      return answer.status === 200 ? ((await answer.json()) as Task) : null;
    };
    return {
      poll,
      async take(): Promise<Task> {
        let task: Task | null = null;
        await waitForCondition(async () => (task = await poll()) !== null, { label: 'offered' });
        return task!;
      },
      async answer(task: Task, answer: Answer): Promise<number> {
        const posted = await fetch(`${url}/results`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            operationId: task.operationId,
            attemptToken: task.attemptToken,
            workerId: session.sessionId,
            ...answer,
          }),
        });
        return posted.status;
      },
    };
  }

  /** Where the one task stands in the durable ledger. */
  async function record() {
    for await (const [, value] of storage.scan('task-ledger:')) {
      return decodeRemoteTaskRecord(value);
    }
    return null;
  }

  const handle = await engine.start('greeting', 'long');

  return {
    storage,
    engine,
    server,
    register,
    record,
    handle,
    base,
    advance: (milliseconds: number) => (ahead += milliseconds),
    told: () => told,
    reaches: (state: string) =>
      waitForCondition(
        async () => {
          const current = await record();
          return current?.state === state;
        },
        { label: state },
      ),
    cancel: async () => {
      await waitForCondition(async () => (await record()) !== null, { label: 'dispatched' });
      return server.cancelTask((await record())!.operationId, 'operator');
    },
    /** A worker with the task, and the task. */
    async claim() {
      const worker = await register();
      return { worker, task: await worker.take() };
    },
  };
}

/** Answers 500 when a handler throws. Without this, Bun's own handler fails the test. */
const answeringHost: typeof bunServerHost = (options) =>
  bunServerHost({ ...options, error: () => new Response(null, { status: 500 }) } as typeof options);

type Host = Awaited<ReturnType<typeof createHost>>;

type Ending = {
  name: string;
  attempts?: number;
  end: (host: Host) => Promise<void>;
  hears: { value: string } | { error: string; category: 'application' | 'cancellation' };
};

type Batch = Parameters<MemoryStorage['conditionalBatch']>[1];

/** Whether a batch moves a task's record into `state`. */
function writesState(operations: Batch, state: string): boolean {
  return operations.some(
    (operation) =>
      operation.type === 'put' &&
      operation.key.startsWith('task-ledger:') &&
      decodeRemoteTaskRecord(operation.value)?.state === state,
  );
}

/** Fail every write of a terminal record until restored, which dead-letters a result. */
function refuseTerminalWrites(storage: MemoryStorage) {
  const write = storage.conditionalBatch.bind(storage);
  return spyOn(storage, 'conditionalBatch').mockImplementation(async (conditions, operations) =>
    writesState(operations, 'terminal') ? false : write(conditions, operations),
  );
}

const done: Answer = { status: 'completed', value: 'done' };
const boom: Answer = { status: 'failed', error: 'boom' };
const stopped: Answer = { status: 'cancelled', error: 'stopped' };
const operator = { error: 'operator', category: 'cancellation' } as const;

const endings: Ending[] = [
  {
    name: 'completed',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await worker.answer(task, done)).toBe(200);
    },
    hears: { value: 'done' },
  },
  {
    name: 'failed',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await worker.answer(task, boom)).toBe(200);
    },
    hears: { error: 'boom', category: 'application' },
  },
  {
    name: 'answered cancelled, with no cancellation requested',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await worker.answer(task, stopped)).toBe(200);
    },
    hears: { error: 'stopped', category: 'application' },
  },
  {
    name: 'cancelled while running, answered cancelled',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await host.cancel()).toBe(true);
      expect(await worker.answer(task, stopped)).toBe(200);
      expect(await worker.answer(task, stopped)).toBe(200);
    },
    hears: operator,
  },
  {
    name: 'cancelled while still queued',
    async end(host) {
      expect(await host.cancel()).toBe(true);
      const worker = await host.register();
      expect(await worker.poll()).toBeNull();
    },
    hears: operator,
  },
  {
    // The poll has taken the task off the queue and read it as queued; the cancellation commits
    // before the claim does, and the claim's precondition on the record then fails.
    name: 'cancelled while a poll is claiming it',
    async end(host) {
      const worker = await host.register();
      await host.reaches('queued');
      const write = host.storage.conditionalBatch.bind(host.storage);
      let cancelled: boolean | undefined;
      const claiming = spyOn(host.storage, 'conditionalBatch').mockImplementation(
        async (conditions, operations) => {
          if (writesState(operations, 'leased')) cancelled = await host.cancel();
          return write(conditions, operations);
        },
      );
      expect(await worker.poll()).toBeNull();
      claiming.mockRestore();
      expect(cancelled).toBe(true);
      expect(await worker.poll()).toBeNull();
    },
    hears: operator,
  },
  {
    name: 'cancellation, then a completed result',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await host.cancel()).toBe(true);
      expect(await worker.answer(task, done)).toBe(200);
      host.advance(600_000);
    },
    hears: { value: 'done' },
  },
  {
    name: 'a completed result, then cancellation',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await worker.answer(task, done)).toBe(200);
      expect(await host.cancel()).toBe(false);
      host.advance(600_000);
    },
    hears: { value: 'done' },
  },
  {
    name: 'cancellation, then a failed result',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await host.cancel()).toBe(true);
      expect(await worker.answer(task, boom)).toBe(200);
      host.advance(600_000);
    },
    // The worker's own error, as a cancellation: it was asked for, so nothing runs again.
    hears: { error: 'boom', category: 'cancellation' },
  },
  {
    name: 'a cancellation nobody answers, then a late answer',
    async end(host) {
      const { worker, task } = await host.claim();
      expect(await host.cancel()).toBe(true);
      host.advance(600_000);
      await host.reaches('terminal');
      // The session lapsed with the clock, so a fresh one posts the late answer.
      const later = await host.register();
      expect(await later.answer(task, done)).not.toBe(200);
      expect(await later.poll()).toBeNull();
      void worker;
    },
    hears: operator,
  },
  {
    name: 'the last attempt’s lease lapsing',
    attempts: 1,
    async end(host) {
      await host.claim();
      host.advance(61_000);
      await host.reaches('terminal');
    },
    hears: { error: 'exhausted all 1 retry attempts', category: 'application' },
  },
  {
    name: 'a dead letter, retried and then completed',
    async end(host) {
      const { worker, task } = await host.claim();
      const refused = refuseTerminalWrites(host.storage);
      expect(await worker.answer(task, done)).toBe(200);
      refused.mockRestore();
      const parked = await host.record();
      expect(parked?.state).toBe('deadLettered');
      expect(host.told()).toBe(0);
      const retried = await fetch(
        `${host.base}/api/v1/tasks/detail/${encodeURIComponent(task.operationId)}/dead-letter/retry`,
        { method: 'POST' },
      );
      expect(retried.status).toBe(200);
      const again = await worker.take();
      expect(await worker.answer(again, done)).toBe(200);
    },
    hears: { value: 'done' },
  },
];

/** What the workflow made of the task, as whoever awaits it sees it. */
async function heard(engine: Engine, workflowId: string) {
  const result = engine.getHandle(workflowId).result();
  try {
    return { value: await result };
  } catch (error) {
    const state = await engine.get(workflowId);
    return { error: (error as Error).message, category: state?.failureCategory };
  }
}

describe('a dead letter an operator clears', () => {
  it('tells the workflow nothing, and leaves it parked', async () => {
    const host = await createHost(3, 'live');
    const { worker, task } = await host.claim();
    const refused = refuseTerminalWrites(host.storage);
    expect(await worker.answer(task, done)).toBe(200);
    refused.mockRestore();

    const cleared = await fetch(
      `${host.base}/api/v1/tasks/diagnostics/dead-letter/${encodeURIComponent(task.operationId)}`,
      { method: 'DELETE' },
    );

    expect(cleared.status).toBe(200);
    expect(await host.record()).toBeNull();
    const parked = await host.engine.get(host.handle.id);
    expect(parked?.status).toBe('running');
    expect(host.told()).toBe(0);
  });
});

/** The process dies with the workflow still parked, and a new engine recovers it. */
async function recover(host: Host, attempts: number, retry?: typeof workflowRetry) {
  const parked = await host.engine.get(host.handle.id);
  expect(parked?.status).toBe('running');
  await host.server[Symbol.asyncDispose]();
  await host.engine[Symbol.asyncDispose]();
  const recovering = createEngine(host.storage, attempts, retry);
  await recovering.recoverAll();
  return recovering;
}

async function tasks(storage: MemoryStorage): Promise<number> {
  let count = 0;
  for await (const _record of storage.scan('task-ledger:')) count += 1;
  return count;
}

describe.each(['live', 'recovered'] as const)(
  'an activity with its own retry, told %s',
  (delivery) => {
    const cancelled = endings.filter(
      (ending) => 'category' in ending.hears && ending.hears.category === 'cancellation',
    );
    it.each(cancelled)('is not run again: $name', async ({ end, hears }) => {
      const host = await createHost(3, delivery, workflowRetry);
      const answer = delivery === 'live' ? heard(host.engine, host.handle.id) : null;

      await end(host);
      await host.reaches('terminal');
      const engine = answer === null ? await recover(host, 3, workflowRetry) : host.engine;

      await waitForCondition(
        async () => {
          if ((await tasks(host.storage)) > 1) return true;
          const state = await engine.get(host.handle.id);
          return state?.status !== 'running';
        },
        { label: 'the workflow ending, or a second task' },
      );
      expect(await tasks(host.storage)).toBe(1);
      expect(await (answer ?? heard(engine, host.handle.id))).toEqual(hears);
    });

    it('is run again when its worker answered cancelled unasked', async () => {
      const host = await createHost(3, delivery, workflowRetry);
      const answer = delivery === 'live' ? heard(host.engine, host.handle.id) : null;
      const { worker, task } = await host.claim();
      expect(await worker.answer(task, stopped)).toBe(200);
      const engine = answer === null ? await recover(host, 3, workflowRetry) : host.engine;
      await waitForCondition(async () => (await tasks(host.storage)) === 2, { label: 'retried' });

      // The recovered run has no server: serve its engine so that a worker can answer.
      if (delivery === 'live') {
        const again = await worker.take();
        expect(again.operationId).not.toBe(task.operationId);
        expect(await worker.answer(again, done)).toBe(200);
        expect(await answer).toEqual({ value: 'done' });
      } else {
        const state = await engine.get(host.handle.id);
        expect(state?.status).toBe('running');
      }
    });
  },
);

describe.each(['loses', 'throws'] as const)('a long-poll claim whose write %s', (failure) => {
  it.each(['fresh', 'lapsed'] as const)('offers the %s task again, to one worker', async (age) => {
    const host = await createHost(5, 'live');
    await host.reaches('queued');
    if (age === 'lapsed') {
      await host.claim();
      host.advance(61_000);
      await host.reaches('queued');
    }

    const write = host.storage.conditionalBatch.bind(host.storage);
    let failed = false;
    spyOn(host.storage, 'conditionalBatch').mockImplementation(async (conditions, operations) => {
      if (failed || !writesState(operations, 'leased')) return write(conditions, operations);
      failed = true;
      if (failure === 'throws') throw new Error('connection reset');
      return false;
    });
    const unlucky = await host.register();
    await waitForCondition(async () => (await unlucky.poll()) === null && failed, {
      label: 'the failed claim',
    });

    const next = await host.register();
    await next.take();
    const another = await host.register();
    expect(await another.poll()).toBeNull();
    const record = await host.record();
    expect(record?.state).toBe('leased');
  });
});

describe.each(['live', 'recovered'] as const)('a remote task ending, told %s', (delivery) => {
  it.each(endings)('$name', async ({ end, hears, attempts }) => {
    const allowed = attempts ?? 3;
    const host = await createHost(allowed, delivery);
    const answer = delivery === 'live' ? heard(host.engine, host.handle.id) : null;

    await end(host);
    await host.reaches('terminal');

    const outcome =
      answer === null ? await heard(await recover(host, allowed), host.handle.id) : await answer;

    expect(outcome).toEqual(
      'value' in hears
        ? hears
        : {
            error: hears.error === 'operator' ? 'operator' : expect.stringContaining(hears.error),
            category: hears.category,
          },
    );
    expect(host.told()).toBe(1);
  });
});
