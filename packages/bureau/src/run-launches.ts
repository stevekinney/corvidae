/**
 * Decides how a run ends in this process when the launch of its prepared workflow failed.
 *
 * A launch is one write. When the connection drops at it, nothing says whether it landed: the
 * workflow is then `pending`, and never began, or `running`, with nobody running it. A launch that
 * comes too late finds its workflow canceled, or in another host's hands. So the workflow is read,
 * and canceled first unless it has ended or another live host has it, and what it then says is how
 * the run ends. A canceled workflow that never started took no step. The cancel holds only for the
 * workflow as it was read, so a host that takes it up in between keeps it.
 *
 * An A2A task's run stays running until that is known, so nobody is told of an end that is not the
 * last one. Any other run is given one try, as its reader waits for no other host.
 */
import type { DurableLaunchFailureOutcome, DurableLaunchObserver } from '@lostgradient/operative';
import type { CancelWorkflowExpectation, WorkflowStatus } from '@lostgradient/weft';

import {
  FIRST_RUN_DID_NOT_START_MESSAGE,
  lostAnswerMessage,
  type LostAnswer,
  NEXT_RUN_DID_NOT_START_MESSAGE,
} from './a2a-continuation';
import type { AgentDefinitions } from './agent-catalog';
import { isStoreUnavailable } from './bureau-errors';
import type { BureauCore } from './bureau-seams/core';
import { claimUnreadableError, RunLaunchFailedError } from './run-launch-error';
import { serializeUnknownError } from './serialization';
import { HOST_CLOSES_REASON } from './started-run-engine';

/** A run whose launch is watched. */
interface LaunchedRun {
  readonly runId: string;
  readonly contextId: string;
  /** The A2A task the run is of, which has the id of its first run. */
  readonly a2aTask?: string | undefined;
}

/** How this process came to know that a run of it did not launch. */
interface LaunchFailure {
  readonly error: unknown;
  /** Whether what stopped the launch passes, so another run may launch. */
  readonly passes: boolean;
}

/** What the launches read from the continuations they are part of. */
export interface RunLaunchPeers {
  /** The run's durable workflow; `null` when the engine holds none. */
  readonly getDurableRun: (
    runId: string,
  ) => Promise<{ readonly status: WorkflowStatus; readonly startedAt?: number } | null | undefined>;
  /**
   * What the task says of `runId`, a run that goes on with it: that somebody canceled the task, that
   * this process no longer starts the run, or, of a run that is still its to start, what is lost
   * with it when it launched and nobody has it.
   */
  readonly claimOnNextRun: (
    contextId: string,
    taskId: string,
    runId: string,
  ) => Promise<'canceled' | 'elsewhere' | { readonly lost: LostAnswer }>;
  /** Keeps the pass that looks at owed tasks coming while a launch is undecided. */
  readonly ensureLazyExpirySweep: () => void;
  /** Told that nothing more is to come of the launch of `run`, whichever way it went. */
  readonly onDecided: (run: LaunchedRun) => void;
}

/** The launches of one Bureau's durable runs. */
export interface RunLaunches {
  /** What Operative tells of the launch of `run`, from here on until {@link RunLaunches.over}. */
  observe(run: LaunchedRun): DurableLaunchObserver;
  /** The run has ended here, launched or not. */
  over(runId: string): void;
  /**
   * Calls `then` once `runId` has launched: now, when it is not known to be ahead of its launch, and
   * never, when its launch fails.
   */
  whenLaunched(runId: string, then: () => void): void;
  /** Whether it is still to be known here if `runId` launched. */
  readonly isOpen: (runId: string) => boolean;
  /** Whether this process launched `runId`. The engine reads as `pending` until it runs the launch. */
  readonly hasLaunched: (runId: string) => boolean;
  /** Why `runId` did not launch, or launched unheard, when this process tried and decided so. */
  readonly failureOf: (runId: string) => LaunchFailure | undefined;
  /** Whether `runId` ended here ahead of its launch, for a reason of its own. */
  readonly endedUnlaunched: (runId: string) => boolean;
  /** Forgets what is known of `runId`, once its task has been told. */
  readonly forget: (runId: string) => void;
  /** Tries again to decide what is undecided. */
  lookAgain(): void;
  /** Whether a failed launch is still undecided. */
  readonly areUndecided: () => boolean;
}

