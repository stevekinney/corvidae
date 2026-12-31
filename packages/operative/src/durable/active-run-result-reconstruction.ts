import type { RuntimeServices } from '@lostgradient/lifecycle';
import {
  attachUpstreamFailure,
  HISTORY_CIRCUIT_BREAKER_REASON,
  type WorkflowClaimHandle,
} from '@lostgradient/weft';
import { Conversation } from 'conversationalist';

import type { ActiveRun } from '../create-run';
import {
  AbortAgentRunError,
  AgentRunError,
  BudgetExceededError,
  ElicitationDeniedError,
  type GuardrailPhase,
  GuardrailTripwireError,
  MaximumStepsExceededError,
} from '../errors';
import { type OperativeEventEmitter, RunErrorEvent } from '../events';
import { FAILURE_BY_FINISH_REASON } from '../finish-reason';
import { createRunState } from '../loop';
import { restoredBilling, runAccounting } from '../run-accounting';
import { makeAbortResult, makeCompletedResult, makeErrorResult } from '../run-lifecycle';
import type { EventDispatcher, RunState } from '../run-step';
import { type FinishReason, type RunOptions, type RunResult } from '../types';
import type { DurableActiveRunContext } from './active-run-adapter';
import { UnsupportedCheckpointRecordVersionError } from './checkpoint-version';
import { type AgentRunWorkflowResult } from './run-workflow-result';

/**
 * Rebuilds a run's state from its checkpoint and REJECTS when the checkpoint
 * cannot be read, including one whose persisted cursor, transcript, or step
 * records are malformed. A run with no persisted checkpoint yet is not a read failure:
 * the store answers with a zeroed cursor, which this returns as an empty state.
 * Goal accounting and validation use this, because an empty state fabricated
 * from a transient read failure would undercount budget and let a validator
 * judge a conversation that never existed.
 *
 * `uncommitted` is the conversation of a run that has not committed a transcript yet, an empty
 * one unless a caller that holds the conversation the run was launched with passes it.
 */
export async function readRunStateFromCheckpoint(
  context: DurableActiveRunContext,
  runId: string,
  runtime: RuntimeServices,
  uncommitted?: Conversation,
): Promise<{ runState: RunState; conversation: Conversation }> {
  {
    const checkpoint = await context.checkpointStore.loadCheckpoint(runId, { strict: true });
    const conversation =
      checkpoint.conversation !== null
        ? // AB-321: forwards the resolved runtime so any append on this
          // rehydrated instance mints ids/timestamps through the run's own
          // seam rather than conversationalist's default — the snapshot's
          // OWN id is unaffected either way (`Conversation.from` restores
          // it verbatim).
          Conversation.from(checkpoint.conversation, { runtime })
        : (uncommitted ?? new Conversation(undefined, { runtime }));

    const runState = createRunState();
    runState.totalUsage = { ...checkpoint.cursor.totalUsage };
    runState.cost = checkpoint.cursor.cost ? { ...checkpoint.cursor.cost } : undefined;
    runState.billing = restoredBilling(checkpoint.cursor);
    if (checkpoint.cursor.runtime) runState.runtime = checkpoint.cursor.runtime;
    if (checkpoint.cursor.callWithoutUsage) runState.callWithoutUsage = true;
    runState.lastContent = checkpoint.cursor.lastContent;
    runState.lastParts = checkpoint.cursor.lastParts;
    runState.finalRowIsReplacement = checkpoint.cursor.finalRowIsReplacement;
    runState.schemaAttempts = checkpoint.cursor.schemaAttempts;
    runState.steps = checkpoint.steps.map((record, index) => ({
      step: record.step,
      runId,
      conversation,
      content: record.content,
      parts: record.parts,
      messageId: record.messageId,
      ...(record.contextEpochId === undefined ? {} : { contextEpochId: record.contextEpochId }),
      ...(record.planReason === undefined ? {} : { planReason: record.planReason }),
      // The effective context is stored as per-step deltas and rebuilt on read by
      // `rebuildEffectiveContexts`; a recovered run's `StepResult` carries none (COR-1810).
      toolCalls: record.toolCalls,
      results: record.results,
      ...(record.usage ? { usage: record.usage } : {}),
      ...(record.metadata ? { metadata: record.metadata } : {}),
      // Only the final step is marked final, mirroring the in-memory loop where
      // `final` is set on the step that triggered the stop condition.
      final: record.final && index === checkpoint.steps.length - 1,
    }));

    return { runState, conversation };
  }
}

