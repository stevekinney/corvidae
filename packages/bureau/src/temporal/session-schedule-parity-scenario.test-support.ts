/**
 * COR-3185: what a repeating schedule's occurrences announce and record on Temporal, beside a
 * Weft-backed Bureau doing the same, compared field by field. The section named by the second
 * argument runs on a server of its own:
 *
 * - `occurrences`: a cadence occurrence that succeeds, one that fails, a run started now and one
 *   skipped beside it, and a late miss, with their events, ticks and audit entries;
 * - `unstartable`: a run now into an archived or a deleted context is refused as Weft refuses it,
 *   and an occurrence that comes due makes no context;
 * - `wedge`: an occurrence whose agent definition is invalid fails, and the schedule answers;
 * - `origin`: each occurrence's task names its schedule, fire and actor, as Weft's does;
 * - `lateness`: a pause that reaches the controller with its due occurrence comes after it.
 */
import assert from 'node:assert/strict';

import { createBureau, type AgentDefinitions, type Bureau } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
  type TemporalScheduleOccurrence,
  temporalScheduleRecorder,
} from '@lostgradient/bureau/temporal';
import {
  AgentRunError,
  createAgent,
  type GenerateFunction,
  type Toolbox,
} from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createToolbox } from 'armorer';

import { type ScheduleRecord, scheduleRecordMemoKey } from './schedule-contract';

const [workflowsPath, section] = process.argv.slice(2);
assert(workflowsPath !== undefined && section !== undefined);
Runtime.install({ logger: new DefaultLogger('ERROR') });
// Visibility lists tasks only on the full server; every other section skips time.
const environment =
  section === 'origin' || section === 'unstartable'
    ? await TestWorkflowEnvironment.createLocal()
    : await TestWorkflowEnvironment.createTimeSkipping();
const workflowBundle = await bundleWorkflowCode({
  workflowsPath,
  logger: new DefaultLogger('ERROR'),
});
const taskQueue = `corvidae-bureau-schedule-${section}`;
const principal = 'operator';
const HOUR = 60 * 60 * 1000;
/** How long past its occurrence a late miss is recorded: past the default limit of 2 seconds. */
const LATE_BY = 3000;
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
const generators: Record<string, GenerateFunction> = {
  reporter: async () => ({ content: 'done', toolCalls: [] }),
  slow: async () => {
    await slowGate.promise;
    return { content: 'done', toolCalls: [] };
  },
  coded: async () => {
    throw new AgentRunError('The output is not valid.', { kind: 'output', code: 'INVALID_OUTPUT' });
  },
};
const counted = (name: string, generate: GenerateFunction): GenerateFunction => {
  return async (context) => {
    asked[name] = (asked[name] ?? 0) + 1;
    return generate(context);
  };
};
const names = Object.keys(generators);

/** A Weft-backed Bureau, whose schedules fire only when this scenario calls `maintain`. */
function weftBureau() {
  return createBureau<AgentDefinitions>({
    id: 'corvidae-weft-schedules',
    agents: Object.fromEntries(
      names.map((name) => [
        name,
        createAgent({
          generate: counted(`weft:${name}`, generators[name]!),
          toolbox: createToolbox([]) as unknown as Toolbox,
        }),
      ]),
    ),
    storage: new MemoryStorage(),
    durable: true,
    maintenance: 'manual',
    durableOwnership: { ownership: 'none' },
  });
}

/**
 * The agent definition each occurrence runs on a Temporal Worker: `broken` names one no session
 * accepts, which the `wedge` section starts.
 */
const definitionOf = (name: string) =>
  name === 'broken'
    ? { revision: '', maximumSteps: 0 }
    : names.includes(name)
      ? { revision: `${name}-r1`, maximumSteps: 1 }
      : undefined;
const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: (name) =>
    name === 'broken' ? { revision: 'broken-r1', maximumSteps: 1 } : definitionOf(name),
});
/**
 * The execution of a Bureau whose schedules tolerate a day's lateness, Weft's limit for a day's
 * poll: no load on the host holds a Worker back that long.
 */
