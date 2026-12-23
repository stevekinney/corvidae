import { SemanticEventSchema, type SemanticEvent } from '@lostgradient/backchannel/semantic-events';
import {
  SemanticEventV2Schema,
  type SemanticEventV2,
} from '@lostgradient/backchannel/semantic-events-v2';
import { sha256HexSync } from '@lostgradient/cryptography';
import type { RuntimeServices } from '@lostgradient/lifecycle';

import type {
  CombinedOperativeEventMap,
  CombinedOperativeEventType,
  OperativeEventEmitter,
  ToolSettledBubbleEvent,
} from './events';
import {
  createModelObserver,
  type SemanticRevision2Options,
  type StepExecutionReader,
} from './semantic-model-observations';

/**
 * Local observations share a delivery queue. Only `event` and `event-v2` carry the Backchannel wire
 * contract, in revision 1 and revision 2.
 */
export type SemanticExecutionObservation =
  | { readonly kind: 'event'; readonly event: SemanticEvent }
  | { readonly kind: 'event-v2'; readonly event: SemanticEventV2 }
  | {
      readonly kind: 'cost';
      readonly streamId: string;
      readonly run: Readonly<{ scope: string; id: string }>;
      readonly step: number;
      readonly observedAt: string;
      /** The accumulated priced portion of the run. Unpriced requests add no amount. */
      readonly observedTotalUsd: number;
    };

const offerObservation = Symbol('offerSemanticObservation');
const rejectObservation = Symbol('rejectSemanticObservation');
const countUncommitted = Symbol('countUncommittedSemanticSteps');
const trackPending = Symbol('trackPendingSemanticWork');

/** Keeps the process open for work's deadlines while a `flush` waits on it, and lets it go after. */
type HoldProcess = (held: boolean) => void;

/** A bounded, asynchronous destination for semantic execution observations. */
export interface SemanticEventExporter {
  /** Offers an observation to the exporter's queue. */
  [offerObservation](observation: SemanticExecutionObservation): void;
  /** Counts an observation that was dropped before it could be offered. */
  [rejectObservation](): void;
  /** Counts saved steps whose successful call could not be confirmed and committed. */
  [countUncommitted](steps: number): void;
  /**
   * Holds `flush` open until work that may still offer an observation has settled: a description
   * under way, the execution read before it, or a settled run's commit.
   */
  [trackPending](work: Promise<unknown>, holdProcess: HoldProcess): void;
  /**
   * Waits for the observations still being built and for the queue. `close` ends the wait.
   * Applications own this wait independently of the run.
   */
  flush(): Promise<void>;
  /** Drops pending observations and signals the active write to stop. */
  close(): void;
  /**
   * Counts queued, delivered, dropped and failed observations. `dropped` is the queue's: full or
   * closed. `rejected` is an observation that was never built: the host gave no valid description, or
   * a durable run could not name the call. `uncommitted` is a step with a successful call that no
   * saved record confirmed: the read failed, the record was gone, or another process saved it.
   */
  stats(): Readonly<{
    pending: number;
    delivered: number;
    dropped: number;
    failed: number;
    rejected: number;
    uncommitted: number;
  }>;
}

/** Queue capacity and destination for a semantic event exporter. */
export interface SemanticEventExporterOptions {
  /** Maximum pending observations; defaults to 64. */
  readonly capacity?: number | undefined;
  /** Writes one observation and receives the exporter's cancellation signal. */
  readonly write: (
    observation: SemanticExecutionObservation,
    signal: AbortSignal,
  ) => void | Promise<void>;
}

