/**
 * COR-3185: `bureau.schedules` on a Bureau built with the Temporal driver, over the fake client,
 * against a Weft-backed Bureau at the same instant. Each operation answers the same shape, with the
 * same errors, and creates or changes no Weft schedule; another owner reads, changes and lists
 * none of it; and a schedule's controller steps through a daylight-saving change, a late tick and
 * an overlapping run as Weft's engine does.
 */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';

import type { ScheduleSummary } from '@lostgradient/weft';

import type { BureauSchedules } from '../bureau-types/schedules';
import { openBureau, OWNER, rpc } from '../http/management/management-fixtures.test-support';
import { createTemporalBureauExecution } from './driver';
import { createFakeTemporal, type FakeExecution } from './fake-temporal.test-support';
import {
  type ScheduleCommand,
  type ScheduleControllerStart,
  type ScheduleRecord,
  type ScheduledRunResult,
  type TemporalScheduledRun,
  scheduleCommandUpdate,
  scheduleControllerWorkflowName,
  scheduleRecordMemoKey,
} from './schedule-contract';
import { advanceSchedule, createScheduleRecord, missedFiresOf } from './schedule-record';

/** Noon UTC on Wed, Oct 28, 2026, which both Bureaus read as now. */
const NOW = Date.parse('2026-10-28T12:00:00.000Z');

afterEach(() => {
  setSystemTime();
});

/**
 * A fake Temporal whose schedule controllers apply each command with the controller's own step,
 * and start a run now as a running session execution, so a second one overlaps it.
 */
function controlledTemporal() {
  const temporal = createFakeTemporal({
    onUpdate: async (execution, name, args) => {
      if (name !== scheduleCommandUpdate) throw new Error(`No Update "${name}"`);
      return step(execution, args[0] as ScheduleCommand);
    },
  });
  let started = 0;
  async function step(execution: FakeExecution, command: ScheduleCommand) {
    const { identity } = execution.args[0] as ScheduleControllerStart;
    const record = execution.memo[scheduleRecordMemoKey] as ScheduleRecord;
    const advanced = advanceSchedule({
      identity,
      record,
      now: Date.now(),
      step: { kind: 'command', command },
    });
    let next = advanced.record;
    let outcome = advanced.outcome;
    if (advanced.start !== undefined) {
      const blocking = advanced.start.blockingRunId;
      const blockingEnded =
        blocking === undefined ||
        temporal.executions.get(blocking.split('@')[0] ?? '')?.status.name !== 'RUNNING';
      let result: ScheduledRunResult;
      if (!blockingEnded && advanced.start.overlap === 'skip') {
        result = { outcome: 'skipped', blockingRunId: blocking };
      } else {
        started += 1;
        const workflowId = `bureau-${'0'.repeat(63)}${String(started)}`;
        const run = await temporal.workflow.start('bureauAgentSession', { workflowId });
        result = {
          outcome: 'started',
          runId: `${workflowId}@${run.firstExecutionRunId}`,
          sessionId: workflowId,
          blockingEnded: blocking !== undefined,
        };
      }
      const settled = advanceSchedule({
        identity,
        record: next,
        now: Date.now(),
        step: { kind: 'settle', start: advanced.start, result },
      });
      next = settled.record;
      outcome = settled.outcome ?? outcome;
    }
    execution.memo[scheduleRecordMemoKey] = next;
    return outcome;
  }
  return temporal;
}

async function openBoth() {
  setSystemTime(new Date(NOW));
  const temporal = controlledTemporal();
  // Durable history on both, so each records a schedule's events where `schedules.events` reads.
  const weft = await openBureau({ id: 'weft-bureau', durableHistory: true });
  const engine = await openBureau({
    id: 'temporal-bureau',
    durableHistory: true,
    bureauOptions: {
      execution: createTemporalBureauExecution({
        client: temporal.client,
        taskQueue: 'queue',
        resolveAgent: (name) =>
          name === 'default' ? { revision: 'default-r1', maximumSteps: 1 } : undefined,
      }),
    },
  });
  return {
    temporal,
    weft,
    engine,
    async dispose() {
      await weft.dispose();
      await engine.dispose();
    },
  };
}

