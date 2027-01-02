/**
 * COR-3185: `bureau.schedules` on a Bureau built with the Temporal driver, over the fake client,
 * against a Weft-backed Bureau at the same instant. Each operation answers the same shape, with the
 * same errors, and creates or changes no Weft schedule; another owner reads, changes and lists
 * none of it; and a schedule's controller steps through a daylight-saving change, a late tick and
 * an overlapping run as Weft's engine does.
 */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';
import { AgentScheduledEvent } from '@lostgradient/operative';
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import type { Storage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { ScheduleSummary } from '@lostgradient/weft';

import type { BureauSchedules } from '../bureau-types/schedules';
import { eventActorOf } from '../event-actor';
import { ScheduleChatUnavailableError } from '../schedule-chat';
import { admitScheduleRename } from '../schedule-rename-capability';
import {
  openBureau,
  type OpenedBureau,
  OWNER,
  rpc,
} from '../http/management/management-fixtures.test-support';
import { workspaceAdministratorDirectory } from '../http/workspace-privacy-fixtures.test-support';
import { SCHEDULE_TRANSITION_KEY_PREFIX } from '../schedule-transition-outbox';
import { createSqliteStorageFixture } from '../test/storage-fixtures';
import { createTemporalBureauExecution } from './driver';
import {
  createFakeTemporal,
  type FakeExecution,
  type FakeTemporalOptions,
} from './fake-temporal.test-support';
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
function controlledTemporal(
  options: Pick<FakeTemporalOptions, 'beforeList' | 'beforeDescribe' | 'beforeUpdate'> & {
    /**
     * Whether the Update carrying `command` fails: `'before'` the controller takes it, as an Update
     * no Worker answers fails, or `'after'` it took it, as an Update whose answer was lost fails.
     */
    readonly refuse?: (command: ScheduleCommand) => 'before' | 'after' | undefined;
    /** Called once the controller has taken a command, before the Update answers. */
    readonly afterApply?: (command: ScheduleCommand) => void;
  } = {},
) {
  const commands: ScheduleCommand[] = [];
  let loseAnswer = false;
  const temporal = createFakeTemporal({
    ...options,
    afterUpdate: () => {
      if (loseAnswer) {
        loseAnswer = false;
        throw new Error('The answer to the Update was lost');
      }
    },
    onUpdate: async (execution, name, args) => {
      if (name !== scheduleCommandUpdate) throw new Error(`No Update "${name}"`);
      const command = args[0] as ScheduleCommand;
      commands.push(command);
      const refused = options.refuse?.(command);
      if (refused === 'before') throw new Error('The Update was not answered');
      const answer = await step(execution, command);
      options.afterApply?.(command);
      if (refused === 'after') loseAnswer = true;
      return answer;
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
  return Object.assign(temporal, { commands });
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
    // Each skip's identity is its own.
    ...(summary.skipIdentities === undefined
      ? {}
      : {
          skipIdentities: summary.skipIdentities.map(({ occurrence }) => ({
            occurrence,
            identity: '<skip>',
          })),
        }),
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
  it('does not treat an unavailable or invalid cutover occupant as a sealed start', async () => {
    let unavailable = false;
    const temporal = createFakeTemporal({
      beforeDescribe: () => {
        if (unavailable) throw new Error('description unavailable');
      },
    });
    const schedules = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    })('cutover-scope').schedules!;
    const created = await schedules.create({ agentName: 'default', input: 'Report', spec: '1h' });
    const id = `${created.summary.id.slice(0, -1)}${created.summary.id.endsWith('0') ? '1' : '0'}`;
    await temporal.workflow.start('unrelated', { workflowId: id });
    const admission = admitScheduleRename('default');
    unavailable = true;
    expect(await rejectionOf(schedules.sealMissingForRename(id, admission))).toMatchObject({
      message: 'description unavailable',
    });
    unavailable = false;
    expect(await rejectionOf(schedules.sealMissingForRename(id, admission))).toMatchObject({
      message: `Schedule "${id}" has an invalid cutover occupant.`,
    });
    expect(
      await rejectionOf(schedules.sealMissingForRename(id, { renameFrom: 'default' })),
    ).toMatchObject({ message: 'Invalid schedule cutover admission.' });
  });
  it('snapshots the create actor before awaiting the controller start', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const temporal = createFakeTemporal({
      beforeStart: async (type) => {
        if (type === scheduleControllerWorkflowName) {
          entered.resolve();
          await release.promise;
        }
      },
    });
    const execution = createTemporalBureauExecution({
      client: temporal.client,
      taskQueue: 'queue',
      resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
    });
    const opened = await openBureau({ bureauOptions: { execution } });
    const actor = { principal: 'before' };
    let observed: unknown;
    opened.bureau.addEventListener(AgentScheduledEvent.type, (event) => {
      observed = eventActorOf(event);
    });
    try {
      const pending = opened.bureau.schedules.create(
        { agentName: 'default', input: 'Report', spec: '15m' },
        { actor },
      );
      await entered.promise;
      actor.principal = 'after';
      release.resolve();
      await pending;
      expect(observed).toEqual({ principal: 'before' });
    } finally {
      release.resolve();
      await opened.dispose();
    }
  });
  it('rejects an overlapping continuing chat at creation', async () => {
    const both = await openBoth();
    try {
      for (const { bureau } of [both.weft, both.engine]) {
        const error = await rejectionOf(
          bureau.schedules.create({
            agentName: 'default',
            input: 'Hello',
            spec: '15m',
            principal: OWNER.alice,
            continueChat: true,
            overlap: 'allow',
          }),
        );
        expect(error).toMatchObject({ code: 'BAD_REQUEST' });
      }
    } finally {
      await both.dispose();
    }
  });

  it('does not accept caller-created saved-agent cutover authority', async () => {
    const temporal = controlledTemporal();
    const schedules = executionOn(temporal)('temporal-bureau').schedules!;
    const denied = await rejectionOf(
      schedules.update('any', { spec: '1h', agentName: 'other' }, undefined, {
        renameFrom: 'default',
      }),
    );
    expect(denied).toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('gives each create a distinct bounded owner-scoped schedule ID that persists', async () => {
    const both = await openBoth();
    try {
      const definition = {
        agentName: 'default',
        input: 'Report.',
        spec: '15m',
        principal: OWNER.alice,
      };
      const first = await both.engine.bureau.schedules.create(definition);
      const second = await both.engine.bureau.schedules.create(definition);
      const other = await both.engine.bureau.schedules.create({
        ...definition,
        principal: OWNER.bob,
      });
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      expect(other).toBeDefined();
      expect(new Set([first!.id, second!.id, other!.id]).size).toBe(3);
      expect(first!.id).toMatch(/^bureau-recurring-[0-9a-f]{64}-[0-9a-f]{32}$/);
      expect(first!.id.length).toBeLessThanOrEqual(128);
      const stored = await both.engine.bureau.schedules.get(first!.id);
      expect(stored?.id).toBe(first!.id);
    } finally {
      await both.dispose();
    }
  });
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
            // A filter Weft refuses is refused before anything is listed (COR-3185, item 7).
            await record('list with a negative limit', () => schedules.list({ limit: -1 }));
            await record('list with a null filter', () => schedules.list(null as never));
            // A chat the schedule makes is named when it is asked for (item 10).
            await record('a continuing chat names its session when created', async () => {
              const page = await schedules.events(chat!.id);
              return page !== undefined && 'events' in page
                ? page.events.map(({ kind, payload }) => ({
                    kind,
                    namesSession:
                      typeof (payload as { sessionId?: unknown }).sessionId === 'string',
                  }))
                : page;
            });
            await record('update to a reserved session', () =>
              schedules.update(id, { spec: '15m', sessionId: 'goal-reserved' }),
            );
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
            const identity = (await schedules.get(id))!.skipIdentities![0]!.identity;
            await record('unskip another skip', () =>
              schedules.unskip(id, next, { skipIdentity: 'another' }),
            );
            expect((await schedules.get(id))!.skippedOccurrences).toEqual([next]);
            await record('unskip the skip it names', () =>
              schedules.unskip(id, next, { skipIdentity: identity }),
            );
            expect((await schedules.get(id))!.skippedOccurrences).toBeUndefined();
            await record('skip again', () => schedules.skipNext(id));
            await record('unskip the earlier skip', () =>
              schedules.unskip(id, next, { skipIdentity: identity }),
            );
            // An update that keeps the occurrence keeps its skip, and which one it is.
            const again = (await schedules.get(id))!.skipIdentities!;
            await schedules.update(id, { spec: '30m', description: 'kept' });
            expect((await schedules.get(id))!.skipIdentities).toEqual(again);
            await record('unskip', () => schedules.unskip(id, next));
            await record('run now', () => schedules.runNow(id));
            setSystemTime(new Date(NOW + 5000));
            await record('run now, overlapping', () => schedules.runNow(id));
            const skipped = await schedules.get(id);
            expect(skipped?.lastSkippedAt).toBe(NOW + 5000);
            expect(skipped?.skippedCount).toBe(1);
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

  it('refuses a run now into a chat the schedule can’t go on in, before the controller is asked', async () => {
    const both = await openBoth();
    try {
      const { bureau } = both.engine;
      const chatOf = async (owner: string, commandId: string) => {
        const started = await bureau.execution.start({
          principal: owner,
          agentName: 'default',
          commandId,
          input: 'Remember this.',
        });
        if (started.status !== 'admitted') throw new Error('the chat did not start');
        const { id } = started.reference.session;
        both.temporal.complete(id, undefined);
        return id;
      };
      const scheduleInto = async (sessionId: string) => {
        const created = await bureau.schedules.create({
          agentName: 'default',
          input: 'Go on.',
          spec: '1h',
          sessionId,
          principal: OWNER.alice,
        });
        return created!.id;
      };
      /** Changes what the schedule's controller holds as its Run. */
      const retarget = (scheduleId: string, change: Partial<TemporalScheduledRun>) => {
        const { memo } = both.temporal.executions.get(scheduleId)!;
        const record = memo[scheduleRecordMemoKey] as ScheduleRecord;
        const input = { ...record.schedule.input, ...change };
        memo[scheduleRecordMemoKey] = { ...record, schedule: { ...record.schedule, input } };
      };

      const deletedChat = await chatOf(OWNER.alice, 'deleted');
      const archivedChat = await chatOf(OWNER.alice, 'archived');
      const kept = await chatOf(OWNER.alice, 'kept');
      const bobs = await chatOf(OWNER.bob, 'bobs');
      const bobsDeleted = await chatOf(OWNER.bob, 'bobs deleted');
      const [intoDeleted, intoArchived, ofAnotherAgent, intoBobs, intoBobsDeleted, intoKept] = [
        await scheduleInto(deletedChat),
        await scheduleInto(archivedChat),
        await scheduleInto(kept),
        await scheduleInto(kept),
        await scheduleInto(kept),
        await scheduleInto(kept),
      ];
      await bureau.contexts.delete(deletedChat);
      await bureau.contexts.archive(archivedChat);
      await bureau.contexts.delete(bobsDeleted);
      retarget(ofAnotherAgent, { agentName: 'another' });
      retarget(intoBobs, { sessionId: bobs });
      retarget(intoBobsDeleted, { sessionId: bobsDeleted });

      for (const [scheduleId, cause] of [
        [intoDeleted, 'chat-deleted'],
        [intoArchived, 'chat-archived'],
        [ofAnotherAgent, 'chat-of-another-agent'],
        [intoBobs, 'chat-not-found'],
        [intoBobsDeleted, 'chat-not-found'],
      ] as const) {
        const error = await rejectionOf(bureau.schedules.runNow(scheduleId));
        expect(error).toEqual(new ScheduleChatUnavailableError(cause));
      }
      expect(both.temporal.commands).toEqual([]);

      expect(await bureau.schedules.runNow(intoKept)).toMatchObject({ outcome: 'started' });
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

/**
 * A store whose reads of pending schedule transitions fail while `failingReads` is set, and whose
 * writes of one fail while `failingWrites` is set.
 */
function failingTransitionStore() {
  // A persistent store, so the Bureau keeps the event history a restart reads.
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  const inner = fixture.storage;
  const state = { failingReads: false, failingWrites: false };
  const get: Storage['get'] = async (key) => {
    if (state.failingReads && key.startsWith(SCHEDULE_TRANSITION_KEY_PREFIX)) {
      throw new Error('The transition record could not be read');
    }
    return inner.get(key);
  };
  const refuseRecord = (operations: Parameters<Storage['batch']>[0]) => {
    if (
      state.failingWrites &&
      operations.some(
        (operation) =>
          operation.type === 'put' && operation.key.startsWith(SCHEDULE_TRANSITION_KEY_PREFIX),
      )
    ) {
      throw new Error('The transition record could not be written');
    }
  };
  const batch: Storage['batch'] = async (operations) => {
    refuseRecord(operations);
    return inner.batch(operations);
  };
  // Weft writes a schedule and its pending transition in one conditional write.
  const conditionalBatch: Storage['conditionalBatch'] = async (conditions, operations) => {
    refuseRecord(operations);
    return inner.conditionalBatch!(conditions, operations);
  };
  const storage = new Proxy(inner, {
    get(target, property) {
      if (property === 'get') return get;
      if (property === 'batch') return batch;
      if (property === 'conditionalBatch') return conditionalBatch;
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { storage, state, dispose: () => fixture.dispose() };
}

/** A Temporal execution over `temporal`, as `openBoth` builds it. */
function executionOn(temporal: ReturnType<typeof controlledTemporal>) {
  return createTemporalBureauExecution({
    client: temporal.client,
    taskQueue: 'queue',
    resolveAgent: (name) =>
      name === 'default' ? { revision: 'default-r1', maximumSteps: 1 } : undefined,
  });
}

/** The record a controller was started with. */
function createdRecordOf(execution: FakeExecution): ScheduleRecord {
  return (execution.args[0] as ScheduleControllerStart).record;
}

/** The keys of every schedule transition still pending in the Bureau's store. */
async function pendingTransitions(opened: OpenedBureau): Promise<string[]> {
  const keys: string[] = [];
  const storage = opened.bureau.durableEngine()?.storage;
  if (storage === undefined) return keys;
  for await (const [key] of storage.scan(SCHEDULE_TRANSITION_KEY_PREFIX)) keys.push(key);
  return keys;
}

/** The kinds of the events the Bureau recorded of a schedule, in order. */
async function eventKinds(schedules: BureauSchedules, scheduleId: string) {
  const page = await schedules.events(scheduleId);
  return page !== undefined && 'events' in page ? page.events.map(({ kind }) => kind) : page;
}

describe('a transition of a schedule on Temporal, recorded as on Weft', () => {
  type TransitionStore = ReturnType<typeof failingTransitionStore>;

  it('recovers an applied Update after more than 64 later transitions', async () => {
    const store = failingTransitionStore();
    let arm = true;
    const temporal = controlledTemporal({
      afterApply: (command) => {
        if (arm && command.kind === 'pause') {
          arm = false;
          store.state.failingReads = true;
        }
      },
    });
    const open = () =>
      openBureau({
        id: 'temporal-bureau',
        storage: store.storage,
        durableHistory: true,
        bureauOptions: { execution: executionOn(temporal) },
      });
    const first = await open();
    let peer: OpenedBureau | undefined;
    try {
      const created = await first.bureau.schedules.create({
        agentName: 'default',
        input: 'Report',
        spec: '15m',
        principal: OWNER.alice,
      });
      expect(created).toBeDefined();
      expect(await first.bureau.schedules.pause(created!.id)).toBe(true);
      for (let index = 0; index < 65; index += 1) {
        await first.bureau.schedules.resume(created!.id);
        await first.bureau.schedules.pause(created!.id);
      }
      const pending = await pendingTransitions(first);
      expect(pending.length).toBeGreaterThan(64);
      store.state.failingReads = false;
      peer = await open();
      expect(await pendingTransitions(peer)).toEqual([]);
      const history = await peer.bureau.schedules.events(created!.id, { limit: 200 });
      expect(
        history && 'events' in history
          ? history.events.filter((event) => event.kind === 'schedule.paused')
          : [],
      ).toHaveLength(66);
    } finally {
      store.state.failingReads = false;
      await peer?.dispose();
      await first.dispose();
      await store.dispose();
    }
  });

  it('keeps a peer-observed intent while its owner has not submitted the Update', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const temporal = controlledTemporal({
      beforeUpdate: async (_execution, _name, args) => {
        if ((args[0] as ScheduleCommand).kind === 'pause') {
          entered.resolve();
          await release.promise;
        }
      },
    });
    const store = failingTransitionStore();
    const open = () =>
      openBureau({
        id: 'temporal-bureau',
        storage: store.storage,
        durableHistory: true,
        bureauOptions: { execution: executionOn(temporal) },
      });
    const first = await open();
    let peer: OpenedBureau | undefined;
    try {
      const created = await first.bureau.schedules.create({
        agentName: 'default',
        input: 'Report',
        spec: '15m',
        principal: OWNER.alice,
      });
      expect(created).toBeDefined();
      const pause = first.bureau.schedules.pause(created!.id);
      await entered.promise;
      peer = await open();
      expect(await pendingTransitions(peer)).toHaveLength(1);
      expect(await eventKinds(peer.bureau.schedules, created!.id)).toEqual(['schedule.created']);
      release.resolve();
      expect(await pause).toBe(true);
      expect(await eventKinds(first.bureau.schedules, created!.id)).toEqual([
        'schedule.created',
        'schedule.paused',
      ]);
      expect(await pendingTransitions(first)).toEqual([]);
    } finally {
      release.resolve();
      await peer?.dispose();
      await first.dispose();
      await store.dispose();
    }
  });

  /**
   * Pauses a schedule while its record cannot be written, `'writes'`, or cannot be written or read
   * once the pause committed, `'after-commit'`, then opens the Bureau again on the same store, as
   * a host that stopped before the record was written: what the pause answered, and the events
   * before and after the restart.
   */
  async function pauseThroughALostRecord(
    store: TransitionStore,
    open: (storage: Storage) => Promise<OpenedBureau>,
    fail: 'after-commit' | 'writes',
  ) {
    setSystemTime(new Date(NOW));
    try {
      return await pauseOn(open, store.storage, store.state, fail);
    } finally {
      await store.dispose();
    }
  }

  async function pauseOn(
    open: (storage: Storage) => Promise<OpenedBureau>,
    storage: Storage,
    state: TransitionStore['state'],
    fail: 'after-commit' | 'writes',
  ) {
    const first = await open(storage);
    let created: ScheduleSummary | undefined;
    let answered: unknown;
    let before: unknown;
    try {
      created = await first.bureau.schedules.create({
        agentName: 'default',
        input: 'Report.',
        spec: '15m',
        principal: OWNER.alice,
      });
      // Weft writes the record in the pause's own commit; the engine's controller arms the
      // failing writes once it took the pause.
      if (fail === 'after-commit') state.failingReads = true;
      else state.failingWrites = true;
      answered = await answerOf(() => first.bureau.schedules.pause(created!.id), [created!.id]);
      state.failingReads = false;
      state.failingWrites = false;
      before = await eventKinds(first.bureau.schedules, created!.id);
    } finally {
      state.failingReads = false;
      state.failingWrites = false;
      // The host stops: nothing drains the record before the next one opens.
      await first.dispose();
    }
    const second = await open(storage);
    try {
      const schedule = await second.bureau.schedules.get(created!.id);
      return {
        answered,
        before,
        after: await eventKinds(second.bureau.schedules, created!.id),
        status: schedule?.status,
        pending: await pendingTransitions(second),
      };
    } finally {
      await second.dispose();
    }
  }

  /** Both engines through `fail`, each on a store of its own. */
  async function onBoth(fail: 'after-commit' | 'writes') {
    const onWeft = await pauseThroughALostRecord(
      failingTransitionStore(),
      (storage) => openBureau({ id: 'weft-bureau', storage }),
      fail,
    );
    const store = failingTransitionStore();
    const temporal = controlledTemporal({
      afterApply: (command) => {
        if (fail === 'after-commit' && command.kind === 'pause') store.state.failingWrites = true;
      },
    });
    const onTemporal = await pauseThroughALostRecord(
      store,
      (storage) =>
        openBureau({
          id: 'temporal-bureau',
          storage,
          bureauOptions: { execution: executionOn(temporal) },
        }),
      fail,
    );
    return { onWeft, onTemporal };
  }

  it('answers a pause whose record failed after the commit, and records it after a restart', async () => {
    const { onWeft, onTemporal } = await onBoth('after-commit');
    expect(onWeft).toEqual({
      answered: { answer: true },
      before: ['schedule.created'],
      after: ['schedule.created', 'schedule.paused'],
      status: 'paused',
      pending: [],
    });
    expect(onTemporal).toEqual(onWeft);
  });

  it('refuses a pause whose record cannot be written, and changes nothing, as Weft does', async () => {
    const { onWeft, onTemporal } = await onBoth('writes');
    expect(onWeft).toMatchObject({
      before: ['schedule.created'],
      after: ['schedule.created'],
      status: 'active',
      pending: [],
    });
    expect(onWeft.answered).toHaveProperty('thrown');
    expect({ ...onTemporal, answered: 'thrown' in (onTemporal.answered as object) }).toEqual({
      ...onWeft,
      answered: true,
    });
  });

  /**
   * Pauses a schedule through an Update that fails `when`, and returns what the Bureau then
   * recorded of it, and whether it asked the controller if it applied the pause.
   */
  async function pauseThroughAFailedUpdate(when: 'before' | 'after') {
    let refuse = true;
    const temporal = controlledTemporal({
      refuse: (command) => {
        if (command.kind !== 'pause' || !refuse) return undefined;
        refuse = false;
        return when;
      },
    });
    setSystemTime(new Date(NOW));
    const opened = await openBureau({
      id: 'temporal-bureau',
      durableHistory: true,
      bureauOptions: { execution: executionOn(temporal) },
    });
    try {
      const created = await opened.bureau.schedules.create({
        agentName: 'default',
        input: 'Report.',
        spec: '15m',
        principal: OWNER.alice,
      });
      expect(await rejectionOf(opened.bureau.schedules.pause(created!.id))).toBeInstanceOf(Error);
      const schedule = await opened.bureau.schedules.get(created!.id);
      return {
        events: await eventKinds(opened.bureau.schedules, created!.id),
        pending: await pendingTransitions(opened),
        status: schedule?.status,
      };
    } finally {
      await opened.dispose();
    }
  }

  it('retains an uncertain pause while its controller Run is active', async () => {
    const result = await pauseThroughAFailedUpdate('before');
    expect(result.events).toEqual(['schedule.created']);
    expect(result.pending).toHaveLength(1);
    expect(result.status).toBe('active');
  });

  it('records a pause the controller applied once it says so, though its answer was lost', async () => {
    expect(await pauseThroughAFailedUpdate('after')).toEqual({
      events: ['schedule.created', 'schedule.paused'],
      pending: [],
      status: 'paused',
    });
  });
});

describe('a listing of schedules on Temporal', () => {
  it('reads each schedule once, from one listing made under the read deadline', async () => {
    const held = Promise.withResolvers<void>();
    const described: string[] = [];
    const temporal = controlledTemporal({
      beforeList: () => held.promise,
      beforeDescribe: (workflowId) => {
        described.push(workflowId);
      },
    });
    setSystemTime(new Date(NOW));
    const opened = await openBureau({
      id: 'temporal-bureau',
      bureauOptions: { execution: executionOn(temporal) },
    });
    try {
      for (const input of ['One.', 'Two.']) {
        await opened.bureau.schedules.create({
          agentName: 'default',
          input,
          spec: '15m',
          principal: OWNER.alice,
        });
      }
      described.length = 0;
      const listing = opened.bureau.schedules.list().then(
        (page) => ({ page }),
        (error: unknown) => ({ error }),
      );
      await waitUntil(() => temporal.listings.length > 0, { message: 'the listing to begin' });
      held.resolve();
      const { page } = (await listing) as { page?: { items: ScheduleSummary[] } };
      expect(page?.items).toHaveLength(2);
      // One visibility read under the deadline, and no read of each schedule after it.
      expect(temporal.listings.map(({ underDeadline }) => underDeadline)).toEqual([true]);
      expect(described).toEqual([]);
    } finally {
      held.resolve();
      await opened.dispose();
    }
  });

  it('fails STORAGE_UNAVAILABLE when the listing does not finish in time', async () => {
    const held = Promise.withResolvers<void>();
    const temporal = controlledTemporal({ beforeList: () => held.promise });
    setSystemTime(new Date(NOW));
    const opened = await openBureau({
      id: 'temporal-bureau',
      bureauOptions: { execution: executionOn(temporal) },
    });
    try {
      const listing = opened.bureau.schedules.list().then(
        () => undefined,
        (error: unknown) => error,
      );
      await waitUntil(() => temporal.listings.length > 0, { message: 'the listing to begin' });
      expect(temporal.pendingDeadlines()).toBeGreaterThan(0);
      temporal.expireDeadlines();
      const failure = await listing;
      expect(failure).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    } finally {
      held.resolve();
      await opened.dispose();
    }
  });

  it("reads a controller continued as new from its latest run's record", async () => {
    const temporal = controlledTemporal();
    setSystemTime(new Date(NOW));
    const opened = await openBureau({
      id: 'temporal-bureau',
      bureauOptions: { execution: executionOn(temporal) },
    });
    try {
      const created = await opened.bureau.schedules.create({
        agentName: 'default',
        input: 'Report.',
        spec: '15m',
        principal: OWNER.alice,
      });
      await opened.bureau.schedules.pause(created!.id);
      // Visibility lists the run before the controller continued as new too, with its older record.
      const current = temporal.executions.get(created!.id)!;
      const earlier = {
        ...current,
        runId: '00000000-0000-4000-8000-000000000001',
        startTime: new Date(current.startTime.getTime() - 60_000),
        memo: { ...current.memo, [scheduleRecordMemoKey]: createdRecordOf(current) },
      };
      const list = temporal.workflow.list.bind(temporal.workflow);
      temporal.workflow.list = (query) => {
        const listed = list(query);
        return (async function* () {
          for await (const info of listed) {
            yield info;
            if (info.workflowId === created!.id) yield earlier;
          }
        })();
      };
      const page = await opened.bureau.schedules.list();
      expect(page?.items.map(({ status }) => status)).toEqual(['paused']);
    } finally {
      await opened.dispose();
    }
  });
});

describe('a schedule on Temporal under a workspace', () => {
  it("refuses to create one with Weft's error for an authority it cannot keep", async () => {
    setSystemTime(new Date(NOW));
    const opened = await openBureau({
      id: 'temporal-bureau',
      bureauOptions: {
        workspace: workspaceAdministratorDirectory(),
        execution: executionOn(controlledTemporal()),
      },
    });
    try {
      const answered = await answerOf(
        () =>
          opened.bureau.schedules.create({
            agentName: 'default',
            input: 'Report.',
            spec: '15m',
            principal: OWNER.alice,
          }),
        [],
      );
      expect(answered).toEqual({
        thrown: 'BureauError',
        code: 'CONFLICT',
        message: 'Workspace authority unavailable.',
      });
    } finally {
      await opened.dispose();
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
  /** A tick at `now`, then its start settled as started, as the controller takes them. */
  const tick = (record: ScheduleRecord, now: string) => {
    const woken = advanceSchedule({
      identity,
      record,
      now: at(now),
      step: { kind: 'wake' },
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

  it('retains the allocated chat after a concurrent input edit', () => {
    const chat = { ...run, continueChat: true as const, chatCommandId: 'chat-command' };
    const initial = createScheduleRecord({
      scheduleId: 'daily',
      spec: '15m',
      run: chat,
      now: NOW,
      pollIntervalMilliseconds: 1000,
      taskQueue: 'queue',
    });
    const waking = advanceSchedule({
      identity,
      record: initial,
      now: initial.schedule.nextFireAt!,
      step: { kind: 'wake' },
    });
    expect(waking.start).toBeDefined();
    const changed = {
      ...waking.record,
      schedule: { ...waking.record.schedule, input: { ...chat, input: 'Updated.' } },
    };
    const settled = advanceSchedule({
      identity,
      record: changed,
      now: NOW + 1000,
      step: {
        kind: 'settle',
        start: waking.start!,
        result: {
          outcome: 'started',
          runId: 'run',
          sessionId: 'chat-session',
          blockingEnded: false,
        },
      },
    });
    expect(settled.record.schedule.input).toMatchObject({
      input: 'Updated.',
      sessionId: 'chat-session',
    });
    expect(settled.record.schedule.input.continueChat).toBeUndefined();
    const renamed = {
      ...waking.record,
      schedule: {
        ...waking.record.schedule,
        input: { ...chat, agentName: 'renamed', renamedSessionAgentName: 'default' },
      },
    };
    const settledAfterRename = advanceSchedule({
      identity,
      record: renamed,
      now: NOW + 1000,
      step: {
        kind: 'settle',
        start: waking.start!,
        result: {
          outcome: 'started',
          runId: 'run',
          sessionId: 'chat-session',
          blockingEnded: false,
        },
      },
    });
    expect(settledAfterRename.record.schedule.input).toMatchObject({
      agentName: 'renamed',
      sessionId: 'chat-session',
      renamedSessionAgentName: 'default',
    });
  });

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

  it("announces a tick's misses and its attempt, each under a key of its own", () => {
    const record = created('15m', '2026-10-28T12:00:00.000Z', 'UTC');
    const missed = advanceSchedule({
      identity,
      record,
      now: at('2026-10-28T12:31:00.000Z'),
      step: { kind: 'wake' },
    });
    expect(missed.start).toBeUndefined();
    // Weft's window runs from the first occurrence missed to the tick that found it missed.
    const windowStart = at('2026-10-28T12:15:00.000Z');
    const windowEnd = at('2026-10-28T12:31:00.000Z');
    expect(missed.notices).toEqual([
      {
        kind: 'missed',
        key: `missed:daily:late:${String(windowStart)}-${String(windowEnd)}`,
        reason: 'late',
        count: 2,
        windowStart,
        windowEnd,
      },
    ]);
    const woken = advanceSchedule({
      identity,
      record: missed.record,
      now: at('2026-10-28T12:45:00.500Z'),
      step: { kind: 'wake' },
    });
    const occurrence = at('2026-10-28T12:45:00.000Z');
    expect(woken.notices).toEqual([
      { kind: 'attempted', key: `attempted:daily:${String(occurrence)}`, occurrence },
    ]);
  });

  it("clears the current Run when it ends, and announces the end once the Run is the schedule's", () => {
    const record = created('15m', '2026-10-28T12:00:00.000Z', 'UTC');
    const fired = tick(record, '2026-10-28T12:15:00.500Z').record;
    const runId = 'run-2026-10-28T12:15:00.500Z@00000000-0000-0000-0000-000000000000';
    expect(fired.schedule.currentWorkflowId).toBe(runId);
    expect(fired.running).toEqual([{ runId, sessionId: 'session' }]);
    const step = { kind: 'ended', runId, end: 'failed' } as const;
    const ended = advanceSchedule({
      identity,
      record: fired,
      now: at('2026-10-28T12:16:00.000Z'),
      step,
    });
    expect(ended.record.schedule.currentWorkflowId).toBeUndefined();
    expect(ended.record.running).toEqual([]);
    expect(ended.notices).toEqual([{ kind: 'ended', key: `ended:${runId}`, runId, end: 'failed' }]);
    // Seen again, as after a lost answer, it changes and announces nothing.
    const again = advanceSchedule({
      identity,
      record: ended.record,
      now: at('2026-10-28T12:17:00.000Z'),
      step,
    });
    expect(again).toEqual({ record: ended.record });
  });
});
