/**
 * COR-2952 — `generateWorkflowId` names a run whose start names none: a plain start and every
 * schedule run. An id a start names is still used, and with no generator a run's id is a UUID.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';

import { settleInlineLaunches } from '../../testing/inline-launch-settle.test-support.ts';
import { Engine } from '../engine.ts';
import { workflow as defineWorkflow } from '../types.ts';

function engineWith(clock: { now: number }, generateWorkflowId?: () => string): Engine {
  const engine = new Engine({
    storage: new MemoryStorage(),
    getNow: () => clock.now,
    ...(generateWorkflowId === undefined ? {} : { generateWorkflowId }),
  });
  const definition = defineWorkflow({ name: 'echo' }).execute(async function* () {
    return 'done';
  });
  (engine.register as (workflow: typeof definition) => unknown)(definition);
  return engine;
}

describe('generateWorkflowId', () => {
  it('names a run that is started without an id, and leaves a named one alone', async () => {
    let count = 0;
    const engine = engineWith({ now: Date.UTC(2026, 0, 1) }, () => `generated-${String(++count)}`);
    const first = await engine.start('echo', null);
    const second = await engine.start('echo', null);
    const named = await engine.start('echo', null, { id: 'named' });
    expect([first.id, second.id, named.id]).toEqual(['generated-1', 'generated-2', 'named']);
    await settleInlineLaunches();
    engine[Symbol.dispose]();
  });

  it('names the run a schedule starts', async () => {
    const clock = { now: Date.UTC(2026, 0, 1, 0, 0, 0) };
    const engine = engineWith(clock, () => 'scheduled-run');
    const schedule = await engine.schedule('echo', null, '* * * * *');
    const { nextFireAt } = await schedule.describe();
    clock.now = nextFireAt ?? clock.now;
    await engine.scheduler.tick(clock.now);
    await settleInlineLaunches();
    const runs = await engine.list({});
    expect(runs.items.map((run) => run.id)).toEqual(['scheduled-run']);
    engine[Symbol.dispose]();
  });

  it('is a UUID without a generator', async () => {
    const engine = engineWith({ now: Date.UTC(2026, 0, 1) });
    const handle = await engine.start('echo', null);
    expect(handle.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    await settleInlineLaunches();
    engine[Symbol.dispose]();
  });
});

/** An engine whose `hold` workflow waits for a `release` signal, so its run stays live. */
function holdingEngine(generateWorkflowId?: () => string): Engine {
  const engine = new Engine({
    storage: new MemoryStorage(),
    ...(generateWorkflowId === undefined ? {} : { generateWorkflowId }),
  });
  const echo = defineWorkflow({ name: 'echo' }).execute(async function* (
    _ctx: WorkflowContext,
    input: unknown,
  ) {
    return input;
  });
  const hold = defineWorkflow({ name: 'hold' }).execute(async function* (ctx: WorkflowContext) {
    return yield* ctx.waitForSignal<string>('release');
  });
  (engine.register as (workflow: typeof echo) => unknown)(echo);
  (engine.register as (workflow: typeof hold) => unknown)(hold);
  return engine;
}

describe('generateWorkflowId names run-now and queued schedule runs', () => {
  it('uses the generator for a run-now start and for the run it queues behind it', async () => {
    let count = 0;
    const engine = holdingEngine(() => `run-${String(++count)}`);
    await engine.schedule('hold', null, '0 9 * * *', { id: 'daily', overlap: 'queue' });
    const first = await engine.triggerSchedule('daily');
    await settleInlineLaunches();
    const second = await engine.triggerSchedule('daily');
    expect(first).toEqual({ outcome: 'started', workflowId: 'run-1' });
    expect(second).toEqual({ outcome: 'queued', workflowId: 'run-2' });
    engine[Symbol.dispose]();
  });
});
