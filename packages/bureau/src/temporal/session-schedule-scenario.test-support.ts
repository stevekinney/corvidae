/**
 * COR-3185: repeating schedules on Temporal's time-skipping test server. Every occurrence here is
 * reached by skipping the server's time, never by waiting for it: an interval schedule starts a
 * Run of its own for each occurrence; a pause, a resume, a cancel and a cadence update change what
 * the next occurrence does; an occurrence due while no Worker runs starts one Run when a Worker
 * returns within the late limit, and is recorded as missed past it; a run started now while the
 * last still runs is skipped under the `skip` policy; and a zoned cron schedule starts once for the
 * wall-clock time a daylight-saving change repeats. The controllers' histories then replay.
 *
 * The host's `Date.now` follows the server's skipped time, as a host's clock follows a real
 * server's, so a schedule created after a skip is anchored where its controller will read it.
 */
import assert from 'node:assert/strict';

import { createBureau, type Bureau } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
  type TemporalScheduleOccurrence,
  temporalScheduleRecorder,
} from '@lostgradient/bureau/temporal';
import type { GenerateFunction } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from '@temporalio/worker';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createTimeSkipping();
// Bundled once, before any outage: a Worker started during one starts at once, so the seconds an
// outage lasts are the scenario's, never the bundler's.
const workflowBundle = await bundleWorkflowCode({
  workflowsPath,
  logger: new DefaultLogger('ERROR'),
});
const taskQueue = 'corvidae-bureau-schedules';
const principal = 'operator';
const HOUR = 60 * 60 * 1000;
const began = performance.now();
const note = (text: string) => {
  process.stderr.write(`[+${((performance.now() - began) / 1000).toFixed(1)}s] ${text}\n`);
};

const realNow = Date.now.bind(Date);
let skipped = 0;
Date.now = () => realNow() + skipped;
/** Skips the server's time to `at`, and the host's clock with it. */
async function skipTo(at: number) {
  const now = await environment.currentTimeMs();
  if (at > now) await environment.sleep(at - now);
  skipped = (await environment.currentTimeMs()) - realNow();
}

/** How many times each agent was asked, and the gate the `slow` agent waits on. */
const asked: Record<string, number> = {};
let slowGate = Promise.withResolvers<void>();
const generate =
  (agentName: string): GenerateFunction =>
  async () => {
    asked[agentName] = (asked[agentName] ?? 0) + 1;
    if (agentName === 'slow') await slowGate.promise;
    return { content: 'done', toolCalls: [] };
  };
const agents = new Set(['reporter', 'patient', 'hasty', 'slow', 'zoned']);
const resolveAgent = (name: string) =>
  agents.has(name) ? { revision: `${name}-r1`, maximumSteps: 1 } : undefined;
const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent,
});
/**
 * The execution of a Bureau whose schedules tolerate a day's lateness, Weft's limit for a day's
 * poll: no load on the host holds a Worker back that long, so its occurrence always starts.
 */
const patientExecution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent,
  schedulerPollIntervalMilliseconds: 24 * HOUR,
});
const recordOwn = temporalScheduleRecorder(execution);
const recordPatient = temporalScheduleRecorder(patientExecution);
/** The Run each occurrence started, by its schedule and occurrence, as the controllers told it. */
const fired = new Map<string, string>();
/** Hands a notice to the Bureau of its scope, noting each fire's Run. */
async function record(occurrence: TemporalScheduleOccurrence) {
  const { notice } = occurrence;
  if (notice.kind === 'fired') fired.set(notice.key, notice.runId);
  const recordFor = occurrence.scope === 'corvidae-patient-schedules' ? recordPatient : recordOwn;
  await recordFor(occurrence);
}
const activities = () =>
  createTemporalSessionActivities({
    resolveAgent: (request) =>
      agents.has(request.agentName) ? { generate: generate(request.agentName) } : undefined,
    schedules: { record },
  });
/** How long after the outage's occurrences a Worker returns. */
const OUTAGE_AFTER_DUE = 3000;
/**
 * A Worker of this scenario. One that stops while a controller waits, for its next occurrence or
 * an Activity, caches no Workflow: the test server never moves a task off a stopped Worker's
 * sticky queue, and holds its clock while that task waits.
 */
