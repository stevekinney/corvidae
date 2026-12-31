/**
 * Run bookkeeping (COR-2376 slice S19): the gate that refuses a run once shutdown began, releasing a
 * terminal run's toolbox, the abort signal of background work, the approval overrides a review
 * holds, and the task records a run's wakeup and settlement write. Built by `constructBureau` and
 * reached only through `createBureau`; the parent and several seams call into it.
 */
import type { AgentDefinitions } from '../agent-catalog';
import type { BureauCore } from './core';
import { BureauError } from '../bureau-errors';
import type { BureauToolbox } from '../runtime-composition-types';
import { detachBestEffortPromise } from '../bureau-construction-support';
import { peekTaskFailure } from '../run-outcome-details';
import { serializeUnknownError } from '../serialization';
import { RunLoopingEvent, RunOverspendingEvent, RunStalledEvent } from '../events';
import type { ChildBillingLedger, ChildBillingListener } from '../child-billing-ledger';
import { settledTaskState } from '../task-registry';
import { type RunFigures, type TaskUsage, taskUsageOf } from '../task-usage';

/** The callables run bookkeeping reads from elsewhere in `constructBureau`. */
export interface RunBookkeepingPeers {
  /** Stops the lazy expiry sweep once no review is held. */
  readonly stopLazyExpirySweepWhenNoneHeld: () => void;
  /** COR-3643 — who the child agents of each run bill. */
  readonly childBilling: ChildBillingLedger;
  /** Looks after an A2A task whose run ended without its end being recorded. */
  readonly noteUnrecordedEnd: (runId: string) => Promise<void>;
}