const patientExecution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: definitionOf,
  schedulerPollIntervalMilliseconds: 24 * HOUR,
});
const recordOwn = temporalScheduleRecorder(execution);
const recordPatient = temporalScheduleRecorder(patientExecution);
/** The Run each occurrence started, by its notice's key, as the controllers told it. */
const fired = new Map<string, string>();
async function record(occurrence: TemporalScheduleOccurrence) {
  const { notice } = occurrence;
  if (notice.kind === 'fired') fired.set(notice.key, notice.runId);
  const recordFor = occurrence.scope === 'corvidae-patient-schedules' ? recordPatient : recordOwn;
  await recordFor(occurrence);
}
/** A Worker; it caches no Workflow, so one stopped leaves no task on a sticky queue. */
const worker = () =>
  Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowBundle,
    maxCachedWorkflows: 0,
    activities: createTemporalSessionActivities({
      resolveAgent: (request) =>
        Object.hasOwn(generators, request.agentName)
          ? {
              generate: counted(`temporal:${request.agentName}`, generators[request.agentName]!),
            }
          : undefined,
      schedules: { record, resolveAgent: definitionOf },
    }),
  });

function temporalBureau(id = 'corvidae-temporal-schedules') {
  return createBureau<AgentDefinitions>({
    id,
    agents: Object.fromEntries(
      names.map((name) => [
        name,
        createAgent({
          generate: counted(`temporal:${name}`, generators[name]!),
          toolbox: createToolbox([]) as unknown as Toolbox,
        }),
      ]),
    ),
    storage: new MemoryStorage(),
    durable: true,
    execution: id === 'corvidae-patient-schedules' ? patientExecution : execution,
  });
}

/** The record a schedule's controller last committed. */
async function controllerRecord(scheduleId: string) {
  const description = await environment.client.workflow.getHandle(scheduleId).describe();
  const read = description.memo?.[scheduleRecordMemoKey] as ScheduleRecord | undefined;
  assert(read !== undefined, `no record for ${scheduleId}`);
  return read;
}

/**
 * Whether a controller has nothing left to hand its Bureau: every notice handed over and every
 * Run it started ended. A controller that keeps no notices has nothing to hand.
 */
async function quiet(scheduleId: string) {
  const read = (await controllerRecord(scheduleId)) as Partial<ScheduleRecord>;
  return (read.notices ?? []).length === 0 && (read.running ?? []).length === 0;
}

type Field = string | number | boolean | undefined;
interface Heard {
  readonly type: string;
  readonly fields: Readonly<Record<string, Field>>;
}
const OCCURRENCE_EVENTS = [
  'schedule.attempted',
  'schedule.skipped',
  'schedule.completed',
  'schedule.failed',
  'schedule.missed',
] as const;
const EVENT_FIELDS = [
  'scheduleId',
  'occurrence',
  'policy',
  'blockingRunId',
  'runId',
  'missedCount',
  'windowStart',
  'windowEnd',
  'reason',
] as const;

/** Every occurrence event `bureau` announces, as it announces them. */
function listen(bureau: Bureau) {
  const heard: Heard[] = [];
  for (const type of OCCURRENCE_EVENTS) {
    bureau.addEventListener(type as never, (event: unknown) => {
      const fields: Record<string, Field> = {};
      for (const key of EVENT_FIELDS) {
        const value = (event as Record<string, Field>)[key];
        if (value !== undefined) fields[key] = value;
      }
      heard.push({ type, fields });
    });
  }
  return heard;
}