const worker = (cached = true) =>
  Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowBundle,
    activities: activities(),
    ...(cached ? {} : { maxCachedWorkflows: 0 }),
  });

const bureau = await createBureau({ id: 'corvidae-schedules', execution });
const patientBureau = await createBureau({
  id: 'corvidae-patient-schedules',
  execution: patientExecution,
});

async function summary(on: Bureau, scheduleId: string) {
  const read = await on.schedules.get(scheduleId);
  assert(read !== null && read !== undefined, `schedule ${scheduleId} is gone`);
  return read;
}

/**
 * Waits until the schedule's controller announced the Run its `occurrence` started, and returns
 * it: a read through Bureau drops a Run that has ended, as Weft does, and a Run of this scenario
 * may end before the read.
 */
async function firedAt(scheduleId: string, occurrence: number) {
  note(`waiting for ${scheduleId} to start its ${new Date(occurrence).toISOString()} occurrence`);
  const key = `fired:${scheduleId}:${String(occurrence)}`;
  await waitUntil(() => fired.has(key), {
    message: `the ${new Date(occurrence).toISOString()} occurrence of ${scheduleId}`,
  });
  const run = fired.get(key);
  assert(run !== undefined);
  return run;
}

/** The identity a Run's memo records, which names its session and schedule. */
async function identityOf(runId: string) {
  const [workflowId, executionRunId] = runId.split('@');
  assert(workflowId !== undefined && executionRunId !== undefined);
  const handle = environment.client.workflow.getHandle(workflowId, executionRunId);
  const description = await handle.describe();
  const identity = description.memo?.['bureauAgentSession'] as
    { sessionId?: string; recurringScheduleId?: string } | undefined;
  return { workflowId, handle, identity };
}

/**
 * Waits until a Run has completed, read by describing it: awaiting its result would let the
 * server skip time to the next controller's timer meanwhile.
 */
async function completed(runId: string) {
  const { handle } = await identityOf(runId);
  await waitUntil(
    async () => {
      const description = await handle.describe();
      return description.status.name === 'COMPLETED';
    },
    { message: `Run ${runId} to complete` },
  );
}

