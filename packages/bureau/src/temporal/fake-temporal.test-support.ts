/**
 * An in-memory stand-in for the part of a Temporal client the driver, contexts and goals use, for
 * unit tests that must stop a start between two of its calls. It keeps one execution per Workflow
 * ID, refuses a second start of an ID as `REJECT_DUPLICATE` does, and lists by the `WorkflowId
 * STARTS_WITH` and `WorkflowType` clauses the driver writes. A Workflow runs only when the test
 * says: `complete` closes one with a result, and `fail` closes one with a failure. A call made
 * under `withDeadline` fails as a gRPC deadline does only when the test calls `expireDeadlines`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError } from '@temporalio/client';

/** The error a gRPC call answers once its deadline passed, as `isGrpcDeadlineError` reads it. */
function deadlineExceeded(): Error {
  return Object.assign(new Error('4 DEADLINE_EXCEEDED: Deadline exceeded'), {
    code: 4,
    details: 'Deadline exceeded',
    metadata: {},
  });
}

export interface FakeExecution {
  readonly type: string;
  readonly workflowId: string;
  readonly runId: string;
  status: { name: string };
  readonly startTime: Date;
  closeTime?: Date;
  readonly memo: Record<string, unknown>;
  readonly args: readonly unknown[];
  result?: unknown;
  /** What `result` throws for an execution that closed with a failure. */
  failure?: unknown;
  /** What a Query of the execution answers, by Query name. */
  queries: Map<string, (...args: unknown[]) => unknown>;
}

export interface FakeTemporalOptions {
  /** Awaited inside `start`, before the execution exists, so a test can hold a start there. */
  readonly beforeStart?: (type: string, workflowId: string) => Promise<void> | void;
  readonly afterStart?: (type: string, workflowId: string) => Promise<void> | void;
  /** Answers an Update to an execution. */
  readonly onUpdate?: (execution: FakeExecution, name: string, args: readonly unknown[]) => unknown;
  readonly beforeUpdate?: (
    execution: FakeExecution,
    name: string,
    args: readonly unknown[],
  ) => Promise<void> | void;
  readonly afterUpdate?: (execution: FakeExecution, name: string, args: readonly unknown[]) => void;
  /** Awaited before a visibility listing yields its first execution, so a test can hold it. */
  readonly beforeList?: () => Promise<void> | void;
  /** Awaited before `describe` answers, so a test can hold a description. */
  readonly beforeDescribe?: (workflowId: string) => Promise<void> | void;
}

function matches(execution: FakeExecution, query: string): boolean {
  for (const clause of query.split(' AND ')) {
    const prefix = /^WorkflowId STARTS_WITH '([^']*)'$/.exec(clause.trim());
    if (prefix !== null) {
      if (!execution.workflowId.startsWith(prefix[1] ?? '')) return false;
      continue;
    }
    const type = /^WorkflowType = '([^']*)'$/.exec(clause.trim());
    if (type !== null) {
      if (execution.type !== type[1]) return false;
      continue;
    }
    const types = /^WorkflowType IN \((.*)\)$/.exec(clause.trim());
    if (types !== null) {
      const names = (types[1] ?? '').split(',').map((name) => name.trim().replaceAll("'", ''));
      if (!names.includes(execution.type)) return false;
      continue;
    }
    throw new Error(`The fake Temporal client cannot read the query clause "${clause}".`);
  }
  return true;
}