/** What one schedule's occurrences announced and recorded on one Bureau. */
async function transcriptOf(
  bureau: Bureau,
  heard: readonly Heard[],
  scheduleId: string,
  base: number,
) {
  const runs = new Map<string, string>();
  const runOf = (id: unknown) => {
    if (typeof id !== 'string') return id;
    if (!runs.has(id)) runs.set(id, `run ${runs.size + 1}`);
    return runs.get(id);
  };
  const sessions = new Map<string, string>();
  const sessionOf = (id: unknown) => {
    if (typeof id !== 'string') return id;
    if (!sessions.has(id)) sessions.set(id, `session ${sessions.size + 1}`);
    return sessions.get(id);
  };
  const audit = ((await bureau.internals.auditTrail?.query({ type: 'schedule.fired' })) ?? [])
    .filter((entry) => (entry.detail as { scheduleId?: string }).scheduleId === scheduleId)
    .map((entry) => {
      const detail = entry.detail as { sessionId?: string; agentName?: string };
      return {
        run: runOf(entry.runId),
        session: sessionOf(detail.sessionId),
        agentName: detail.agentName,
        principal: entry.principal,
      };
    });
  const events = heard
    .filter(({ fields }) => fields['scheduleId'] === scheduleId)
    .map(({ type, fields }) => {
      const { scheduleId: _, windowEnd, ...rest } = fields;
      const shown: Record<string, unknown> = { type, ...rest };
      for (const key of ['runId', 'blockingRunId'] as const) {
        if (key in shown) shown[key] = runOf(shown[key]);
      }
      for (const key of ['occurrence', 'windowStart'] as const) {
        if (typeof shown[key] === 'number') shown[key] = shown[key] - base;
      }
      if (typeof windowEnd === 'number' && typeof fields['windowStart'] === 'number') {
        shown['windowEndsAfterTheLimit'] = windowEnd - fields['windowStart'] >= LATE_BY;
      }
      return shown;
    });
  const engine = bureau.durableEngine();
  const page = await engine?.list();
  const listed = page?.items ?? [];
  const tickStates = await Promise.all(
    listed.filter(({ id }) => id.startsWith('schedule-tick:')).map(({ id }) => engine?.get(id)),
  );
  const ticks = tickStates
    .flatMap((state) => {
      const tick = state?.result as
        { event?: string; scheduleId?: string; fireRunId?: string; since?: number } | undefined;
      if (tick?.scheduleId !== scheduleId) return [];
      if (tick.event === 'came-due' && tick.fireRunId !== undefined && runs.has(tick.fireRunId))
        return [`came-due ${String(runOf(tick.fireRunId))}`];
      if (tick.event === 'missed-runs' && tick.since !== undefined)
        return [`missed-runs from ${tick.since - base}`];
      return [];
    })
    .toSorted();
  return { events, audit, ticks };
}

/** The tick runs `bureau` started. */
async function tickCount(bureau: Bureau) {
  const engine = bureau.durableEngine();
  const page = await engine?.list();
  const listed = page?.items ?? [];
  const ticks = await Promise.all(
    listed.filter(({ id }) => id.startsWith('schedule-tick:')).map(({ id }) => engine?.get(id)),
  );
  return ticks.filter((tick) => tick?.status === 'completed').length;
}

type Plan = { readonly label: string; readonly scheduleId: string; readonly base: number };

