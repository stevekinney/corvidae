/**
 * COR-3671 — the paired Worker a run's model steps go to. A host writes it with the run
 * (`Bureau.recordRunWorker`), by identifiers and a fixed code alone: never a person's name for the
 * Worker, which can change and is not everybody's to read. What a caller may be told of it is the
 * host's to say at each read (`BureauHandlerOptions.describeRunWorker`). No in-process task view
 * carries it, so nothing that reads one can pass it on.
 *
 * @module run-worker
 */
import type { Principal } from '@lostgradient/backchannel';
import { BILLING_SOURCES, type BillingSource } from '@lostgradient/operative';

/** What a task's record holds of the Worker its run uses. */
export type RunWorker = {
  /** The Worker's enrollment. */
  readonly installationId: string;
  /** The connection of the Worker that the model is asked over, such as `openai`. */
  readonly connection: string;
  /** Who pays for the model's calls on that connection. */
  readonly billing: BillingSource;
  /** The host's fixed code for why a step ended there without an answer; absent when none did. */
  readonly reason?: string | undefined;
};

/**
 * What a task's record holds in place of a {@link RunWorker} when the host ended the run's step
 * before it looked at any Worker, as for a run that an API key started.
 */
export type RunWorkerEnding = {
  /** The host's fixed code for why the step ended. */
  readonly reason: string;
};

/** Why a run waits for its Worker. */
export const RUN_WAIT_REASONS = ['worker-offline', 'worker-busy'] as const;

/** The most characters a served task's message has, by the task view's schema. */
const LONGEST_MESSAGE = 1_000;

/** What one caller is told of a run's Worker at the time of a read. Each part is left out if not. */
export type RunWorkerDescription = {
  /** The Worker by the name it has now. Only for somebody who may know which one it is. */
  readonly worker?:
    | (Pick<RunWorker, 'installationId' | 'connection' | 'billing'> & { readonly label: string })
    | undefined;
  /** What the run waits for now, in this caller's words. */
  readonly waiting?:
    { readonly reason: (typeof RUN_WAIT_REASONS)[number]; readonly message: string } | undefined;
  /** The text stored for the failure, and the one this caller reads in its place. */
  readonly failure?: { readonly stored: string; readonly shown: string } | undefined;
};

/** What describes a run's Worker to a caller: the handler's option, and the records it is read from. */
export type RunWorkerReaderHost = {
  readonly tasks: { readonly workerOf?: (taskId: string) => Promise<RunWorker | undefined> };
  readonly describeRunWorker?:
    | ((
        principal: Principal,
        runId: string,
        worker: RunWorker | undefined,
      ) => Promise<RunWorkerDescription | undefined>)
    | undefined;
};

/** A stored value as a run's Worker, or `undefined` for one this build can't read. */
export function runWorkerOf(value: unknown): RunWorker | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { installationId, connection, billing, reason } = value as Record<string, unknown>;
  const source = BILLING_SOURCES.find((known) => known === billing);
  if (typeof installationId !== 'string' || typeof connection !== 'string') return undefined;
  if (source === undefined || (reason !== undefined && typeof reason !== 'string'))
    return undefined;
  return {
    installationId,
    connection,
    billing: source,
    ...(reason === undefined ? {} : { reason }),
  };
}

/** The code of a stored {@link RunWorker} or {@link RunWorkerEnding}, or `undefined` without one. */
export function runWorkerReasonOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('reason' in value)) return undefined;
  return typeof value.reason === 'string' ? value.reason : undefined;
}

/** What `principal` is told of run `runId`'s Worker now. A check that fails tells nothing. */
export async function describedRunWorker(
  host: RunWorkerReaderHost,
  principal: Principal,
  runId: string,
): Promise<RunWorkerDescription> {
  if (host.describeRunWorker === undefined) return {};
  try {
    const worker = await host.tasks.workerOf?.(runId);
    return (await host.describeRunWorker(principal, runId, worker)) ?? {};
  } catch {
    return {};
  }
}

/**
 * A failed run's `message` with the description's own text in place of the stored one. A failure
 * with any other message, such as one of a later step, is left as it is.
 */
export function describedFailure<Message extends string | null>(
  message: Message,
  { failure }: RunWorkerDescription,
): Message | string {
  if (message === null || failure === undefined) return message;
  if (message === failure.stored) return failure.shown;
  // A run's error is stored as JSON, with the text in its `message` and in those of its causes, any
  // of which a page may show.
  const inShown = (error: unknown): unknown => {
    if (typeof error !== 'object' || error === null || Array.isArray(error)) return error;
    return {
      ...error,
      ...('message' in error && error.message === failure.stored ? { message: failure.shown } : {}),
      ...('cause' in error ? { cause: inShown(error.cause) } : {}),
    };
  };
  try {
    const error: unknown = JSON.parse(message);
    if (typeof error !== 'object' || error === null) return message;
    if (!('message' in error) || error.message !== failure.stored) return message;
    const shown = JSON.stringify(inShown(error));
    // A task's message has a limit, which the stored text kept and a longer one might not.
    return shown.length <= LONGEST_MESSAGE ? shown : failure.shown;
  } catch {
    return message;
  }
}

/** {@link describedFailure} for one caller who reads `message` of run `runId` now. */
export async function failureAsRead(
  host: RunWorkerReaderHost,
  principal: Principal,
  runId: string,
  message: string | null,
): Promise<string | null> {
  if (message === null || host.describeRunWorker === undefined) return message;
  return describedFailure(message, await describedRunWorker(host, principal, runId));
}
