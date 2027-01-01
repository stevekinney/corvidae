/**
 * The AG-UI stream of a run another Bureau process holds (COR-1580).
 *
 * Several Bureau processes can share one durable store, and a request can reach one that does not
 * hold the run it names. Such a process has none of the run's live frames, its liveness, or the
 * reviews its holder lists, so it streams what durable state says instead: the conversation as a
 * `MESSAGES_SNAPSHOT`, the durable run's own status as the `STATE_SNAPSHOT`, and then the run's
 * outcome. It streams no step, tool, or text-delta event.
 *
 * The outcome is the earlier of two readings. The run's durable event history carries its
 * terminal record (`run.completed`, `run.error`, `run.aborted`), and a `run.tripwire` before it,
 * which labels the ending as the projection does. The durable run's own status, read once
 * `waitForDurableRun` settles, covers a run that records no terminal event: one cancelled or
 * timed out by another process, whose holder sees the foreign terminal commit and writes nothing.
 *
 * The run's terminal record and the session's terminal save are not ordered, so once the outcome
 * is known the stream waits for the session to show the run settled, re-reading it on each durable
 * `session.saved`, for at most {@link PEER_SESSION_SETTLE_GRACE_MS} on the mount's clock. It then
 * sends the conversation as it stands, and the terminal event.
 *
 * A run parked on a human wait ends the stream with a `STATE_SNAPSHOT` naming its interrupt, and
 * then the interrupt, read from `Bureau.reviews.pendingOf` (COR-1615). Nothing durable that a
 * peer can tail marks a park: the holder saves no session for it, the run's durable history records
 * only its terminal events, and Weft's `signal:waiting` fires on the holder's engine alone. So the
 * stream reads the run's waits again on each durable `session.saved`, and otherwise every
 * {@link PEER_PARK_RECHECK_INTERVAL_MS} on the mount's clock, until the run parks or ends. A run that settled with a tool approval no process restored is
 * replayed from the session's `pendingApprovalOverrides` and conversation, and ends with the
 * approval's interrupt under its review id.
 *
 * @module ag-ui-peer-stream
 */

import type { RuntimeServices, RuntimeTimeoutHandle } from '@lostgradient/lifecycle';
import { type AgentSession, isFailureFinishReason } from '@lostgradient/operative';
import type { WorkflowState } from '@lostgradient/weft';
import { type Event, EventType, type Interrupt } from '@ag-ui/core';

import { isDurableRunUnsettled } from '../durable-run-waits.ts';
import { ownerOrLocal } from '../owner-of-record.ts';
import { resolvePersistedRunOwningPrincipal } from '../session-authority.ts';
import type {
  PendingHumanWaitReview,
  PendingReview,
  PendingToolApprovalReview,
  BureauReviews,
} from '../bureau-types/reviews.ts';
import type { BureauContexts } from '../bureau-types/contexts.ts';
import type { BureauTasks } from '../bureau-types/tasks.ts';
import type { TaskUsage } from '../task-usage.ts';
import { toInterrupt } from './ag-ui-interrupts.ts';
import { type AnswerRow, snapshotMessages, snapshotMessagesWithAnswers } from './ag-ui-messages.ts';
import {
  errorOf,
  MAXIMUM_STEPS_CODE,
  type NativeTerminal,
  RECORDED,
  recordedRunUsage,
  usageOf,
} from './ag-ui-projection.ts';
import { readSessionOwnedBy } from './ag-ui-session-owner.ts';
import { type AgUiErrorCode, type EventStamp, stamp } from './ag-ui-vocabulary.ts';
import { ownEntry } from '../own-entry';

/**
 * How long a peer's stream waits, once it knows the run's outcome, for the session to record the
 * run's end before it sends the conversation as it stands. Measured on the mount's clock.
 */
export const PEER_SESSION_SETTLE_GRACE_MS = 2000;

/**
 * How often a peer's stream reads a run it follows for a human-wait park, between the durable
 * `session.saved` events that also prompt a read. A park writes nothing a peer can subscribe to, so
 * this bounds how long after a park the stream ends with its interrupt. Measured on the mount's
 * clock.
 */
export const PEER_PARK_RECHECK_INTERVAL_MS = 500;