/** The occurrences of each kind on a Weft-backed Bureau, fired by `maintain`. */
async function occurrencesOnWeft() {
  const bureau = await weftBureau();
  const heard = listen(bureau);
  const ended = (scheduleId: string, type: string) =>
    waitUntil(
      () => heard.some((event) => event.type === type && event.fields['scheduleId'] === scheduleId),
      {
        message: `${type} of ${scheduleId} on Weft`,
      },
    );
  try {
    const plans: Plan[] = [];
    for (const [label, agentName, end] of [
      ['success', 'reporter', 'schedule.completed'],
      ['failure', 'coded', 'schedule.failed'],
    ] as const) {
      const created = await bureau.schedules.create({
        agentName,
        input: label,
        spec: '1h',
        principal,
      });
      assert(created !== undefined);
      await bureau.maintain(created.nextFireAt!);
      await ended(created.id, end);
      await bureau.schedules.pause(created.id);
      note(`Weft ${label} settled`);
      plans.push({ label, scheduleId: created.id, base: created.nextFireAt! });
    }
    const overlapping = await bureau.schedules.create({
      agentName: 'slow',
      input: 'overlap',
      spec: '0 0 1 1 *',
      timeZone: 'UTC',
      principal,
    });
    assert(overlapping !== undefined);
    const started = await bureau.schedules.runNow(overlapping.id);
    assert.equal(started?.outcome, 'started');
    const blocked = await bureau.schedules.runNow(overlapping.id);
    assert.equal(blocked?.outcome, 'skipped');
    slowGate.resolve();
    await ended(overlapping.id, 'schedule.completed');
    await bureau.schedules.pause(overlapping.id);
    note('Weft overlap settled');
    plans.push({ label: 'overlap', scheduleId: overlapping.id, base: overlapping.nextFireAt! });
    note(
      `Weft audit ${((await bureau.internals.auditTrail?.query({ type: 'schedule.fired' })) ?? []).length}, ticks ${await tickCount(bureau)}`,
    );
    // Each fire's audit entry, and its tick, is written beside its fire.
    await waitUntil(
      async () =>
        ((await bureau.internals.auditTrail?.query({ type: 'schedule.fired' })) ?? []).length ===
          3 && (await tickCount(bureau)) >= 2,
      { message: 'the audit entries and ticks on Weft' },
    );
    assert.equal(await tickCount(bureau), 2);
    return await transcripts(bureau, heard, plans);
  } finally {
    skipped = 0;
    await bureau.dispose();
  }
}

async function lateOnWeft() {
  const bureau = await weftBureau();
  const heard = listen(bureau);
  try {
    const late = await bureau.schedules.create({
      agentName: 'reporter',
      input: 'late',
      spec: '1h',
      principal,
    });
    assert(late?.nextFireAt !== undefined && late.nextFireAt !== null);
    skipped = late.nextFireAt + LATE_BY - realNow();
    await bureau.maintain(late.nextFireAt + LATE_BY);
    note(`independent late Weft maintained, ticks ${await tickCount(bureau)}`);
    await waitUntil(
      async () => {
        const transcript = await transcriptOf(bureau, heard, late.id, late.nextFireAt!);
        return (
          transcript.events.some((event) => event['type'] === 'schedule.missed') &&
          transcript.ticks.includes('missed-runs from 0')
        );
      },
      { message: 'the late Weft occurrence and its completed tick' },
    );
    const transcript = await transcriptOf(bureau, heard, late.id, late.nextFireAt);
    note('independent late Weft completed');
    assert.equal(transcript.ticks.length, 1);
    return transcript;
  } finally {
    skipped = 0;
    await bureau.dispose();
  }
}

async function transcripts(bureau: Bureau, heard: readonly Heard[], plans: readonly Plan[]) {
  const all: Record<string, unknown> = {};
  for (const { label, scheduleId, base } of plans) {
    all[label] = await transcriptOf(bureau, heard, scheduleId, base);
  }
  return all;
}