export function createFakeTemporal(options: FakeTemporalOptions = {}) {
  const executions = new Map<string, FakeExecution>();
  const updates = new Map<string, Map<string, unknown>>();
  const canceled: string[] = [];
  /** The deadline a call runs under, as the client's `withDeadline` scopes it. */
  const deadlines = new AsyncLocalStorage<number>();
  /** Fails each call still running under a deadline, as the server does once it passes. */
  const expiries = new Set<(error: Error) => void>();
  /** Whether each visibility listing ran under a deadline, in the order they were made. */
  const listings: { readonly underDeadline: boolean }[] = [];

  function found(workflowId: string, runId?: string): FakeExecution {
    const execution = executions.get(workflowId);
    if (execution === undefined || (runId !== undefined && execution.runId !== runId)) {
      throw new WorkflowNotFoundError('not found', workflowId, runId);
    }
    return execution;
  }

  function close(execution: FakeExecution, status: string) {
    execution.status = { name: status };
    execution.closeTime = new Date();
  }

  const workflow = {
    options: {
      namespace: 'default',
      loadedDataConverter: {
        payloadCodecs: [],
        payloadConverter: { fromPayload: (payload: { value: unknown }) => payload.value },
      },
    },
    workflowService: {
      async getWorkflowExecutionHistory({
        execution,
      }: {
        execution: { workflowId: string; runId?: string };
      }) {
        const started = found(execution.workflowId, execution.runId);
        return {
          history: {
            events: [
              {
                workflowExecutionStartedEventAttributes: {
                  input: { payloads: started.args.map((value) => ({ value })) },
                },
              },
            ],
          },
        };
      },
      async deleteWorkflowExecution({
        workflowExecution,
      }: {
        workflowExecution: { workflowId: string };
      }) {
        executions.delete(workflowExecution.workflowId);
        return {};
      },
    },
    async start(
      type: string,
      start: {
        readonly workflowId: string;
        readonly args?: readonly unknown[];
        readonly memo?: Record<string, unknown>;
      },
    ) {
      await options.beforeStart?.(type, start.workflowId);
      if (executions.has(start.workflowId)) {
        throw new WorkflowExecutionAlreadyStartedError('already started', start.workflowId, type);
      }
      const execution: FakeExecution = {
        type,
        workflowId: start.workflowId,
        runId: crypto.randomUUID(),
        status: { name: 'RUNNING' },
        startTime: new Date(),
        memo: structuredClone(start.memo ?? {}),
        args: structuredClone(start.args ?? []),
        queries: new Map(),
      };
      executions.set(start.workflowId, execution);
      await options.afterStart?.(type, start.workflowId);
      return { workflowId: start.workflowId, firstExecutionRunId: execution.runId };
    },
    getHandle(workflowId: string, runId?: string) {
      return {
        workflowId,
        async describe() {
          await options.beforeDescribe?.(workflowId);
          const execution = found(workflowId, runId);
          return { ...execution, status: { ...execution.status } };
        },
        async result() {
          const execution = found(workflowId, runId);
          if (execution.failure !== undefined) throw execution.failure;
          return execution.result;
        },
        async query(name: string, ...args: unknown[]) {
          const answer = found(workflowId, runId).queries.get(name);
          if (answer === undefined) throw new Error(`No Query "${name}" on ${workflowId}`);
          return answer(...args);
        },
        async cancel() {
          const execution = found(workflowId, runId);
          canceled.push(workflowId);
          if (execution.status.name === 'RUNNING') close(execution, 'CANCELLED');
        },
        async fetchHistory() {
          const execution = found(workflowId, runId);
          const outcomes = updates.get(execution.runId);
          return {
            events: [...(outcomes?.keys() ?? [])].map((updateId) => ({
              workflowExecutionUpdateCompletedEventAttributes: { meta: { updateId } },
            })),
          };
        },
        getUpdateHandle(updateId: string) {
          return {
            async result() {
              const execution = found(workflowId, runId);
              const outcomes = updates.get(execution.runId);
              if (!outcomes?.has(updateId)) throw new Error('Update not found');
              return outcomes.get(updateId);
            },
          };
        },
        async executeUpdate(
          name: string,
          update: { readonly args?: readonly unknown[]; readonly updateId?: string },
        ) {
          const execution = found(workflowId, runId);
          if (options.onUpdate === undefined) throw new Error(`No Update "${name}"`);
          const outcomes = updates.get(execution.runId) ?? new Map<string, unknown>();
          updates.set(execution.runId, outcomes);
          if (update.updateId !== undefined && outcomes.has(update.updateId))
            return outcomes.get(update.updateId);
          const args = update.args ?? [];
          await options.beforeUpdate?.(execution, name, args);
          const answer = await options.onUpdate(execution, name, args);
          if (update.updateId !== undefined) outcomes.set(update.updateId, answer);
          options.afterUpdate?.(execution, name, args);
          return answer;
        },
      };
    },
    list({ query }: { readonly query: string }) {
      listings.push({ underDeadline: deadlines.getStore() !== undefined });
      const listed = [...executions.values()]
        .filter((execution) => matches(execution, query))
        .map((execution) => ({ ...execution, status: { ...execution.status } }));
      return (async function* () {
        await options.beforeList?.();
        yield* listed;
      })();
    },
    /** Runs `call` under `deadline`, which passes only when the test calls `expireDeadlines`. */
    async withDeadline<R>(deadline: number, call: () => Promise<R>): Promise<R> {
      const expiry = Promise.withResolvers<never>();
      expiries.add(expiry.reject);
      try {
        return await Promise.race([deadlines.run(deadline, call), expiry.promise]);
      } finally {
        expiries.delete(expiry.reject);
      }
    },
  };

  return {
    client: { workflow } as never,
    /** The client's `workflow`, typed for a test that starts an execution itself. */
    workflow,
    executions,
    canceled,
    listings,
    /** Closes a running execution with a result, as its Workflow returning it does. */
    complete(workflowId: string, result: unknown, at?: Date) {
      const execution = found(workflowId);
      execution.result = result;
      close(execution, 'COMPLETED');
      if (at !== undefined) execution.closeTime = at;
    },
    /** Closes a running execution with `status`, its `result` throwing `failure`. */
    fail(workflowId: string, failure: unknown, status = 'FAILED') {
      const execution = found(workflowId);
      execution.failure = failure;
      close(execution, status);
    },
    /** How many calls are running under a deadline now. */
    pendingDeadlines: () => expiries.size,
    /** Fails every call running under a deadline now, as the server does once it passes. */
    expireDeadlines() {
      const expired = [...expiries];
      expiries.clear();
      for (const expire of expired) expire(deadlineExceeded());
    },
  };
}
