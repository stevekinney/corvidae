import {
  type DurableRunReading,
  type SessionInputAdmissionOutcome,
  type SessionInputAdmissionRequest,
  type SessionInputReceipt,
  parseSessionInputPayload,
  snapshotPayload,
} from '@lostgradient/operative';

import { BureauError, toBadRequest } from './bureau-errors';
import type { BureauTasks, StartTaskOptions, TaskInput } from './bureau-types/tasks';
import { RunCreationReceiptUnrecordedError, type RunCreationReceipt } from './command-ledger';
import type { TaskCancelOutcome, TaskOpenWait } from './task-registry';

type Reference<Kind> = Readonly<{ kind: Kind; scope: string; id: string }>;

/** The product and session identities acknowledged by a durable start. */
export interface AgentExecutionReference {
  /** Version of the persisted execution reference. */
  readonly version: 1;
  /** The original run ID in its Bureau scope. */
  readonly run: Reference<'agent-run'>;
  /** The original session ID in the same Bureau scope. */
  readonly session: Reference<'session'>;
}

type Capability = 'supported' | 'unsupported' | 'unverified';
type Unavailable =
  | { readonly status: 'unsupported' | 'unverified' | 'not-found' }
  | {
      readonly status: 'unknown';
      readonly run?: AgentExecutionReference['run'];
      readonly cause?: unknown;
    };

interface AgentExecutionStart {
  readonly agentName: string;
  readonly input: TaskInput;
  readonly principal: string;
  readonly commandId: string;
  readonly contextId?: string | undefined;
  readonly requestContext?: StartTaskOptions['requestContext'];
  readonly signal?: AbortSignal | undefined;
}