/** Builds the run bookkeeping of one Bureau. Synchronous, and registers nothing. */
export function createRunBookkeeping<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: RunBookkeepingPeers,
) {
  const {
    store,
    diagnose,
    runToolboxes,
    backgroundShutdownController,
    pendingApprovalOverrides,
    pendingApprovalRounds,
    interruptedApprovals,
    approvalRequestedAt,
  } = core;

  function assertRunAdmissionOpen(subject: 'run' | 'scheduler task'): void {
    if (core.runAdmissionClosed) {
      throw new BureauError(`Cannot create ${subject}: Bureau is shutting down.`, 'CONFLICT');
    }
  }

  // COR-690: a terminal run's toolbox leaves the tracked set only once its own
  // execution lifecycle is idle. A tool callback that ignored the run's abort
  // is still running inside it, and a later `shutdown()` must find and await it.
  function releaseRunToolboxWhenIdle(runToolbox: BureauToolbox): void {
    detachBestEffortPromise(runToolbox.whenIdle().then(() => runToolboxes.delete(runToolbox)));
  }

  function withBackgroundShutdownSignal(callerSignal: AbortSignal | undefined): AbortSignal {
    return callerSignal
      ? AbortSignal.any([callerSignal, backgroundShutdownController.signal])
      : backgroundShutdownController.signal;
  }

  function interruptedFields(
    reviewId: string,
  ): { interrupted: true; resolutionStartedAt: number | undefined } | Record<never, never> {
    return interruptedApprovals.has(reviewId)
      ? { interrupted: true, resolutionStartedAt: interruptedApprovals.get(reviewId) }
      : {};
  }

  function dropPendingApprovalOverride(reviewId: string): void {
    pendingApprovalOverrides.delete(reviewId);
    pendingApprovalRounds.delete(reviewId);
    interruptedApprovals.delete(reviewId);
    approvalRequestedAt.delete(reviewId);
    peers.stopLazyExpirySweepWhenNoneHeld();
  }

  /**
   * COR-1987 — keeps a task's pending wakeup on its record, so a reload can read it back: a
   * `schedule.wakeup` record sets it from the time the run announced, and the run parking on a
   * human wait clears it, because the run then waits for a person, not the clock. A wakeup that
   * has fired, or a run that ended, needs no write: the task's view shows a wakeup only while the
   * task is working and the time is still ahead.
   */
  function recordTaskWakeup(action: {
    readonly runId: string;
    readonly type: string;
    readonly detail: unknown;
  }): void {
    let wakeAt: number | null;
    if (action.type === 'schedule.wakeup') {
      const detail =
        action.detail !== null && typeof action.detail === 'object'
          ? (action.detail as Record<string, unknown>)
          : {};
      const announced = detail['wakeAt'];
      if (typeof announced !== 'number' || !Number.isFinite(announced)) return;
      wakeAt = announced;
    } else if (action.type === 'multiagent.human-wait.parked') {
      wakeAt = null;
    } else {
      return;
    }
    core.tasks.recordWakeup(action.runId, wakeAt).catch((error: unknown) => {
      diagnose({
        level: 'error',
        scope: 'task-registry',
        message: `[bureau] Could not record the wakeup of task "${action.runId}": ${serializeUnknownError(error)}`,
        cause: error,
      });
    });
  }

  /**
   * COR-2524 — keeps what a run has used and cost so far on its task record, after each step: a
   * `usage.accumulated` action carries the run's token total and, when a request has been priced,
   * its cost so far. A run no request of which was priced records `costUsd: null`, never `0`. The
   * write is skipped once the task has settled, so a figure from a step cannot replace the run's own
   * total, which rides the settlement.
   */
  function recordTaskUsage(action: {
    readonly runId: string;
    readonly type: string;
    readonly detail: unknown;
  }): void {
    if (action.type !== 'usage.accumulated') return;
    const detail = recordOf(action.detail);
    const figures: RunFigures = {
      tokens: detail['totalUsage'],
      cost: detail['totalCost'],
      accounting: detail['accounting'],
    };
    latestFigures.set(action.runId, figures);
    const usage = writeTaskUsage(action.runId, figures);
    if (usage !== undefined) judgeRunSpend(action.runId, usage.costUsd);
  }

  /** COR-3643 — each live run's figures so far, so a child that starts or ends is recorded at once. */
  const latestFigures = new Map<string, RunFigures>();
  const recordChildBilling: ChildBillingListener = (parentRunId, childRunId, billed) => {
    const figures = latestFigures.get(parentRunId);
    if (figures !== undefined) {
      writeTaskUsage(parentRunId, figures);
      return;
    }
    // A run that waited for an approval has ended by the time the approved call runs, so a child
    // that call dispatches is added to the record its run settled with. A live run with no figure
    // yet writes nothing here: its next figure counts the child.
    core.tasks
      .recordLateChildBilling(parentRunId, childRunId, billed)
      .then((settled) => {
        if (settled) peers.childBilling.forgetWhenIdle(parentRunId);
        return settled;
      })
      .catch((error: unknown) => {
        diagnose({
          level: 'error',
          scope: 'task-registry',
          message: `[bureau] Could not record who a child of task "${parentRunId}" bills: ${serializeUnknownError(error)}`,
          cause: error,
        });
      });
  };

  function writeTaskUsage(runId: string, figures: RunFigures): TaskUsage | undefined {
    const usage = taskUsageOf(figures, peers.childBilling.billingOf(runId));
    if (usage === undefined) return undefined;
    core.tasks.recordUsage(runId, usage).catch((error: unknown) => {
      diagnose({
        level: 'error',
        scope: 'task-registry',
        message: `[bureau] Could not record the usage of task "${runId}": ${serializeUnknownError(error)}`,
        cause: error,
      });
    });
    return usage;
  }

  /** Drops what is held of a run that has left the store. */
  function forgetRunFigures(runId: string): void {
    latestFigures.delete(runId);
    peers.childBilling.forget(runId);
  }

  /**
   * COR-2527 — marks a run `overspending` when its cost is over the workspace's spend threshold
   * (the `runs.spendThresholdUsd` setting), and announces `run.overspending` once, from the write
   * that recorded the mark. The threshold is read here, at the step, and nowhere else: a changed
   * setting applies only to the steps that follow, a run already marked stays marked whatever the
   * setting says now, and a run that settled under the old amount is never judged again. With no
   * threshold set, or a run with no priced request, nothing is judged. The flag informs and never
   * stops the run (`limits.cost` stays the way to do that).
   */
  function judgeRunSpend(runId: string, costUsd: number | null): void {
    const thresholdUsd = core.currentSettings()['runs.spendThresholdUsd'];
    if (thresholdUsd === undefined || costUsd === null || !(costUsd > thresholdUsd)) return;
    const since = core.runtimeServices.clock.nowISO();
    core.tasks
      .recordOverspending(runId, { since, thresholdUsd })
      .then((changed) => {
        if (changed) {
          core.emitter.dispatch(new RunOverspendingEvent(runId, since, costUsd, thresholdUsd));
        }
        return changed;
      })
      .catch((error: unknown) => {
        diagnose({
          level: 'error',
          scope: 'task-registry',
          message: `[bureau] Could not record that task "${runId}" is over the spend threshold: ${serializeUnknownError(error)}`,
          cause: error,
        });
      });
  }

  /**
   * COR-2526 — keeps whether a run is stalled on its task record, from the liveness snapshots of
   * the run this process holds. Operative's own assessment decides: the Bureau records `stalled`
   * when `alive-but-stalled` begins and clears it when the assessment changes (a pulse, the end of
   * the tool call, a declared wait, an abort, the end of the run), and applies no threshold of its
   * own. The instant is the Bureau's clock when the snapshot arrived: a snapshot's own times are
   * monotonic and mean nothing to another process. The record is written on a change of the
   * assessment, never per pulse; and `run.stalled` is announced only when that write began a stall,
   * so a stall that is already recorded, or a write the task's settlement beat, announces nothing.
   *
   * The first snapshot is delivered synchronously and is written too: a run recovered from a dead
   * holder starts healthy, while its record may still say stalled, and that stale stall must not
   * outlive the process that saw it. A run's subscription ends with its terminal snapshot, and when
   * the run is removed from the store.
   */
  const attentionSubscriptions = new Map<
    string,
    { readonly activeRun: unknown; readonly unsubscribe: () => void }
  >();

  function watchRunAttention(runId: string): void {
    const activeRun = store.getRun(runId)?.activeRun;
    if (activeRun === undefined) return;
    const watching = attentionSubscriptions.get(runId);
    // The same run registered twice is watched once; a run id the store now holds another run under
    // (a recovery's) is watched afresh, and the earlier run's snapshots are no longer heard.
    if (watching?.activeRun === activeRun) return;
    watching?.unsubscribe();
    // `stalled` is what was last asked for, so a snapshot that repeats it writes nothing; a write
    // that rejects puts it back to what `recorded` says, so the next snapshot asks again. An answer
    // of `false` (the record already said so, the task settled, another process holds the run now)
    // is a decision, not a failure, and is not retried.
    let stalled: boolean | undefined;
    let recorded: boolean | undefined;
    const subscription = activeRun.subscribeSnapshot((snapshot) => {
      const nowStalled = snapshot.assessment === 'alive-but-stalled';
      if (nowStalled === stalled) return;
      stalled = nowStalled;
      const since = core.runtimeServices.clock.nowISO();
      core.tasks
        .recordStall(runId, nowStalled ? since : null)
        .then((changed) => {
          recorded = nowStalled;
          if (changed && nowStalled) core.emitter.dispatch(new RunStalledEvent(runId, since));
          return changed;
        })
        .catch((error: unknown) => {
          if (stalled === nowStalled) stalled = recorded;
          diagnose({
            level: 'error',
            scope: 'task-registry',
            message: `[bureau] Could not record whether task "${runId}" is stalled: ${serializeUnknownError(error)}`,
            cause: error,
          });
        });
    });
    attentionSubscriptions.set(runId, { activeRun, unsubscribe: () => subscription.unsubscribe() });
  }

  /** Ends a run's liveness subscription, as the run is removed from the store. */
  function unwatchRunAttention(runId: string): void {
    attentionSubscriptions.get(runId)?.unsubscribe();
    attentionSubscriptions.delete(runId);
  }

  /**
   * COR-2526 — marks a task `looping` from the first loop its toolbox reports (`loop-warning` or
   * `loop-blocked`, which a run records as `toolbox.loop-warning` and `toolbox.loop-blocked`), and
   * announces `run.looping` once, from the write that began it. Each report stays in the audit
   * trail. A run stays looping until it settles: the settlement drops the mark.
   */
  function recordTaskLoop(action: { readonly runId: string; readonly type: string }): void {
    const level =
      action.type === 'toolbox.loop-warning'
        ? 'warning'
        : action.type === 'toolbox.loop-blocked'
          ? 'blocked'
          : undefined;
    if (level === undefined) return;
    const since = core.runtimeServices.clock.nowISO();
    core.tasks
      .recordLooping(action.runId, since)
      .then((changed) => {
        if (changed) core.emitter.dispatch(new RunLoopingEvent(action.runId, since, level));
        return changed;
      })
      .catch((error: unknown) => {
        diagnose({
          level: 'error',
          scope: 'task-registry',
          message: `[bureau] Could not record that task "${action.runId}" is looping: ${serializeUnknownError(error)}`,
          cause: error,
        });
      });
  }

  /** COR-1481 — records how a task ended, from the action that ended its run. */
  function recordTaskSettlement(action: {
    readonly runId: string;
    readonly type: string;
    readonly detail: unknown;
    readonly timestamp: number;
  }): void {
    // `run.error` is not a settlement of its own: Operative announces it before the
    // `run.completed` (or `run.aborted`) that ends the run and carries its finish reason, so
    // the one write comes from that. A `run.error` with no such end is another process's, which
    // `isCommittedElsewhere` keeps from reaching here.
    if (action.type !== 'run.completed' && action.type !== 'run.aborted') {
      return;
    }
    const detail =
      action.detail !== null && typeof action.detail === 'object'
        ? (action.detail as Record<string, unknown>)
        : {};
    const finishReason =
      typeof detail['finishReason'] === 'string' ? detail['finishReason'] : undefined;
    const status =
      action.type === 'run.completed' ? settledTaskState('completed', finishReason) : 'canceled';
    const failure = detail['error'];
    // Every cancellation terminal, a shutdown's abort included, follows its run's cleanup the
    // way an API cancellation does, so the task reports what the cleanup actually did.
    if (status === 'canceled') {
      const activeRun = store.getRun(action.runId)?.activeRun;
      if (activeRun !== undefined) void core.tasks.watchCleanup(action.runId, activeRun.closed());
    }
    // COR-2524 — the run's own total, written in the same compare-and-swap as the settlement. A
    // run with no priced request says `null`: the run's `costEstimate` is absent, never `0`.
    // COR-3643 — with how that cost was worked out and who the run and its children bill, a child
    // that has not finished counting as unknown.
    const result = recordOf(detail['result']);
    const usage = taskUsageOf(
      {
        tokens: detail['usage'],
        cost: recordOf(detail['costEstimate'])['totalCost'],
        accounting: detail['accounting'] ?? result['accounting'],
        steps: Array.isArray(result['steps']) ? result['steps'] : undefined,
      },
      peers.childBilling.billingOf(action.runId),
    );
    // The settlement has the last word on the children it counted, one still running included.
    forgetRunFigures(action.runId);
    // COR-2531 — why the run failed, from what its own events said, kept on the task with the
    // settlement. Read, not taken: the announcement of the settlement takes it for `run.error`.
    const failedBecause =
      status === 'failed' ? peekTaskFailure(core.runOutcomeDetails, action.runId) : undefined;
    void core.tasks
      .recordSettled(action.runId, {
        at: new Date(action.timestamp).toISOString(),
        status,
        ...(failedBecause === undefined ? {} : { failure: failedBecause }),
        finishReason: finishReason ?? (status === 'canceled' ? 'aborted' : null),
        message:
          status === 'failed' && failure !== undefined && failure !== null
            ? serializeUnknownError(failure).slice(0, 1000)
            : null,
        ...(usage === undefined ? {} : { usage }),
      })
      .catch((error: unknown) => {
        diagnose({
          level: 'error',
          scope: 'task-registry',
          message: `[bureau] Could not record how task "${action.runId}" ended: ${serializeUnknownError(error)}`,
          cause: error,
        });
        detachBestEffortPromise(peers.noteUnrecordedEnd(action.runId));
      });
    // COR-2527 — the settlement carries the run's own total: a run whose last step was judged
    // after, or whose settlement beat that step's write, is still judged against what it cost.
    if (usage !== undefined) judgeRunSpend(action.runId, usage.costUsd);
  }

  return {
    assertRunAdmissionOpen,
    releaseRunToolboxWhenIdle,
    withBackgroundShutdownSignal,
    interruptedFields,
    dropPendingApprovalOverride,
    recordTaskWakeup,
    recordTaskUsage,
    recordTaskLoop,
    watchRunAttention,
    unwatchRunAttention,
    recordTaskSettlement,
    recordChildBilling,
    forgetRunFigures,
  };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}
