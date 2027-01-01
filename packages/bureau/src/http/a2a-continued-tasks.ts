/**
 * One A2A task over the runs that carry it out.
 *
 * A tool approval ends the run that asked for it, and another run continues the task once the
 * approval is answered or expires. A caller follows one task all the same: the one its message
 * started, under the id it was given. {@link withContinuedTasks} gives every A2A surface a Bureau
 * whose tasks already answer that way. A task's state is its last run's, or working while its next
 * run is still to start; its history is its runs' histories, in order; and a run that continues a
 * task is not a task of its own. Nothing downstream knows there is more than one run.
 *
 * Which runs carry a task out, and where that stands, is what the session records
 * (`TaskContinuations.standingOf`). It is read after the registry, so a decision whose approval has
 * left the registry already shows the intent it was kept with, and a task is not taken for done.
 *
 * @module a2a-continued-tasks
 */

import type { DurableEventEnvelope } from '@lostgradient/operative';

import { CONTINUATION_FAILED_MESSAGE, lostAnswerMessage } from '../a2a-continuation.ts';
import type { TaskStanding } from '../bureau-seams/a2a-continuations.ts';
import type { Bureau, BureauInternals } from '../bureau-types/facade.ts';
import type { BureauContexts } from '../bureau-types/contexts.ts';
import type { BureauTasks } from '../bureau-types/tasks.ts';
import type { InteractiveSurfaces } from '../interactive-surface/store.ts';
import { DURABLE_HISTORY_GAP_KIND } from '../durable-event-history.ts';
import { bearsSettlement, TASK_RESYNCED_EVENT_KIND } from '../task-resync.ts';
import {
  settledTaskState,
  type TaskCancelOutcome,
  type TaskRecord,
  type TaskRegistry,
  type TaskView,
} from '../task-registry.ts';
import { rememberWeftTaskStart, weftTaskStartOf } from '../tasks/engine-tasks.ts';
import { overlaid } from './overlaid.ts';
import { isTerminal } from './a2a-task-projection.ts';

/** How many durable events one page of a followed history reads. */
const FOLLOW_PAGE_LIMIT = 200;

type EventsPage = Awaited<ReturnType<BureauTasks['events']>>;

/** What A2A must know of a task beyond how it reads. */
export type ContinuedTasks = {
  /** The run that acts for the task: the one that takes its input and asks its questions. */
  runOf(taskId: string): Promise<string>;
  /** Whether `runId` is the task's run that is going, for an event this process announced. */
  isRunOf(taskId: string, runId: string): boolean;
  /** Whether the task is owed a run that has not started, so no message can reach one. */
  isBetweenRuns(taskId: string): Promise<boolean>;
  /**
   * Whether the task ended as no run of it did: canceled, or with a next run that could not start.
   * No durable event says that end, so whoever follows the history reads it from the task.
   */
  endsWithoutEvent(taskId: string): Promise<boolean>;
};

/** Whether a durable event says its run finished as it should, rather than failed or stopped. */
function saysCompleted(event: DurableEventEnvelope): boolean {
  const payload = event.payload as {
    readonly finishReason?: unknown;
    readonly settled?: { readonly status?: unknown };
  } | null;
  if (event.kind === TASK_RESYNCED_EVENT_KIND) return payload?.settled?.status === 'completed';
  if (event.kind !== 'run.completed') return false;
  const reason = payload?.finishReason;
  return (
    settledTaskState('completed', typeof reason === 'string' ? reason : undefined) === 'completed'
  );
}

/** A resynchronizing event of a run that is not the task's end: what it says of waits still holds. */
function withoutSettlement(event: DurableEventEnvelope): DurableEventEnvelope | undefined {
  if (event.kind !== TASK_RESYNCED_EVENT_KIND) return undefined;
  const payload = event.payload as Record<string, unknown>;
  const open = payload['openReviewIds'];
  return {
    ...event,
    payload: {
      ...payload,
      settled: null,
      status: Array.isArray(open) && open.length > 0 ? 'input-required' : 'working',
      finishReason: null,
      message: null,
    },
  };
}

