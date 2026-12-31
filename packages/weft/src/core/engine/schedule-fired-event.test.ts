import { afterEach, describe, expect, it } from 'bun:test';

import {
  type BatchOperation,
  type ConditionalBatchCondition,
  MemoryStorage,
} from '@lostgradient/storage';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { KEYS } from '../../storage/keys.ts';
import { settleInlineLaunches } from '../../testing/inline-launch-settle.test-support.ts';
import { Engine } from '../engine.ts';
import { ScheduleFiredEvent } from '../events.ts';
import type { ScheduleSummary, WorkflowContext } from '../types.ts';
import {
  MINUTE,
  START,
  createEngine,
  registerWorkflow,
  releaseRunningWorkflows,
  requireNextFireAt,
  tickEngine,
  tickToNextFire,
} from './schedule.test-support.ts';

type FiredRecord = {
  scheduleId: string;
  workflowId: string;
  firedAt: number;
  occurrence: number | undefined;
};

function recordFiredEvents(engine: Engine): FiredRecord[] {
  const fired: FiredRecord[] = [];
  engine.addEventListener('schedule:fired', (event: Event) => {
    const e = event as ScheduleFiredEvent;
    fired.push({
      scheduleId: e.scheduleId,
      workflowId: e.workflowId,
      firedAt: e.firedAt,
      occurrence: e.occurrence,
    });
  });
  return fired;
}