/** The same occurrences on Temporal, each reached by skipping the server's time. */
async function occurrencesOnTemporal() {
  note('Temporal occurrences starting');
  const bureau = await temporalBureau();
  const heard = listen(bureau);
  try {
    const plans: Plan[] = [];
    const running = await worker();
    await running.runUntil(async () => {
      for (const [label, agentName] of [
        ['success', 'reporter'],
        ['failure', 'coded'],
      ] as const) {
        const created = await bureau.schedules.create({
          agentName,
          input: label,
          spec: '1h',
          principal,
        });
        assert(created !== undefined);
        await skipTo(created.nextFireAt!);
        await waitUntil(
          async () => {
            const record = await controllerRecord(created.id);
            return record.schedule.lastFireAt === created.nextFireAt;
          },
          {
            message: `the ${label} occurrence`,
          },
        );
        const terminal = label === 'success' ? 'schedule.completed' : 'schedule.failed';
        await waitUntil(
          () =>
            heard.some(
              (event) => event.type === terminal && event.fields['scheduleId'] === created.id,
            ),
          { message: `the ${label} occurrence terminal event` },
        );
        await waitUntil(() => quiet(created.id), { message: `the ${label} controller to settle` });
        await bureau.schedules.pause(created.id);
        plans.push({ label, scheduleId: created.id, base: created.nextFireAt! });
        note(`Temporal ${label} settled`);
      }
      const overlapping = await bureau.schedules.create({
        agentName: 'slow',
        input: 'overlap',
        spec: '0 0 1 1 *',
        timeZone: 'UTC',
        principal,
      });
      assert(overlapping !== undefined);
      try {
        const started = await bureau.schedules.runNow(overlapping.id);
        note(`Temporal overlap first reply ${JSON.stringify(started)}`);
        assert.equal(started?.outcome, 'started');
        await waitUntil(() => asked['temporal:slow'] === 1, {
          message: 'the slow Run to ask its model',
        });
        const blocked = await bureau.schedules.runNow(overlapping.id);
        note(`Temporal overlap second reply ${JSON.stringify(blocked)}`);
        assert.equal(blocked?.outcome, 'skipped');
      } finally {
        slowGate.resolve();
      }
      await waitUntil(() => quiet(overlapping.id), { message: 'the overlap controller to settle' });
      note('Temporal overlap settled');
      plans.push({ label: 'overlap', scheduleId: overlapping.id, base: overlapping.nextFireAt! });
    });
    // Create a schedule whose first due time is behind the server's controlled clock.
    const serverNow = await environment.currentTimeMs();
    skipped = serverNow - HOUR - LATE_BY - realNow();
    const late = await bureau.schedules.create({
      agentName: 'reporter',
      input: 'late',
      spec: '1h',
      principal,
    });
    assert(late !== undefined);
    skipped = serverNow - realNow();
    const returning = await worker();
    await returning.runUntil(async () => {
      await waitUntil(
        async () => {
          const record = await controllerRecord(late.id);
          return record.schedule.missedFireCount === 1;
        },
        {
          message: 'the late occurrence to be missed',
        },
      );
      await waitUntil(() => quiet(late.id), { message: 'the late controller to settle' });
    });
    plans.push({ label: 'late', scheduleId: late.id, base: late.nextFireAt! });
    return await transcripts(bureau, heard, plans);
  } finally {
    await bureau.dispose();
  }
}

/** A schedule into a context it can't go on in: why, and what an occurrence of it fails with. */
interface UnstartableSchedule {
  readonly id: string;
  readonly cause: string;
  readonly reason: string;
}

/**
 * A schedule into an archived context and one into a deleted context, each started now and then
 * come due: what `bureau` refuses, and the contexts and model calls there are afterwards.
 * `comeDue` brings an occurrence of each due and checks what the engine shows of it.
 */