/**
 * The tolerant read the live reattach and result entry points use: a checkpoint
 * that cannot be read yields an empty state rather than failing the run. Goal
 * code must not use this; see {@link readRunStateFromCheckpoint}. Neither must a
 * driver that holds the conversation the run was launched with: an empty
 * conversation reads as a run that removed every row; see {@link loadSettlementState}.
 */
export async function loadRunStateFromCheckpoint(
  context: DurableActiveRunContext,
  runId: string,
  runtime: RuntimeServices,
): Promise<{ runState: RunState; conversation: Conversation }> {
  try {
    return await readRunStateFromCheckpoint(context, runId, runtime);
  } catch (error) {
    // An older checkpoint is not an empty run: it must fail explicitly (COR-713).
    if (error instanceof UnsupportedCheckpointRecordVersionError) throw error;
    return { runState: createRunState(), conversation: new Conversation(undefined, { runtime }) };
  }
}

/**
 * Reconstruct a full {@link RunResult} from the durable checkpoint. The workflow
 * returns only a thin {@link AgentRunWorkflowResult} summary; the `ActiveRun`
 * contract requires the complete shape (conversation, steps, usage). We rebuild
 * it from the persisted cursor, transcript snapshot, and step records.
 *
 * Every `StepResult.conversation` is set to the single final rehydrated
 * instance — matching `executeLoop`, where each step's `conversation` is the one
 * live run conversation — so gateway's step/snapshot mapping sees the same shape.
 *
 * With `launchConversation`, the state comes from {@link loadSettlementState}, so a run whose
 * transcript cannot be read keeps the rows it was launched with (COR-3705).
 */
export async function reconstructRunResult(
  context: DurableActiveRunContext,
  runId: string,
  summary: AgentRunWorkflowResult,
  runtime: RuntimeServices,
  options: {
    readonly strictCheckpointRead?: boolean;
    readonly launchConversation?: Conversation;
  } = {},
): Promise<{ result: RunResult; runState: RunState; conversation: Conversation }> {
  const { strictCheckpointRead, launchConversation } = options;
  const load = strictCheckpointRead ? readRunStateFromCheckpoint : loadRunStateFromCheckpoint;
  const { runState, conversation } =
    launchConversation === undefined
      ? await load(context, runId, runtime)
      : await loadSettlementState(context, runId, runtime, launchConversation, {
          refuseOlderRecords: true,
        });
  const terminalError = reconstructTerminalRunError({
    finishReason: summary.finishReason,
    steps: summary.steps,
    errorMessage: summary.errorMessage,
    errorKind: summary.errorKind,
    errorCode: summary.errorCode,
    upstreamFailure: summary.upstreamFailure,
    abortReason: summary.abortReason,
    schemaValidation: summary.schemaValidation,
    tripwire: summary.tripwire,
  });
  const schemaValidation = reconstructSchemaValidation(summary.schemaValidation, terminalError);

  const accounting = runAccounting(runState);

  const result: RunResult = {
    conversation,
    steps: runState.steps,
    content: summary.content,
    parts: summary.parts,
    usage: runState.totalUsage,
    ...(accounting ? { accounting } : {}),
    finishReason: summary.finishReason,
    ...(terminalError ? { error: terminalError } : {}),
    ...(schemaValidation ? { schemaValidation } : {}),
    // Mirror the in-memory loop and `finalizeRunResult`: a successful
    // `output` run's validated value must survive result-only durable
    // paths (`resumeDurableRunResult`, `startDurableRunResult`), not just the
    // full lifecycle/finalize path (`driveReattachedRun`/`driveDurableRun`).
    ...('output' in summary ? { output: summary.output } : {}),
  };

  return { result, runState, conversation };
}

interface ReconstructTerminalRunErrorArgs {
  finishReason: FinishReason;
  steps: number;
  errorMessage?: string | undefined;
  errorKind?: AgentRunError['kind'] | undefined;
  errorCode?: AgentRunError['code'] | undefined;
  upstreamFailure?: import('@lostgradient/weft').UpstreamHttpFailure | undefined;
  abortReason?: string | undefined;
  schemaValidation?: { success: boolean; error?: string | undefined } | undefined;
  tripwire?: AgentRunWorkflowResult['tripwire'] | undefined;
}

