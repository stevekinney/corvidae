/**
 * An in-memory stand-in for the part of a Temporal client the driver, contexts and goals use, for
 * unit tests that must stop a start between two of its calls. It keeps one execution per Workflow
 * ID, refuses a second start of an ID as `REJECT_DUPLICATE` does, and lists by the `WorkflowId
 * STARTS_WITH` and `WorkflowType` clauses the driver writes. A Workflow runs only when the test
 * says: `complete` closes one with a result.
 */
import { WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError } from '@temporalio/client';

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
  /** What a Query of the execution answers, by Query name. */
  queries: Map<string, (...args: unknown[]) => unknown>;
}

export interface FakeTemporalOptions {
  /** Awaited inside `start`, before the execution exists, so a test can hold a start there. */
  readonly beforeStart?: (type: string, workflowId: string) => Promise<void> | void;
  /** Answers an Update to an execution. */
  readonly onUpdate?: (execution: FakeExecution, name: string, args: readonly unknown[]) => unknown;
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
  const canceled: string[] = [];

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
      return { workflowId: start.workflowId, firstExecutionRunId: execution.runId };
    },
    getHandle(workflowId: string, runId?: string) {
      return {
        workflowId,
        async describe() {
          const execution = found(workflowId, runId);
          return { ...execution, status: { ...execution.status } };
        },
        async result() {
          return found(workflowId, runId).result;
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
        async executeUpdate(name: string, update: { readonly args?: readonly unknown[] }) {
          const execution = found(workflowId, runId);
          if (options.onUpdate === undefined) throw new Error(`No Update "${name}"`);
          return options.onUpdate(execution, name, update.args ?? []);
        },
      };
    },
    list({ query }: { readonly query: string }) {
      const listed = [...executions.values()]
        .filter((execution) => matches(execution, query))
        .map((execution) => ({ ...execution, status: { ...execution.status } }));
      return (async function* () {
        yield* listed;
      })();
    },
  };

  return {
    client: { workflow } as never,
    /** The client's `workflow`, typed for a test that starts an execution itself. */
    workflow,
    executions,
    canceled,
    /** Closes a running execution with a result, as its Workflow returning it does. */
    complete(workflowId: string, result: unknown, at?: Date) {
      const execution = found(workflowId);
      execution.result = result;
      close(execution, 'COMPLETED');
      if (at !== undefined) execution.closeTime = at;
    },
  };
}