const LOST_TO_ANOTHER_HOST: ReadonlySet<unknown> = new Set([
  'EngineDeposedError',
  'WorkflowClaimUnavailableError',
]);

/** Whether another host took the workflow from this one. */
function wasTaken(error: unknown): boolean {
  return error instanceof Error && LOST_TO_ANOTHER_HOST.has(Reflect.get(error, 'code'));
}

/** Whether the run was stopped because its host closes, and not for a caller. */
const stoppedByClosing = (signal: AbortSignal): boolean => signal.reason === HOST_CLOSES_REASON;

const ENDED: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'timed-out']);

/** Builds the launches of one Bureau. Synchronous, and registers nothing. */
export function createRunLaunches<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: RunLaunchPeers,
): RunLaunches {
  const { runtime, diagnose } = core;
  const open = new Map<string, LaunchedRun>();
  const failures = new Map<string, LaunchFailure>();
  const unlaunched = new Set<string>();
  const landed = new Set<string>();
  /** What waits for a run to launch, by run id. */
  const onLanding = new Map<string, () => void>();
  /** The runs whose launch threw. */
  const tried = new Set<string>();
  /** The first runs of tasks whose record this process marked as not launched. */
  const marked = new Set<string>();
  /** Wakes each launch that is undecided. */
  const waiting = new Set<() => void>();
  let rounds = 0;

  function report(runId: string, error: unknown): void {
    diagnose({
      level: 'error',
      scope: 'run-launch',
      message: `[bureau] Could not launch run "${runId}": ${serializeUnknownError(error)}`,
      cause: error,
    });
  }

  function failed(
    { runId }: LaunchedRun,
    message: string,
    failure: LaunchFailure,
  ): DurableLaunchFailureOutcome {
    failures.set(runId, failure);
    return { kind: 'failed', error: new RunLaunchFailedError(message) };
  }

  /** Another host has the run, so what this one said of its launch on the record goes with it. */
  async function leave(runId: string): Promise<DurableLaunchFailureOutcome> {
    if (marked.has(runId)) await core.tasks.recordLaunchFailed(runId, false);
    marked.delete(runId);
    return { kind: 'elsewhere' };
  }

  /**
   * How `run` ends, or `undefined` while that cannot be told. Throws when the store does, and when
   * nothing it reads has changed since a cancel for what was `refused`.
   */
  async function decide(
    run: LaunchedRun,
    a2aTask: string,
    error: unknown,
    refused?: CancelWorkflowExpectation,
  ): Promise<DurableLaunchFailureOutcome | undefined> {
    const { runId, contextId } = run;
    const record = await core.tasks.record(runId);
    // Whoever settled or removed it has said how it ended.
    if (record === undefined || record.settled !== undefined) return { kind: 'elsewhere' };
    const claim =
      a2aTask === runId ? undefined : await peers.claimOnNextRun(contextId, a2aTask, runId);
    if (claim === 'canceled') return { kind: 'aborted' };
    if (claim === 'elsewhere') return { kind: 'elsewhere' };
    const found = await peers.getDurableRun(runId);
    let workflow = found;
    if (workflow !== null && workflow !== undefined && !ENDED.has(workflow.status)) {
      const { engine } = runtime.durable!;
      const holder = await engine.claimHolder(runId);
      const heldElsewhere = holder?.heldByAnyProcess === true && !holder.heldByThisProcess;
      if (workflow.status !== 'pending' && heldElsewhere) return leave(runId);
      const expected = { status: workflow.status, claimEpoch: holder?.epoch ?? null };
      if (refused?.status === expected.status && refused.claimEpoch === expected.claimEpoch) {
        await leave(runId);
        throw claimUnreadableError(runId);
      }
      // Said first, so whoever reads the canceled workflow knows that no caller canceled it.
      if (claim === undefined) {
        marked.add(runId);
        await core.tasks.recordLaunchFailed(runId, true);
      }
      const canceled = await engine.cancel(runId, { expected });
      // What was decided on is no longer so: another host took it up or ended it, a caller canceled
      // it, or the launch landed late.
      if (canceled.status !== 'cancel-requested') {
        return decide(run, a2aTask, error, expected);
      }
      workflow = await peers.getDurableRun(runId);
    }
    if (workflow === undefined || (workflow !== null && !ENDED.has(workflow.status))) {
      return undefined;
    }
    if (workflow !== null && workflow.status !== 'cancelled') return leave(runId);
    const canceledByAnother = found?.status === 'cancelled';
    const failure: LaunchFailure = {
      error,
      passes: canceledByAnother || wasTaken(error) || isStoreUnavailable(error),
    };
    if (claim === undefined) {
      // Whoever cancels the workflow first says on the record why, so the record is read again here:
      // a caller asked for it, or a host found the run prepared by one that had stopped.
      const after = await core.tasks.record(runId);
      if (after === undefined || after.settled !== undefined) return { kind: 'elsewhere' };
      const notLaunched = after.launchFailed === true || !canceledByAnother;
      if (after.cancelRequested === true || !notLaunched) return { kind: 'aborted' };
      return failed(run, FIRST_RUN_DID_NOT_START_MESSAGE, failure);
    }
    const message =
      workflow?.startedAt === undefined
        ? NEXT_RUN_DID_NOT_START_MESSAGE
        : lostAnswerMessage(claim.lost);
    return failed(run, message, failure);
  }

  async function decided(
    run: LaunchedRun,
    error: unknown,
    signal: AbortSignal,
  ): Promise<DurableLaunchFailureOutcome> {
    const { runId, a2aTask } = run;
    report(runId, error);
    if (a2aTask === undefined) {
      await runtime.durable?.engine.cancel(runId).catch(() => undefined);
      return failed(run, NEXT_RUN_DID_NOT_START_MESSAGE, { error, passes: false });
    }
    // Worth trying again when a pass comes by, the run is aborted, or the host closes.
    let wake = (): void => undefined;
    const wakes = (): void => wake();
    signal.addEventListener('abort', wakes, { once: true });
    void core.sessionInputClosing.promise.then(wakes);
    waiting.add(wakes);
    try {
      for (;;) {
        // A host that closes stops its runs, which cancels nothing for a caller. It tries once
        // more, and leaves what it cannot decide to the next host.
        const closing = core.runAdmissionClosed;
        if (signal.aborted && !stoppedByClosing(signal)) return { kind: 'aborted' };
        const round = rounds;
        try {
          const outcome = await decide(run, a2aTask, error);
          if (outcome !== undefined) return outcome;
        } catch (undecided) {
          if (!isStoreUnavailable(undecided)) report(runId, undecided);
        }
        if (closing) return { kind: 'elsewhere' };
        if (round !== rounds || core.runAdmissionClosed || signal.aborted) continue;
        const { promise, resolve } = Promise.withResolvers<void>();
        wake = resolve;
        peers.ensureLazyExpirySweep();
        await promise;
      }
    } finally {
      waiting.delete(wakes);
      signal.removeEventListener('abort', wakes);
    }
  }

  function over(runId: string, launched: boolean): void {
    const run = open.get(runId);
    if (run === undefined) return;
    open.delete(runId);
    const then = onLanding.get(runId);
    onLanding.delete(runId);
    if (launched) {
      landed.add(runId);
      then?.();
    } else if (!tried.has(runId)) {
      unlaunched.add(runId);
    }
    // Only a run that goes on with a task has something that asks how its launch went.
    if (run.a2aTask === undefined || run.a2aTask === runId) forget(runId);
    else peers.onDecided(run);
  }

  function forget(runId: string): void {
    failures.delete(runId);
    unlaunched.delete(runId);
    landed.delete(runId);
    tried.delete(runId);
    marked.delete(runId);
  }

  return {
    observe(run) {
      open.set(run.runId, run);
      return {
        landed: () => over(run.runId, true),
        async failed(error, signal) {
          // Whoever stopped the run ends it. A host that closes stops its runs too, but another one
          // may have a task's run by now, so that is looked into.
          if (signal.aborted && (run.a2aTask === undefined || !stoppedByClosing(signal))) {
            return { kind: 'aborted' };
          }
          tried.add(run.runId);
          return decided(run, error, signal);
        },
      };
    },
    over: (runId) => over(runId, false),
    whenLaunched(runId, then) {
      if (open.has(runId)) onLanding.set(runId, then);
      else then();
    },
    isOpen: (runId) => open.has(runId),
    hasLaunched: (runId) => landed.has(runId),
    failureOf: (runId) => failures.get(runId),
    endedUnlaunched: (runId) => unlaunched.has(runId),
    forget,
    lookAgain() {
      rounds += 1;
      for (const wake of waiting) wake();
    },
    areUndecided: () => waiting.size > 0,
  };
}