export function reconstructTerminalRunError(
  args: ReconstructTerminalRunErrorArgs,
): AgentRunError | undefined {
  if (args.finishReason === 'maximum-steps') {
    // No message means the loop ran out of steps, so the limit is the count it committed. A
    // message is a step-limit error a step, tool, or hook threw and the workflow checkpointed
    // (COR-1627): the error it reports is that one, with the limit that error named.
    return new MaximumStepsExceededError(args.steps, args.errorMessage);
  }
  if (args.finishReason === 'aborted') {
    return new AbortAgentRunError(args.abortReason);
  }
  if (args.finishReason === 'elicitation-denied') {
    return new ElicitationDeniedError(args.errorMessage);
  }
  if (args.finishReason === 'budget-exceeded') {
    return new BudgetExceededError(args.errorMessage);
  }
  if (args.finishReason === 'tripwire') {
    return new GuardrailTripwireError(args.errorMessage ?? 'Durable run tripwire', {
      guardrailName: args.tripwire?.guardrailName ?? 'unknown',
      category: args.tripwire?.category ?? 'unknown',
      phase: args.tripwire?.phase ?? 'input',
      confidence: args.tripwire?.confidence ?? 0,
      detail: args.tripwire?.detail,
    });
  }
  if (args.finishReason === 'error') {
    const message =
      args.errorMessage ?? args.schemaValidation?.error ?? `Durable run ${args.finishReason}`;
    const kind =
      args.errorKind ?? (args.schemaValidation?.success === false ? 'output' : 'generate');
    const code =
      args.errorCode ?? (args.schemaValidation?.success === false ? 'INVALID_OUTPUT' : 'UNKNOWN');
    const error = new AgentRunError(message, { kind, code });
    attachUpstreamFailure(error, args.upstreamFailure);
    return error;
  }
  return undefined;
}

export function reconstructSchemaValidation(
  schemaValidation: AgentRunWorkflowResult['schemaValidation'],
  terminalError: AgentRunError | undefined,
): RunResult['schemaValidation'] {
  if (!schemaValidation) return undefined;
  if (schemaValidation.error === undefined) return { success: schemaValidation.success };
  const error =
    terminalError?.kind === 'output'
      ? terminalError
      : new AgentRunError(schemaValidation.error, { kind: 'output', code: 'INVALID_OUTPUT' });
  return { success: schemaValidation.success, error };
}

/**
 * Build an {@link ActiveRun} over a durable Weft workflow. This is the seam that
 * makes durable execution the DEFAULT: `createRun` delegates here when an engine
 * is present, so a normal run is checkpointed and resumable while preserving the
 * full `ActiveRun` event surface gateway depends on.
 *
 * The construction preserves `createRun`'s two hard contracts:
 *
 * 1. **Synchronous construct + deferred-microtask start.** The emitter and the
 *    `ActiveRun` surface are returned synchronously; the workflow starts on the
 *    next microtask, so callers attach listeners before any event fires.
 * 2. **Run-level lifecycle parity.** `RunStartedEvent`/`onRunStart` fire before
 *    the workflow starts and `RunCompleted`/`Aborted`/`Error` + the run hooks
 *    fire on completion — via the SAME `run-lifecycle.ts` functions the
 *    in-memory loop uses. Step-level events come from `runStep` running in-process
 *    under inline mode, emitting to the same emitter. Gateway's
 *    `once('run.completed')` + `store.register` therefore see a durable run
 *    exactly as they see an in-memory one.
 *
 * @remarks
 * Abort uses the operative `AbortSignal` (mirroring `createRun`'s
 * `AbortController`): `abort()` signals the running step, which returns an abort
 * outcome and the workflow finishes with `finishReason: 'aborted'` — a clean
 * in-band stop, no Weft-level `handle.cancel()` needed for the common case.
 *
 * Seam #11 (hook replay on recovery) is RESOLVED, not open here: this function
 * is only ever invoked to START a fresh run (see `create-run.ts`); a
 * cross-process resume goes through {@link reattachDurableActiveRun} instead,
 * whose docblock documents why the run-level lifecycle does not re-fire
 * (`hooks: undefined`, no `startRunLifecycle` call). Step-level hooks are
 * protected by `ctx.memo` wrapping the whole step in run-workflow.ts — see its
 * "#11 hook side-effect-ness on resume" remark for the full resolution.
 */
export function emptyRunState(): RunState {
  return createRunState();
}

