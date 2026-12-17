import { randomUUID } from 'node:crypto';

import { BureauError, toBadRequest } from '../bureau-errors.ts';
import type {
  BureauTasks,
  StartTaskOptions,
  TaskHandle,
  TaskInput,
} from '../bureau-types/tasks.ts';
import { ownerOrLocal } from '../owner-of-record.ts';
import type { TaskRegistry, TaskRegistryHost } from '../task-registry.ts';
import type { AgentExecutionDriver } from '../weft-execution-driver.ts';

/** An audit entry the Bureau writes for an action it routed to its execution engine (COR-3188). */
export interface EngineAuditEntry {
  readonly runId: string;
  readonly type: string;
  readonly detail: unknown;
  /** The principal that acted. */
  readonly principal: string;
  /** Writes the entry once however often it is written, for an action a retry repeats. */
  readonly dedupeKey?: string;
}

/**
 * The task registry on a Bureau whose execution engine holds runs of its own (COR-3188): a task ID
 * the engine claims is read, owned and cancelled by the engine, and never reaches Weft; every other
 * ID is the registry's, as before. The listing is the registry's own, which lists the engine's runs
 * beside the tasks it records. Like the registry, nothing here authorizes a caller.
 */
export function routeEngineTaskRegistry(
  registry: TaskRegistry,
  execution: AgentExecutionDriver | undefined,
): TaskRegistry {
  const engine = execution?.tasks;
  if (engine === undefined) return registry;
  const owned = (id: string) => engine.owns(id);
  return {
    ...registry,
    get: (id, readOptions) => (owned(id) ? engine.get(id) : registry.get(id, readOptions)),
    ownerOf: (id) => (owned(id) ? engine.owner(id) : registry.ownerOf(id)),
    cancel: (id, waitMilliseconds) =>
      owned(id) ? engine.cancel(id) : registry.cancel(id, waitMilliseconds),
  };
}

/**
 * The task registry's hooks for an execution engine's runs (COR-3188): its listing lists them
 * beside the tasks it records, and keeps a page's entry the engine claims. None without one.
 */
export function executionRunHost(
  execution: AgentExecutionDriver | undefined,
): Pick<TaskRegistryHost, 'executionRuns' | 'ownsExecutionRun'> {
  const engine = execution?.tasks;
  if (engine === undefined) return {};
  return {
    executionRuns: (filter) => engine.list(filter),
    ownsExecutionRun: (taskId) => engine.owns(taskId),
  };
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
      // A cancel is a request: its outcome is read back from the task, as for a Weft task.
      abort: () => {
        void tasks.cancel(id).catch((error: unknown) => abortFailed(id, error));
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
