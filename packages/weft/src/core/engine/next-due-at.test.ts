import { describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Engine, ENGINE_WAIT_FOR_SIGNAL_WAITER_FOR_TESTING } from '../engine.ts';
import { activity, workflow, type AnyWorkflowDefinition } from '../types.ts';

const HOUR = 3_600_000;
const TERMINAL_CLEANUP_DELAY = 60_000;

/** A clock the test moves by hand, so a due time is an exact number and never a race. */
function createClock(start = 1_700_000_000_000) {
  let now = start;
  return {
    now: () => now,
    set(value: number) {
      now = value;
    },
  };
}

const sleeper = workflow({ name: 'sleeper' }).execute(async function* (ctx) {
  yield* ctx.sleep('1h');
  return 'awake';
});

const signaller = workflow({ name: 'signaller' }).execute(async function* (ctx) {
  return yield* ctx.waitForSignal<string>('go');
});

const conditionWaiter = workflow({ name: 'conditionWaiter' }).execute(async function* (ctx) {
  const met = yield* ctx.waitUntil(() => false, '1h');
  return met ? 'met' : 'timed-out';
});

const ticker = workflow({ name: 'ticker' }).execute(async function* () {
  yield* [];
  return 'tick';
});

const retained = workflow({ name: 'retained', retention: { completed: '1h' } }).execute(
  async function* () {
    yield* [];
    return 'kept';
  },
);

function createRetrier() {
  let attempts = 0;
  const flaky = activity({
    name: 'flaky',
    retry: { maxAttempts: 2, initialBackoff: HOUR, backoffMultiplier: 1, maxBackoff: HOUR },
    execute: async (input: string) => {
      attempts += 1;
      if (attempts < 2) throw new Error('transient');
      return `recovered ${input}`;
    },
  });
  const retrier = workflow({ name: 'retrier' })
    .activities({ flaky })
    .execute(async function* (ctx, input: string) {
      return yield* ctx.run(flaky, input);
    });
  return { retrier, attempts: () => attempts };
}

async function createManualEngine<TWorkflows extends Record<string, AnyWorkflowDefinition>>(
  clock: ReturnType<typeof createClock>,
  workflows: TWorkflows,
) {
  const storage = new MemoryStorage();
  const engine = await Engine.create({
    storage,
    backgroundTasks: 'manual',
    startScheduler: false,
    getNow: clock.now,
    workflows,
  });
  return {
    engine,
    storage,
    async [Symbol.asyncDispose]() {
      await engine[Symbol.asyncDispose]();
      storage[Symbol.dispose]();
    },
  };
}

/** Maintenance at `time`, with the engine's clock moved there first, as an alarm firing then would. */
async function maintainAt(
  engine: { runMaintenance(now?: number): Promise<void> },
  clock: ReturnType<typeof createClock>,
  time: number,
): Promise<void> {
  clock.set(time);
  await engine.runMaintenance(time);
}

async function statusOf(engine: Pick<Engine, 'get'>, id: string): Promise<string | undefined> {
  const state = await engine.get(id);
  return state?.status;
}

async function runCount(
  engine: Pick<Engine, 'list'>,
  filter: Parameters<Engine['list']>[0],
): Promise<number> {
  const page = await engine.list(filter);
  return page.items.length;
}

/** Wait until the engine reports `expected`, which a run needs a few turns to write. */
async function waitForDueAt(
  engine: { nextDueAt(): Promise<number | undefined> },
  expected: number | undefined,
): Promise<void> {
  await waitUntil(async () => (await engine.nextDueAt()) === expected, {
    message: `nextDueAt() to report ${expected}`,
  });
}