/**
 * COR-1390: whether `handle`'s run settled with a terminal outcome another
 * engine committed under `workflow-lease`, so the outcome `handle.result()`
 * reports (which Weft reads from the store whoever committed it) is the other
 * engine's to publish. The caller then stays write-free, exactly as for a lost
 * checkpoint race, so the run's terminal events, session status, and audit
 * records are written once. The answer comes from the terminal commit itself,
 * so it is exact for a completed, failed, cancelled, or timed-out outcome alike.
 * It belongs to the run `handle` drives, so a later run reusing `runId` (a
 * scheduler `start-new` restart) cannot change it, and it reads no storage. An
 * outcome with no recorded committer, or a check that throws, keeps the caller
 * publishing: suppressing the only publisher would leave the run looking
 * `running`.
 */
export function lostRunToAnotherEngine(
  context: DurableActiveRunContext,
  handle: WorkflowClaimHandle,
): boolean {
  try {
    return context.engine.lostWorkflowClaim(handle);
  } catch {
    return false;
  }
}

/**
 * Build the error message for a `WorkflowTimeoutError`, distinguishing a history
 * circuit-breaker kill from a genuine execution-deadline timeout. The error class
 * itself carries no `terminationReason`, so the distinction comes from the
 * engine's stored {@link WorkflowState}: `'history-circuit-breaker'` means the
 * run's event-log breached `history.maxEvents`. A failed/absent state read falls
 * back to the raw error message rather than guessing.
 */
export async function classifyTimeoutMessage(
  context: DurableActiveRunContext,
  runId: string,
  error: unknown,
): Promise<string> {
  const fallback = error instanceof Error ? error.message : String(error);
  try {
    const state = await context.engine.get(runId);
    if (state?.terminationReason === HISTORY_CIRCUIT_BREAKER_REASON) {
      return `Durable run terminated by the history circuit breaker (history.maxEvents exceeded): ${fallback}`;
    }
    return `Durable run exceeded its execution deadline: ${fallback}`;
  } catch {
    return fallback;
  }
}

/**
 * Whether a run recovered with each finish reason announces `run.error` before `run.completed`
 * (COR-1598, COR-1627): exactly the failures, because that is what turns the run record to
 * `error` and ends an attached stream with `RUN_ERROR`, and a fresh run that fails announces it.
 * It is the failure map itself, `FAILURE_BY_FINISH_REASON`, so there is one classification:
 * `aborted` has its own `run.aborted` and `stop-condition` is not a failure.
 * `active-run-announced-failure-reasons.test.ts` keeps it equal to what `makeErrorResult`
 * classifies as a failure.
 */
export const FINISH_REASONS_ANNOUNCED_ON_REATTACH: Readonly<Record<FinishReason, boolean>> =
  FAILURE_BY_FINISH_REASON;

/**
 * Announce a run's failure with `run.error`, the way every other failed run does. Returns the
 * error so a caller can hand the same object to the terminal result. `run.completed` follows it
 * from `finalizeRunResult`.
 *
 * `step` is the count of steps the run recorded, which is not the step that failed: the terminal
 * result cannot tell a failure in a step that was never recorded from one in the step after the
 * last recorded one. So every event this announces is marked `reconstructed`, and a listener that
 * reads `step` ignores it on one.
 */
export function announceRunFailure(
  emitter: OperativeEventEmitter,
  step: number,
  error: AgentRunError | undefined,
): AgentRunError | undefined {
  if (error === undefined) return undefined;
  // The loose dispatcher the run lifecycle's own terminal helpers take.
  const dispatcher: EventDispatcher = emitter;
  const event = new RunErrorEvent(step, error, error.kind, { reconstructed: true });
  dispatcher.dispatch(event);
  return event.error;
}

/** Arguments to {@link settleRejectedRun}. */
type SettleRejectedRunArgs = Omit<
  FinalizeArgs,
  'finishReason' | 'errorMessage' | 'abortReason' | 'schemaValidation' | 'output' | 'tripwire'
> & {
  /** What `handle.result()` rejected with. */
  rejection: unknown;
  /** The message to report, when the rejection's own is not the one (a classified timeout). */
  message?: string | undefined;
};

/**
 * Settle a durable run whose `handle.result()` rejected with something its driver does not
 * classify (COR-1587): an activity or workflow-body failure, such as a refused `durable-run:`
 * write, which Weft reports as a plain `Error` that carries no code. The run is genuinely
 * terminal and nothing else reports it, so it ends as `error` here, with the rejection's message.
 *
 * Fires `run.error` and then `run.completed`, the pair every other failed run fires. A listener
 * that tells an ended run from a failed one reads `run.error` (the run store's `error` status,
 * the AG-UI stream's `RUN_ERROR`); `run.completed` alone reads as a run that finished. A
 * `run.error` a step already fired is not repeated, and its error is the one reported.
 */