/** What a peer's stream reads from the Bureau. */
export type PeerStreamBureau = {
  readonly tasks: Pick<BureauTasks, 'get' | 'workflow' | 'wait' | 'events' | 'subscribeEvents'>;
} & { readonly reviews: Pick<BureauReviews, 'pendingOf'> } & {
  readonly contexts: Pick<BureauContexts, 'get' | 'subscribeEvents'>;
} & Pick<Parameters<typeof recordedRunUsage>[0], 'internals'>;

/** The terminal a peer learned, and whether it came from the run's durable history. */
type PeerTerminal = NativeTerminal & { readonly cursor?: string | undefined };

/** What a peer's stream needs from the stream that opened it. */
export type PeerStreamContext = {
  readonly bureau: PeerStreamBureau;
  readonly timers: RuntimeServices['timers'];
  readonly stampContext: EventStamp;
  readonly threadId: string;
  /** The `runId` the AG-UI run carries. */
  readonly runId: string;
  readonly nativeRunId: string;
  readonly owner: string;
  /** Whether the caller may be told now that the run billed a plan (COR-3643). */
  readonly readsPlan: () => Promise<boolean>;
  /** A failed run's message as the caller may read it now (COR-3671). */
  readonly messageAsRead: (message: string) => Promise<string>;
  /** The interrupts a resume just answered, which a peer may still read as pending. */
  readonly answered: ReadonlySet<string>;
  readonly answerRows: ReadonlyArray<AnswerRow>;
  readonly preludeEvents: () => Event[];
  readonly replayCall: (
    history: AgentSession['conversationHistory'] | undefined,
    callId: string,
  ) => Event[];
  readonly writeEvents: (events: ReadonlyArray<Event>) => void;
  readonly isEnded: () => boolean;
  /** Marks the opening written: what follows is the live tail. */
  readonly markOpened: () => void;
  /** Runs `cleanup` when the stream ends, however it ends. */
  readonly onDispose: (cleanup: () => void) => void;
  /** The surfaces that changed since the last call, as `ACTIVITY_SNAPSHOT`s (COR-837). */
  readonly surfaceEvents: () => Promise<Event[]>;
  readonly interruptNow: (interrupts: Interrupt[]) => void;
  readonly fail: (code: AgUiErrorCode, message: string) => void;
  /** Ends the stream with `last`, its durable cursor when it has one. */
  readonly finish: (last: Event, cursor?: string) => void;
};

const STATUS_TERMINAL: Readonly<Record<string, NativeTerminal['outcome']>> = {
  completed: 'completed',
  cancelled: 'aborted',
  failed: 'error',
  'timed-out': 'error',
};

/**
 * How a settled durable run ended, from its durable state alone: `undefined` while it is unsettled.
 * A Bureau run that ends in an error or an abort still completes its workflow, so a `completed`
 * run is read by the finish reason its result records.
 */
export function settledOutcomeOf(state: WorkflowState): NativeTerminal['outcome'] | undefined {
  const outcome = STATUS_TERMINAL[state.status];
  if (outcome !== 'completed') return outcome;
  const result: unknown = state.result;
  const finishReason =
    typeof result === 'object' && result !== null
      ? (result as { finishReason?: unknown }).finishReason
      : undefined;
  if (finishReason === 'aborted') return 'aborted';
  return isFailureFinishReason(finishReason) ? 'error' : 'completed';
}

const HISTORY_TERMINAL: Readonly<Record<string, NativeTerminal['outcome']>> = {
  [RECORDED.runCompleted]: 'completed',
  [RECORDED.runError]: 'error',
  [RECORDED.runAborted]: 'aborted',
};

/** The terminal a settled durable run stands for, when the run recorded none of its own. */
function terminalOfStatus(runId: string, state: WorkflowState): PeerTerminal | undefined {
  const outcome = settledOutcomeOf(state);
  if (outcome === undefined) return undefined;
  // COR-1627: a run that stopped at its step limit completes its workflow with that finish
  // reason, and is reported with the code its `run.error` carries.
  const result: unknown = state.result;
  const steppedOut =
    outcome === 'error' &&
    typeof result === 'object' &&
    result !== null &&
    (result as { finishReason?: unknown }).finishReason === 'maximum-steps';
  return {
    outcome,
    detail:
      outcome === 'error'
        ? {
            error: steppedOut
              ? { code: MAXIMUM_STEPS_CODE, message: `Run "${runId}" stopped at its step limit` }
              : {
                  code: 'RUN_FAILED',
                  message: `Run "${runId}" ended with status ${state.status}`,
                },
          }
        : undefined,
    tripwire: false,
  };
}