async function unstartableOn(
  bureau: Bureau,
  agent: string,
  during: (work: () => Promise<unknown>) => Promise<unknown>,
  comeDue: (schedules: readonly UnstartableSchedule[], heard: readonly Heard[]) => Promise<void>,
) {
  const heard = listen(bureau);
  let transcript: unknown;
  await during(async () => {
    const schedules: UnstartableSchedule[] = [];
    const contextIds: string[] = [];
    for (const [cause, reason] of [
      ['chat-archived', 'context-archived'],
      ['chat-deleted', 'which was not found'],
    ] as const) {
      const startedContext = await bureau.execution.start({
        agentName: 'reporter',
        input: 'Remember this.',
        principal,
        commandId: cause,
      });
      assert(startedContext.status === 'admitted');
      const contextId = startedContext.reference.session.id;
      await waitUntil(
        async () => {
          const task = await bureau.tasks.get(startedContext.reference.run.id);
          return task?.status === 'completed';
        },
        { message: 'the context to settle' },
      );
      const created = await bureau.schedules.create({
        agentName: 'reporter',
        input: 'Go on.',
        spec: '1h',
        sessionId: contextId,
        principal,
      });
      assert(created !== undefined);
      await waitUntil(
        async () => {
          if (cause === 'chat-deleted') {
            const report = await bureau.contexts.delete(contextId);
            return report.deleted;
          }
          try {
            return (await bureau.contexts.archive(contextId)) !== undefined;
          } catch (error) {
            if ((error as Error).name === 'ContextBusyError') return false;
            throw error;
          }
        },
        { message: `the context to be ${cause}` },
      );
      contextIds.push(contextId);
      schedules.push({ id: created.id, cause, reason });
    }
    const calls = asked[agent];

    const refusals = [];
    for (const { id, cause } of schedules) {
      let refusal: { name?: string; code?: string; reason?: string; message?: string } | undefined;
      try {
        await bureau.schedules.runNow(id);
      } catch (error) {
        refusal = error as Error;
      }
      assert.equal(refusal?.reason, cause);
      const { name, code, reason, message } = refusal;
      refusals.push({ name, code, reason, message });
    }
    assert.deepEqual(heard, [], 'a refused Run now is no occurrence');

    await comeDue(schedules, heard);
    const [archived, deleted] = [
      await bureau.contexts.get(contextIds[0]!),
      await bureau.contexts.get(contextIds[1]!),
    ];
    const listed = await bureau.contexts.list({ archived: 'include' });
    transcript = {
      refusals,
      archivedMessages: archived?.conversationHistory.ids.length,
      deleted: deleted === undefined,
      madeAnotherContext: listed.some(({ id }) => !contextIds.includes(id)),
      modelCallsSince: (asked[agent] ?? 0) - (calls ?? 0),
    };
  });
  return transcript;
}

async function occurrences() {
  const onWeft = await occurrencesOnWeft();
  onWeft['late'] = await lateOnWeft();
  slowGate = Promise.withResolvers<void>();
  const onTemporal = await occurrencesOnTemporal();
  note(`Weft: ${JSON.stringify(onWeft)}`);
  assert.deepEqual(onTemporal, onWeft);
}

async function unstartable() {
  const weft = await weftBureau();
  let onWeft: unknown;
  try {
    onWeft = await unstartableOn(
      weft,
      'weft:reporter',
      (work) => work(),
      async (schedules, heard) => {
        // Weft holds each schedule and says why, so an occurrence that comes due starts nothing.
        for (const { id, cause } of schedules) {
          await waitUntil(
            async () => {
              const [schedule, blocker] = [
                await weft.schedules.get(id),
                await weft.schedules.blocker(id),
              ];
              return schedule?.status === 'paused' && blocker?.kind === cause;
            },
            { message: `the schedule to be held for ${cause}` },
          );
        }
        await weft.maintain(Date.now() + 3 * HOUR);
        assert.deepEqual(heard, []);
      },
    );
  } finally {
    await weft.dispose();
  }
  const bureau = await temporalBureau();
  let onTemporal: unknown;
  try {
    const running = await worker();
    onTemporal = await unstartableOn(
      bureau,
      'temporal:reporter',
      (work) => running.runUntil(work),
      async (schedules, heard) => {
        // Nothing holds a schedule on Temporal: it shows no blocker, and its occurrence fails. A
        // second's cadence brings one due, since this server's time passes for real.
        for (const { id, reason } of schedules) {
          await bureau.schedules.update(id, { spec: '1s' });
          const failed = () =>
            heard.find(
              ({ type, fields }) => type === 'schedule.failed' && fields['scheduleId'] === id,
            );
          await waitUntil(() => failed() !== undefined, { message: 'the occurrence to fail' });
          const schedule = await bureau.schedules.get(id);
          assert.equal(schedule?.status, 'active');
          assert.equal(await bureau.schedules.blocker(id), undefined);
          await bureau.schedules.pause(id);
          const runId = failed()?.fields['runId'];
          assert(typeof runId === 'string');
          const task = await bureau.tasks.get(runId);
          assert.equal(task?.status, 'failed');
          assert.equal(task.kind, 'schedule-fire');
          const said = JSON.stringify([task.failure, task.statusMessage]);
          assert(said.includes(reason), said);
        }
        assert(heard.every(({ type }) => type !== 'schedule.completed'));
      },
    );
  } finally {
    await bureau.dispose();
  }
  note(`Weft: ${JSON.stringify(onWeft)}`);
  assert.deepEqual(onTemporal, onWeft);
}