export function settleRejectedRun(args: SettleRejectedRunArgs): RunResult {
  const { rejection, message: reportedMessage, ...rest } = args;
  const message =
    reportedMessage ?? (rejection instanceof Error ? rejection.message : String(rejection));
  const stepCount = rest.runState.steps.length;
  const terminalError =
    rest.terminalError ??
    reconstructTerminalRunError({
      finishReason: 'error',
      steps: stepCount,
      errorMessage: message,
    })!;
  if (rest.terminalError === undefined) announceRunFailure(rest.emitter, stepCount, terminalError);
  return finalizeRunResult({
    ...rest,
    finishReason: 'error',
    errorMessage: message,
    terminalError,
  });
}

/**
 * The state a run settles from, however it ended: what its checkpoint committed (COR-1587). The
 * checkpoint is the authoritative transcript on the durable path, because the workflow mutates
 * rehydrated snapshots per step and never the instance the run was launched with. A settlement
 * from the launch conversation and an empty state would carry no steps and zero usage, and the
 * terminal save a host makes would drop the committed rows, and any follow-up the run delivered,
 * from the session for good.
 *
 * A run that ended before it committed a transcript settles from the launch conversation, never
 * from an empty one: a host reads a row missing from the settled conversation as one the run
 * removed, and deletes it from the thread (COR-3705). A committed transcript always wins, so a
 * row the run removed, as a compaction does, stays removed.
 *
 * A checkpoint that cannot be read costs the run its steps and usage, and one warning that names
 * the run says so: failing the settle instead would leave the run `running` with no terminal
 * event. The transcript is then read on its own, because a damaged step or cursor says nothing
 * against it, and the launch conversation is used only when the transcript cannot be read either.
 *
 * `refuseOlderRecords` rejects for a checkpoint an older build wrote, as
 * {@link loadRunStateFromCheckpoint} does (COR-713), instead of settling without its steps.
 */