describe('schedule:fired event', () => {
  let engine: Engine;

  afterEach(() => {
    engine[Symbol.dispose]();
  });

  it('fires once per interval occurrence with the scheduled grid timestamp', async () => {
    const clock = { now: START };
    engine = createEngine(clock);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-interval', async function* () {
      return 'done';
    });

    const handle = await engine.schedule('fired-interval', null, { every: '5m' }, { id: 'iv' });
    await tickToNextFire(engine, clock, handle);
    await tickToNextFire(engine, clock, handle);

    expect(fired).toHaveLength(2);
    expect(fired[0]).toMatchObject({ scheduleId: 'iv', occurrence: START + 5 * MINUTE });
    expect(fired[1]).toMatchObject({ scheduleId: 'iv', occurrence: START + 10 * MINUTE });
    // firedAt is the engine's injected clock at launch (the tick time).
    expect(fired[0]!.firedAt).toBe(START + 5 * MINUTE);
    // The reported workflowId is a real, listable run.
    const states = await Promise.all(fired.map((f) => engine.get(f.workflowId)));
    expect(states.every((state) => state !== null)).toBe(true);
  });

  it('fires for a cron occurrence with the due grid timestamp', async () => {
    const clock = { now: START };
    engine = createEngine(clock);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-cron', async function* () {
      return 'done';
    });

    // Every hour on the hour.
    const handle = await engine.schedule('fired-cron', null, '0 * * * *', { id: 'cr' });
    await tickToNextFire(engine, clock, handle);

    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ scheduleId: 'cr', occurrence: START + 60 * MINUTE });
  });

  it('fires for every occurrence under the allow overlap policy', async () => {
    const clock = { now: START };
    engine = createEngine(clock);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-allow', async function* (ctx: WorkflowContext) {
      yield* ctx.waitForSignal('release');
      return 'released';
    });

    const handle = await engine.schedule(
      'fired-allow',
      null,
      { every: '1m' },
      { id: 'allow', overlap: 'allow' },
    );

    await tickToNextFire(engine, clock, handle);
    await tickToNextFire(engine, clock, handle);

    // Two overlapping runs launched → two fires.
    expect(fired).toHaveLength(2);
    expect(new Set(fired.map((f) => f.workflowId)).size).toBe(2);
    await releaseRunningWorkflows(engine);
  });

  it('does NOT fire at queue-time under skip while a run is active, and fires only the launched run', async () => {
    const clock = { now: START };
    engine = createEngine(clock);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-skip', async function* (ctx: WorkflowContext) {
      yield* ctx.waitForSignal('release');
      return 'released';
    });

    const handle = await engine.schedule(
      'fired-skip',
      null,
      { every: '1m' },
      { id: 'skip', overlap: 'skip' },
    );

    await tickToNextFire(engine, clock, handle);
    expect(fired).toHaveLength(1); // first occurrence launched
    // Second boundary while the first run is blocked → skip launches nothing.
    await tickToNextFire(engine, clock, handle);
    expect(fired).toHaveLength(1); // still one — the skipped occurrence did not fire

    await releaseRunningWorkflows(engine);
  });

  it('does NOT fire at queue-time under queue, but preserves the occurrence when the run drains', async () => {
    const clock = { now: START };
    engine = createEngine(clock);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-queue', async function* (ctx: WorkflowContext) {
      yield* ctx.waitForSignal('release');
      return 'released';
    });

    const handle = await engine.schedule(
      'fired-queue',
      null,
      { every: '1m' },
      { id: 'queue', overlap: 'queue' },
    );

    // First occurrence launches.
    await tickToNextFire(engine, clock, handle);
    expect(fired).toHaveLength(1);
    expect(fired[0]!.occurrence).toBe(START + MINUTE);

    // Second occurrence fires while the first run is active → queued, not launched.
    await tickToNextFire(engine, clock, handle);
    expect(fired).toHaveLength(1);

    // Release the active run; the queued occurrence now drains and launches.
    await releaseRunningWorkflows(engine);
    expect(fired).toHaveLength(2);
    expect(fired[1]!.occurrence).toBe(START + 2 * MINUTE);
    expect(fired[1]!.workflowId).not.toBe(fired[0]!.workflowId);

    await releaseRunningWorkflows(engine);
  });

  it('fires for the replacement run under the cancel-running overlap policy', async () => {
    const clock = { now: START };
    engine = createEngine(clock);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-cancel', async function* (ctx: WorkflowContext) {
      yield* ctx.waitForSignal('release');
      return 'released';
    });

    const handle = await engine.schedule(
      'fired-cancel',
      null,
      { every: '1m' },
      { id: 'cancel', overlap: 'cancel-running' },
    );

    await tickToNextFire(engine, clock, handle);
    expect(fired).toHaveLength(1);
    // Second boundary cancels the first run and launches a replacement → fires again.
    await tickToNextFire(engine, clock, handle);
    expect(fired).toHaveLength(2);
    expect(fired[1]!.workflowId).not.toBe(fired[0]!.workflowId);
    expect(fired[1]!.occurrence).toBe(START + 2 * MINUTE);

    await releaseRunningWorkflows(engine);
  });

  it('fires once per launched occurrence during backfill catch-up on recovery', async () => {
    const storage = new MemoryStorage();
    const clock = { now: START };

    const firstEngine = createEngine(clock, storage);
    registerWorkflow(firstEngine, 'fired-backfill', async function* (_ctx, input: string) {
      return input;
    });
    const handle = await firstEngine.schedule(
      'fired-backfill',
      'catch-up',
      { every: '1m' },
      { id: 'backfill', backfill: true, overlap: 'allow' },
    );
    const created = await handle.describe();
    firstEngine[Symbol.dispose]();

    // Recover and jump three intervals forward in one tick.
    engine = createEngine(clock, storage);
    const fired = recordFiredEvents(engine);
    registerWorkflow(engine, 'fired-backfill', async function* (_ctx, input: string) {
      return input;
    });

    await tickEngine(engine, clock, START + 3 * MINUTE);

    // Three backfilled occurrences launched → three fires, each with its grid timestamp.
    expect(fired).toHaveLength(3);
    expect(fired.map((f) => f.occurrence)).toEqual([
      START + MINUTE,
      START + 2 * MINUTE,
      START + 3 * MINUTE,
    ]);
    // firedAt is the catch-up launch time (the recovery tick), distinct from each
    // occurrence's original grid slot — the precise reason both fields exist.
    expect(fired.map((f) => f.firedAt)).toEqual([
      START + 3 * MINUTE,
      START + 3 * MINUTE,
      START + 3 * MINUTE,
    ]);
    expect(created.id).toBe('backfill');
  });

  it('fires schedule:fired before workflow:failed when services are unavailable', async () => {
    const clock = { now: START };
    // The run is recorded, so the occurrence fired, and then fails before it begins, because its
    // resolver reports services unavailable. schedule:fired must precede workflow:failed.
    engine = new Engine({
      storage: new MemoryStorage(),
      getNow: () => clock.now,
      resolveWorkflowServices: () => ({ status: 'unavailable' as const, reason: 'no config' }),
    });
    const order: string[] = [];
    engine.addEventListener('schedule:fired', () => order.push('fired'));
    engine.addEventListener('workflow:failed', () => order.push('failed'));
    registerWorkflow(engine, 'fired-services', async function* () {
      return 'done';
    });

    const handle = await engine.schedule('fired-services', null, { every: '1m' }, { id: 'svc' });
    await tickToNextFire(engine, clock, handle);

    expect(order).toEqual(['fired', 'failed']);
  });

  for (const refusal of ['is stored', 'cannot be stored'] as const) {
    it(`runs no step when services are unavailable and the failure ${refusal}, on storage that takes its time`, async () => {
      const clock = { now: START };
      let refusedRun: string | undefined;
      let answers = refusal === 'is stored';
      // Every write after the resolver's answer lands only once each queued launch has had its turn,
      // as it does on storage across a network.
      class UnhurriedStorage extends MemoryStorage {
        async #settle(operations: BatchOperation[]): Promise<void> {
          if (refusedRun === undefined) return;
          await settleInlineLaunches();
          const record = KEYS.workflow(refusedRun);
          if (!answers && operations.some(({ key }) => key === record)) {
            throw new Error('the storage is not answering');
          }
        }
        override async batch(operations: BatchOperation[]): Promise<void> {
          await this.#settle(operations);
          return super.batch(operations);
        }
        override async conditionalBatch(
          conditions: ConditionalBatchCondition[],
          operations: BatchOperation[],
        ): Promise<boolean> {
          await this.#settle(operations);
          return super.conditionalBatch(conditions, operations);
        }
      }
      const storage = new UnhurriedStorage();
      const options = {
        storage,
        getNow: () => clock.now,
        resolveWorkflowServices: ({ workflowId }: { workflowId: string }) => {
          refusedRun = workflowId;
          return { status: 'unavailable' as const, reason: 'no configuration' };
        },
      };
      engine = new Engine(options);
      const steps: string[] = [];
      const order: string[] = [];
      let runId: string | undefined;
      engine.addEventListener('schedule:fired', (event) => {
        runId = event.workflowId;
        order.push('fired');
      });
      engine.addEventListener('workflow:failed', () => order.push('failed'));
      registerWorkflow(engine, 'fired-refused', async function* () {
        steps.push('ran');
        return 'done';
      });

      const handle = await engine.schedule('fired-refused', null, { every: '1m' }, { id: 'svc' });
      await tickToNextFire(engine, clock, handle);
      await settleInlineLaunches();

      expect(steps).toEqual([]);
      const state = await engine.get(runId!);
      if (refusal === 'is stored') {
        expect(order).toEqual(['fired', 'failed']);
        expect(state?.status).toBe('failed');
        expect(state?.error).toContain('no configuration');
      } else {
        // The run waits as it was committed, and the next engine fails it.
        expect(order).toEqual(['fired']);
        expect(state?.status).toBe('running');
        await engine[Symbol.asyncDispose]();
        answers = true;
        engine = new Engine(options);
        registerWorkflow(engine, 'fired-refused', async function* () {
          steps.push('ran');
          return 'done';
        });
        await engine.recoverAll();
        await settleInlineLaunches();
        const recovered = await engine.get(runId!);
        expect(recovered?.status).toBe('failed');
        expect(steps).toEqual([]);
      }
    });
  }
});

describe('schedule test support', () => {
  it('requires a next fire time before ticking', () => {
    expect(() =>
      requireNextFireAt({
        id: 'no-next-fire',
        nextFireAt: null,
      } as ScheduleSummary),
    ).toThrow('Schedule "no-next-fire" does not have a next fire time');
  });

  it('rejects tickToNextFire when the schedule handle no longer describes a schedule', async () => {
    const clock = { now: START };
    using engine = createEngine(clock);

    expect(
      await throwingRejectionOf(
        tickToNextFire(engine, clock, {
          describe: async () => null,
        }),
      ),
    ).toThrow('Schedule no longer exists');
  });
});