/** Whether the run that ended last is not the end of its task. */
function goesOn({ continuation, held }: TaskStanding): boolean {
  if (held) return true;
  const state = continuation?.state;
  return state === 'owed' || state === 'failed' || state === 'canceled';
}

type ContinuedBureau = Partial<Pick<Bureau, 'surfaces'>> & {
  readonly tasks?: Partial<Pick<BureauTasks, 'detail' | 'events' | 'subscribeEvents'>>;
  readonly contexts?: Partial<Pick<BureauContexts, 'inputsDeliveredBy'>>;
  readonly internals: { readonly taskRegistry: TaskRegistry } & Partial<
    Pick<BureauInternals, 'approvals' | 'taskContinuations'>
  >;
};

/** `bureau` with each A2A task shown as one task, whichever of its runs is going. */
export function withContinuedTasks<B extends ContinuedBureau>(
  bureau: B,
): B & { readonly continuedTasks?: ContinuedTasks } {
  const continuations = bureau.internals.taskContinuations;
  if (continuations === undefined) return bureau;
  const { taskRegistry: runs, approvals } = bureau.internals;

  /** The record of an A2A task, or `undefined` for a run that is not the first of one. */
  async function firstRunOf(taskId: string): Promise<TaskRecord | undefined> {
    const record = await runs.record(taskId);
    return record?.a2aTask === taskId ? record : undefined;
  }

  /** Whether the run is one that continues a task, which has no life of its own. */
  const continuesATask = (record: TaskRecord): boolean =>
    record.a2aTask !== undefined && record.a2aTask !== record.taskId;

  /**
   * Where a task stands and how its last run reads, taken together: the run is read between two
   * reads of the session that agree on which run is last.
   */
  async function readChain(
    taskId: string,
    contextId: string,
  ): Promise<{ readonly standing: TaskStanding; readonly last: TaskView | undefined }> {
    let standing = await continuations!.standingOf(contextId, taskId);
    for (;;) {
      const last = await runs.get(standing.lastRunId);
      const after = await continuations!.standingOf(contextId, taskId);
      if (after.lastRunId === standing.lastRunId) return { standing: after, last };
      standing = after;
    }
  }

  /** The task as its caller sees it, given its first run's own view. */
  async function shown(own: TaskView, record: TaskRecord): Promise<TaskView | undefined> {
    // Only a run that finished can have been continued. One with no end recorded may have finished
    // all the same, in a write the store refused: its own view says so then.
    if ((record.settled?.status ?? own.status) !== 'completed') return own;
    const { standing, last } = await readChain(own.id, own.contextId);
    const { continuation } = standing;
    const working = {
      status: 'working',
      finishReason: null,
      statusMessage: null,
      openWaits: [],
    } as const;
    // The task keeps what identifies it, and reads for the rest as the run that acts for it.
    const base: TaskView = {
      ...(last ?? own),
      id: own.id,
      kind: own.kind,
      origin: own.origin,
      actor: own.actor,
      createdAt: own.createdAt,
    };
    if (continuation?.state === 'canceled') {
      return { ...base, ...working, status: 'canceled', finishReason: 'aborted' };
    }
    if (continuation?.state === 'failed') {
      return {
        ...base,
        ...working,
        status: 'failed',
        finishReason: 'error',
        statusMessage:
          continuation.lost === undefined
            ? CONTINUATION_FAILED_MESSAGE
            : lostAnswerMessage(continuation.lost),
      };
    }
    if (last === undefined) {
      // A run being started has no record yet. One that started and has none was deleted, and what
      // the task came to went with it.
      return continuation?.state === 'started' ? undefined : { ...base, ...working };
    }
    // Until its start is known to have launched it, a run that ended may never have begun: the task
    // is then owed another, and an end its caller had read would not have been the end.
    const undecided = continuation?.state === 'starting';
    if (undecided && (last.status === 'canceled' || last.status === 'failed')) {
      return { ...base, ...working };
    }
    return last.status === 'completed' && goesOn(standing) ? { ...base, ...working } : base;
  }

  async function get(taskId: string): Promise<TaskView | undefined> {
    const own = await runs.get(taskId);
    if (own === undefined) return undefined;
    const record = await runs.record(taskId);
    if (record === undefined) return own;
    if (continuesATask(record)) return undefined;
    return record.a2aTask === undefined ? own : shown(own, record);
  }

  /** The task's record, ended as its last run ended, and not ended while it goes on. */
  async function recordOf(taskId: string): Promise<TaskRecord | undefined> {
    const own = await runs.record(taskId);
    if (own?.a2aTask !== taskId) return own;
    const view = await get(taskId);
    if (view === undefined) return undefined;
    const { settled: _settled, cleanupAcknowledgement: _cleanup, ...open } = own;
    if (!isTerminal(view.status)) return open;
    const standing = await continuations!.standingOf(own.contextId, taskId);
    const last = await runs.record(standing.lastRunId);
    const state = standing.continuation?.state;
    if (state === 'failed' || state === 'canceled') {
      return {
        ...open,
        settled: {
          at: view.updatedAt,
          status: state,
          finishReason: view.finishReason,
          message: view.statusMessage,
        },
        ...(last?.cleanupAcknowledgement === undefined
          ? {}
          : { cleanupAcknowledgement: last.cleanupAcknowledgement }),
        // No run ends with this, so no durable event says it: a stream ends on the record.
        resyncPending: true,
      };
    }
    if (last === undefined) return open;
    return {
      ...open,
      ...(last.settled === undefined ? {} : { settled: last.settled }),
      ...(last.cleanupAcknowledgement === undefined
        ? {}
        : { cleanupAcknowledgement: last.cleanupAcknowledgement }),
      ...(last.resyncPending === undefined ? {} : { resyncPending: last.resyncPending }),
    };
  }

  /** The task's runs, first to last. */
  async function runIdsOf(taskId: string): Promise<readonly string[]> {
    const record = await firstRunOf(taskId);
    if (record === undefined) return [taskId];
    const { continuation } = await continuations!.standingOf(record.contextId, taskId);
    return [taskId, ...(continuation?.runs ?? [])];
  }

  async function runOf(taskId: string): Promise<string> {
    const runIds = await runIdsOf(taskId);
    return runIds.at(-1) ?? taskId;
  }

  /**
   * Calls `check` whenever something about the task may have changed, whichever run it is of. What
   * `check` returns is what a settlement waits for.
   */
  function follow(taskId: string, check: () => Promise<unknown>): () => void {
    let stopped = false;
    let stops: Array<() => void> = [];
    let followed: string | undefined;
    const arm = async (): Promise<void> => {
      const runId = await runOf(taskId);
      if (stopped || runId === followed) return;
      watch(runId);
    };
    // A settled listener is told once, and a run held by an approval settles for its task only when
    // the approval does, so every call listens again.
    const watch = (runId: string): void => {
      for (const stop of stops) stop();
      followed = runId;
      stops = [
        runs.onChanged(runId, () => void looked()),
        runs.onSettled(runId, async () => {
          followed = undefined;
          await looked();
        }),
      ];
    };
    const looked = async (): Promise<void> => {
      if (stopped) return;
      await arm();
      if (!stopped) await check();
    };
    watch(taskId);
    const stopContinuations = continuations!.onChanged(
      taskId,
      () => void looked().catch(() => undefined),
    );
    void arm().catch(() => undefined);
    return () => {
      stopped = true;
      stopContinuations();
      for (const stop of stops) stop();
    };
  }

  async function cancel(
    taskId: string,
    waitMilliseconds: number,
  ): Promise<TaskCancelOutcome | undefined> {
    const record = await firstRunOf(taskId);
    if (record === undefined) return runs.cancel(taskId, waitMilliseconds);
    const view = await get(taskId);
    if (view === undefined) return undefined;
    const { lastRunId: asking } = await continuations!.standingOf(record.contextId, taskId);
    if (isTerminal(view.status)) {
      // The cancel before this one may have failed, or stopped, before it closed the approvals.
      if (view.status === 'canceled') await continuations!.closeApprovals(asking);
      return { receipt: 'rejected', reason: 'already-terminal' };
    }
    // The write that closes them ends the task, so nothing decided from here on continues it.
    const closed = await continuations!.closeApprovals(asking);
    const { lastRunId, canceled } = await continuations!.cancel(record.contextId, taskId);
    if (closed && canceled && lastRunId === asking) return { receipt: 'canceled' };
    const outcome = await runs.cancel(lastRunId, waitMilliseconds);
    return canceled && (outcome === undefined || outcome.receipt === 'rejected')
      ? { receipt: 'canceled' }
      : outcome;
  }

  const registry = overlaid<TaskRegistry>(runs, {
    get,
    record: recordOf,
    cancel,
    list: (query) => {
      const { viewAs } = query;
      return runs.list({
        ...query,
        viewAs: async (view, record) => {
          if (continuesATask(record)) return undefined;
          const seen = record.a2aTask === undefined ? view : await shown(view, record);
          return viewAs === undefined || seen === undefined ? seen : viewAs(seen, record);
        },
      });
    },
    onChanged: (taskId, listener) =>
      follow(taskId, async () => {
        const view = await get(taskId);
        if (view !== undefined) listener(view);
      }),
    onSettled(taskId, listener) {
      let told = false;
      const stop = follow(taskId, async () => {
        if (told) return;
        const view = await get(taskId);
        if (view === undefined || !isTerminal(view.status)) return;
        const record = await recordOf(taskId);
        if (told || record === undefined) return;
        told = true;
        stop();
        await listener(view, record);
      });
      return stop;
    },
  });

  /**
   * The events of one run as they belong to its task. `undefined` holds the history back there: the
   * run ended before it is known whether it began, so that may be the task's end or nothing of it.
   * A reader that went on would pass the end it was not told.
   */
  async function eventsOfTask(
    taskId: string,
    contextId: string,
    runId: string,
    events: readonly DurableEventEnvelope[],
  ): Promise<DurableEventEnvelope[] | undefined> {
    const kept: DurableEventEnvelope[] = [];
    for (const event of events) {
      if (event.kind === 'run.removed' && runId !== taskId) continue;
      if (!bearsSettlement(event)) {
        kept.push(event);
        continue;
      }
      // A run that finished ends its task only when nothing follows it. The end of a task that
      // failed is read from the task, whatever its last run said.
      const standing = await continuations!.standingOf(contextId, taskId);
      const state = standing.continuation?.state;
      const completed = saysCompleted(event);
      const isLast = standing.lastRunId === runId;
      if (isLast && !completed && state === 'starting') return undefined;
      const goesFurther = completed ? goesOn(standing) : state === 'failed';
      const amended = !isLast || goesFurther ? withoutSettlement(event) : event;
      if (amended !== undefined) kept.push(amended);
    }
    return kept;
  }

  const { tasks } = bureau;

  /** One page of the task's history: its runs' histories, which share one sequence, merged. */
  async function readEvents(
    taskId: string,
    options: Parameters<BureauTasks['events']>[1],
  ): Promise<EventsPage> {
    const read = tasks!.events!;
    const record = await firstRunOf(taskId);
    const own = await read(taskId, options);
    if (record === undefined || 'outcome' in own) return own;
    const [, ...later] = await runIdsOf(taskId);
    const pages = [{ runId: taskId, page: own }];
    for (const runId of later) {
      const page = await read(runId, options);
      if ('outcome' in page) {
        if (page.outcome === 'gap') return page;
        // A run whose record is gone keeps the events it has.
        if ('events' in page) pages.push({ runId, page });
      } else pages.push({ runId, page });
    }
    // A run with more to read bounds the page: another's later events would overtake it.
    const bound = Math.min(
      ...pages
        .filter(({ page }) => page.hasMore)
        .map(({ page }) => page.events.at(-1)?.sequence ?? -1),
      Number.POSITIVE_INFINITY,
    );
    const merged = pages
      .flatMap(({ runId, page }) => page.events.map((event) => ({ runId, event })))
      .filter(({ event }) => event.sequence <= bound)
      .toSorted((left, right) => left.event.sequence - right.event.sequence);
    const limit = options?.limit ?? merged.length;
    const page = merged.slice(0, limit);
    const hasMore = merged.length > limit || pages.some(({ page: { hasMore: more } }) => more);
    const events: DurableEventEnvelope[] = [];
    for (const { runId, event } of page) {
      const shownEvents = await eventsOfTask(taskId, record.contextId, runId, [event]);
      if (shownEvents === undefined) return { events, hasMore: false };
      events.push(...shownEvents);
    }
    const reached = page.at(-1)?.event.cursor;
    return {
      events,
      hasMore,
      ...(hasMore && reached !== undefined ? { nextCursor: reached } : {}),
    };
  }

  /**
   * Follows the task's history. The runs' own subscriptions only say that there is something to
   * read, and the events are then read as one history, so they arrive in its order however the
   * runs' feeds are interleaved.
   */
  const subscribeEvents: BureauTasks['subscribeEvents'] = (taskId, listener, options = {}) => {
    const subscribe = tasks!.subscribeEvents!;
    const controller = new AbortController();
    const { signal } = options;
    const stop = (): void => {
      controller.abort();
      signal?.removeEventListener('abort', stop);
      stopContinuations();
    };
    let since = options.since;
    let reached = -1;
    let unread = 0;
    // A task of one run that has not ended has nothing to merge, so its events pass as they come.
    let alone = false;
    let merges = false;
    const merge = (): void => {
      merges = true;
      alone = false;
    };
    let reading = Promise.resolve();
    const deliver = (event: DurableEventEnvelope): void => {
      if (controller.signal.aborted || event.sequence <= reached) return;
      since = event.cursor;
      reached = event.sequence;
      listener(event);
    };
    const fail = (error: unknown): void => {
      if (controller.signal.aborted) return;
      stop();
      options.onClosed?.(error);
    };
    const readOn = async (): Promise<void> => {
      for (;;) {
        if (controller.signal.aborted) return;
        const page = await readEvents(taskId, {
          ...(since === undefined ? {} : { since }),
          limit: FOLLOW_PAGE_LIMIT,
        });
        if (!('events' in page)) return;
        for (const event of page.events) deliver(event);
        if (!page.hasMore) return;
        since = page.nextCursor ?? since;
      }
    };
    const read = (): void => {
      unread += 1;
      reading = reading
        .then(readOn)
        .catch(fail)
        .finally(() => {
          unread -= 1;
        });
    };
    const passOn = async (gap: DurableEventEnvelope, earlier: Promise<void>): Promise<void> => {
      await earlier;
      if (!controller.signal.aborted) listener(gap);
    };
    const followed = new Set<string>();
    const followRuns = async (): Promise<void> => {
      for (const runId of await runIdsOf(taskId)) followRun(runId);
    };
    const followRun = (runId: string): void => {
      if (followed.has(runId) || controller.signal.aborted) return;
      followed.add(runId);
      subscribe(
        runId,
        (event) => {
          // A gap is the feed's to report: the history it passed cannot be read again.
          if (event.kind === DURABLE_HISTORY_GAP_KIND) {
            reading = passOn(event, reading);
            return;
          }
          if (bearsSettlement(event)) merge();
          if (alone && unread === 0) deliver(event);
          else read();
        },
        {
          ...(since === undefined ? {} : { since }),
          signal: controller.signal,
          onClosed: fail,
        },
      );
    };
    const stopContinuations = continuations.onChanged(taskId, () => {
      merge();
      void followRuns().then(read, fail);
    });
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted === true) stop();
    followRun(taskId);
    const followFromStart = async (): Promise<void> => {
      const [, view] = await Promise.all([followRuns(), runs.get(taskId)]);
      alone = !merges && followed.size === 1 && view !== undefined && !isTerminal(view.status);
    };
    void followFromStart().catch(fail);
    return {
      unsubscribe: stop,
      get closed() {
        return controller.signal.aborted;
      },
    };
  };

  const shownTasks =
    tasks === undefined
      ? undefined
      : overlaid<NonNullable<ContinuedBureau['tasks']>>(tasks, {
          ...(tasks.detail === undefined
            ? {}
            : {
                detail: (taskId: string) =>
                  tasks.detail!(continuations.currentRunOf(taskId) ?? taskId),
              }),
          ...(tasks.events === undefined ? {} : { events: readEvents }),
          ...(tasks.subscribeEvents === undefined ? {} : { subscribeEvents }),
        });
  // The Bureau's own start is found by the object that holds it.
  const start = tasks === undefined ? undefined : weftTaskStartOf(tasks);
  if (start !== undefined && shownTasks !== undefined) {
    rememberWeftTaskStart(shownTasks as Pick<BureauTasks, 'start'>, start);
  }

  const { surfaces, contexts } = bureau;
  const continuedTasks: ContinuedTasks = {
    runOf,
    isRunOf: (taskId, runId) => runId === taskId || continuations.currentRunOf(taskId) === runId,
    async isBetweenRuns(taskId) {
      const record = await firstRunOf(taskId);
      if (record === undefined) return false;
      const { continuation } = await continuations.standingOf(record.contextId, taskId);
      return continuation?.state === 'owed' || continuation?.state === 'starting';
    },
    async endsWithoutEvent(taskId) {
      const record = await firstRunOf(taskId);
      if (record === undefined) return false;
      const { continuation } = await continuations.standingOf(record.contextId, taskId);
      return continuation?.state === 'canceled' || continuation?.state === 'failed';
    },
  };

  return overlaid<B & { readonly continuedTasks?: ContinuedTasks }>(bureau, {
    continuedTasks,
    internals: overlaid(bureau.internals, {
      taskRegistry: registry,
      ...(approvals === undefined
        ? {}
        : {
            approvals: overlaid(approvals, {
              // The registry's cancel closes what waits, on whichever run it waits.
              close: async (taskId) => {
                const view = await get(taskId);
                if (view?.openWaits.some(({ kind }) => kind === 'tool-approval') !== true) {
                  return false;
                }
                const outcome = await cancel(taskId, 0);
                return outcome !== undefined && outcome.receipt !== 'rejected';
              },
            }),
          }),
    }),
    ...(shownTasks === undefined ? {} : { tasks: shownTasks }),
    ...(contexts?.inputsDeliveredBy === undefined
      ? {}
      : {
          contexts: overlaid(contexts, {
            inputsDeliveredBy: async (taskId: string, contextId: string) => {
              const runIds = await runIdsOf(taskId);
              const delivered = await Promise.all(
                runIds.map((runId) => contexts.inputsDeliveredBy!(runId, contextId)),
              );
              return delivered.flat();
            },
          }),
        }),
    ...(surfaces === undefined ? {} : { surfaces: surfacesOfTasks(surfaces, runIdsOf) }),
  } as Partial<B & { readonly continuedTasks?: ContinuedTasks }>);
}