describe('engine.nextDueAt()', () => {
  it('is undefined when idle, due while a start has not written its timer, then the timer, then undefined again', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { sleeper });
    const { engine } = host;
    expect(await engine.nextDueAt()).toBeUndefined();

    const start = clock.now();
    await engine.start('sleeper', undefined);
    // No wait: the run's first turn has not written its timer, so the answer must not be
    // `undefined`, which would tell a host to delete its alarm and strand the run.
    expect(await engine.nextDueAt()).toBeLessThanOrEqual(start);

    await waitForDueAt(engine, start + HOUR);
    await maintainAt(engine, clock, start + HOUR);
    await waitUntil(async () => (await runCount(engine, { status: ['completed'] })) === 1, {
      message: 'the sleeper to complete',
    });

    expect(await engine.nextDueAt()).toBeUndefined();
  });

  it('reports the deferred terminal cleanup of a run something awaited, due a minute after it ends', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { signaller });
    const { engine } = host;
    const handle = await engine.start('signaller', undefined);
    await waitForDueAt(engine, undefined);
    await engine.signal(handle.id, 'go', 'payload');
    expect(await handle.result()).toBe('payload');

    const cleanupAt = clock.now() + TERMINAL_CLEANUP_DELAY;
    expect(await engine.nextDueAt()).toBe(cleanupAt);
    await maintainAt(engine, clock, cleanupAt);
    expect(await engine.nextDueAt()).toBeUndefined();
  });

  it('is due now while an activity runs ahead of a sleep, and reports the sleep once it is written', async () => {
    const clock = createClock();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow = activity({
      name: 'slow',
      idempotent: true,
      execute: async () => {
        started.resolve();
        await release.promise;
        return 'done';
      },
    });
    const worker = workflow({ name: 'worker' })
      .activities({ slow })
      .execute(async function* (ctx) {
        yield* ctx.run(slow, undefined);
        yield* ctx.sleep('1h');
        return 'finished';
      });
    await using host = await createManualEngine(clock, { worker });
    const { engine } = host;
    const start = clock.now();
    await engine.start('worker', undefined);
    await started.promise;
    // The activity is still running, so nothing durable says when the run next needs the host.
    expect(await engine.nextDueAt()).toBe(start);

    release.resolve();
    await waitForDueAt(engine, start + HOUR);
  });

  it('is due now while an activity races a signal wait, and reports the sleep once the activity wins', async () => {
    const clock = createClock();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow = activity({
      name: 'slow',
      idempotent: true,
      execute: async () => {
        started.resolve();
        await release.promise;
        return 'done';
      },
    });
    const racer = workflow({ name: 'racer' })
      .activities({ slow })
      .execute(async function* (ctx) {
        yield* ctx.race([ctx.run(slow, undefined), ctx.waitForSignal<string>('stop')]);
        yield* ctx.sleep('1h');
        return 'finished';
      });
    await using host = await createManualEngine(clock, { racer });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('racer', undefined);
    await started.promise;
    await engine[ENGINE_WAIT_FOR_SIGNAL_WAITER_FOR_TESTING](handle.id);
    // The signal branch has registered its waiter, but the activity branch is still running: a
    // host that deleted its alarm now would never wake for the sleep the activity leads to.
    expect(await engine.nextDueAt()).toBe(start);

    release.resolve();
    await waitForDueAt(engine, start + HOUR);
  });

  it('reports a workflow timer, and runMaintenance() at that time wakes the run', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { sleeper });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('sleeper', undefined);
    await waitForDueAt(engine, start + HOUR);

    await maintainAt(engine, clock, start + HOUR - 1);
    expect(await statusOf(engine, handle.id)).toBe('running');

    await maintainAt(engine, clock, start + HOUR);
    expect(await handle.result()).toBe('awake');
  });

  it('reports the execution deadline of a run parked on a signal, and runMaintenance() times it out', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { signaller });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('signaller', undefined, { executionTimeout: '1h' });
    await waitForDueAt(engine, start + HOUR);

    await maintainAt(engine, clock, start + HOUR);
    await waitUntil(async () => (await statusOf(engine, handle.id)) === 'timed-out', {
      message: 'the signal wait to time out at its deadline',
    });
  });

  it('reports the deadline of a condition wait with a timeout, and runMaintenance() times it out', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { conditionWaiter });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('conditionWaiter', undefined);
    await waitForDueAt(engine, start + HOUR);
    expect(await statusOf(engine, handle.id)).toBe('running');

    await maintainAt(engine, clock, start + HOUR);
    expect(await handle.result()).toBe('timed-out');
  });

  it('reports a parked signal wait with no timeout as having nothing due', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { signaller });
    const { engine } = host;
    await engine.start('signaller', undefined);
    await waitForDueAt(engine, undefined);
  });

  it('reports an active schedule with no open run at its next fire, and runMaintenance() starts the run', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { ticker });
    const { engine } = host;
    const schedule = await engine.schedule('ticker', null, { every: '1h' });
    const schedules = await engine.listSchedules({ status: 'active' });
    const nextFireAt = clock.now() + HOUR;
    expect(schedules.items[0]?.nextFireAt).toBe(nextFireAt);
    expect(await engine.nextDueAt()).toBe(nextFireAt);

    await maintainAt(engine, clock, nextFireAt);
    await waitUntil(async () => (await runCount(engine, { type: 'ticker' })) > 0, {
      message: `the schedule ${schedule.id} to start a run`,
    });
  });

  it('reports a delayed start at its start time, and runMaintenance() starts the run', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { ticker });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('ticker', null, { startAfter: '1h' });
    expect(await engine.nextDueAt()).toBe(start + HOUR);
    expect(await statusOf(engine, handle.id)).toBe('pending');

    await maintainAt(engine, clock, start + HOUR);
    expect(await handle.result()).toBe('tick');
  });

  it('reports a retry backoff at its wake time, and runMaintenance() runs the next attempt', async () => {
    const clock = createClock();
    const { retrier, attempts } = createRetrier();
    await using host = await createManualEngine(clock, { retrier });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('retrier', 'x');
    await waitForDueAt(engine, start + HOUR);
    expect(attempts()).toBe(1);

    await maintainAt(engine, clock, start + HOUR);
    expect(await handle.result()).toBe('recovered x');
    expect(attempts()).toBe(2);
  });

  it('reports a retention sweep at the deadline of a retained run, and runMaintenance() purges it', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { retained });
    const { engine } = host;
    const start = clock.now();
    const handle = await engine.start('retained', undefined);
    expect(await handle.result()).toBe('kept');
    const completedAt = start;
    expect(await statusOf(engine, handle.id)).toBe('completed');

    expect(await engine.nextDueAt()).toBe(completedAt + HOUR);

    await maintainAt(engine, clock, completedAt + HOUR - 1);
    expect(await engine.get(handle.id)).not.toBeNull();
    await maintainAt(engine, clock, completedAt + HOUR);
    expect(await engine.get(handle.id)).toBeNull();
    expect(await engine.nextDueAt()).toBeUndefined();
  });

  it('reports no retention due for a terminal run no policy covers', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { ticker, retained });
    const { engine } = host;
    // `ticker` has no retention window, and `retained` has one, so the sweep runs but covers
    // nothing here: a deadline from the oldest run alone would sit in the past forever.
    const handle = await engine.start('ticker', null);
    expect(await handle.result()).toBe('tick');
    await maintainAt(engine, clock, clock.now() + TERMINAL_CLEANUP_DELAY);
    expect(await engine.nextDueAt()).toBeUndefined();
    await maintainAt(engine, clock, clock.now() + 24 * HOUR);
    expect(await engine.nextDueAt()).toBeUndefined();
  });

  it('skips a malformed timer key, which the next tick removes', async () => {
    const clock = createClock();
    await using host = await createManualEngine(clock, { sleeper });
    const { engine, storage } = host;
    await storage.put('wf-deadline:not-a-time:broken', new Uint8Array([0]));
    expect(await engine.nextDueAt()).toBeUndefined();
  });
});
