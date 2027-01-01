import {
  normalizeScheduleFilter,
  paginateScheduleSummaries,
  type ScheduleSummary,
} from '@lostgradient/weft';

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
import type { ScheduleOccurrenceRecord } from '../temporal/schedule-contract';
import type { AgentExecutionDriver } from '../weft-execution-driver';

/**
 * How the Bureau records a change the engine committed to one of its schedules, as it records one
 * Weft committed: `schedule.created`, a pause, resume or cancel, an update's audit entry, and what
 * happened to each occurrence.
 */
export interface EngineScheduleRecords {
  /** Whether the Bureau holds a workspace, whose authority a schedule on the engine cannot keep. */
  readonly workspace: boolean;
  beginAgentWrite(agentName: string, scheduleId: string): Promise<void>;
  finishAgentWrite(agentName: string, scheduleId: string): Promise<void>;
  created(
    scheduleId: string,
    definition: DurableScheduleDefinition,
    actor: ScheduleActor | undefined,
    source: string | undefined,
  ): void;
  /**
   * Records a pause, resume or cancel `apply` asks the engine for, under the key it hands `apply`,
   * and answers whether it changed the schedule.
   */
  transition(
    kind: ScheduleTransitionKind,
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
    apply: (transitionKey: string | undefined, targetRunId?: string) => Promise<boolean>,
  ): Promise<boolean>;
  updated(
    scheduleId: string,
    update: DurableScheduleUpdate,
    actor: ScheduleActor | undefined,
  ): Promise<void>;
  /** Announces what happened to an occurrence, once under the notice's key. */
  occurrences(occurrence: ScheduleOccurrenceRecord): Promise<void>;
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
  engine.attach((occurrence) => records.occurrences(occurrence));
  const owned = (scheduleId: string) => engine.owns(scheduleId);
  const create = async (
    definition: DurableScheduleDefinition,
    options: CreateScheduleOptions | undefined,
    source: string | undefined,
  ) => {
    // A workspace Bureau's schedule keeps its owner's workspace authority and is checked against
    // it at each fire, which the engine's Workers, holding no workspace, cannot do: refused with
    // Weft's error for an authority that cannot be kept.
    if (records.workspace) throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
    // What and who asked are read before the first await, as Weft's create reads them.
    const optionsSnapshot = options === undefined ? undefined : structuredClone(options);
    const actor = optionsSnapshot?.actor;
    const asked = structuredClone(definition);
    const created = await engine.create(asked, optionsSnapshot, (scheduleId) =>
      records.beginAgentWrite(asked.agentName, scheduleId),
    );
    // A chat the schedule makes is named in `schedule.created`, as Weft names it.
    const announced =
      created.sessionId === undefined ? asked : { ...asked, sessionId: created.sessionId };
    records.created(created.summary.id, announced, actor, source);
    await records.finishAgentWrite(asked.agentName, created.summary.id);
    return created.summary;
  };
  /** Records a pause, resume or cancel through the Bureau's outbox, which answers `true`. */
  const transition = async (
    kind: ScheduleTransitionKind,
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
    apply: (transitionKey: string | undefined, targetRunId?: string) => Promise<boolean>,
  ): Promise<true> => {
    await records.transition(kind, scheduleId, guard, apply);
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
        // The filter is checked first, as Weft's listing checks it, so a bad one is Weft's error.
        normalizeScheduleFilter(filter);
        const { offset: _offset, limit: _limit, ...matching } = filter ?? {};
        const [fromWeft, fromEngine] = await Promise.all([
          // Every Weft schedule the filter matches, so the merged page and its total are complete.
          weft.list(matching),
          engine.list(matching),
        ]);
        return paginateScheduleSummaries([...(fromWeft?.items ?? []), ...fromEngine], filter);
      },
      pause: (id, guard) => {
        if (!owned(id)) return weft.pause(id, guard);
        const snapshot = guard === undefined ? undefined : structuredClone(guard);
        return transition('schedule.paused', id, snapshot, (key, run) =>
          engine.pause(id, snapshot, key, run),
        );
      },
      resume: (id, guard) => {
        if (!owned(id)) return weft.resume(id, guard);
        const snapshot = guard === undefined ? undefined : structuredClone(guard);
        return transition('schedule.resumed', id, snapshot, (key, run) =>
          engine.resume(id, snapshot, key, run),
        );
      },
      async cancel(id, guard) {
        if (!owned(id)) return weft.cancel(id, guard);
        const snapshot = guard === undefined ? undefined : structuredClone(guard);
        // A dry run changes nothing, so it writes no record.
        if (snapshot?.dryRun === true) {
          await engine.cancel(id, snapshot);
          return true;
        }
        return transition('schedule.cancelled', id, snapshot, (key, run) =>
          engine.cancel(id, snapshot, key, run),
        );
      },
      async update(id, change, guard) {
        if (!owned(id)) return weft.update(id, change, guard);
        const guardSnapshot = guard === undefined ? undefined : structuredClone(guard);
        const actor = guardSnapshot?.actor;
        const snapshot = structuredClone(change);
        const agentName = snapshot.agentName;
        await engine.update(
          id,
          snapshot,
          guardSnapshot,
          agentName === undefined
            ? undefined
            : {
                beforeApply: () => records.beginAgentWrite(agentName, id),
                onRejected: () => records.finishAgentWrite(agentName, id),
              },
        );
        if (agentName !== undefined) await records.finishAgentWrite(agentName, id);
        await records.updated(id, snapshot, actor);
        return true;
      },
      skipNext: (id, guard, occurrence) =>
        owned(id) ? engine.skipNext(id, guard, occurrence) : weft.skipNext(id, guard, occurrence),
      unskip: (id, occurrence, guard) =>
        owned(id) ? engine.unskip(id, occurrence, guard) : weft.unskip(id, occurrence, guard),
      runNow: (id, pressed) => (owned(id) ? engine.runNow(id) : weft.runNow(id, pressed)),
      missed: (id, options) => (owned(id) ? engine.missed(id, options) : weft.missed(id, options)),
      agentName: (id) => (owned(id) ? engine.agentName(id) : weft.agentName(id)),
      inputPreview: (id) => (owned(id) ? engine.inputPreview(id) : weft.inputPreview(id)),
      continuesChat: (id) => (owned(id) ? engine.continuesChat(id) : weft.continuesChat(id)),
      // The engine holds the chats its schedules continue, and says of none why it can't go on.
      blocker: async (id) => (owned(id) ? undefined : weft.blocker(id)),
    },
  };
}