/** A summary with what each engine names for itself, its ID and its current Run, made alike. */
function shapeOf(summary: ScheduleSummary | null | undefined) {
  if (summary === null || summary === undefined) return summary;
  return {
    ...summary,
    id: '<schedule>',
    ...(summary.currentWorkflowId === undefined ? {} : { currentWorkflowId: '<run>' }),
  };
}

/** What a call answered, or the class, code and message of what it threw, with IDs made alike. */
async function answerOf(call: () => Promise<unknown>, ids: readonly string[]) {
  const alike = (text: string) =>
    ids.reduce((replaced, id) => replaced.replaceAll(id, '<schedule>'), text);
  try {
    const answer = await call();
    // A Run's ID is each engine's own: a Weft workflow ID, or a Temporal Run's reference.
    const runs = (key: string, value: unknown) =>
      (key === 'workflowId' || key === 'blockingWorkflowId') && typeof value === 'string'
        ? '<run>'
        : value;
    return { answer: JSON.parse(alike(JSON.stringify(answer ?? null, runs))) as unknown };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {
      thrown: error.constructor.name,
      code: (error as { code?: unknown }).code,
      message: alike(error.message),
    };
  }
}

describe('bureau.schedules on Temporal, beside a Weft-backed Bureau', () => {
  it('answers every operation on an agent schedule as Weft does, and makes no Weft schedule', async () => {
    const both = await openBoth();
    try {
      // One Bureau at a time, each on the same clock, so the second schedule is the newer one.
      const transcripts: [string, unknown][][] = [];
      for (const { bureau } of [both.weft, both.engine]) {
        transcripts.push(
          await (async () => {
            setSystemTime(new Date(NOW));
            const schedules: BureauSchedules = bureau.schedules;
            const created = await schedules.create({
              agentName: 'default',
              input: 'Summarize yesterday.',
              spec: '15m',
              principal: OWNER.alice,
            });
            const id = created!.id;
            setSystemTime(new Date(NOW + 1000));
            const chat = await schedules.create({
              agentName: 'default',
              input: 'Keep going.',
              spec: '0 9 * * 1-5',
              timeZone: 'America/Los_Angeles',
              continueChat: true,
              principal: OWNER.alice,
            });
            const ids = [id, chat!.id];
            const read = async () => shapeOf(await schedules.get(id));
            const steps: [string, unknown][] = [];
            const record = async (label: string, call: () => Promise<unknown>) => {
              steps.push([label, await answerOf(call, ids)]);
              steps.push([`${label}: then`, await read()]);
            };
            steps.push(['create', shapeOf(created)]);
            steps.push(['create a continuing chat', shapeOf(chat)]);
            await record('list', async () => {
              const listed = await schedules.list({ limit: 1, offset: 1 });
              return { ...listed, items: listed?.items.map(shapeOf) };
            });
            await record('pause', () => schedules.pause(id));
            await record('pause again', () => schedules.pause(id));
            await record('resume', () => schedules.resume(id));
            await record('stale pause', () => schedules.pause(id, { expectedRevision: 7 }));
            await record('pause with a negative revision', () =>
              schedules.pause(id, { expectedRevision: -1 }),
            );
            await record('update with a fractional revision', () =>
              schedules.update(id, { spec: '1h' }, { expectedRevision: 1.5 }),
            );
            await record('skip a fractional occurrence', () =>
              schedules.skipNext(id, undefined, 1.5),
            );
            await record('unskip no occurrence', () =>
              schedules.unskip(id, undefined as unknown as number),
            );
            await record('resume an active schedule', () => schedules.resume(id));
            await record('update', () =>
              schedules.update(id, { spec: '30m', description: 'half' }),
            );
            await record('update the text', () =>
              schedules.update(id, { spec: '30m', input: 'Summarize today.' }),
            );
            await record('preview the new text', () => schedules.inputPreview(id));
            await record('update to an unknown agent', () =>
              schedules.update(id, { spec: '30m', agentName: 'nobody' }),
            );
            await record('update with a stale revision', () =>
              schedules.update(id, { spec: '1h' }, { expectedRevision: 1 }),
            );
            await record('update to overlap allow on a continuing chat', () =>
              schedules.update(chat!.id, { spec: '1h', overlap: 'allow' }),
            );
            await record('create with an unknown agent', () =>
              schedules.create({ agentName: 'nobody', input: 'x', spec: '1h' }),
            );
            await record('create with a refused overlap', () =>
              schedules.create({
                agentName: 'default',
                input: 'x',
                spec: '1h',
                overlap: 'queue' as 'skip',
              }),
            );
            await record('create with an unknown zone', () =>
              schedules.create({
                agentName: 'default',
                input: 'x',
                spec: '0 9 * * *',
                timeZone: 'Mars/Base',
              }),
            );
            const next = (await schedules.get(id))!.nextFireAt!;
            await record('skip', () => schedules.skipNext(id));
            await record('skip not next', () => schedules.skipNext(id, undefined, next + 1));
            await record('unskip', () => schedules.unskip(id, next));
            await record('run now', () => schedules.runNow(id));
            await record('run now, overlapping', () => schedules.runNow(id));
            await record('missed', () => schedules.missed(id));
            await record('missed, limited', () => schedules.missed(id, { limit: 0 }));
            await record('agent', () => schedules.agentName(id));
            await record('preview', () => schedules.inputPreview(id));
            await record('continues chat', () => schedules.continuesChat(id));
            await record('chat continues chat', () => schedules.continuesChat(chat!.id));
            await record('blocker', () => schedules.blocker(id));
            await record('reassign', () =>
              schedules.reassign(id, {
                administrator: OWNER.alice,
                targetOwner: OWNER.bob,
                expectedRevision: 1,
              }),
            );
            await record('cancel, dry run', () => schedules.cancel(id, { dryRun: true }));
            await record('cancel', () => schedules.cancel(id));
            await record('resume cancelled', () => schedules.resume(id));
            await record('run cancelled', () => schedules.runNow(id));
            await record('cancel again', () => schedules.cancel(id));
            // What the Bureau recorded of the schedule: its creation and each change, as on Weft.
            await record('events', async () => {
              const page = await schedules.events(id);
              return page !== undefined && 'events' in page
                ? page.events.map(({ kind, payload }) => ({ kind, payload }))
                : page;
            });
            return steps;
          })(),
        );
      }
      expect(transcripts[1]).toEqual(transcripts[0]);
      // Nothing of it reached the Temporal-backed Bureau's own Weft engine.
      const onWeft = await both.engine.bureau.durableEngine()?.listSchedules();
      expect(onWeft?.items).toEqual([]);
      expect(
        [...both.temporal.executions.values()].filter(
          ({ type }) => type === scheduleControllerWorkflowName,
        ),
      ).toHaveLength(2);
    } finally {
      await both.dispose();
    }
  });

  it("reports Weft's next occurrence for each cadence, and refuses what Weft refuses", async () => {
    const both = await openBoth();
    try {
      const specs = ['0 9 * * 1-5', '30 15 9 * * *', '0 12 13 * 5', '5/15 * * * *'];
      const refused = ['@daily', '0 0 9 * * 1 2026'];
      const answers = await Promise.all(
        [both.weft, both.engine].map(async ({ bureau }) => {
          const answered: unknown[] = [];
          for (const spec of [...specs, ...refused]) {
            answered.push(
              await answerOf(async () => {
                const summary = await bureau.schedules.create({
                  agentName: 'default',
                  input: 'Report.',
                  spec,
                  timeZone: 'UTC',
                  principal: OWNER.alice,
                });
                return summary?.nextFireAt;
              }, []),
            );
          }
          return answered;
        }),
      );
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[0]!.slice(0, specs.length)).toEqual([
        { answer: Date.parse('2026-10-29T09:00:00.000Z') },
        { answer: Date.parse('2026-10-29T09:15:30.000Z') },
        { answer: Date.parse('2026-10-30T12:00:00.000Z') },
        { answer: Date.parse('2026-10-28T12:05:00.000Z') },
      ]);
      expect(answers[0]!.slice(specs.length)).toEqual([
        {
          thrown: 'Error',
          code: undefined,
          message: 'Cron expression must have 5 fields or 6 fields with seconds',
        },
        {
          thrown: 'Error',
          code: undefined,
          message: 'Cron expression must have 5 fields or 6 fields with seconds',
        },
      ]);
    } finally {
      await both.dispose();
    }
  });

  it('shows another owner none of a schedule: not as a read, a change, or in a listing', async () => {
    const both = await openBoth();
    try {
      const { bureau, handler } = both.engine;
      const created = await bureau.schedules.create({
        agentName: 'default',
        input: 'Mine.',
        spec: '15m',
        principal: OWNER.alice,
      });
      const scheduleId = created!.id;
      const asAlice = await rpc(handler, 'bureau.schedules.get', { scheduleId }, 'alice-key');
      expect(asAlice.result).toMatchObject({ id: scheduleId });
      // A schedule of this Bureau's shape that does not exist, which bob's answers must match.
      const unknownId = `${scheduleId.slice(0, -36)}00000000-0000-4000-8000-000000000000`;
      for (const [method, extra] of [
        ['bureau.schedules.get', {}],
        ['bureau.schedules.pause', {}],
        ['bureau.schedules.resume', {}],
        ['bureau.schedules.update', { spec: '1h' }],
        ['bureau.schedules.skipnext', {}],
        ['bureau.schedules.runnow', {}],
        ['bureau.schedules.missed', {}],
        ['bureau.schedules.cancel', {}],
      ] as const) {
        const asBob = await rpc(handler, method, { scheduleId, ...extra }, 'bob-key');
        const unknown = await rpc(handler, method, { scheduleId: unknownId, ...extra }, 'bob-key');
        expect(asBob.error).toBeDefined();
        expect({
          method,
          answer: JSON.parse(JSON.stringify(asBob).replaceAll(scheduleId, '<id>')),
        }).toEqual({
          method,
          answer: JSON.parse(JSON.stringify(unknown).replaceAll(unknownId, '<id>')),
        });
      }
      const listed = await rpc(handler, 'bureau.schedules.list', {}, 'bob-key');
      expect(listed.result?.['schedules']).toEqual([]);
      // Nothing bob sent changed it.
      expect(await bureau.schedules.get(scheduleId)).toEqual(created);
    } finally {
      await both.dispose();
    }
  });
});