/** One bounded exporter can serve many runs. A slow destination never makes a run wait. */
export function createSemanticEventExporter({
  capacity = 64,
  write,
}: SemanticEventExporterOptions): SemanticEventExporter {
  if (!Number.isSafeInteger(capacity) || capacity < 1) {
    throw new RangeError('Semantic event exporter capacity must be a positive integer.');
  }
  const lifetime = new AbortController();
  const queue: SemanticExecutionObservation[] = [];
  let writing = false;
  let flushing: { readonly promise: Promise<void>; readonly resolve: () => void } | undefined;
  let delivered = 0;
  let dropped = 0;
  let failed = 0;
  let rejected = 0;
  let uncommitted = 0;
  const pending = new Map<Promise<void>, HoldProcess>();
  let flushers = 0;
  const closed = Promise.withResolvers<void>();

  async function drain(): Promise<void> {
    while (!lifetime.signal.aborted) {
      const observation = queue.shift();
      if (observation === undefined) break;
      writing = true;
      try {
        await write(observation, lifetime.signal);
        delivered += 1;
      } catch {
        // The destination owns transport recovery. Its error may contain private request details.
        failed += 1;
      } finally {
        writing = false;
      }
    }
    flushing?.resolve();
    flushing = undefined;
  }

  return {
    [offerObservation](observation) {
      if (lifetime.signal.aborted || queue.length + Number(writing) >= capacity) {
        dropped += 1;
        return;
      }
      queue.push(observation);
      if (flushing === undefined) {
        flushing = Promise.withResolvers<void>();
        queueMicrotask(() => void drain());
      }
    },
    [rejectObservation]() {
      rejected += 1;
    },
    [countUncommitted](steps) {
      uncommitted += steps;
    },
    [trackPending](work, holdProcess) {
      // A store's error may hold private text; the counts above are all that leave.
      const tracked: Promise<void> = work.then(
        () => void pending.delete(tracked),
        () => void pending.delete(tracked),
      );
      pending.set(tracked, holdProcess);
      // Said either way: an observer a finished flush held has not been told it may let go.
      holdProcess(flushers > 0 && !lifetime.signal.aborted);
    },
    async flush() {
      // Work that settles may queue more writes, and a run may start more meanwhile.
      const busy = () => pending.size > 0 || flushing !== undefined;
      flushers += 1;
      if (!lifetime.signal.aborted) for (const holdProcess of pending.values()) holdProcess(true);
      try {
        // Only `close` leaves work behind, and it lets that work go itself.
        while (!lifetime.signal.aborted && busy()) {
          await Promise.race([closed.promise, Promise.all([...pending.keys(), flushing?.promise])]);
        }
      } finally {
        flushers -= 1;
      }
    },
    close() {
      lifetime.abort();
      dropped += queue.length;
      queue.length = 0;
      flushing?.resolve();
      closed.resolve();
      for (const holdProcess of pending.values()) holdProcess(false);
    },
    stats: () => ({
      pending: queue.length + Number(writing),
      delivered,
      dropped,
      failed,
      rejected,
      uncommitted,
    }),
  };
}

/** Semantic event export settings for a run. */
export interface SemanticEventOptions {
  /** The authority issuing product run references. */
  readonly scope: string;
  /** Exporter receiving observations from the run. */
  readonly exporter: SemanticEventExporter;
  /** Session identifier included in run references when available. */
  readonly sessionId?: string | undefined;
  /** Include catalog labels where the observed operation identifies them. Defaults to masking labels. */
  readonly includeLabels?: boolean | undefined;
  /** Include locally priced usage observations. */
  readonly includeCost?: boolean | undefined;
  /**
   * Export wire revision 2, with the host's description of each provider call. Choose it only for a
   * receiver that `selectSemanticEventRevision` answered 2 for. Omitted, events are revision 1.
   */
  readonly revision2?: SemanticRevision2Options | undefined;
}

/** Stops observing a run. `commit` restates what the steps the run saved are known to hold. */
export type SemanticObservation = (() => void) & {
  commit(readSavedSteps: () => Promise<readonly number[]>): void;
};

type SemanticPayload<Event = SemanticEvent> = Event extends SemanticEvent
  ? Pick<Event, 'kind' | 'observation'>
  : never;

const toolOutcome: Record<
  ToolSettledBubbleEvent['status'],
  Extract<SemanticEvent, { kind: 'tool' }>['observation']['outcome']
> = {
  success: 'succeeded',
  error: 'failed',
  denied: 'denied',
  cancelled: 'canceled',
  paused: 'paused',
};