/** Resolves on the next `bump()` after it was asked for. */
class Changes {
  private waiters: Array<() => void> = [];
  next(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  bump(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}

/**
 * The tool approvals a settled run's session still holds for it, as reviews: the entries of
 * `pendingApprovalOverrides` whose resolution has not started and whose binding has not expired,
 * with the round the session recorded. The rule `reviews.list` restores them by.
 */
export function sessionApprovalsOf(
  session: AgentSession | undefined,
  runId: string,
  now: number,
): PendingToolApprovalReview[] {
  const metadata = session?.metadata;
  const overrides = metadata?.['pendingApprovalOverrides'];
  if (
    session === undefined ||
    typeof overrides !== 'object' ||
    overrides === null ||
    Array.isArray(overrides)
  ) {
    return [];
  }
  const started = new Set(
    Array.isArray(metadata?.['approvalResolutionStartedIds'])
      ? metadata['approvalResolutionStartedIds'].map((entry) =>
          typeof entry === 'string'
            ? entry
            : typeof entry === 'object' && entry !== null && !Array.isArray(entry)
              ? entry['id']
              : undefined,
        )
      : [],
  );
  const rounds = metadata?.['pendingApprovalRounds'];
  const reviews: PendingToolApprovalReview[] = [];
  for (const [id, value] of Object.entries(overrides)) {
    if (!id.startsWith(`approval:${runId}:`) || started.has(id)) continue;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const approval = value as unknown as PendingToolApprovalReview['approval'];
    const expiresAt = approval.approvalBinding?.expiresAt;
    if (typeof expiresAt === 'number' && expiresAt <= now) continue;
    const round =
      typeof rounds === 'object' && rounds !== null && !Array.isArray(rounds)
        ? ownEntry(rounds as Record<string, unknown>, id)
        : undefined;
    reviews.push({
      kind: 'tool-approval',
      id,
      runId,
      sessionId: session.id,
      agentName: session.agentName,
      approval,
      requestedAt: now,
      ageMilliseconds: 0,
      status: 'pending',
      round: typeof round === 'number' && Number.isInteger(round) && round > 0 ? round : 0,
    });
  }
  return reviews;
}

/**
 * Streams a run this process does not hold, from durable state. `durable` is the run's durable
 * state as the stream found it on opening.
 */
export async function openPeerStream(
  context: PeerStreamContext,
  durable: WorkflowState,
  fence: string | undefined,
): Promise<void> {
  const { bureau, nativeRunId, stampContext } = context;
  const live = <TEvent extends Event>(event: TEvent): TEvent =>
    stamp(event, stampContext, { durable: false });
  const session = await readSessionOwnedBy(bureau, context.threadId, context.owner).catch(
    () => undefined,
  );
  // The route authorized the thread's owner. A session that is not that owner's, or that records
  // this run as another owner's, is not one this stream may show.
  const recordedOwner =
    session === undefined
      ? undefined
      : resolvePersistedRunOwningPrincipal(session.metadata, nativeRunId);
  if (
    session === undefined ||
    (recordedOwner !== undefined && ownerOrLocal(recordedOwner) !== context.owner)
  ) {
    context.fail('RUN_NOT_FOUND', `Run "${nativeRunId}" was not found`);
    return;
  }
  const conversation = session.conversationHistory;
  const settled = !isDurableRunUnsettled(durable.status);
  const waits = await humanWaitsOf(context);
  const approvals = settled ? sessionApprovalsOf(session, nativeRunId, stampContext.now()) : [];

  context.writeEvents([
    live({ type: EventType.RUN_STARTED, threadId: context.threadId, runId: context.runId }),
  ]);
  context.writeEvents([
    stamp(
      {
        type: EventType.MESSAGES_SNAPSHOT,
        // The answers a resume just delivered, for the rows the run has not appended yet.
        messages: snapshotMessagesWithAnswers(conversation, context.answerRows),
      },
      stampContext,
      { durable: false, ...(fence === undefined ? {} : { cursor: fence }) },
    ),
    live({
      type: EventType.STATE_SNAPSHOT,
      snapshot: {
        revision: 0,
        status: durable.status,
        pendingInterruptIds: [...waits, ...approvals].map((review) => review.id),
      },
    }),
  ]);
  context.writeEvents(await context.surfaceEvents());
  context.writeEvents(context.preludeEvents());
  if (context.isEnded()) return;
  context.markOpened();

  if (waits.length > 0) {
    context.interruptNow(waits.map(toInterrupt));
    return;
  }
  if (approvals.length > 0) {
    endWithApprovals(context, conversation, approvals);
    return;
  }
  await tail(context, durable, settled);
}

/** The human waits the run is parked on, less the ones a resume just answered. */
async function humanWaitsOf(context: PeerStreamContext): Promise<PendingHumanWaitReview[]> {
  const waits: PendingReview[] = await context.bureau.reviews
    .pendingOf(context.nativeRunId)
    .catch((): PendingHumanWaitReview[] => []);
  return waits.filter(
    (review): review is PendingHumanWaitReview =>
      review.kind === 'human-wait' && !context.answered.has(review.id),
  );
}

function endWithApprovals(
  context: PeerStreamContext,
  conversation: AgentSession['conversationHistory'],
  approvals: ReadonlyArray<PendingReview>,
): void {
  for (const review of approvals) {
    if (review.kind === 'tool-approval') {
      context.writeEvents(context.replayCall(conversation, review.approval.callId));
    }
  }
  context.interruptNow(approvals.map(toInterrupt));
}

/**
 * Follows the run to its outcome: the earlier of its history's terminal event and its settled
 * durable status, unless it parks on a human wait first.
 */
async function tail(
  context: PeerStreamContext,
  durable: WorkflowState,
  settled: boolean,
): Promise<void> {
  const { bureau, nativeRunId } = context;
  const sessionSaves = new Changes();
  const recheck = new ParkRecheck(context.timers);
  const sessionSubscription = bureau.contexts.subscribeEvents(context.threadId, (event) => {
    if (event.kind !== 'session.saved') return;
    sessionSaves.bump();
    recheck.wake();
  });
  context.onDispose(() => sessionSubscription.unsubscribe());

  type Ending =
    | { readonly kind: 'terminal'; readonly terminal: PeerTerminal }
    | { readonly kind: 'parked'; readonly waits: PendingHumanWaitReview[] }
    | undefined;
  let decided = false;
  const ending = await new Promise<Ending>((resolve) => {
    const decide = (value: Ending): void => {
      decided = true;
      recheck.stop();
      resolve(value);
    };
    context.onDispose(() => decide(undefined));
    let tripwire = false;
    const runSubscription = bureau.tasks.subscribeEvents(nativeRunId, (event) => {
      if (event.kind === RECORDED.runTripwire) tripwire = true;
      const outcome = HISTORY_TERMINAL[event.kind];
      if (outcome === undefined) return;
      decide({
        kind: 'terminal',
        terminal: { outcome, detail: event.payload, tripwire, cursor: event.cursor },
      });
    });
    context.onDispose(() => runSubscription.unsubscribe());

    const fromStatus = (state: WorkflowState | null | undefined): void => {
      const terminal =
        state === undefined || state === null ? undefined : terminalOfStatus(nativeRunId, state);
      if (terminal !== undefined) decide({ kind: 'terminal', terminal });
    };
    if (settled) fromStatus(durable);
    else {
      // Under `maintenance: 'manual'` the wait is refused, and the history's terminal
      // and the stream's deadline are what end the stream.
      bureau.tasks.wait(nativeRunId).then(fromStatus, () => undefined);
    }

    // A park writes nothing this process can subscribe to (see the module doc), so the waits are
    // read again on each session save and, between saves, every PEER_PARK_RECHECK_INTERVAL_MS.
    void (async () => {
      for (;;) {
        const waits = await humanWaitsOf(context);
        if (decided) return;
        if (waits.length > 0) {
          decide({ kind: 'parked', waits });
          return;
        }
        await recheck.due();
        if (decided) return;
      }
    })();
  });
  if (ending === undefined || context.isEnded()) return;
  if (ending.kind === 'parked') {
    await endParked(context, ending.waits);
    return;
  }
  await finishPeer(context, ending.terminal, sessionSaves);
}

/**
 * When a peer tail next reads the run's waits. {@link ParkRecheck.due} resolves once
 * {@link PEER_PARK_RECHECK_INTERVAL_MS} has passed on the mount's clock, on
 * {@link ParkRecheck.wake} (a session save), or on {@link ParkRecheck.stop}, whichever is first. A
 * wake that comes while no wait is pending, during a read, makes the next `due` resolve at once.
 * At most one timer is pending, and none outlives the wait that armed it.
 */
class ParkRecheck {
  private pending:
    { readonly handle: RuntimeTimeoutHandle; readonly release: () => void } | undefined;
  private woken = false;
  private stopped = false;

  constructor(private readonly timers: RuntimeServices['timers']) {}

  async due(): Promise<void> {
    if (this.stopped) return;
    if (this.woken) {
      this.woken = false;
      return;
    }
    await new Promise<void>((resolve) => {
      const handle = this.timers.setTimeout(() => this.clear(), PEER_PARK_RECHECK_INTERVAL_MS);
      this.pending = { handle, release: resolve };
    });
  }

  wake(): void {
    if (this.pending === undefined) this.woken = true;
    else this.clear();
  }

  stop(): void {
    this.stopped = true;
    this.clear();
  }

  private clear(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending === undefined) return;
    this.timers.clearTimeout(pending.handle);
    pending.release();
  }
}

/**
 * Ends the stream on a run that parked while it followed it: the run's state, whose pending
 * interrupts the opening snapshot could not name, then the interrupt.
 */
async function endParked(
  context: PeerStreamContext,
  waits: ReadonlyArray<PendingHumanWaitReview>,
): Promise<void> {
  const durable = await context.bureau.tasks.workflow(context.nativeRunId).catch(() => undefined);
  if (context.isEnded()) return;
  context.writeEvents(await context.surfaceEvents());
  if (context.isEnded()) return;
  context.writeEvents([
    stamp(
      {
        type: EventType.STATE_SNAPSHOT,
        snapshot: {
          revision: 0,
          status: durable?.status ?? 'running',
          pendingInterruptIds: waits.map((review) => review.id),
        },
      },
      context.stampContext,
      { durable: false },
    ),
  ]);
  if (context.isEnded()) return;
  context.interruptNow(waits.map(toInterrupt));
}

/** Whether the session has recorded the run's end. */
function sessionSettledFor(session: AgentSession | undefined, runId: string): boolean {
  return (
    session !== undefined &&
    session.metadata['lastRunId'] === runId &&
    session.metadata['lastRunStatus'] !== 'running'
  );
}

/**
 * The session once it shows the run settled, re-read on each durable `session.saved`, or as it
 * stands after {@link PEER_SESSION_SETTLE_GRACE_MS}.
 */
async function settledSession(
  context: PeerStreamContext,
  sessionSaves: Changes,
): Promise<AgentSession | undefined> {
  let graceOver = false;
  let endGrace!: () => void;
  const grace = new Promise<void>((resolve) => {
    endGrace = resolve;
  });
  const handle = context.timers.setTimeout(() => {
    graceOver = true;
    endGrace();
  }, PEER_SESSION_SETTLE_GRACE_MS);
  // Also lets the wait below go when the stream ends first.
  const clear = (): void => {
    context.timers.clearTimeout(handle);
    endGrace();
  };
  context.onDispose(clear);
  try {
    for (;;) {
      const next = sessionSaves.next();
      const session = await readSessionOwnedBy(
        context.bureau,
        context.threadId,
        context.owner,
      ).catch(() => undefined);
      if (sessionSettledFor(session, context.nativeRunId) || graceOver || context.isEnded()) {
        return session;
      }
      await Promise.race([next, grace]);
    }
  } finally {
    clear();
  }
}

/**
 * How the run ended, from its durable history: its first terminal record, labelled with a
 * tripwire when the history holds one. The first terminal decides, as on the live tail: a run that
 * fails records `run.error`, then (for a guardrail) `run.tripwire`, then the `run.completed` that
 * carries its finish reason, and the error is how it ended.
 */
async function historyTerminal(
  bureau: PeerStreamBureau,
  runId: string,
): Promise<PeerTerminal | undefined> {
  let since: string | undefined;
  let tripwire = false;
  let first: Omit<PeerTerminal, 'tripwire'> | undefined;
  for (;;) {
    const page = await bureau.tasks.events(runId, since === undefined ? {} : { since });
    if (!('events' in page)) break;
    for (const event of page.events) {
      if (event.kind === RECORDED.runTripwire) tripwire = true;
      const outcome = HISTORY_TERMINAL[event.kind];
      if (outcome !== undefined && first === undefined) {
        first = { outcome, detail: event.payload, cursor: event.cursor };
      }
    }
    if (!page.hasMore || page.nextCursor === undefined) break;
    since = page.nextCursor;
  }
  return first === undefined ? undefined : { ...first, tripwire };
}

/**
 * Ends the stream with the run's outcome: the session as it stands once it shows the run settled
 * (or the grace is over), then the terminal event. A terminal the run's history recorded is
 * preferred to one read from its status, because it carries the record's cursor and its tripwire.
 */
async function finishPeer(
  context: PeerStreamContext,
  learned: PeerTerminal,
  sessionSaves: Changes,
): Promise<void> {
  const { stampContext } = context;
  const session = await settledSession(context, sessionSaves);
  if (context.isEnded()) return;
  const recorded = await historyTerminal(context.bureau, context.nativeRunId).catch(
    () => undefined,
  );
  if (context.isEnded()) return;
  const terminal = recorded ?? learned;
  const label = {
    durable: terminal.cursor !== undefined,
    ...(terminal.cursor === undefined ? {} : { cursor: terminal.cursor }),
    ...(terminal.tripwire ? { tripwire: true as const } : {}),
  };
  if (session === undefined) {
    // The thread could not be read back, so what the run left in it cannot be told.
    context.finish(
      stamp(
        {
          type: EventType.RUN_ERROR,
          code: 'RUN_FAILED',
          message:
            'The run ended, but the thread could not be read. Reload to see the thread as it is.',
        },
        stampContext,
        label,
      ),
      terminal.cursor,
    );
    return;
  }
  context.writeEvents(await context.surfaceEvents());
  context.writeEvents([
    stamp(
      {
        type: EventType.MESSAGES_SNAPSHOT,
        messages: snapshotMessages(session.conversationHistory),
      },
      stampContext,
      { durable: false },
    ),
  ]);
  if (context.isEnded()) return;
  // The record's own figures: a terminal the stream read from the run's status carries tokens only
  // (COR-2524), and none says who the run billed (COR-3643).
  const recordedUsage = await recordedRunUsage(
    context.bureau,
    context.nativeRunId,
    context.readsPlan,
    { heldElsewhere: true },
  );
  if (context.isEnded()) return;
  const error = errorOf(terminal.detail);
  const failure = { ...error, message: await context.messageAsRead(error.message) };
  if (context.isEnded()) return;
  context.finish(
    terminalEvent(context, terminal, session, label, recordedUsage, failure),
    terminal.cursor,
  );
}

function terminalEvent(
  context: PeerStreamContext,
  terminal: PeerTerminal,
  session: AgentSession,
  label: { readonly durable: boolean; readonly cursor?: string; readonly tripwire?: true },
  recordedUsage: TaskUsage | null,
  { code, message }: ReturnType<typeof errorOf>,
): Event {
  const { threadId, runId, stampContext } = context;
  if (terminal.outcome === 'error') {
    return stamp({ type: EventType.RUN_ERROR, code, message }, stampContext, label);
  }
  if (terminal.outcome === 'aborted') {
    return stamp(
      { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'cancelled' } },
      stampContext,
      label,
    );
  }
  // A run that settled with an approval gated: the interrupt is what is left of it.
  const approvals = sessionApprovalsOf(session, context.nativeRunId, stampContext.now());
  for (const review of approvals) {
    context.writeEvents(context.replayCall(session.conversationHistory, review.approval.callId));
  }
  return stamp(
    {
      type: EventType.RUN_FINISHED,
      threadId,
      runId,
      outcome:
        approvals.length > 0
          ? { type: 'interrupt', interrupts: approvals.map(toInterrupt) }
          : { type: 'success' },
      usage: usageOf(terminal.detail, recordedUsage),
    },
    stampContext,
    label,
  );
}