/** An occurrence no session accepts ends failed, as Weft's does, and leaves its schedule working. */
async function wedge() {
  const bureau = await temporalBureau();
  const heard = listen(bureau);
  try {
    const running = await worker();
    await running.runUntil(async () => {
      const created = await bureau.schedules.create({
        agentName: 'broken',
        input: 'Try.',
        spec: '1h',
        principal,
      });
      assert(created !== undefined);
      await skipTo(created.nextFireAt!);
      // The start either settled, or is being retried: a start that can never succeed.
      await waitUntil(
        async () => {
          const description = await environment.client.workflow.getHandle(created.id).describe();
          const retried = (description.raw.pendingActivities ?? []).some(
            (activity) => (activity.attempt ?? 0) >= 2,
          );
          const schedule = await bureau.schedules.get(created.id);
          return (
            retried ||
            (schedule?.lastFireAt === created.nextFireAt &&
              heard.some(({ type }) => type === 'schedule.failed') &&
              (await quiet(created.id)))
          );
        },
        { message: 'the start to settle or be retried' },
      );
      assert.deepEqual(
        heard.map(({ type }) => type),
        ['schedule.attempted', 'schedule.failed'],
      );
      const failedRun = heard[1]?.fields['runId'];
      assert(typeof failedRun === 'string');
      const task = await bureau.tasks.get(failedRun);
      assert.equal(task?.status, 'failed');
      assert.equal(task.origin?.kind, 'schedule');
      // The schedule still answers, and its cancel completes.
      const read = await bureau.schedules.get(created.id);
      assert.equal(read?.lastFireAt, created.nextFireAt);
      assert.equal(await bureau.schedules.cancel(created.id), true);
      const cancelled = await bureau.schedules.get(created.id);
      assert.equal(cancelled?.status, 'cancelled');
    });
  } finally {
    await bureau.dispose();
  }
}

/** The origin and actor of each schedule task `bureau` lists, beside its own ID. */
async function originsOn(bureau: Bureau, scheduleId: string, ids: readonly string[]) {
  const tasks = await Promise.all(ids.map((id) => bureau.tasks.get(id)));
  assert(tasks.every((task) => task !== undefined && task !== null));
  return tasks
    .map((task) => {
      const origin = task.origin as {
        kind: string;
        scheduleId?: string;
        fireId?: string;
        manual?: boolean;
      };
      return {
        actor: task.actor,
        kind: origin.kind,
        names: origin.scheduleId === scheduleId,
        fireIsTask: origin.fireId === task.id,
        manual: origin.manual,
      };
    })
    .toSorted((left, right) => Number(left.manual === true) - Number(right.manual === true));
}