/** The surfaces of a task: those of every run of it, each answered by the run that made it. */
function surfacesOfTasks(
  surfaces: InteractiveSurfaces,
  runIdsOf: (taskId: string) => Promise<readonly string[]>,
): InteractiveSurfaces {
  /** The run a surface is of, the latest first, or the task itself when none holds it. */
  async function ownerOf(
    query: { readonly taskId: string; readonly surfaceId: string },
    authorization: Parameters<InteractiveSurfaces['list']>[1],
  ): Promise<string> {
    const runIds = await runIdsOf(query.taskId);
    if (runIds.length === 1) return query.taskId;
    for (const runId of runIds.toReversed()) {
      const held = await surfaces.list(runId, authorization);
      if (held.some(({ surfaceId }) => surfaceId === query.surfaceId)) return runId;
    }
    return query.taskId;
  }
  return overlaid<InteractiveSurfaces>(surfaces, {
    async list(taskId, authorization) {
      const runIds = await runIdsOf(taskId);
      const held = await Promise.all(runIds.map((runId) => surfaces.list(runId, authorization)));
      return held.flat();
    },
    snapshot: async (query, authorization) =>
      surfaces.snapshot({ ...query, taskId: await ownerOf(query, authorization) }, authorization),
    act: async (request, authorization) =>
      surfaces.act({ ...request, taskId: await ownerOf(request, authorization) }, authorization),
    async settleTask(taskId, status) {
      const runIds = await runIdsOf(taskId);
      return surfaces.settleTask(runIds.at(-1) ?? taskId, status);
    },
  });
}