/** The fixed interactions supported by a durable agent execution driver. */
export interface AgentExecutionDriver {
  /** Whether this Bureau can serve each durable interaction. */
  readonly capabilities: Readonly<
    Record<'start' | 'input' | 'wait' | 'cancel' | 'result', Capability>
  >;
  /** Admit one run. Retry the same command ID and arguments to recover its receipt. */
  start(request: AgentExecutionStart): Promise<
    | {
        readonly status: 'admitted';
        readonly reference: AgentExecutionReference;
        readonly receipt: RunCreationReceipt | undefined;
      }
    | Unavailable
  >;
  /** Read the durable receipt for a command belonging to this run and session. */
  inputReceipt(
    reference: AgentExecutionReference,
    principal: string,
    commandId: string,
  ): Promise<{ readonly status: 'recorded'; readonly receipt: SessionInputReceipt } | Unavailable>;
  /** Admit input to the existing session mailbox for the specified run. */
  input(
    reference: AgentExecutionReference,
    request: SessionInputAdmissionRequest,
  ): Promise<
    { readonly status: 'recorded'; readonly admission: SessionInputAdmissionOutcome } | Unavailable
  >;
  /** Read the current human waits and scheduled wake-up for this run. */
  wait(
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<
    | {
        readonly status: 'waiting';
        readonly waits: readonly TaskOpenWait[];
        readonly wakeAt: string | null;
      }
    | { readonly status: 'not-waiting' }
    | Unavailable
  >;
  /** Request cancellation and read the native outcome when it is known. */
  cancel(
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<{ readonly status: 'recorded'; readonly receipt: TaskCancelOutcome } | Unavailable>;
  /** Read the current durable run state and reconstruct its result after settlement. */
  result(
    reference: AgentExecutionReference,
    principal: string,
  ): Promise<DurableRunReading | Unavailable>;
}

interface WeftExecutionDriverOptions {
  readonly scope: string;
  readonly tasks: Pick<BureauTasks, 'start' | 'get' | 'cancel'>;
  readonly submitInput: (
    sessionId: string,
    request: SessionInputAdmissionRequest,
    runId: string,
  ) => Promise<SessionInputAdmissionOutcome>;
  readonly inputSupported: boolean;
  readonly readInputReceipt: (
    sessionId: string,
    runId: string,
    principal: string,
    id: string,
  ) => Promise<SessionInputReceipt | undefined>;
  readonly readResult: ((runId: string) => Promise<DurableRunReading>) | undefined;
}

export function createWeftExecutionDriver({
  scope,
  tasks,
  submitInput,
  inputSupported,
  readInputReceipt,
  readResult,
}: WeftExecutionDriverOptions): AgentExecutionDriver {
  const durable = readResult === undefined ? 'unsupported' : 'supported';
  const unavailable = { status: 'unsupported' } as const;
  const missing = { status: 'not-found' } as const;
  const unknown = { status: 'unknown' } as const;
  const capabilities = Object.freeze({
    start: durable,
    input: inputSupported ? 'supported' : 'unsupported',
    wait: durable,
    cancel: durable,
    result: durable,
  } as const);
  const runRef = (id: string): AgentExecutionReference['run'] => ({ kind: 'agent-run', scope, id });

  function ownedTask(reference: AgentExecutionReference, principal: string) {
    const version = reference?.version;
    const run = reference?.run;
    const session = reference?.session;
    const runId = run?.id;
    const sessionId = session?.id;
    if (
      version !== 1 ||
      run?.kind !== 'agent-run' ||
      session?.kind !== 'session' ||
      run.scope !== scope ||
      session.scope !== scope ||
      typeof runId !== 'string' ||
      runId.length === 0 ||
      typeof sessionId !== 'string' ||
      sessionId.length === 0 ||
      typeof principal !== 'string' ||
      principal.length === 0
    ) {
      return undefined;
    }
    return tasks
      .get(runId)
      .then((task) =>
        task?.owner === principal && task.contextId === sessionId ? task : undefined,
      );
  }

  return {
    capabilities,
    async start({ agentName, input, principal, commandId, contextId, requestContext, signal }) {
      if (capabilities.start === 'unsupported') return unavailable;
      if (typeof principal !== 'string' || principal.trim().length === 0) {
        toBadRequest('"principal" must identify the caller');
      }
      if (typeof commandId !== 'string' || commandId.trim().length === 0) {
        toBadRequest('"commandId" must be a non-empty string');
      }
      try {
        const task = await tasks.start(agentName, input, {
          principal,
          commandId,
          ...(contextId === undefined ? {} : { contextId }),
          ...(requestContext === undefined ? {} : { requestContext }),
          ...(signal === undefined ? {} : { signal }),
        });
        return {
          status: 'admitted',
          reference: {
            version: 1,
            run: runRef(task.id),
            session: { kind: 'session', scope, id: task.contextId },
          },
          receipt: task.receipt,
        };
      } catch (error) {
        if (error instanceof RunCreationReceiptUnrecordedError) {
          return { status: 'unknown', run: runRef(error.runId) };
        }
        if (error instanceof BureauError && error.code === 'NOT_FOUND') return missing;
        throw error;
      }
    },
    async input(reference, request) {
      if (capabilities.input === 'unsupported') return unavailable;
      const snapshot = {
        ...request,
        payload: snapshotPayload(parseSessionInputPayload(request.payload)),
      };
      const task = await ownedTask(reference, snapshot.principal);
      if (task === undefined) return missing;
      const admission = await submitInput(task.contextId, snapshot, task.id);
      if (admission.outcome === 'not-found') return missing;
      if (admission.outcome === 'unsupported-capability') return unavailable;
      return { status: 'recorded', admission };
    },
    async inputReceipt(reference, principal, commandId) {
      if (capabilities.input === 'unsupported') return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      const receipt = await readInputReceipt(task.contextId, task.id, principal, commandId);
      return receipt === undefined ? missing : { status: 'recorded', receipt };
    },
    async wait(reference, principal) {
      if (capabilities.wait === 'unsupported') return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      if (task.openWaits.length === 0 && task.wakeAt === null) return { status: 'not-waiting' };
      return { status: 'waiting', waits: task.openWaits, wakeAt: task.wakeAt };
    },
    async cancel(reference, principal) {
      if (capabilities.cancel === 'unsupported') return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      try {
        const receipt = await tasks.cancel(task.id);
        return receipt.receipt === 'unknown-outcome' ? unknown : { status: 'recorded', receipt };
      } catch (error) {
        if (error instanceof BureauError && error.code === 'NOT_FOUND') return missing;
        throw error;
      }
    },
    async result(reference, principal) {
      if (readResult === undefined) return unavailable;
      const task = await ownedTask(reference, principal);
      if (task === undefined) return missing;
      try {
        const reading = await readResult(task.id);
        return reading.status === 'missing' ? missing : reading;
      } catch (cause) {
        return { status: 'unknown', cause };
      }
    },
  };
}