describe("a schedule controller's ticks", () => {
  const run: TemporalScheduledRun = {
    agentName: 'default',
    input: 'Report.',
    scheduleId: 'daily',
    principal: 'alice',
    definition: { revision: 'r1', maximumSteps: 1 },
  };
  const identity = { version: 1, scope: 'scope', principal: 'alice', scheduleId: 'daily' } as const;
  const at = (iso: string) => Date.parse(iso);
  const iso = (timestamp: number | null | undefined) =>
    timestamp === null || timestamp === undefined ? null : new Date(timestamp).toISOString();
  const created = (spec: string, now: string, timeZone = 'America/Los_Angeles') =>
    createScheduleRecord({
      scheduleId: 'daily',
      spec,
      timeZone,
      run,
      now: at(now),
      pollIntervalMilliseconds: 1000,
      taskQueue: 'queue',
    });
  /**
   * A tick at `now`, then its start settled as started, as the controller takes them. `lateSince`
   * is when the controller was first free to take the occurrence; left out, its due time.
   */
  const tick = (record: ScheduleRecord, now: string, lateSince = 0) => {
    const woken = advanceSchedule({
      identity,
      record,
      now: at(now),
      step: { kind: 'wake', lateSince },
    });
    if (woken.start === undefined) return { record: woken.record, started: undefined };
    const settled = advanceSchedule({
      identity,
      record: woken.record,
      now: at(now),
      step: {
        kind: 'settle',
        start: woken.start,
        result: {
          outcome: 'started',
          runId: `run-${now}@00000000-0000-0000-0000-000000000000`,
          sessionId: 'session',
          blockingEnded: false,
        },
      },
    });
    return { record: settled.record, started: woken.start.occurrence };
  };

  it('starts a daily 01:30 once on fall-back day, as Weft does', () => {
    let record = created('30 1 * * *', '2026-10-31T12:00:00.000Z');
    expect(iso(record.schedule.nextFireAt)).toBe('2026-11-01T08:30:00.000Z');
    const starts: (string | null)[] = [];
    for (const now of [
      '2026-11-01T08:30:00.000Z',
      '2026-11-01T09:30:00.000Z',
      '2026-11-02T09:30:00.000Z',
    ]) {
      const ticked = tick(record, now);
      record = ticked.record;
      if (ticked.started !== undefined) starts.push(iso(ticked.started));
    }
    expect(starts).toEqual(['2026-11-01T08:30:00.000Z', '2026-11-02T09:30:00.000Z']);
    expect(record.schedule.missedFireCount).toBe(0);
    expect(record.missed).toEqual([]);
  });

  it("records a spring-forward day's lost 02:30 as Weft's dst-gap row, and starts nothing", () => {
    let record = created('30 2 * * *', '2026-03-07T11:00:00.000Z');
    expect(iso(record.schedule.nextFireAt)).toBe('2026-03-08T10:00:00.000Z');
    const ticked = tick(record, '2026-03-08T10:00:00.000Z');
    record = ticked.record;
    expect(ticked.started).toBeUndefined();
    expect(record.schedule.missedFireCount).toBe(1);
    expect(iso(record.schedule.lastMissedFireAt)).toBe('2026-03-08T10:00:00.000Z');
    expect(record.schedule.lastFireAt).toBeUndefined();
    expect(iso(record.schedule.nextFireAt)).toBe('2026-03-09T09:30:00.000Z');
    expect(missedFiresOf(record.missed)).toEqual([
      {
        scheduleId: 'daily',
        occurrence: at('2026-03-08T10:00:00.000Z'),
        reason: 'dst-gap',
        count: 1,
        recordedAt: at('2026-03-08T10:00:00.000Z'),
      },
    ]);
  });

  it('starts nothing for an occurrence reached past the late limit, and records each one missed', () => {
    let record = created('15m', '2026-10-28T12:00:00.000Z', 'UTC');
    // The Worker came back 31 minutes after the first occurrence: two are due, and both are late.
    const ticked = tick(record, '2026-10-28T12:46:00.000Z');
    record = ticked.record;
    expect(ticked.started).toBeUndefined();
    expect(
      missedFiresOf(record.missed).map(({ occurrence, reason }) => [iso(occurrence), reason]),
    ).toEqual([
      ['2026-10-28T12:45:00.000Z', 'late'],
      ['2026-10-28T12:30:00.000Z', 'late'],
      ['2026-10-28T12:15:00.000Z', 'late'],
    ]);
    expect(iso(record.schedule.nextFireAt)).toBe('2026-10-28T13:00:00.000Z');
    // Within the limit, the next one starts.
    expect(tick(record, '2026-10-28T13:00:01.500Z').started).toBe(at('2026-10-28T13:00:00.000Z'));
  });

  it('starts an occurrence a command held the controller past, counting lateness from its end', () => {
    const record = created('15m', '2026-10-28T12:00:00.000Z', 'UTC');
    // A run started now took the controller from 12:14:59 to 12:15:09, past the 12:15 occurrence:
    // as on Weft, whose tick reached it on time and stood aside, it is not late.
    const held = tick(record, '2026-10-28T12:15:09.500Z', at('2026-10-28T12:15:09.000Z'));
    expect(held.started).toBe(at('2026-10-28T12:15:00.000Z'));
    expect(held.record.missed).toEqual([]);
    // Reached as late with nothing holding the controller, it is missed.
    const late = tick(record, '2026-10-28T12:15:09.500Z');
    expect(late.started).toBeUndefined();
    expect(late.record.missed.map(({ reason }) => reason)).toEqual(['late']);
  });
});