function tokenCount(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Adapts this run's own live event stream into metadata-only observations. A durable run passes
 * `readStepExecution`, which gives its revision 2 model calls an identity that survives a restart.
 */
export function observeSemanticExecution(
  emitter: Pick<OperativeEventEmitter, 'addEventListener'>,
  runId: string,
  runtime: RuntimeServices,
  {
    scope,
    exporter,
    sessionId,
    includeLabels = false,
    includeCost = false,
    revision2,
  }: SemanticEventOptions,
  readStepExecution?: StepExecutionReader,
): SemanticObservation {
  const streamId = runtime.identifiers.next('semantic-stream');
  const run = { kind: 'agent-run', scope, id: runId } as const;
  const identity = {
    run,
    ...(sessionId === undefined ? {} : { session: { kind: 'session', scope, id: sessionId } }),
  };
  const subscription = new AbortController();
  let sequence = 0;
  let openGeneration:
    | { readonly observationId: string; readonly provider: string; readonly model: string }
    | undefined;
  let generation = 0;

  function label(value: unknown): string {
    if (!includeLabels) return 'redacted';
    return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : 'unknown';
  }

  function emit(observationId: string, payload: SemanticPayload): void {
    sequence += 1;
    const event = {
      ...payload,
      streamId,
      sequence,
      eventId: `${streamId}:${sequence}`,
      observationId,
      observedAt: runtime.clock.nowISO(),
      phase: 'provisional' as const,
      identity,
    };
    if (revision2 === undefined) {
      const result = SemanticEventSchema.safeParse({ ...event, version: 1 });
      if (result.success) exporter[offerObservation]({ kind: 'event', event: result.data });
    } else {
      const result = SemanticEventV2Schema.safeParse({ ...event, version: 2 });
      if (result.success) exporter[offerObservation]({ kind: 'event-v2', event: result.data });
    }
  }

  function on<Type extends CombinedOperativeEventType>(
    type: Type,
    listener: (event: CombinedOperativeEventMap[Type]) => void,
  ): void {
    emitter.addEventListener(type, listener, { signal: subscription.signal });
  }

  // Revision 2 reports each provider call itself, retries included, rather than each generation.
  const models =
    revision2 === undefined
      ? undefined
      : createModelObserver(emitter, {
          run: { scope, id: runId },
          identity,
          incarnation: streamId,
          runtime,
          options: revision2,
          readStepExecution,
          label,
          offer: (event) => exporter[offerObservation]({ kind: 'event-v2', event }),
          reject: () => exporter[rejectObservation](),
          unconfirmed: (steps) => exporter[countUncommitted](steps),
          pending: (work, holdProcess) => exporter[trackPending](work, holdProcess),
        });

  if (models !== undefined) on('step.started', ({ step }) => models.began(step));

  on('generate.started', ({ step, selection }) => {
    if (models !== undefined) {
      const { provider, model } = selection?.effective ?? {};
      models.select(step, label(provider), label(model));
      return;
    }
    generation += 1;
    // One dispatch: the identity is captured and redacted here, once, and every later phase of
    // this generation reads it back. A new start replaces an unfinished one, which stays visible
    // as a started observation with no terminal phase.
    openGeneration = {
      observationId: `model:${generation}`,
      provider: label(selection?.effective.provider),
      model: label(selection?.effective.model),
    };
    emit(openGeneration.observationId, {
      kind: 'model',
      observation: {
        provider: openGeneration.provider,
        model: openGeneration.model,
        outcome: 'started',
      },
    });
  });
  on('generate.completed', ({ response }) => {
    const current = openGeneration;
    if (current === undefined) return;
    openGeneration = undefined;
    // The response can only fill a model the start did not know. It never replaces a known
    // identity, and only an own string value is read, so a getter or inherited key is ignored.
    const metadata: unknown = response.metadata;
    const reported =
      typeof metadata === 'object' && metadata !== null
        ? Object.getOwnPropertyDescriptor(metadata, 'effectiveModel')?.value
        : undefined;
    const model = current.model === 'unknown' ? label(reported) : current.model;
    const inputTokens = tokenCount(response.usage?.prompt);
    const outputTokens = tokenCount(response.usage?.completion);
    emit(current.observationId, {
      kind: 'model',
      observation: {
        provider: current.provider,
        model,
        outcome: 'succeeded',
        ...(inputTokens === undefined ? {} : { inputTokens }),
        ...(outputTokens === undefined ? {} : { outputTokens }),
      },
    });
  });
  on('generate.error', () => {
    const current = openGeneration;
    if (current === undefined) return;
    openGeneration = undefined;
    emit(current.observationId, {
      kind: 'model',
      observation: { provider: current.provider, model: current.model, outcome: 'failed' },
    });
  });
  on('tool.started', ({ step, toolCallId, toolName }) => {
    emit(sha256HexSync(JSON.stringify([streamId, step, toolCallId])), {
      kind: 'tool',
      observation: { name: label(toolName), outcome: 'started' },
    });
  });
  on('tool.settled', ({ step, toolCallId, toolName, status }) => {
    if (!Object.hasOwn(toolOutcome, status)) return;
    emit(sha256HexSync(JSON.stringify([streamId, step, toolCallId])), {
      kind: 'tool',
      observation: { name: label(toolName), outcome: toolOutcome[status] },
    });
  });
  on('step.generated', ({ step, parts }) => {
    for (const [index, part] of parts.entries()) {
      if (!('source' in part) || part.source.kind !== 'managed-asset') continue;
      emit(`artifact:${step}:${index}`, {
        kind: 'artifact',
        observation: { artifactId: part.source.assetId },
      });
    }
  });
  if (includeCost) {
    on('usage.accumulated', ({ step, totalCost, totalUsage }) => {
      const observedTotalUsd = totalCost ?? totalUsage.reportedCost;
      if (
        observedTotalUsd === undefined ||
        !Number.isFinite(observedTotalUsd) ||
        observedTotalUsd < 0
      )
        return;
      exporter[offerObservation]({
        kind: 'cost',
        streamId,
        run: { scope, id: runId },
        step,
        observedAt: runtime.clock.nowISO(),
        observedTotalUsd,
      });
    });
  }
  return Object.assign(
    () => {
      subscription.abort();
      models?.stop();
    },
    {
      // The exporter tracks this, so its `flush` waits; the run never does.
      commit: (readSavedSteps: () => Promise<readonly number[]>): void => {
        void models?.commit(readSavedSteps);
      },
    },
  );
}
