import type { OperativeEventEmitter } from '../events';
import type { StallWatchdogClock } from '../liveness';
import type { SemanticEventOptions } from '../semantic-events';
import type { CleanupAcknowledgement, RunOptions } from '../types';
import type { CheckpointStore } from './checkpoint-store';
import type { RegistryAgnosticEngine } from './create-run-engine';
import type { DurableRunDeps, SessionInputPayload } from './types';

/**
 * A composer-owned cleanup step run once a durable run has reached its
 * terminal state, folded into that run's `closed()` acknowledgement
 * (COR-625). Bureau supplies checkpoint retention here; the adapter itself
 * knows nothing about what the step does.
 *
 * The step's acknowledgement only ever DOWNGRADES the run's own: a step that
 * reports `completed` or `not-required` leaves the run's outcome untouched,
 * while `unresolved` or `failed` replaces it. Returning the step's result
 * outright would flip every durable run under the default `'keep-all'`
 * retention from `completed` to `not-required` — the run's cleanup did
 * complete, and the retention step having had nothing to prune is a separate
 * fact that belongs in the composer's own audit record, not in the run's
 * acknowledgement.
 *
 * It must never reject: `closed()` never rejects, and a rejection here would
 * be classified as the RUN's teardown failure rather than the step's. The
 * hook owns its own error classification.
 */
export type DurableTerminalCleanup = (runId: string) => Promise<CleanupAcknowledgement>;

/** Dependencies the adapter needs from bureau composition. */
export interface DurableActiveRunContext {
  engine: RegistryAgnosticEngine;
  checkpointStore: CheckpointStore;
  /**
   * Optional terminal-cleanup step (COR-625). Omitted — the default for any
   * caller composing a durable run outside bureau — `closed()` behaves
   * exactly as it did before this hook existed.
   */
  terminalCleanup?: DurableTerminalCleanup | undefined;
}

/**
 * How a run whose launch failed ends in this process. `failed`: with `error`, which is all that is
 * saved or announced of it. `aborted`: as an abort. `elsewhere`: without a terminal event, because
 * another process ends it or has ended it.
 */
export type DurableLaunchFailureOutcome =
  | { readonly kind: 'failed'; readonly error: unknown }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'elsewhere' };

/** Watches the launch of a run's prepared workflow, and decides how the run ends when it fails. */
export interface DurableLaunchObserver {
  /** The launch committed, and this process has the workflow. */
  landed(): void;
  /**
   * The launch threw `error`, and the write may have landed all the same. The run stays running
   * until this resolves, and the workflow is then left as this left it. It must not reject.
   */
  failed(error: unknown, signal: AbortSignal): Promise<DurableLaunchFailureOutcome>;
}

/** Options for a durable ActiveRun. */
export interface DurableActiveRunOptions {
  /** Identifier of the durable run. */
  runId: string;
  /** Identifier of the session containing the run. */
  sessionId: string;
  /** Workflow tags to launch the durable workflow with. */
  tags?: readonly string[] | undefined;
  /** Name of the agent running the session. */
  agentName?: string | undefined;
  /** Options passed to the run. */
  options: RunOptions;
  /** Input supplied when starting the session. */
  prompt?: SessionInputPayload | undefined;
  /** Receives events emitted by the run. */
  emitter?: OperativeEventEmitter | undefined;
  /** Configuration for exporting semantic events. */
  semanticEvents?: SemanticEventOptions | undefined;
  /**
   * Receives the run's `DurableRunDeps` (the exact object Weft hands back as
   * `ctx.services`) immediately before `engine.prepare` commits the run, so
   * before the `onRunStart` hook runs and whether or not it then fails
   * (COR-297). A throw rejects `durablyStarted` and nothing is prepared.
   */
  onServices?: ((services: DurableRunDeps) => void) | undefined;
  /**
   * An internal admission fence, checked after `prepare()` commits but before the durable start is
   * acknowledged or any start lifecycle/effect runs. A rejection abandons the prepared record.
   */
  beforeLaunch?: (() => Promise<void>) | undefined;
  /**
   * Watches the launch. Without it, a failed launch cancels the workflow once, whether or not that
   * lands, and the run ends with the launch's own error.
   */
  launchObserver?: DurableLaunchObserver | undefined;
  /** Whether to adopt an existing reserved run. */
  adoptReserved?: boolean | undefined;
  /** Clock used by the liveness watchdog. */
  livenessClock?: StallWatchdogClock | undefined;
  /** Owner recorded by the liveness watchdog. */
  livenessOwner?: string | undefined;
}
