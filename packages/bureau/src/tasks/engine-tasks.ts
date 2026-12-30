import { randomUUID } from 'node:crypto';

import { AbortAgentRunError, RunAbortedEvent } from '@lostgradient/operative';
import { Conversation } from 'conversationalist';

import { BureauError, toBadRequest } from '../bureau-errors.ts';
import type {
  BureauTasks,
  StartTaskOptions,
  TaskHandle,
  TaskInput,
} from '../bureau-types/tasks.ts';
import { ownerOrLocal } from '../owner-of-record.ts';
import { serializeActionDetail } from '../serialization.ts';
import type { InternalTaskStart } from '../run-request-validation.ts';
import type { RunStarter } from '../run-starter.ts';
import type { TaskCancelOutcome, TaskRegistry, TaskRegistryHost } from '../task-registry.ts';
import type { AgentExecutionDriver, AgentExecutionTasks } from '../weft-execution-driver.ts';

/** An audit entry the Bureau writes for an action it routed to its execution engine (COR-3188). */
export interface EngineAuditEntry {
  readonly runId: string;
  readonly type: string;
  readonly detail: unknown;
  /** The principal that acted, or none for an entry Weft writes with none. */
  readonly principal?: string;
  /** Writes the entry once however often it is written, for an action a retry repeats. */
  readonly dedupeKey?: string;
}

/** The reason Weft's API cancel aborts a run with (`abortRun`'s default). */
const API_ABORT_REASON = 'Aborted via API';

/**
 * Weft's `run.aborted` entry for a run its API cancel stopped (COR-3188): the action-stream entry,
 * written with no principal, whose detail is the run's `RunAbortedEvent` as the run store records
 * it, each of the event's own fields, serialized as the trail serializes that action. An engine
 * reports neither the step a run stopped at nor its usage, so those two fields are left out; the
 * trail keeps no `actionSequence` for an entry no store action raised.
 */
function engineRunAbortedEntry(runId: string): EngineAuditEntry {
  const event = new RunAbortedEvent(
    0,
    new Conversation(),
    new AbortAgentRunError(API_ABORT_REASON),
    undefined,
    undefined,
    API_ABORT_REASON,
  );
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(event)) {
    if (key === 'step' || key === 'usage' || key === 'costEstimate') continue;
    fields[key] = (event as unknown as Record<string, unknown>)[key];
  }
  return {
    runId,
    type: 'run.aborted',
    detail: serializeActionDetail('run.aborted', fields),
    // A run aborts once, however often it is cancelled.
    dedupeKey: `run.aborted:${runId}`,
  };
}

/**
 * Cancels an engine's run, waiting up to `waitMilliseconds` for it to report itself canceled, and
 * writes Weft's `run.aborted` entry for it once the engine has recorded the cancel (COR-3188).
 */
async function cancelEngineRun(
  engine: AgentExecutionTasks,
  audit: ((entry: EngineAuditEntry) => Promise<void>) | undefined,
  id: string,
  waitMilliseconds: number,
): Promise<TaskCancelOutcome | undefined> {
  const outcome = await engine.cancel(id, waitMilliseconds);
  if (outcome?.receipt === 'cancel-requested' || outcome?.receipt === 'canceled') {
    await audit?.(engineRunAbortedEntry(id));
  }
  return outcome;
}

/**
 * The task registry on a Bureau whose execution engine holds runs of its own (COR-3188): a task ID
 * the engine claims is read, owned and cancelled by the engine, and never reaches Weft; every other
 * ID is the registry's, as before. The listing is the registry's own, which lists the engine's runs
 * beside the tasks it records. A cancel the engine recorded writes Weft's `run.aborted` entry.
 * Like the registry, nothing here authorizes a caller.
 */
export function routeEngineTaskRegistry(
  registry: TaskRegistry,
  execution: AgentExecutionDriver | undefined,
  audit?: (entry: EngineAuditEntry) => Promise<void>,
): TaskRegistry {
  const engine = execution?.tasks;
  if (engine === undefined) return registry;
  const owned = (id: string) => engine.owns(id);
  return {
    ...registry,
    get: (id, readOptions) => (owned(id) ? engine.get(id) : registry.get(id, readOptions)),
    ownerOf: (id) => (owned(id) ? engine.owner(id) : registry.ownerOf(id)),
    cancel: (id, waitMilliseconds) =>
      owned(id)
        ? cancelEngineRun(engine, audit, id, waitMilliseconds)
        : registry.cancel(id, waitMilliseconds),
  };
}

/**
 * The task registry's hooks for an execution engine's runs (COR-3188): its listing lists them
 * beside the tasks it records, and keeps a page's entry while the engine still holds its run. None
 * without one.
 */
export function executionRunHost(
  execution: AgentExecutionDriver | undefined,
): Pick<TaskRegistryHost, 'executionRuns' | 'ownsExecutionRun' | 'holdsExecutionRun'> {
  const engine = execution?.tasks;
  if (engine === undefined) return {};
  return {
    executionRuns: (filter) => engine.list(filter),
    ownsExecutionRun: (taskId) => engine.owns(taskId),
    holdsExecutionRun: (taskId) => engine.holds(taskId),
  };
}

/**
 * The Bureau's own start: `bureau.tasks.start`, saying how the run begins (`SaysHowRunsBegin`), and
 * what only Bureau's own starts may state.
 */
export type WeftTaskStart = (
  agentName: string,
  input: TaskInput,
  options: Omit<StartTaskOptions, 'startedBy'> & { readonly startedBy: RunStarter | undefined },
  internal?: InternalTaskStart,
) => Promise<TaskHandle>;

