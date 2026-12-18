import { paginateScheduleSummaries, type ScheduleSummary } from '@lostgradient/weft';

import { BureauError } from '../bureau-errors';
import type {
  BureauSchedules,
  CreateScheduleOptions,
  DurableScheduleDefinition,
  DurableScheduleUpdate,
  ScheduleActor,
  ScheduleRevisionGuard,
} from '../bureau-types/schedules';
import type { ScheduleTransitionKind } from '../schedule-transition-outbox';
import type { AgentExecutionDriver } from '../weft-execution-driver';

/**
 * How the Bureau records a change the engine committed to one of its schedules, as it records one
 * Weft committed: `schedule.created`, a pause, resume or cancel, and an update's audit entry.
 */
export interface EngineScheduleRecords {
  created(
    scheduleId: string,
    definition: DurableScheduleDefinition,
    actor: ScheduleActor | undefined,
    source: string | undefined,
  ): void;
  transitioned(
    kind: ScheduleTransitionKind,
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
  ): Promise<void>;
  updated(
    scheduleId: string,
    update: DurableScheduleUpdate,
    actor: ScheduleActor | undefined,
  ): Promise<void>;
}

/** `bureau.schedules` routed to the engine, and the create a plugin's host API names itself in. */
export interface RoutedSchedules {
  readonly schedules: BureauSchedules;
  /**
   * Creates an agent schedule as `schedules.create` does, its `schedule.created` naming `source`,
   * the plugin whose host API asked; `undefined` when the engine runs no schedules of its own.
   */
  readonly createFrom:
    | ((
        definition: DurableScheduleDefinition,
        options: CreateScheduleOptions | undefined,
        source: string,
      ) => Promise<ScheduleSummary>)
    | undefined;
}

/**
 * `bureau.schedules` on a Bureau whose execution engine runs repeating schedules of its own
 * (COR-3185): every agent schedule is created on the engine, and an ID the engine claims is served
 * by it and never reaches Weft; every other ID is Weft's, as before, and a workflow's schedule stays
 * on Weft. A listing merges both sources, then orders and pages them together as Weft does. A
 * change the engine committed is recorded as Weft's is, and a schedule's events stay on the
 * Bureau's event history.
 */
export function routeEngineSchedules(
  weft: BureauSchedules,
  execution: Pick<AgentExecutionDriver, 'schedules'> | undefined,
  records: EngineScheduleRecords,
): RoutedSchedules {
  const engine = execution?.schedules;
  if (engine === undefined) return { schedules: weft, createFrom: undefined };
  const owned = (scheduleId: string) => engine.owns(scheduleId);
  const create = async (
    definition: DurableScheduleDefinition,
    options: CreateScheduleOptions | undefined,
    source: string | undefined,
  ) => {
    // What and who asked are read before the first await, as Weft's create reads them.
    const actor = options?.actor;
    const asked = structuredClone(definition);
    const created = await engine.create(asked, options);
    records.created(created.id, asked, actor, source);
    return created;
  };
  /** Records a transition the engine committed, when it changed the schedule. */
  const transition = async (
    kind: ScheduleTransitionKind,
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
    changed: Promise<boolean>,
  ): Promise<true> => {
    if (await changed) await records.transitioned(kind, scheduleId, guard);
    return true;
  };
  return {
    createFrom: (definition, options, source) => create(definition, options, source),
    schedules: {
      ...weft,
      create: (definition, options) => create(definition, options, undefined),
      async reassign(scheduleId, request) {
        if (!owned(scheduleId)) return weft.reassign(scheduleId, request);
        // A reassignment moves a workspace authority, which a schedule on the engine has none of.
        throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
      },
      get: (id) => (owned(id) ? engine.get(id) : weft.get(id)),
      async list(filter) {
        const { offset: _offset, limit: _limit, ...matching } = filter ?? {};
        const [fromWeft, fromEngine] = await Promise.all([
          // Every Weft schedule the filter matches, so the merged page and its total are complete.
          weft.list(matching),
          engine.list(matching),
        ]);
        return paginateScheduleSummaries([...(fromWeft?.items ?? []), ...fromEngine], filter);
      },
      pause: (id, guard) =>
        owned(id)
          ? transition('schedule.paused', id, guard, engine.pause(id, guard))
          : weft.pause(id, guard),
      resume: (id, guard) =>
        owned(id)
          ? transition('schedule.resumed', id, guard, engine.resume(id, guard))
          : weft.resume(id, guard),
      cancel: (id, guard) =>
        owned(id)
          ? transition('schedule.cancelled', id, guard, engine.cancel(id, guard))
          : weft.cancel(id, guard),
      async update(id, change, guard) {
        if (!owned(id)) return weft.update(id, change, guard);
        const actor = guard?.actor;
        const snapshot = structuredClone(change);
        await engine.update(id, snapshot, guard);
        await records.updated(id, snapshot, actor);
        return true;
      },
      skipNext: (id, guard, occurrence) =>
        owned(id) ? engine.skipNext(id, guard, occurrence) : weft.skipNext(id, guard, occurrence),
      unskip: (id, occurrence, guard) =>
        owned(id) ? engine.unskip(id, occurrence, guard) : weft.unskip(id, occurrence, guard),
      runNow: (id) => (owned(id) ? engine.runNow(id) : weft.runNow(id)),
      missed: (id, options) => (owned(id) ? engine.missed(id, options) : weft.missed(id, options)),
      agentName: (id) => (owned(id) ? engine.agentName(id) : weft.agentName(id)),
      inputPreview: (id) => (owned(id) ? engine.inputPreview(id) : weft.inputPreview(id)),
      continuesChat: (id) => (owned(id) ? engine.continuesChat(id) : weft.continuesChat(id)),
      // An agent schedule has no blocker; only a workflow file's schedule does.
      blocker: async (id) => (owned(id) ? undefined : weft.blocker(id)),
    },
  };
}