/** A cadence occurrence's task and a run-now's, listed by origin on both engines. */
async function origin() {
  const weft = await weftBureau();
  let onWeft: unknown;
  try {
    const created = await weft.schedules.create({
      agentName: 'reporter',
      input: 'Hi.',
      spec: '1h',
      principal,
    });
    assert(created !== undefined);
    await weft.maintain(created.nextFireAt!);
    const page = await weft.tasks.workflows();
    const fire = page?.items.find((run) => run.type === 'agentRun');
    assert(fire !== undefined);
    note(`origin fire ${fire.id} started, model calls ${asked['weft:reporter'] ?? 0}`);
    await waitUntil(
      async () => {
        const task = await weft.tasks.get(fire.id);
        return task?.status === 'completed';
      },
      { message: 'the Weft cadence occurrence to complete' },
    );
    note('origin Weft cadence completed');
    const manualFire = await weft.schedules.runNow(created.id);
    note('origin Weft manual started');
    assert(manualFire?.outcome === 'started');
    await waitUntil(
      async () => {
        const task = await weft.tasks.get(manualFire.workflowId);
        return task?.status === 'completed';
      },
      {
        message: 'the manual Weft occurrence to complete',
      },
    );
    onWeft = await originsOn(weft, created.id, [fire.id, manualFire.workflowId]);
  } finally {
    await weft.dispose();
  }
  const bureau = await temporalBureau();
  let onTemporal: unknown;
  try {
    const running = await worker();
    await running.runUntil(async () => {
      // A second's cadence on the full server, whose time passes for real; paused once it fired.
      const created = await bureau.schedules.create({
        agentName: 'reporter',
        input: 'Hi.',
        spec: '1s',
        principal,
      });
      assert(created !== undefined);
      await waitUntil(
        async () => {
          const record = await controllerRecord(created.id);
          return record.schedule.lastFireAt !== undefined;
        },
        {
          message: 'the first occurrence',
        },
      );
      await bureau.schedules.pause(created.id);
      await waitUntil(
        () => [...fired.keys()].some((key) => key.startsWith(`fired:${created.id}:`)),
        {
          message: 'the cadence occurrence to be recorded',
        },
      );
      const cadence = [...fired.entries()].find(([key]) =>
        key.startsWith(`fired:${created.id}:`),
      )?.[1];
      assert(cadence !== undefined);
      const manual = await bureau.schedules.runNow(created.id);
      assert(manual?.outcome === 'started');
      await waitUntil(
        async () => {
          const cadenceTask = await bureau.tasks.get(cadence);
          const manualTask = await bureau.tasks.get(manual.workflowId);
          return cadenceTask?.status === 'completed' && manualTask?.status === 'completed';
        },
        { message: 'the occurrences to complete' },
      );
      onTemporal = await originsOn(bureau, created.id, [cadence, manual.workflowId]);
    });
  } finally {
    await bureau.dispose();
  }
  note(`Weft: ${JSON.stringify(onWeft)}`);
  assert.deepEqual(onTemporal, onWeft);
}

/**
 * A pause that reaches the controller in the same activation as its due occurrence comes after
 * the occurrence, as on Weft, whose tick fires what came due before any later command.
 */
async function lateness() {
  const bureau = await temporalBureau('corvidae-patient-schedules');
  try {
    const created = await bureau.schedules.create({
      agentName: 'reporter',
      input: 'On time.',
      spec: '1h',
      principal,
    });
    assert(created !== undefined);
    const due = created.nextFireAt!;
    const starter = await worker();
    await starter.runUntil(() =>
      waitUntil(
        async () => {
          const history = await environment.client.workflow.getHandle(created.id).fetchHistory();
          return history.events!.length > 3;
        },
        { message: 'the controller to wait for its occurrence' },
      ),
    );
    // The occurrence comes due while no Worker runs; the pause waits for one beside it.
    await skipTo(due);
    const paused = bureau.schedules.pause(created.id);
    const returning = await worker();
    await returning.runUntil(async () => {
      assert.equal(await paused, true);
      const read = await bureau.schedules.get(created.id);
      assert.equal(read?.status, 'paused');
      assert.equal(read.lastFireAt, due);
      await waitUntil(() => fired.has(`fired:${created.id}:${String(due)}`), {
        message: 'the occurrence to start',
      });
      await waitUntil(() => quiet(created.id), { message: 'the controller to settle' });
      assert.equal(asked['temporal:reporter'], 1);
    });
  } finally {
    await bureau.dispose();
  }
}

const sections: Record<string, () => Promise<void>> = {
  occurrences,
  unstartable,
  wedge,
  origin,
  lateness,
};
try {
  const run = sections[section];
  assert(run !== undefined, `no section "${section}"`);
  await run();
  process.stdout.write(`Bureau Temporal schedule ${section} verified.\n`);
} finally {
  note('stopping the Temporal server');
  await environment.teardown();
}