/** The controllers, and an occurrence's Run, whose histories replay at the end. */
const replayed: string[] = [];
let occurrenceRun: string | undefined;
try {
  assert.equal(bureau.execution.capabilities.recurringSchedule, 'supported');
  // It stops while a controller may still hear from an Activity, an occurrence notice it sent.
  const first = await worker(false);
  await first.runUntil(async () => {
    // AC1: an interval schedule starts a Run of its own for each occurrence.
    const interval = await bureau.schedules.create({
      agentName: 'reporter',
      input: 'Report.',
      spec: '1h',
      principal,
    });
    assert(interval !== undefined);
    const id = interval.id;
    const due = interval.nextFireAt!;
    await skipTo(due);
    const one = await firedAt(id, due);
    await skipTo(due + HOUR);
    const two = await firedAt(id, due + HOUR);
    assert.notEqual(one, two);
    const runs = await Promise.all([identityOf(one), identityOf(two)]);
    // Each Run is a session of its own, under its own Workflow ID, and names the schedule.
    for (const { workflowId, identity } of runs) {
      assert.equal(identity?.sessionId, workflowId);
      assert.equal(identity.recurringScheduleId, id);
    }
    assert.notEqual(runs[0].workflowId, runs[1].workflowId);
    await Promise.all([completed(one), completed(two)]);
    assert.equal(asked['reporter'], 2);
    replayed.push(id);
    occurrenceRun = one;
    note('AC1: two occurrences, two Runs, two sessions');

    // AC3: a paused schedule starts nothing; resumed, it starts the next occurrence.
    await bureau.schedules.pause(id);
    const paused = await summary(bureau, id);
    assert.equal(paused.status, 'paused');
    await skipTo(due + 3 * HOUR);
    const whilePaused = await summary(bureau, id);
    assert.equal(whilePaused.lastFireAt, due + HOUR);
    // The ended Run is no longer the schedule's current one, as Weft clears it when it ends.
    assert.equal(whilePaused.currentWorkflowId, undefined);
    await bureau.schedules.resume(id);
    const resumed = await summary(bureau, id);
    assert.equal(resumed.status, 'active');
    const afterResume = resumed.nextFireAt!;
    assert(afterResume > due + 3 * HOUR - HOUR);
    await skipTo(afterResume);
    const three = await firedAt(id, afterResume);
    assert.notEqual(three, two);
    // A cadence update: the next occurrence is the new cadence's, at a quarter past an hour.
    await bureau.schedules.update(id, { spec: '15 * * * *', timeZone: 'UTC' });
    const updated = await summary(bureau, id);
    assert.equal(updated.cronExpression, '15 * * * *');
    assert.equal(new Date(updated.nextFireAt!).getUTCMinutes(), 15);
    await skipTo(updated.nextFireAt!);
    const four = await firedAt(id, updated.nextFireAt!);
    await completed(four);
    // A cancelled schedule reads as cancelled and starts nothing again.
    await bureau.schedules.cancel(id);
    const cancelled = await summary(bureau, id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.nextFireAt, null);
    await skipTo(updated.nextFireAt! + 3 * HOUR);
    const afterCancel = await summary(bureau, id);
    assert.equal(afterCancel.lastFireAt, updated.nextFireAt);
    assert.equal(asked['reporter'], 4);
    note('AC3: pause, resume, update and cancel');

    // AC4 (overlap): a run started now while the last still runs is skipped, as on Weft.
    const overlapping = await bureau.schedules.create({
      agentName: 'slow',
      input: 'Take your time.',
      spec: '0 0 1 1 *',
      timeZone: 'UTC',
      principal,
    });
    assert(overlapping !== undefined);
    const started = await bureau.schedules.runNow(overlapping.id);
    assert.equal(started?.outcome, 'started');
    const blocked = await bureau.schedules.runNow(overlapping.id);
    assert(started?.outcome === 'started');
    assert.deepEqual(blocked, { outcome: 'skipped', blockingWorkflowId: started.workflowId });
    const afterSkip = await summary(bureau, overlapping.id);
    assert.equal(afterSkip.skippedCount, 1);
    assert.deepEqual(await bureau.schedules.missed(overlapping.id), []);
    slowGate.resolve();
    await completed(started.workflowId);
    const again = await bureau.schedules.runNow(overlapping.id);
    assert(again?.outcome === 'started');
    assert.notEqual(again.workflowId, started.workflowId);
    await completed(again.workflowId);
    slowGate = Promise.withResolvers<void>();
    await bureau.schedules.cancel(overlapping.id);
    replayed.push(overlapping.id);
    note('AC4: an overlapping run now is skipped');
  });
  note('the first Worker stopped');

  // AC4: occurrences due while no Worker runs. Within the late limit one Run starts, once; past
  // it, nothing starts and the occurrence is recorded missed, with Weft's row.
  const patient = await patientBureau.schedules.create({
    agentName: 'patient',
    input: 'Wait for me.',
    spec: '1h',
    principal,
  });
  const hasty = await bureau.schedules.create({
    agentName: 'hasty',
    input: 'Now or never.',
    spec: '1h',
    principal,
  });
  assert(patient !== undefined && hasty !== undefined);
  // The controllers take their first task, then every Worker is gone.
  const starter = await worker(false);
  /** Whether a controller has taken its first task, so it waits for its first occurrence. */
  const waiting = async (scheduleId: string) => {
    const history = await environment.client.workflow.getHandle(scheduleId).fetchHistory();
    return history.events!.length > 3;
  };
  await starter.runUntil(() =>
    waitUntil(async () => (await waiting(patient.id)) && (await waiting(hasty.id)), {
      message: 'both controllers to wait for their first occurrence',
    }),
  );
  const outageDue = patient.nextFireAt!;
  const hastyDue = hasty.nextFireAt!;
  // Past the default limit of 2 seconds, inside the patient Bureau's day. The server cannot skip
  // time while a task waits for a Worker, so these seconds pass for real.
  await skipTo(Math.max(outageDue, hastyDue) + OUTAGE_AFTER_DUE);
  note('no Worker ran across the occurrence; one returns 3 seconds after it');
  const second = await worker();
  await second
    .runUntil(async () => {
      const run = await firedAt(patient.id, outageDue);
      await completed(run);
      assert.equal(asked['patient'], 1);
      await waitUntil(async () => ((await bureau.schedules.missed(hasty.id)) ?? []).length > 0, {
        message: 'the hasty schedule to record its late occurrence',
      });
      // Weft's row: the occurrence, why it was missed, and when the controller recorded it.
      const rows = await bureau.schedules.missed(hasty.id);
      assert(rows !== null && rows !== undefined);
      const [row] = rows;
      assert(row !== undefined && row.recordedAt >= hastyDue + OUTAGE_AFTER_DUE);
      assert.deepEqual(rows, [
        {
          scheduleId: hasty.id,
          occurrence: hastyDue,
          reason: 'late',
          count: 1,
          recordedAt: row.recordedAt,
        },
      ]);
      const hastyAfter = await summary(bureau, hasty.id);
      assert.equal(hastyAfter.currentWorkflowId, undefined);
      assert.equal(hastyAfter.missedFireCount, 1);
      assert.equal(hastyAfter.nextFireAt, hastyDue + HOUR);
      assert.equal(asked['hasty'], undefined);
      await patientBureau.schedules.cancel(patient.id);
      await bureau.schedules.cancel(hasty.id);
      note('AC4: one Run after the outage, and one late row past the limit');

      // AC11: the night a Los Angeles clock falls back, 01:30 comes twice and starts once.
      await skipTo(Date.parse('2027-11-06T12:00:00.000Z'));
      const zoned = await bureau.schedules.create({
        agentName: 'zoned',
        input: 'Good night.',
        spec: '30 1 * * *',
        timeZone: 'America/Los_Angeles',
        principal,
      });
      assert(zoned !== undefined);
      const firstOneThirty = Date.parse('2027-11-07T08:30:00.000Z');
      assert.equal(zoned.nextFireAt, firstOneThirty);
      await skipTo(firstOneThirty);
      const night = await firedAt(zoned.id, firstOneThirty);
      await completed(night);
      const afterNight = await summary(bureau, zoned.id);
      assert.equal(afterNight.nextFireAt, Date.parse('2027-11-08T09:30:00.000Z'));
      // The repeated 01:30, an hour later, starts nothing.
      await skipTo(Date.parse('2027-11-07T09:45:00.000Z'));
      const afterRepeat = await summary(bureau, zoned.id);
      assert.equal(afterRepeat.lastFireAt, firstOneThirty);
      assert.equal(afterRepeat.currentWorkflowId, undefined);
      assert.equal(asked['zoned'], 1);
      assert.equal(afterRepeat.missedFireCount, 0);
      await bureau.schedules.cancel(zoned.id);
      note('AC11: one occurrence for the repeated wall-clock time');

      // Every controller's history, and an occurrence's own Run, replay on the current code.
      const histories = [];
      for (const scheduleId of [...replayed, patient.id, hasty.id, zoned.id]) {
        histories.push({
          workflowId: scheduleId,
          history: await environment.client.workflow.getHandle(scheduleId).fetchHistory(),
        });
      }
      assert(occurrenceRun !== undefined);
      const { workflowId, handle } = await identityOf(occurrenceRun);
      histories.push({ workflowId, history: await handle.fetchHistory() });
      return histories;
    })
    .then(async (histories) => {
      const results = [];
      for await (const result of Worker.runReplayHistories({ workflowsPath }, histories)) {
        results.push(result);
      }
      assert.equal(results.length, histories.length);
      assert.deepEqual(
        results.filter((result) => result.error !== undefined),
        [],
      );
    });
  process.stdout.write('Bureau Temporal schedules verified.\n');
} finally {
  await bureau.dispose();
  await patientBureau.dispose();
  note('stopping the Temporal test server');
  await environment.teardown();
}