/** The Bureau's own start behind each routed `bureau.tasks` ({@link weftTaskStartOf}). */
const weftTaskStarts = new WeakMap<object, WeftTaskStart>();

/** Records that `weft` is the Bureau's own start behind `tasks.start`, when that start routes. */
export function rememberWeftTaskStart(
  tasks: Pick<BureauTasks, 'start'>,
  weft: WeftTaskStart,
): void {
  if (tasks.start !== weft) weftTaskStarts.set(tasks, weft);
}

/**
 * The Bureau's own start behind `tasks.start` (COR-3188), for a caller that is Weft's alone, such
 * as A2A: on a Bureau whose `bureau.tasks.start` continues an engine's contexts, it starts every
 * task on Weft, as that start did before it routed. `undefined` for a `bureau.tasks` that does not
 * route, whose own `start` is the Bureau's.
 */
export function weftTaskStartOf(tasks: object): WeftTaskStart | undefined {
  return weftTaskStarts.get(tasks);
}

/** What {@link routeEngineTaskStart} routes between. */
export interface EngineTaskStartDependencies {
  /** The Bureau's own start, which every start on a context the engine does not hold reaches. */
  readonly weft: BureauTasks['start'];
  /** The selected execution engine, if any. */
  readonly execution: AgentExecutionDriver | undefined;
  /** Writes the audit entry of a start the engine admitted. */
  readonly audit: (entry: EngineAuditEntry) => Promise<void>;
  /** Reports a handle's cancel request that failed, which `abort` cannot return to its caller. */
  readonly abortFailed: (taskId: string, error: unknown) => void;
}

/**
 * `bureau.tasks.start` on a Bureau whose execution engine holds contexts of its own (COR-3188): a
 * start naming a context the engine holds is a run there, started through the engine's `start` as
 * `principal`, under `commandId` or a new one, and answered as a task handle; every other start,
 * a new context's included, is the Bureau's own, as before. A start the engine admitted writes
 * Weft's `run.started` audit entry once, a retry of its command included.
 */
export function routeEngineTaskStart(
  dependencies: EngineTaskStartDependencies,
): BureauTasks['start'] {
  const { weft, execution, audit, abortFailed } = dependencies;
  const contexts = execution?.contexts;
  const tasks = execution?.tasks;
  if (execution === undefined || contexts === undefined || tasks === undefined) return weft;
  const routed = async (
    agentName: string,
    input: TaskInput,
    callerOptions: StartTaskOptions = {},
  ): Promise<TaskHandle> => {
    // The caller's options, as they are now: nothing below reads the caller's object after an await.
    // A Temporal Run keeps no task origin, so `origin` is not recorded and the task reads
    // `origin: null`; the trace context is the parent of the start itself.
    const {
      contextId,
      principal,
      commandId,
      requestContext,
      signal,
      reservation,
      traceContext,
      withTraceContext,
    } = callerOptions ?? {};
    if (typeof contextId !== 'string' || !contexts.owns(contextId)) {
      return weft(agentName, input, callerOptions);
    }
    if (typeof agentName !== 'string' || agentName.trim().length === 0) {
      toBadRequest('"agentName" must be a non-empty string');
    }
    if (reservation !== undefined) {
      toBadRequest('A reserved start cannot continue a context its execution engine holds');
    }
    const owner = ownerOrLocal(principal);
    const start = () =>
      execution.start({
        agentName,
        input,
        principal: owner,
        // A start that names no command is a new one each time, as on Weft.
        commandId: commandId ?? randomUUID(),
        contextId,
        ...(requestContext === undefined ? {} : { requestContext }),
        ...(signal === undefined ? {} : { signal }),
      });
    const started =
      withTraceContext === undefined || traceContext === undefined
        ? await start()
        : await withTraceContext(traceContext, start);
    if (started.status === 'not-found') {
      throw new BureauError(`Session "${contextId}" not found`, 'NOT_FOUND');
    }
    if (started.status === 'unsupported' || started.status === 'unverified') {
      throw new BureauError(
        `The execution engine cannot start a run on context "${contextId}"`,
        'UNSUPPORTED_CAPABILITY',
      );
    }
    if (started.status !== 'admitted') {
      throw new BureauError(
        `The start on context "${contextId}" may or may not have reached its engine; retry it with the same commandId`,
        'STORAGE_UNAVAILABLE',
      );
    }
    const { reference, receipt } = started;
    const id = reference.run.id;
    // After the engine committed the run, and once for its command however often it is retried.
    await audit({
      runId: id,
      type: 'run.started',
      principal: owner,
      detail: { agentName, sessionId: reference.session.id },
      dedupeKey: `run.started:${id}`,
    });
    return {
      id,
      contextId: reference.session.id,
      ...(commandId === undefined || receipt === undefined ? {} : { receipt }),
      result: () => tasks.result(id),
      // A cancel is a request: its outcome is read back from the task, as for a Weft task, and
      // it is audited as the registry's cancel is.
      abort: () => {
        void cancelEngineRun(tasks, audit, id, 0).catch((error: unknown) => abortFailed(id, error));
      },
      // This process holds no live run of the engine's, as Weft's handle of a run another
      // process runs holds none.
      snapshot: () => {
        throw new BureauError(`Task "${id}" is not held by this process`, 'NOT_FOUND');
      },
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ value: undefined, done: true as const }),
      }),
    };
  };
  return routed;
}
