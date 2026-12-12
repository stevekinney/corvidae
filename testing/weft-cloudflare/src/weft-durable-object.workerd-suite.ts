import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { KEYS, PersistedDataCorruptError } from '@lostgradient/weft';
import { evictDurableObject, runInDurableObject } from '@lostgradient/workerd-testing/runtime';

import type {
  Configuration,
  CrashEngineHost,
  CrashWorkflowType,
  Damage,
  Deployment,
} from './weft-durable-object-crash.workerd-fixture.ts';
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
  const binding = name.startsWith('maintenance-')
    ? 'MAINTENANCE_HOST'
    : name.startsWith('crash-')
      ? 'CRASH_HOST'
      : 'ENGINE_HOST';
  const namespace = env[binding] as Namespace;
  return namespace.get(namespace.idFromName(name));
}

function inHost<Result>(name: string, callback: (host: EngineHost) => Result | Promise<Result>) {
  return runInDurableObject<EngineHost, Result>(stubOf(name), (host) => callback(host));
}

function inCrashHost<Result>(
  name: string,
  callback: (host: CrashEngineHost) => Result | Promise<Result>,
) {
  return runInDurableObject<CrashEngineHost, Result>(stubOf(name), (host) => callback(host));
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
function parkedOnSignal(name: string, id: string, signal = 'go') {
  return waitUntil(
    async () => {
      const state = await inHost(name, (host) => host.engine.get(id));
      return state?.waitingForSignals?.includes(signal) === true;
    },
    { message: `workflow ${id} to wait for its ${signal} signal` },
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

describe('the alarm is set for when the engine next has work due', () => {
  const HOUR = 3_600_000;

  test('a run parked on a one-hour timer holds an alarm for the timer, not within the next second', async () => {
    const name = freshName();
    const startedAt = Date.now();
    const id = await begin(name, 'sleeper', '1h');
    // The alarm the start arms covers the first turn; once the run has parked, the alarm moves to
    // the timer's due time.
    await waitUntil(
      async () => {
        const [alarm, dueAt] = await inHost(name, async (host) => [
          await host.armedAlarm(),
          await host.engine.nextDueAt(),
        ]);
        return alarm !== null && alarm === dueAt && alarm >= startedAt + HOUR;
      },
      { message: `the alarm of workflow ${id} to move to its one-hour timer` },
    );
    const [alarm, dueAt] = await inHost(name, async (host) => [
      await host.armedAlarm(),
      await host.engine.nextDueAt(),
    ]);
    expect(alarm).toBe(dueAt ?? null);
    expect((alarm ?? 0) - Date.now()).toBeGreaterThan(HOUR - 60_000);
    expect(await statusOf(name, id)).toBe('running');
  });

  test('a run parked on a signal with no timeout holds no alarm', async () => {
    const name = freshName();
    const id = await begin(name, 'signaller', null);
    await parkedOnSignal(name, id);
    await waitUntil(async () => (await inHost(name, (host) => host.armedAlarm())) === null, {
      message: `the alarm of workflow ${id} to be deleted once it parked on its signal`,
    });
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

const RUN = 'kill-point-run';

/**
 * Accept a run of `type` on a fresh object, armed as `configuration` says. The run starts one
 * second later, from the object's alarm, so the request that accepted it has long returned when
 * the object crashes.
 */
async function launchOnCrashObject(
  type: CrashWorkflowType,
  configuration: Configuration,
): Promise<string> {
  const name = freshName('crash');
  await inCrashHost(name, async (host) => {
    host.configure(configuration);
    await host.launch(type, RUN, '1s');
  });
  return name;
}

/** Wait until the armed point was reached and the object aborted. */
function crashed(name: string) {
  return waitUntil(() => inCrashHost(name, (host) => host.fired()), {
    message: `${name} to reach its kill point`,
  });
}

/**
 * Let the next instance recover what the crashed one left, as a restarted host does: the held
 * instance arms the alarm for the open runs and is reset, and the instance the runtime builds next
 * recovers them in its constructor.
 */
async function recoverAfterCrash(name: string) {
  await inCrashHost(name, (host) => host.release());
  await evictDurableObject(stubOf(name));
}

function crashReached(name: string, status: string) {
  return waitUntil(async () => (await statusOf(name, RUN)) === status, {
    message: `${name} to reach ${status} through the object's alarm`,
  });
}

function crashResult(name: string) {
  return inCrashHost(name, (host) => host.engine.getHandle(RUN).result());
}

type Baseline = { result: unknown; effects: Record<string, number> };
const baselines = new Map<CrashWorkflowType, Promise<Baseline>>();

/** The result and effects of a run no crash interrupted, which every crashed run is compared with. */
function uninterrupted(type: CrashWorkflowType): Promise<Baseline> {
  const known = baselines.get(type);
  if (known !== undefined) return known;
  const baseline = (async () => {
    const name = await launchOnCrashObject(type, {});
    await crashReached(name, 'completed');
    return {
      result: await crashResult(name),
      effects: await inCrashHost(name, (host) => host.effects()),
    };
  })();
  baselines.set(type, baseline);
  return baseline;
}

describe('a crash at a kill point of a checkpoint commit', () => {
  test('an unkeyed activity whose result never persisted runs exactly once more', async () => {
    const baseline = await uninterrupted('kill-steps');
    const name = await launchOnCrashObject('kill-steps', { point: 'after-effect', step: 2 });
    await crashed(name);
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({ 'step-1': 1, 'step-2': 1 });

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // Nothing recorded the effect, so the activity ran exactly once more.
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({
      ...baseline.effects,
      'step-2': 2,
    });
  });

  test('a crash before the step batch is written resumes from the previous checkpoint', async () => {
    const baseline = await uninterrupted('kill-steps');
    const name = await launchOnCrashObject('kill-steps', { point: 'before-batch', step: 2 });
    await crashed(name);
    // The checkpoint of step 2 carries the first activity's result. The activity ran; the
    // checkpoint never reached the object's SQLite.
    expect(await inCrashHost(name, (host) => host.stored(RUN))).toEqual({
      checkpointStep: 1,
      historySteps: [1],
    });
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({ 'step-1': 1 });

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // Resumed from the checkpoint of step 1: the activity whose result was lost runs again, and no
    // other activity does.
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({
      ...baseline.effects,
      'step-1': 2,
    });
  });

  test('a crash once the batch is durable re-executes no step, and a later commit prunes the history', async () => {
    const baseline = await uninterrupted('kill-steps');
    const name = await launchOnCrashObject('kill-steps', { point: 'after-batch', step: 3 });
    await crashed(name);
    // Step 3 is durable; the prune the commit would have run next is not.
    expect(await inCrashHost(name, (host) => host.stored(RUN))).toEqual({
      checkpointStep: 3,
      historySteps: [1, 2, 3],
    });
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({ 'step-1': 1, 'step-2': 1 });

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // No activity ran twice, and the later commits left exactly the two history entries the limit
    // asks for, the missed prune's included.
    expect(await inCrashHost(name, (host) => host.effects())).toEqual(baseline.effects);
    const converged = await inCrashHost(name, (host) => host.stored(RUN));
    const lastStep = converged?.checkpointStep ?? 0;
    expect(converged?.historySteps).toEqual([lastStep - 1, lastStep]);
  });

  test('a crash inside the storage transaction leaves no part of the step visible', async () => {
    const baseline = await uninterrupted('kill-steps');
    const name = await launchOnCrashObject('kill-steps', { point: 'in-transaction', step: 3 });
    await crashed(name);
    // Part of the batch was written when the object was aborted, ...
    const written = await inCrashHost(name, (host) => host.insideWritten());
    expect(written?.length).toBeGreaterThan(0);
    // ...and none of it is there afterwards: the object holds the previous checkpoint and no
    // history entry for the lost step.
    expect(await inCrashHost(name, (host) => host.rowsPresent(written ?? []))).toEqual([]);
    expect(await inCrashHost(name, (host) => host.stored(RUN))).toEqual({
      checkpointStep: 2,
      historySteps: [1, 2],
    });
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({ 'step-1': 1, 'step-2': 1 });

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // The checkpoint of step 3 carried the second activity's result, so that activity runs again.
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({
      ...baseline.effects,
      'step-2': 2,
    });
    const finished = await inCrashHost(name, (host) => host.stored(RUN));
    expect(finished?.historySteps).toEqual(
      Array.from({ length: finished?.checkpointStep ?? 0 }, (_, index) => index + 1),
    );
  });

  test('a batch the runtime has not confirmed is lost with the object, though the engine saw it commit', async () => {
    const baseline = await uninterrupted('kill-steps');
    const name = await launchOnCrashObject('kill-steps', {
      point: 'after-batch',
      step: 3,
      confirm: false,
    });
    await crashed(name);
    // The engine's batch for step 3 returned, and the object was aborted before the runtime
    // confirmed the write: the object holds the checkpoint of step 2, as after a crash before it.
    expect(await inCrashHost(name, (host) => host.stored(RUN))).toEqual({
      checkpointStep: 2,
      historySteps: [1, 2],
    });

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // The activity of step 2 returned its result into the lost batch, so it ran again.
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({
      ...baseline.effects,
      'step-2': 2,
    });
  });

  test('a keyed activity effect stays at one when its verifier finds the effect', async () => {
    const baseline = await uninterrupted('keyed-order');
    const name = await launchOnCrashObject('keyed-order', {
      point: 'after-effect',
      verifierMode: 'ledger',
    });
    await crashed(name);
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({ charge: 1 });

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // The verifier found the effect, so the activity was not dispatched again.
    const [dispatch] = await inCrashHost(name, (host) => host.dispatches());
    expect(await inCrashHost(name, (host) => host.dispatches())).toHaveLength(1);
    expect(await inCrashHost(name, (host) => host.effects())).toEqual(baseline.effects);
    expect(await inCrashHost(name, (host) => host.verifications())).toEqual([
      { phase: 'pre-dispatch-reconciliation', key: dispatch?.key, attempt: 1 },
    ]);
    // ...and the engine recorded the activity as completed.
    const timeline = await inCrashHost(name, (host) => host.engine.getTimeline(RUN));
    const activities = timeline.filter((entry) => entry.operationType === 'activity');
    // The timeline is append-only: the dispatch the crash cut short stays as a `running` entry, and
    // the reconciliation closes the step with the receipt the receiver gave the first dispatch.
    expect(activities.at(-1)).toMatchObject({
      status: 'completed',
      operationLabel: 'keyedActivity',
      outputSummary: JSON.stringify((baseline.result as { receipt: string }).receipt),
    });
  });

  test('a keyed activity is dispatched again with the same key and a new attempt token', async () => {
    const baseline = await uninterrupted('keyed-order');
    const name = await launchOnCrashObject('keyed-order', {
      point: 'after-effect',
      verifierMode: 'not-completed',
    });
    await crashed(name);

    await recoverAfterCrash(name);
    await crashReached(name, 'completed');
    expect(await crashResult(name)).toEqual(baseline.result);
    // The verifier could not say, so the activity ran again, with the same idempotency key and a
    // new attempt token; the receiving system deduped on the key, so the effect happened once.
    const dispatches = await inCrashHost(name, (host) => host.dispatches());
    expect(dispatches).toHaveLength(2);
    const [first, retried] = dispatches;
    expect(retried?.key).toBe(first?.key);
    expect(retried?.attemptToken).not.toBe(first?.attemptToken);
    const tokenPattern = /^(.+:activity:\d+):(\d+)$/;
    const firstParts = tokenPattern.exec(first?.attemptToken ?? '');
    const retriedParts = tokenPattern.exec(retried?.attemptToken ?? '');
    expect(retriedParts?.[1]).toBe(firstParts?.[1]);
    expect([Number(firstParts?.[2]), Number(retriedParts?.[2])]).toEqual([1, 2]);
    expect([first?.duplicate, retried?.duplicate]).toEqual([false, true]);
    expect(await inCrashHost(name, (host) => host.verifications())).toEqual([
      { phase: 'pre-dispatch-reconciliation', key: first?.key, attempt: 1 },
    ]);
    expect(await inCrashHost(name, (host) => host.effects())).toEqual(baseline.effects);
  });

  test('a keyed activity with no verifier fails closed and is not dispatched again', async () => {
    const name = await launchOnCrashObject('keyed-unverified', { point: 'after-effect' });
    await crashed(name);

    await recoverAfterCrash(name);
    await crashReached(name, 'failed');
    const failed = await inCrashHost(name, (host) => host.engine.get(RUN));
    expect(failed?.error).toContain('has a prior dispatch marker but no Tier-0 verifier');
    expect(await inCrashHost(name, (host) => host.dispatches())).toHaveLength(1);
    expect(await inCrashHost(name, (host) => host.effects())).toEqual({ charge: 1 });
  });
});

describe('ownership on Durable Object storage', () => {
  test('an engine with a conflicting fencing mode is rejected by the ownership marker', async () => {
    const name = freshName('crash');
    // The first engine to run under a fencing mode stamps the marker in the object's SQLite.
    expect(await inCrashHost(name, (host) => host.openSecondEngine('workflow-lease'))).toEqual({
      opened: true,
    });
    // A new instance reads the marker back from storage: the object, not the instance, owns it.
    await evictDurableObject(stubOf(name));
    const conflicting = await inCrashHost(name, (host) => host.openSecondEngine('lease'));
    expect(conflicting).toMatchObject({ opened: false, mismatch: true });
    expect(conflicting).toMatchObject({
      message: expect.stringContaining("records 'workflow-lease'"),
    });
    // The rejection left the marker as the first engine stamped it.
    expect(await inCrashHost(name, (host) => host.openSecondEngine('workflow-lease'))).toEqual({
      opened: true,
    });
  });
});

/** Start two runs that each hold a checkpoint and an event row and are parked on the `go` signal. */
async function parkTwoRuns(name: string, damagedId: string, healthyId: string): Promise<void> {
  for (const id of [damagedId, healthyId]) {
    await inCrashHost(name, (host) => host.launch('two-signals', id));
    await parkedOnSignal(name, id, 'first');
    await inHost(name, (host) => host.engine.signal(id, 'first', null));
    await parkedOnSignal(name, id, 'go');
  }
}

/** Wait for the new instance to fail the damaged run, and read the reason it gave. */
async function failureOf(name: string, id: string): Promise<string | undefined> {
  await waitUntil(async () => (await statusOf(name, id)) === 'failed', {
    message: `workflow ${id} to fail when the new instance recovers it`,
  });
  const failed = await inHost(name, (host) => host.engine.get(id));
  return failed?.error;
}

async function finishesWithSignal(name: string, id: string): Promise<void> {
  await inHost(name, (host) => host.engine.signal(id, 'go', 'still here'));
  await completion(name, id);
  expect(await resultOf(name, id)).toBe('still here');
}

describe('damaged rows on Durable Object storage', () => {
  // The damaged run's id sorts first, so a sweep that stopped on it would never reach the other.
  const damagedId = 'a-damaged';
  const healthyId = 'b-healthy';

  const damages: Damage[] = ['truncated', 'garbage', 'empty'];
  for (const damage of damages) {
    test(`a ${damage} checkpoint row fails only its run, and another run on the object completes`, async () => {
      const name = freshName('crash');
      await parkTwoRuns(name, damagedId, healthyId);
      await inCrashHost(name, (host) => host.damageRow(damagedId, 'checkpoint', damage));
      await evictDurableObject(stubOf(name));

      expect(await failureOf(name, damagedId)).toBe(
        new PersistedDataCorruptError(KEYS.checkpoint(damagedId)).message,
      );
      await finishesWithSignal(name, healthyId);
    });
  }

  test('an event row that no longer decodes fails only its run, and another run completes', async () => {
    const name = freshName('crash');
    await parkTwoRuns(name, damagedId, healthyId);
    await inCrashHost(name, (host) => host.damageRow(damagedId, 'event', 'garbage'));
    await evictDurableObject(stubOf(name));

    expect(await failureOf(name, damagedId)).toBe(
      new PersistedDataCorruptError(KEYS.event(damagedId, 0)).message,
    );
    await finishesWithSignal(name, healthyId);
  });

  test('an event row that decodes but was rewritten recovers, because only the chain check sees it', async () => {
    const name = freshName('crash');
    await parkTwoRuns(name, damagedId, healthyId);
    await inCrashHost(name, (host) => host.rewriteEvent(damagedId));
    await evictDurableObject(stubOf(name));

    await finishesWithSignal(name, damagedId);
    await finishesWithSignal(name, healthyId);
  });

  test('a checkpoint from a newer schema stops recovery, leaves the run untouched, and recovers once restored', async () => {
    const name = freshName('crash');
    await parkTwoRuns(name, damagedId, healthyId);
    const original = await inCrashHost(name, (host) => host.stampNewerCheckpoint(damagedId));
    // A held instance recovers only when asked, so the test can read what the refusal left.
    await inCrashHost(name, (host) => host.configure({ hold: true }));
    await evictDurableObject(stubOf(name));

    const refused = await inCrashHost(name, (host) => host.tryRecover());
    expect(refused).toMatchObject({ error: 'CheckpointSchemaVersionError' });
    // A newer engine wrote it: failing the run would destroy work an upgraded host can read.
    expect(await statusOf(name, damagedId)).toBe('running');

    await inCrashHost(name, (host) => host.restoreCheckpoint(damagedId, original));
    await inCrashHost(name, (host) => host.configure({ hold: false }));
    await evictDurableObject(stubOf(name));
    await finishesWithSignal(name, damagedId);
    await finishesWithSignal(name, healthyId);
  });

  test('a host that recovers in its constructor cannot construct the object while a newer checkpoint is stored', async () => {
    const name = freshName('crash');
    await parkTwoRuns(name, damagedId, healthyId);
    await inCrashHost(name, (host) => host.stampNewerCheckpoint(damagedId));
    await evictDurableObject(stubOf(name));

    // Recovery rejects, so the constructor does, and the runtime fails every request to the object.
    expect(await rejectionOf(statusOf(name, healthyId))).toBeInstanceOf(Error);
  });
});

describe('a run parked under one workflow version when the object comes back with another', () => {
  /** Park a run of `upgradable` under the first deployment, then redeploy and evict the object. */
  async function redeployedWhileParked(deployment: Deployment): Promise<string> {
    const name = freshName('crash');
    await inCrashHost(name, async (host) => {
      host.configure({ deployment: 'first' });
      await host.launch('upgradable', RUN);
    });
    await parkedOnSignal(name, RUN);
    await inCrashHost(name, (host) => host.configure({ deployment }));
    await evictDurableObject(stubOf(name));
    return name;
  }

  test('a compatible redeploy resumes the run, and the new deployment completes it', async () => {
    const name = await redeployedWhileParked('compatible-redeploy');
    await inHost(name, (host) => host.engine.signal(RUN, 'go', 'after redeploy'));
    await completion(name, RUN);
    // The run was parked by the first deployment; the second one's code finished it.
    expect(await resultOf(name, RUN)).toBe('compatible-redeploy:after redeploy');
  });

  test('an in-process pinned run is refused code its build does not declare, and finishes once the object registers that code again', async () => {
    const name = freshName('crash');
    // Build 1 is the first deployment's code. The run starts bound to it and parks.
    await inCrashHost(name, async (host) => {
      host.configure({ deployment: 'first' });
      await host.registerBuild('build-1');
      await host.routeTo('build-1');
      await host.launch('versioned', RUN);
    });
    await parkedOnSignal(name, RUN);
    expect(await inCrashHost(name, (host) => host.boundBuild(RUN))).toBe('build-1');

    // Build 2 is other code with a compatible contract. The object comes back with it registered
    // and routed, held so that its recovery is the one this test looks at.
    await inCrashHost(name, (host) =>
      host.configure({ deployment: 'compatible-redeploy', hold: true }),
    );
    await evictDurableObject(stubOf(name));
    await inCrashHost(name, async (host) => {
      await host.registerBuild('build-2');
      await host.routeTo('build-2');
    });
    // An in-process workflow body runs the code registered now, which is build 2's, and the pin
    // names build 1: the engine refuses the run instead of finishing it on code the pin does not
    // name. The refusal is isolated to the run, so recovery completes and recovers nothing; it
    // fails nothing, and the binding is untouched.
    expect(await inCrashHost(name, (host) => host.tryRecover())).toEqual({ recovered: [] });
    expect(await statusOf(name, RUN)).toBe('running');
    expect(await inCrashHost(name, (host) => host.boundBuild(RUN))).toBe('build-1');

    // The object comes back with the first deployment's code, the revision build 1 declares, and
    // the next instance recovers the run and finishes it.
    await inCrashHost(name, (host) => host.configure({ deployment: 'first', hold: false }));
    await evictDurableObject(stubOf(name));
    await inHost(name, (host) => host.engine.signal(RUN, 'go', 'after rollback'));
    await completion(name, RUN);
    expect(await resultOf(name, RUN)).toBe('first:after rollback');
    expect(await inCrashHost(name, (host) => host.boundBuild(RUN))).toBe('build-1');
  });

  test('a redeploy that bumps the workflow version fails the run instead of resuming it', async () => {
    const name = await redeployedWhileParked('version-bump');
    await waitUntil(async () => (await statusOf(name, RUN)) === 'failed', {
      message: `workflow ${RUN} to fail when the new instance recovers it`,
    });
    const failed = await inHost(name, (host) => host.engine.get(RUN));
    expect(failed?.failureCategory).toBe('system');
    expect(failed?.errorCode).toBe('VersionMismatchError');
    expect(failed?.error).toContain('Version mismatch');
  });
});

type FrozenSnapshots = Record<
  string,
  {
    entries: [string, string][];
    fixture: { finalState: { id: string }; timeline: unknown; events: unknown };
  }
>;

describe('frozen checkpoint snapshots read through the Durable Object adapter', () => {
  const snapshots = JSON.parse(String(env['FROZEN_SNAPSHOTS'])) as FrozenSnapshots;
  for (const [scenario, snapshot] of Object.entries(snapshots)) {
    test(`reads ${scenario}`, async () => {
      const name = freshName('crash');
      const reading = await inCrashHost(name, (host) =>
        host.readFrozen(snapshot.entries, snapshot.fixture.finalState.id),
      );
      expect(reading.state).toEqual(snapshot.fixture.finalState);
      expect(reading.timeline).toEqual(snapshot.fixture.timeline);
      expect(reading.events).toEqual(snapshot.fixture.events);
      // The checkpoint rows themselves decode too: the current one, when the snapshot holds it,
      // and every history entry it holds.
      const id = snapshot.fixture.finalState.id;
      const holdsCurrent = snapshot.entries.some(([key]) => key === KEYS.checkpoint(id));
      expect(reading.checkpoint !== null).toBe(holdsCurrent);
      if (reading.checkpoint !== null) expect(reading.checkpoint.workflowId).toBe(id);
      const historyKeys = snapshot.entries.filter(([key]) =>
        key.startsWith(`${KEYS.checkpoint(id)}:`),
      );
      expect(reading.history).toHaveLength(historyKeys.length);
    });
  }
});