export async function loadSettlementState(
  context: DurableActiveRunContext,
  runId: string,
  runtime: RuntimeServices,
  launchConversation: Conversation,
  options: { readonly refuseOlderRecords?: boolean } = {},
): Promise<{ runState: RunState; conversation: Conversation }> {
  try {
    return await readRunStateFromCheckpoint(context, runId, runtime, launchConversation);
  } catch (error) {
    if (options.refuseOlderRecords && error instanceof UnsupportedCheckpointRecordVersionError) {
      throw error;
    }
    const committed = await readCommittedTranscript(context, runId, runtime);
    console.warn(
      `[operative] Could not read the checkpoint of durable run "${runId}" to settle it; ` +
        (committed === undefined
          ? 'settling from the conversation it was launched with, so rows and steps it committed may be missing'
          : 'settling from its transcript alone, so its terminal record omits the steps it committed') +
        `: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { runState: emptyRunState(), conversation: committed ?? launchConversation };
  }
}

/** The transcript a run committed, or `undefined` when there is none or it cannot be read. */
async function readCommittedTranscript(
  context: DurableActiveRunContext,
  runId: string,
  runtime: RuntimeServices,
): Promise<Conversation | undefined> {
  try {
    const snapshot = await context.checkpointStore.loadConversation(runId, { strict: true });
    return snapshot === null ? undefined : Conversation.from(snapshot, { runtime });
  } catch {
    // The caller already reports the checkpoint it could not read.
    return undefined;
  }
}

/**
 * Build a quiet, interrupted-shaped {@link RunResult} for a run whose engine was
 * disposed mid-flight. Deliberately fires NO terminal lifecycle event: dispose
 * mid-run is the crash semantic (the run is abandoned for a fresh process to
 * recover), so the session must stay `running` for the boot reconstructor to
 * pick it up. The returned value only resolves the (typically unawaited) run
 * promise on the tearing-down side; nothing observes its `finishReason`.
 */
export function makeInterruptedRunResult(conversation: Conversation): RunResult {
  return {
    conversation,
    steps: [],
    content: '',
    parts: [],
    usage: { prompt: 0, completion: 0, total: 0 },
    finishReason: 'aborted',
  };
}

/** Arguments to {@link finalizeRunResult}. */
interface FinalizeArgs {
  finishReason: FinishReason;
  runState: RunState;
  conversation: Conversation;
  hooks: RunOptions['hooks'];
  emitter: OperativeEventEmitter;
  runStartTime: number;
  /**
   * The AB-92/AB-252/AB-253 runtime this run's `runStartTime` was measured
   * against — threaded into `makeCompletedResult`'s `totalDuration` so the
   * elapsed-time computation reads the SAME monotonic clock instance that
   * produced `runStartTime`, never a mismatched fresh default.
   */
  runtime: RuntimeServices;
  /** Serialized terminal error message (when the durable run errored). */
  errorMessage?: string | undefined;
  /** The exact terminal error object captured from the live run event, when available. */
  terminalError?: AgentRunError | undefined;
  /** The abort reason (when the durable run was aborted). */
  abortReason?: string | undefined;
  /**
   * The structured-output validation outcome carried out of the workflow, so a
   * completed durable run's `RunResult.schemaValidation` matches the in-memory
   * loop. Its serialized error message is rebuilt into an `Error` for parity.
   */
  schemaValidation?: { success: boolean; error?: string | undefined } | undefined;
  /**
   * The `output`-validated structured output carried out of the
   * workflow, mirroring `RunResult.output` on the in-memory path.
   * Unlike `schemaValidation.error`, this crosses the checkpoint as plain
   * (already-JSON) data, so no reconstruction is needed here.
   */
  output?: unknown;
  /** Forwarded from `RunOptions.costEstimation` so a durable run's terminal
   * `RunResult.costEstimate` matches the in-memory loop's. */
  costEstimation?: RunOptions['costEstimation'] | undefined;
  /**
   * The tripped guardrail's identity, carried out of the workflow summary when
   * `finishReason` is `'tripwire'`. Used to rebuild the same `GuardrailTripwireError`
   * subclass the workflow classified, so `makeErrorResult`'s `instanceof` check
   * lands on `finishReason: 'tripwire'` again and `RunTripwireEvent` fires.
   */
  tripwire?:
    | {
        guardrailName: string;
        category: string;
        phase: GuardrailPhase;
        confidence: number;
        detail?: string;
      }
    | undefined;
  /**
   * AB-291 (AC1): collects every run-owned hook's fire-and-forget promise so
   * `createDurableActiveRun`'s `resolveDurableOutcome` can await genuine hook
   * completion before reporting `closed()` `completed` — the durable
   * counterpart of `create-run.ts`'s `pendingHookPromises`. Omitted by
   * `driveReattachedRun`'s call sites (`hooks: undefined` there — reattach
   * never fires run hooks, so nothing to track).
   */
  hookTracker?: ((promise: Promise<unknown>) => void) | undefined;
}

/**
 * Map a durable run's `finishReason` to the matching run-lifecycle terminal, so
 * `RunCompleted`/`Aborted`/`Error` and the run hooks fire identically to the
 * in-memory loop — carrying the real abort reason and error message out of the
 * workflow summary, not a synthetic placeholder.
 */
export function finalizeRunResult(args: FinalizeArgs): RunResult {
  const { finishReason, runState, conversation, hooks, emitter, runStartTime } = args;
  const terminalError =
    args.terminalError ??
    reconstructTerminalRunError({
      finishReason,
      steps: runState.steps.length,
      errorMessage: args.errorMessage,
      abortReason: args.abortReason,
      schemaValidation: args.schemaValidation,
      tripwire: args.tripwire,
    });

  if (finishReason === 'aborted') {
    const lastStep = runState.steps[runState.steps.length - 1];
    return makeAbortResult(
      runState,
      conversation,
      hooks,
      emitter,
      lastStep ? lastStep.step + 1 : 0,
      args.abortReason,
      args.costEstimation,
      terminalError,
      args.hookTracker,
    );
  }
  if (
    finishReason === 'error' ||
    finishReason === 'elicitation-denied' ||
    finishReason === 'budget-exceeded' ||
    finishReason === 'tripwire'
  ) {
    return makeErrorResult(
      runState,
      conversation,
      hooks,
      emitter,
      terminalError,
      args.costEstimation,
      undefined,
      args.hookTracker,
    );
  }
  const schemaValidation = reconstructSchemaValidation(args.schemaValidation, terminalError);

  return makeCompletedResult(
    runState,
    conversation,
    hooks,
    emitter,
    finishReason === 'stop-condition' ? 'stop-condition' : 'maximum-steps',
    runStartTime,
    schemaValidation,
    args.output,
    args.costEstimation,
    terminalError,
    args.hookTracker,
    args.runtime,
  );
}
