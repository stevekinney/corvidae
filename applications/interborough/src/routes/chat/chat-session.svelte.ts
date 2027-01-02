/**
 * One chat session's state: the conversation Chat renders, whether a run is going, and the
 * session controller that sends turns and follow-ups. A session is a Bureau context, and the
 * conversation's id is its id, which is the AG-UI thread (`run-wiring.ts`).
 *
 * The page may open on a session whose run is still going (a reload, a link). `attach()` joins
 * that run: its stream restores the transcript from the mount's snapshot and carries on live. A
 * session with nothing going has its transcript read from the mount (`wiring.history`), so a
 * finished session opens on all of it, in order.
 *
 * Leaving the page ends the session's streams but not its run: only a stop cancels the run. A
 * message sent while the attach is still opening waits for it, so it goes to the run the attach
 * joins and not to the mount as a second run.
 *
 * A run can wait on several things at once, and one resume answers them all. A message typed to
 * answer a question while others still wait (another question, or a tool approval) is held with the
 * rest and sends nothing (`run-wiring.ts`). A request the mount refuses is answered by reading
 * the thread again, through the same attach: what is still pending decides what is still owed.
 */
import {
  appendMessages,
  assertRunInputAccepted,
  ChatRunFailureError,
  countQueuedFollowUps,
  createChatSessionController,
  createConversationHistory,
  findToolResultMessage,
  getUnresolvedToolApprovals,
  pairToolCallsWithResults,
  removeMessage,
  TurnCommands,
  type ChatSessionController,
  type ConversationHistory,
  type MessageInput,
} from '@lostgradient/chat';

import { parseStepRowIdentifier } from '@lostgradient/operative/message-identifiers';
import { HttpClientError } from '@lostgradient/weft/client';
import { messageText } from 'conversationalist';
import { SvelteSet } from 'svelte/reactivity';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import {
  discardContextTurn,
  forgetContextGrants,
  forkRefusalReason,
  regenerateContext,
  resumeContextTurn,
  retractContextInput,
  sendContextInput,
  wireCodeOf,
  type Fetcher,
} from '~/src/lib/bureau-client.ts';
import { BureauClock } from '~/src/lib/bureau-clock.ts';
import { messageWithAttachments, runFailureMessage } from '~/src/lib/chat-attachments.ts';
import { AgUiHttpError } from './ag-ui-events.ts';
import { questionKeyOf } from './answer-rows.ts';
import {
  carryLiveNotes,
  FOLLOW_UP_METADATA_KEY,
  holdStopLines,
  stoppedRunIdOf,
  withHeldStopLines,
  type HeldStopLine,
} from './event-notes.ts';
import {
  ApprovalNotWaitingError,
  createChatRunWiring,
  THREAD_ADVANCED,
  withAnnouncements,
  withoutDeliveryMarks,
  type ApprovalDeadline,
  type ChatRunWiring,
  type GrantNotLoosened,
  type HumanRequest,
  type Refusal,
  type RunUsage,
} from './run-wiring.ts';
import { failedStopNoteId, failedStopReason, hasStopLine } from './stop-line.ts';
import { lastTurnStart, mayChange, type ToolInfo } from './tool-activity.ts';

export type ChatSessionOptions = {
  /** The session's identifier, which is the conversation's and the AG-UI thread's. */
  readonly sessionId: string;
  /** The agent the session's runs name. */
  readonly agentName: () => string;
  /** Replaces `fetch` for the AG-UI requests, for tests. */
  readonly fetch?: Fetcher;
  /** Told when a run this page started has begun. */
  readonly onRunStarted?: () => void;
  /**
   * Whether a turn that ends before any run has begun leaves nothing behind: a new chat's first
   * message whose start failed. The message was never sent, so its row is dropped, the person keeps
   * what they typed in the box, and the next Send is the first message again, not a second one.
   */
  readonly discardUnstarted?: () => boolean;
  /**
   * Whether the chat is closed: it was deleted, so a send would start a new chat under the same
   * identifier. A closed session sends nothing, and says why to whoever tried.
   */
  readonly closed?: () => boolean;
  /**
   * Told when the Bureau answered a read or a send with not-found. That answer is also what a
   * caller who cannot change the chat is given, so the page reads the chat again to learn which.
   */
  readonly onNotFound?: () => void;
  /** Reads the chat to learn which of the two a not-found was; `undefined` when it cannot be read. */
  readonly stillThere?: () => Promise<boolean | undefined>;
  /**
   * Told when the Bureau would not start the chat's agent, which it answers as a thread it does not
   * have (`THREAD_NOT_FOUND`). The page reads the agent again, to say why in the composer.
   */
  readonly onAgentNotFound?: () => void;
  /**
   * Told when a send was refused because the chat is archived (another window archived it): the
   * door's `THREAD_ARCHIVED`, or a `Conflict` with reason `context-archived`. The page reads the
   * chat again, which turns the composer into the Archived bar; the refusal's own words are not
   * shown, and the message stays on its row, not sent.
   */
  readonly onArchived?: () => void;
  /** Told when a grant the person asked for did not loosen the tool (see the run wiring). */
  readonly onGrantNotLoosened?: (notice: GrantNotLoosened) => void;
  /** The Bureau's clock as the page reads it; a fresh one when omitted, for tests to replace. */
  readonly clock?: BureauClock;
  /**
   * Whether the session is a new chat whose thread the Bureau does not hold yet. Its history is not
   * read until a run it started has begun or an attach has restored a run, because a read sent
   * before the first message is kept would race the request that keeps it. A session that names an
   * existing thread leaves this out.
   */
  readonly unopened?: boolean;
  /** This session is a reader projection and must never attach or mutate a live run. */
  readonly readOnly?: boolean;
  /**
   * Whether the chat is read again once a run the page watched has failed, so that the failed run's
   * line is drawn (COR-3702). It is unless this is `false`, as it is for Try it, which draws no such
   * line and says the failure itself.
   */
  readonly readsFailedRuns?: boolean;
  /** The dedicated shared projection disappeared, so its route state must be read again. */
  readonly onSharedHistoryUnavailable?: () => void;
};

/** Whether `error` is the Bureau, or the AG-UI door, saying it has no such thread. */
function isNotFound(error: unknown): boolean {
  return (
    (error instanceof AgUiHttpError && error.status === 404) || wireCodeOf(error) === 'NotFound'
  );
}

/**
 * Whether a send was refused with the door's `THREAD_NOT_FOUND`: it will not start the agent for
 * this person, or the thread is gone. The door gives both the one answer.
 */
function isAgentNotFound(error: unknown): boolean {
  return (
    error instanceof ChatRunFailureError &&
    (error.runError.backendCode ?? error.runError.code) === 'THREAD_NOT_FOUND'
  );
}

/**
 * Whether a send was refused because the chat is archived: the door's `THREAD_ARCHIVED` (as the
 * refusal, or as the run failure it became) or the Bureau's `Conflict` with reason
 * `context-archived` on a follow-up.
 */
function isArchivedRefusal(error: unknown, refusal: Refusal | undefined): boolean {
  if (refusal?.code === 'THREAD_ARCHIVED') return true;
  if (
    error instanceof ChatRunFailureError &&
    (error.runError.backendCode ?? error.runError.code) === 'THREAD_ARCHIVED'
  ) {
    return true;
  }
  return forkRefusalReason(error) === 'context-archived';
}

/** The text a follow-up sends:the Bureau takes text, or a list of parts, as session input. */
function inputPayload(message: MessageInput): string {
  if (typeof message.content === 'string') return message.content;
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

/** A stable comparison for the approval action a host read before an asynchronous cleanup. */
function approvalActionFingerprint(action: unknown): string | undefined {
  if (typeof action !== 'object' || action === null) return undefined;
  try {
    return JSON.stringify(action);
  } catch {
    return undefined;
  }
}

/** The Bureau round carried by a result row. */
function approvalRound(
  row: ConversationHistory['messages'][string] | undefined,
): number | undefined {
  const bureau = row?.metadata['@lostgradient/bureau'];
  if (typeof bureau !== 'object' || bureau === null) return undefined;
  const round = Reflect.get(bureau, 'round');
  return typeof round === 'number' ? round : undefined;
}

/** How many failed attempts in a row end the retries and leave the session disconnected. */
export const MAX_RECONNECT_ATTEMPTS = 8;

/** How many retry attempts follow the read that failed first. */
const RECONNECT_TRIES = MAX_RECONNECT_ATTEMPTS - 1;

/** The retry currently scheduled for a dropped Chat stream. */
export interface ChatReconnect {
  readonly attempt: number;
  readonly attempts: number;
  readonly wait: number;
  readonly nextTryAt: number;
  /** A run stream, rather than the initial history read, was interrupted. */
  readonly runDropped: boolean;
}

/**
 * An answer the Bureau was asked to write again: it is being written (`running`), it is written and
 * the page is reading it (`reading`) or could not (`unread`), or the Bureau wrote none (`failed`).
 */
export type ChatRegenerationState = {
  readonly messageId: string;
  readonly commandId: string;
  readonly status: 'running' | 'reading' | 'unread' | 'failed';
  /** The words of the answer it replaces, as the page showed them when it was asked for. */
  readonly replaced: string;
  /** Whether the person asked for this read, after one that failed or was slow. */
  readonly again?: true;
  readonly error?: string;
};

/** A read of the thread as it began: what it may be put on the page over, and its place in order. */
type ThreadRead = {
  readonly token: ReturnType<ChatSessionController['captureHistoryToken']>;
  readonly generation: number;
  readonly sequence: number;
};

/**
 * Whether a Discard or a Continue that failed with `error` is tried again under the same command
 * (COR-2437): only after the Bureau refused that command outright, which released it. After an
 * answer of `command-in-doubt`, which the same command would get for as long as it is sent, and
 * after a failure that brought no answer, the next try is a new command.
 */
function keepsCommandAfter(error: unknown): boolean {
  const code = wireCodeOf(error);
  return code !== undefined && forkRefusalReason(error) !== 'command-in-doubt';
}

/**
 * The refusals of `bureau.contexts.resumeturn` after which a Retry sends the message again
 * (COR-3702): each says the turn cannot go on, and none started a run. A run whose process stopped
 * (`turn-recovering`) is not one of them, since the Bureau may yet go on with it.
 */
const SENT_AGAIN_AFTER: ReadonlySet<string> = new Set([
  'turn-interrupted-call',
  'run-not-resumable',
  'turn-finished',
  'follow-up-delivered',
  'follow-ups-queued',
  'nothing-to-resume',
]);

/** The states of a run that is over: any other goes on, or waits on a person. */
const ENDED: ReadonlySet<string> = new Set(['completed', 'failed', 'canceled']);

/** A message Retry sends again: its text, and the failed run it comes after, when that is known. */
type Resend = { readonly text: string; readonly afterRunId: string | undefined };

/**
 * How a failed run ended when Retry does not send its message again: the model call failed, which
 * the Bureau goes on from, or the run's process stopped, and the Bureau may go on with it itself.
 */
const GOES_ON_FROM: ReadonlySet<string> = new Set(['error', 'owner-lost']);

export class ChatSessionState {
  conversation = $state.raw<ConversationHistory>(createConversationHistory({ id: '' }));
  /** Parsed approval rail identities retained across hidden attach/resume reconciliation. */
  parkedApprovalRailIds = $state.raw<ReadonlyMap<string, string>>(new Map());
  /** Approval keys retained with parked identities across hidden attach/resume reconciliation. */
  parkedApprovalKeys = $state.raw<ReadonlyMap<string, string>>(new Map());
  streaming = $state(false);
  /** When `streaming` last ended, on the page's own clock: a reading of the chat from before then may be of the time before the run. */
  streamEndedAt = $state(0);
  #failure = $state<string | undefined>(undefined);
  /** The row of the message the failure is about, when it is a message that did not go out. */
  #failureRow = $state<string | undefined>(undefined);
  /** The row each failed input to a run was sent from. */
  readonly #inputFailures = new WeakMap<object, string>();
  /** Whether that message was refused only for a busy thread, which "Not sent" on its row says. */
  #busyRefusal = $state(false);
  /** A run's stream broke, and whether that run was answered is not known yet. */
  #dropped = false;
  /** The last read of the thread could not read how its last run ended. */
  #recordUnread = false;
  /** Whether the failure is the reason of the run's own line, which a transcript may draw. */
  #failureOnLine = $state(false);
  #failureOfRetry = $state(false);
  #failureOfStop = $state(false);
  #failureHeading = $state<string | undefined>(undefined);
  /** Whether nothing but the alert tells the failure, so the turn that starts next leaves it. */
  #failureOutlivesTurn = false;

  /**
   * What the last failed turn said, for a person who needs to know why a row is marked failed. It
   * is cleared when the next turn begins or when the person dismisses it, so the same failure
   * again is told again. A message that did not go out owns its failure, which is told only while
   * that row reads as not sent: not once it is delivered, found in the thread, sent again or
   * removed.
   */
  get failure(): string | undefined {
    const row = this.#failureRow;
    if (
      row !== undefined &&
      this.conversation.messages[row]?.metadata['_deliveryStatus'] !== 'failed'
    )
      return undefined;
    return this.#failure;
  }
  set failure(failure: string | undefined) {
    this.#failureRow = undefined;
    this.#busyRefusal = false;
    this.#failureOnLine = false;
    this.#failureOfRetry = false;
    this.#failureOfStop = false;
    this.#failureHeading = undefined;
    this.#failureOutlivesTurn = false;
    this.#failure = failure;
  }

  /** Whether the failure is of a Retry that sent nothing, which no line in the transcript says. */
  get failureOfRetry(): boolean {
    return this.#failureOfRetry && this.failure !== undefined;
  }

  /** Whether the failure is of a Stop that stopped no run, which no line in the transcript says. */
  get failureOfStop(): boolean {
    return this.#failureOfStop && this.failure !== undefined;
  }

  /** Says why a Retry sent nothing, apart from the failed turn's own line, which stays (COR-3702). */
  #tellRetryFailure(
    reason: string,
    heading: string | undefined = CHAT_COPY.stopLine.retryNotStartedTitle,
  ): void {
    // The composer stays open while Retry asks, and a newer message has the chat's last word.
    if (this.lastQuestionId !== this.#retryRow) return;
    this.failure = reason;
    this.#failureOfRetry = true;
    this.#failureHeading = heading;
  }

  /**
   * Says why a Retry the Bureau answered not-found sent nothing: `reason` when a read shows the chat
   * is still there, and that it was deleted when a read says so, which the page then says in the
   * chat's place, hiding this. With no read to tell, it may be either.
   */
  async #tellRetryNotFound(reason: string): Promise<void> {
    const stillThere = await this.#stillThere?.();
    if (this.#abort.signal.aborted) return;
    if (stillThere === true) this.#tellRetryFailure(reason);
    else if (stillThere === undefined) this.#tellRetryFailure(CHAT_COPY.stopLine.retryMaybeDeleted);
    else this.#tellRetryFailure(CHAT_COPY.gone.description, CHAT_COPY.gone.title);
  }

  /** The failed run a Retry asked to go on from, while it is not known whether a run did. */
  #retryUnchecked: string | undefined;
  /** A run failed while the page watched it, so the thread has not been read since. */
  #failedRunUnread = false;
  /** The run the last stream ended with. */
  #endedRun: string | undefined;
  /** The failed run the thread was last read again for, which is once per run: a thread that gives the same failed run back is not read for ever. */
  #failedRunRead: { readonly runId: string | undefined } | undefined;
  /** The message a Retry on this page was last pressed for. */
  #retryRow: string | undefined;
  /** The last message a run went on with after its Retry, and the failed run that one went on from. */
  #retriedTurn = $state.raw<{
    readonly row: string | undefined;
    readonly runId: string;
    /** Whether that failed run was a Retry's too, so its line says so until the new run is joined. */
    readonly again: boolean;
  }>();
  /** Whether the Retry pressed last is of a run that failed, which the Bureau is asked to go on from. */
  #retryAsks = $state(false);
  /** A Retry was accepted, and what became of it has not been read. */
  #retryUnread = $state(false);
  /** The failed run that Retry goes on from, whose line stays until then. */
  #acceptedRun: string | undefined;
  /**
   * The run `#retryUnread` is about, which Stop cancels while the page has not read it. Not known
   * when another tab's Retry started that run. Set wherever `#retryUnread` is, so that Stop never
   * cancels an earlier run in its place.
   */
  #startedRun: string | undefined;
  /** How often Stop was pressed with no stream to stop, which ends the read under way each time. */
  #stopsWithoutStream = 0;
  /** The last run of the thread as it was last read, when it goes on or waits on a person. */
  #runGoing: string | undefined;
  /** The last run of the thread as it was last read, when it failed. */
  #lastFailure = $state.raw<
    { readonly runId: string; readonly finishReason: string | null } | undefined
  >(undefined);

  /**
   * Whether the last turn failed again after a Retry on this page. It is told by the message, since
   * the page never learns which run a Retry started when its answer is lost.
   */
  get failedAgain(): boolean {
    const runId = this.#failedRun();
    const retried = this.#retriedTurn;
    return (
      runId !== undefined &&
      retried !== undefined &&
      (retried.runId !== runId || retried.again) &&
      retried.row === this.#lastUserRowId()
    );
  }

  /** Notes that the Retry pressed last goes on from the failed run `runId`. */
  #noteRetried(runId: string): void {
    const again = this.#failedRun() === runId && this.failedAgain;
    this.#retriedTurn = { row: this.#retryRow, runId, again };
  }

  /**
   * Whether a Retry holds the last turn: one that is asking the Bureau for a run, and one the Bureau
   * accepted, until its run has been read. That run may have begun a reply and written nothing. A
   * Retry on a turn no run failed on asks for none: it only sends the message again.
   */
  get retryHoldsTurn(): boolean {
    return (this.retryPending && this.#retryAsks) || this.#retryUnread;
  }

  /**
   * Whether a Retry keeps its button, and the focus on it, while the chat is read: one that is
   * asking, one that is being checked, and one the Bureau accepted whose run is not joined yet.
   */
  get retryHeld(): boolean {
    return this.retryPending || this.#retryUnread || (this.attaching && this.failureOfRetry);
  }

  /** Whether the run of a Retry the Bureau accepted is not read yet, so a follow-up waits for it. */
  get retryUnread(): boolean {
    return this.#retryUnread;
  }

  /** The run of the Retry the Bureau accepted is read, so the line of the run before it goes. */
  #endAcceptedRun(): void {
    if (this.#acceptedRun !== undefined) this.#answeredRuns.add(this.#acceptedRun);
    this.#acceptedRun = undefined;
  }

  /**
   * Whether the last turn's run failed on a cause the Bureau does not go on from, such as a step or
   * cost limit, so that Retry sends the message again. A run whose cause is not known, or whose
   * process stopped, is not said to be one.
   */
  get failedOnLimit(): boolean {
    const last = this.#lastFailure;
    if (last === undefined || last.runId !== this.#failedRun()) return false;
    return last.finishReason !== null && !GOES_ON_FROM.has(last.finishReason);
  }

  /** The failure's heading, where it is not that the agent did not answer. */
  get failureHeading(): string | undefined {
    return this.#failureHeading;
  }

  /** Whether the failure is what the run's own line says, so a turn that draws it has said it. */
  get failureOnLine(): boolean {
    return this.#failureOnLine && this.failure !== undefined;
  }

  /**
   * Whether a transcript that draws the failure's row has nothing more to say of it: the row reads
   * "Not sent", and the thread was only busy. A page with no row still tells `failure`.
   */
  get failureSaidByRow(): boolean {
    return this.#busyRefusal && this.#failureRow !== undefined && this.failure !== undefined;
  }
  /**
   * Said when a decision was refused because its approval is no longer waiting (COR-2438): one
   * sentence of its own, in place of whatever failure was showing, while the chat is read again.
   * Cleared when the next turn begins, when another failure is told, and when it is dismissed.
   */
  approvalNotice = $state<string | undefined>(undefined);
  /**
   * The calls whose tool approval the run waits on, as the last read of what it waits on said, or
   * `undefined` before anything was read. A call parked on an approval that is not among them is
   * waiting on no one: it was decided elsewhere, it expired, or its run stopped (COR-2438).
   */
  waitingApprovals = $state.raw<ReadonlySet<string> | undefined>(undefined);
  /**
   * The calls a decision was refused for because no approval waits on them, until a read of what
   * the run waits on lists them again. They offer no decision whatever else the page has read.
   */
  refusedApprovals = $state.raw<ReadonlySet<string>>(new Set());

  /**
   * Whether the last send failed because the request never got an answer (the network, or a server
   * that could not be reached), as opposed to an answer that refused it. A message that did not go
   * through for that reason says "Not sent" on its row and nothing more; a refusal has a reason of
   * its own, which the page keeps saying.
   */
  failureWasTransport = $state(false);
  /** The host-owned answer replacement until the page shows it, or its retryable failure receipt. */
  regeneration = $state.raw<ChatRegenerationState | undefined>(undefined);
  /** The discard of the last stopped turn in flight, by the run whose turn it removes. */
  discarding = $state<{ readonly runId: string; readonly commandId: string } | undefined>(
    undefined,
  );
  /** The continuation of the last stopped turn in flight, by the run it goes on from. */
  resuming = $state<{ readonly runId: string; readonly commandId: string } | undefined>(undefined);
  /** Whether a Retry of the last turn is asking the Bureau, which is until its run is joined or its message is sent. */
  retryPending = $state(false);
  /** The questions the run is waiting on the person to answer; the next message answers one. */
  humanRequests = $state.raw<readonly HumanRequest[]>([]);
  /** Whether the session opened on a run that was going, and is still reading it. */
  attaching = $state(false);
  /**
   * Whether a run's stream broke and nothing has yet said the run is over: it is read again by a
   * turn, or found ended. The composer counts it as working, so a message waits for the run.
   */
  runDropped = $state(false);
  /**
   * Whether the first read of the thread has settled: a run was joined, the history the Bureau
   * holds (none, for a thread it has no record of) is on screen, or the read failed and the page
   * says so. Until then an empty transcript says nothing about the chat, so the page shows it
   * loading, not empty. A new chat has nothing to read and starts settled. It never goes back: a
   * later read replaces rows that are already there.
   */
  historySettled = $state(false);
  /**
   * Whether the last read of the thread failed, and no read has succeeded since: the chat may hold
   * history the page could not show. It clears when a read succeeds, and stays set while a retry is
   * out, so nothing that would send past that history is offered in between.
   */
  readFailed = $state(false);
  /**
   * Whether the session has stopped trying to reach the thread: it failed `MAX_RECONNECT_ATTEMPTS`
   * times in a row, or the Bureau refused it in a way a retry cannot change. The page says so and
   * offers `reconnect()`. It clears when the thread is read again, or a frame of the run arrives,
   * and a `reconnect()` that fails leaves it set without starting the retries over.
   */
  disconnected = $state(false);
  /**
   * Which reconnect attempt is under way: the number of failed reads in a row while the page is
   * still retrying, `0` when the stream is up or the page has given up (`disconnected`). The
   * composer says "Reconnecting… attempt N" while it is above zero.
   */
  reconnectAttempt = $state(0);
  /**
   * The last attempt counted, kept while `reconnectAttempt` is back at zero and the run is not read
   * yet, so that a count already said never goes down.
   */
  lastReconnectAttempt = $state(0);
  /** The current retry details for Chat's reconnecting turn state. */
  reconnectSchedule = $state.raw<ChatReconnect | undefined>(undefined);
  /**
   * How many follow-ups the run has not taken yet: the transcript's queued rows. The Bureau holds
   * each until the run's next step takes it, when it becomes a sent message, and Remove takes one
   * back before then. The composer says one is queued.
   */
  readonly queuedFollowUps = $derived(countQueuedFollowUps(this.conversation));
  /**
   * What each run this page watched end reported it used, by the run's Bureau identifier. A run the
   * page did not watch end has no entry, and its reply details say nothing of usage.
   */
  usage = $state.raw<ReadonlyMap<string, RunUsage>>(new Map());
  /**
   * The Bureau's clock as this page reads it (`bureau-clock.ts`): the times a message the page
   * wrote carries, and how long a running call has been going, are read off it.
   */
  readonly clock: BureauClock;
  /**
   * When each call this page watched begin started, on the Bureau's clock, by call identifier: a
   * running call's duration counts from it.
   */
  callStarts = $state.raw<ReadonlyMap<string, number>>(new Map());
  /** When each call this page watched answered, on the Bureau's clock, by call identifier. */
  callEnds = $state.raw<ReadonlyMap<string, number>>(new Map());
  /** When the last run ended, on the Bureau's clock: a call it left without an answer stopped then. */
  stoppedAt = $state<number | undefined>(undefined);

  readonly controller: ChatSessionController;
  /**
   * What the page hands to Chat: the controller's adapter, whose sends wait for the attach to
   * finish. The controller starts a run for a message sent while nothing is going, and the attach
   * is the thing that finds out whether something is.
   */
  readonly adapter: ChatSessionController['adapter'];
  #attachment: Promise<void> = Promise.resolve();
  /** Whether the last attach could not read the thread. */
  #attachFailed = false;
  /** Whether the turn on screen carried files, which decides what the door's `INVALID_INPUT` is about. */
  #turnHadAttachments = false;
  /**
   * Whether the person has stopped the turn on screen and it has not ended yet. A Stop before the
   * run's first event is held until the event names the run (`run-wiring.ts`), so for that while the
   * page shows the turn as stopped and sends nothing.
   */
  stopping = $state(false);
  /** The refusal an error reported, for the read that follows the turn. */
  #refused: Refusal | undefined;
  /**
   * The messages a Retry sent again, each with the failed run it comes after, which its start names
   * every time it goes out until the Bureau takes it, so that it is refused once the chat went on
   * (COR-3702).
   */
  readonly #resends = new Map<string, string>();
  /** The failed run of the message Retry is sending again, until its row is drawn. */
  #resendAfter: string | undefined;
  /** The message sent again that was refused for that, for the read that follows the turn. */
  #refusedResend: string | undefined;
  /** Those refusals, which are not failures of the send that met them. */
  readonly #refusedQuietly = new WeakSet<Error>();
  readonly #stoppingAdapter: ChatSessionController['adapter'];
  readonly #wiring: ChatRunWiring;
  readonly #abort = new AbortController();
  readonly sessionId: string;
  /**
   * The commands pressed on this chat's turns (Chat's ledger), kept with the session, so a Continue
   * or a Discard still under way reads busy, and a refusal stays said, when the page is drawn again
   * (another width) or left and returned to while the session is kept.
   */
  readonly turnCommands: TurnCommands;
  readonly #onNotFound: (() => void) | undefined;
  readonly #stillThere: ChatSessionOptions['stillThere'];
  readonly #onAgentNotFound: (() => void) | undefined;
  readonly #closed: ChatSessionOptions['closed'];
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #retryGeneration = 0;
  #retryFailures = 0;
  #attachedRun = false;
  /** Every transcript replacement, so a delayed read cannot overwrite a newer live snapshot. */
  #historyGeneration = 0;
  /** The rows this page has handed to a run as follow-ups. */
  readonly #followUpIds = new Set<string>();
  /** The rows whose Retry is asking the thread. */
  readonly #retrying = new Set<string>();
  /** The rows whose Retry could not ask the thread, which each row's own popover says. */
  readonly uncheckedRetries = new SvelteSet<string>();
  /** The rows of turns a Stop cut: they opened a turn and were never sent while one worked. */
  readonly openedTurns = new SvelteSet<string>();
  /** The rows a Remove is being asked about, which no start takes along. */
  readonly #removing = new Set<string>();
  /** Whether a Remove went ahead on a thread that could not be read, so it may hold the message. */
  #removedUnread = false;
  /** Whether a stream of the run was let go of unread. */
  #streamUnread = false;
  /** A stale history read waits for the session to become idle, then gets one replacement read. */
  #historyRepairPending = false;
  #historyRepairQueued = false;
  /** The schema of each question the page has been shown, by the key its answer's row shares. */
  readonly #questionSchemas = new Map<string, Readonly<Record<string, unknown>>>();
  /**
   * The deadlines of the tool approvals the last run ended on, as its interrupts gave them
   * (COR-2280), kept so a snapshot that restores the stored action without one gets it again.
   */
  #approvalDeadlines: readonly ApprovalDeadline[] = [];
  #regenerationPromise: Promise<void> | undefined;
  /** Counts the reads of the thread as each begins, so a read says what came before it. */
  #readSequence = 0;
  /** The count when the Bureau said the new answer is written: only a later read holds it. */
  #regeneratedAt = 0;
  /** Settles when no turn streams and no attach is out. */
  #idle: PromiseWithResolvers<void> | undefined;
  /** The discard command retried after a Bureau refusal, keyed to the stopped run. */
  #discardCommand: { readonly runId: string; readonly commandId: string } | undefined;
  /** The continuation command retried after a Bureau refusal, keyed to the stopped run. */
  #resumeCommand: { readonly runId: string; readonly commandId: string } | undefined;
  #readerAbort: AbortController | undefined;
  #activeTurn: Promise<unknown> = Promise.resolve();
  /**
   * The run token of the controller turn whose transport is in flight (`onTransportStart`), until
   * that same turn's transport ends. An older turn's end names an older token and releases nothing.
   */
  #controllerTransport: number | undefined;
  /** Whether the Bureau holds this session's thread, so its history may be read. */
  #opened: boolean;
  readonly #readOnly: boolean;
  readonly #onSharedHistoryUnavailable: (() => void) | undefined;

  constructor(options: ChatSessionOptions) {
    this.sessionId = options.sessionId;
    this.turnCommands = new TurnCommands(options.sessionId);
    this.#opened = options.unopened !== true;
    this.#readOnly = options.readOnly === true;
    this.#onSharedHistoryUnavailable = options.onSharedHistoryUnavailable;
    this.historySettled = !this.#opened;
    this.#closed = options.closed;
    this.#onNotFound = options.onNotFound;
    this.#stillThere = options.stillThere;
    this.#onAgentNotFound = options.onAgentNotFound;
    this.conversation = createConversationHistory({ id: options.sessionId });
    const clock = (this.clock = options.clock ?? new BureauClock());
    this.#wiring = createChatRunWiring({
      conversation: () => this.conversation,
      clock,
      onCallStarted: (callId, at) => {
        if (!this.callStarts.has(callId))
          this.callStarts = new Map(this.callStarts).set(callId, at);
      },
      onCallSettled: (callId, at) => {
        if (!this.callEnds.has(callId)) this.callEnds = new Map(this.callEnds).set(callId, at);
      },
      onRunStopped: (at) => {
        this.stoppedAt = at;
      },
      onRunRecordUnread: () => {
        this.#recordUnread = true;
      },
      onLastRun: (run) => {
        this.#lastFailure =
          run?.status === 'failed' ? { runId: run.id, finishReason: run.finishReason } : undefined;
        this.#runGoing = run === undefined || ENDED.has(run.status) ? undefined : run.id;
      },
      beingRemoved: (messageId) => this.#removing.has(messageId),
      isCarried: (messageId) => this.controller.isCarried(messageId),
      sentAgainAfter: (messageId) => this.#resends.get(messageId),
      onStreamUnread: () => (this.#streamUnread = true),
      onStartCarries: (messageIds) => {
        for (const id of messageIds) this.uncheckedRetries.delete(id);
        this.controller.markCarried(messageIds);
      },
      onStartTaken: (messageIds) => {
        for (const id of messageIds) this.#resends.delete(id);
        this.controller.markTaken(messageIds);
      },
      onStartEnded: (messageIds) => this.controller.markCarryEnded(messageIds),
      onRunStarted: () => {
        this.runDropped = false;
        this.#dropped = false;
        this.#attachedRun = true;
        // The run's start keeps the thread, so its history can be read from now on.
        this.#opened = true;
        options.onRunStarted?.();
      },
      onFrame: () => {
        this.#setRetryFailures(0);
        this.disconnected = false;
      },
      onTerminal: (refused, runId) => {
        this.#attachedRun = false;
        this.#endedRun = runId;
        // A send turned away says nothing of a run whose stream broke.
        if (refused) return;
        this.runDropped = false;
        this.#dropped = false;
      },
      ...(options.onGrantNotLoosened === undefined
        ? {}
        : { onGrantNotLoosened: options.onGrantNotLoosened }),
      // The run's step took these follow-ups: they read as sent from now on.
      onInputsDelivered: (inputIds) => this.controller.markFollowUpsDelivered(inputIds),
      onUsage: (runId, usage) => {
        this.usage = new Map(this.usage).set(runId, usage);
      },
      onSnapshot: (history) => {
        if (!this.#abort.signal.aborted) this.#restoreKeepingLocalInput(history, true);
      },
      onApprovalDeadlines: (deadlines) => {
        this.#approvalDeadlines = deadlines;
        this.#reconcileApprovalDeadlines();
      },
      onWaitingApprovals: (toolCallIds) => {
        this.waitingApprovals = toolCallIds;
        if ([...this.refusedApprovals].some((id) => toolCallIds.has(id))) {
          this.refusedApprovals = new Set(
            [...this.refusedApprovals].filter((id) => !toolCallIds.has(id)),
          );
        }
      },
      agentName: options.agentName,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(this.#readOnly ? { sharedRead: true } : {}),
      onHumanRequests: (requests) => {
        this.humanRequests = requests;
        for (const request of requests) {
          const key = questionKeyOf(request.interruptId);
          if (key !== undefined && request.schema !== undefined) {
            this.#questionSchemas.set(key, request.schema);
          }
        }
      },
    });
    this.controller = createChatSessionController({
      executionOwner: 'server',
      // A message the person writes is stamped with the Bureau's time, as the Bureau stamps it.
      now: () => clock.nowISO(),
      getConversation: () => this.conversation,
      // The line of a failed attempt Retry kept is not in the run's snapshot, so it is held.
      setConversation: (next) => {
        this.#setKeepingStopLines(next);
      },
      transport: this.#wiring.transport,
      // A follow-up goes to the run in flight. Its row id is the input's id, so a retry of the
      // same row is the same input.
      sendRunInput: async (conversationId, message, _attachments, { messageId }) => {
        if (options.closed?.() === true) throw new Error(CHAT_COPY.gone.title);
        this.#followUpIds.add(messageId);
        if (this.#failureRow === messageId) this.failure = undefined;
        try {
          const result = await sendContextInput(
            conversationId,
            { id: messageId, payload: inputPayload(message) },
            { signal: this.#abort.signal },
          );
          return assertRunInputAccepted(result.receipt);
        } catch (error) {
          // The run ended and the page has not read that yet: nothing took the message, and it
          // goes as a turn of its own once the end is read.
          if (forkRefusalReason(error) === 'session-terminal') return undefined;
          if (error instanceof Error) this.#inputFailures.set(error, messageId);
          throw error;
        }
      },
      // Remove on a queued follow-up: the Bureau holds it until the run takes it, and takes it back
      // until then.
      retractRunInput: async (conversationId, { messageId }) =>
        retractContextInput(conversationId, messageId, { signal: this.#abort.signal }),
      hooks: {
        resolveToolApproval: (toolCallId, resolution) =>
          this.#wiring.resolveToolApproval(toolCallId, resolution),
        onTransportStart: (runToken) => {
          this.#controllerTransport = runToken;
        },
        onTransportEnd: (runToken) => {
          if (this.#controllerTransport === runToken) this.#controllerTransport = undefined;
        },
        onStreamingChange: (streaming) => {
          if (!streaming) this.streamEndedAt = Date.now();
          this.streaming = streaming;
          // A new turn is a new attempt, and what failed before it is not what it will say. The
          // turn that reads a run the page joins is nobody's attempt: it is how the page finds out
          // what to say next, and must not wipe what the refusal before it said.
          if (streaming) {
            this.#endAcceptedRun();
            this.#retryUnread = false;
            // The run is read again. A send of the person's own settles this once a run starts.
            if (this.attaching) {
              this.runDropped = false;
              this.#dropped = false;
            } else {
              // A message that waited under Up next starts as soon as the run is over: what
              // became of that run is still to be read.
              this.#nameResend();
              if (this.#failureOutlivesTurn) this.#failureOutlivesTurn = false;
              else this.failure = undefined;
              this.approvalNotice = undefined;
            }
          }
          // A turn that ended in an error or a stop has no history to carry the assets it
          // announced, so they are put on their rows here, as a completed turn's are.
          else {
            this.stopping = false;
            if (options.discardUnstarted?.() === true) {
              // The row goes with a chat that never started; why it did not is still told.
              this.#failureRow = undefined;
              this.conversation = createConversationHistory({ id: options.sessionId });
              return;
            }
            this.#stampAnnouncedAssets();
            this.#dropSettledAnswerRows();
            this.#readAfterRefusedResend();
            this.#readAgainAfterRefusal();
            // After the controller has said what the turn's end made of each follow-up.
            queueMicrotask(() => this.#readForUnsentFollowUps());
            queueMicrotask(() => this.#readForWhatIsOwed());
            queueMicrotask(() => void this.#readAfterFailedRun());
            if (this.#historyRepairPending) this.#requestHistoryRepair();
            this.#settleIdle();
          }
        },
        onError: (error) => {
          // A decision on an approval nothing waits on any more: one plain sentence replaces the
          // failure that was showing, and the chat is read again, so the card and the row show
          // what became of the approval and offer nothing to press (COR-2438).
          if (error instanceof ApprovalNotWaitingError) {
            this.failure = undefined;
            this.approvalNotice = CHAT_COPY.approval.notWaiting;
            this.refusedApprovals = new Set([...this.refusedApprovals, error.toolCallId]);
            void this.#readAfterRefusedDecision();
            return;
          }
          this.approvalNotice = undefined;
          const agentNotFound = isAgentNotFound(error);
          if (agentNotFound || isNotFound(error)) options.onNotFound?.();
          if (agentNotFound) options.onAgentNotFound?.();
          // The door's own words for that name the thread, by its identifier.
          const said = agentNotFound
            ? CHAT_COPY.composer.agentWentAway
            : (runFailureMessage(error, { hadAttachments: this.#turnHadAttachments }) ??
              (error instanceof Error ? error.message : String(error)));
          const refusal = this.#wiring.takeRefusal();
          // The mount names the thread by its identifier when it only finds it busy.
          const failure =
            refusal?.busy === true && said.includes(options.sessionId)
              ? CHAT_COPY.composer.threadBusy
              : said;
          // Another window archived the chat: the Archived bar says so once the chat is read
          // again, and the refusal's own words are not shown. The message stays on its row.
          if (isArchivedRefusal(error, refusal)) {
            this.failureWasTransport = false;
            options.onArchived?.();
            return;
          }
          // Another tab has the chat: it went on from the failed run this message was sent again
          // after, or is about to. What became of it is read, and the refusal is not shown.
          if (
            refusal?.opener !== undefined &&
            this.#resends.has(refusal.opener) &&
            (refusal.busy || refusal.code === THREAD_ADVANCED)
          ) {
            this.failureWasTransport = false;
            this.#refusedResend = refusal.opener;
            if (error instanceof Error) this.#refusedQuietly.add(error);
            return;
          }
          if (refusal?.resume === true) this.#refused = refusal;
          // A start the thread already holds adds nothing, and is refused for that: a follow-up
          // the run took while the page was not reading, sent again. The thread says which it was.
          if (
            refusal?.code === 'INVALID_INPUT' &&
            !refusal.resume &&
            refusal.opener !== undefined &&
            // Only a follow-up sent again: the thread may hold it without the page knowing.
            this.#followUpIds.has(refusal.opener)
          ) {
            void this.#readAfterRepeatedStart(refusal.opener, failure);
            return;
          }
          const reading = this.#attachedRun && !this.#readerAbort?.signal.aborted;
          // An input to the run that failed says nothing of the stream the page reads it by.
          const fromStream = !(error instanceof Error && this.#inputFailures.has(error));
          // A run's stream that broke is not the run failing: while it is read again the page
          // says only that it is reconnecting.
          if (reading && refusal === undefined && fromStream) {
            this.#dropped = true;
            this.failure = undefined;
          }
          // A busy thread is not told when it refused a resume: the next send repeats it. A start
          // refused as busy, and every other refusal, is.
          else if (refusal?.resume !== true || !refusal.busy) {
            const row = this.#rowOfSendFailure(error, refusal);
            this.failure = failure;
            this.#failureRow = row;
            this.#busyRefusal = refusal?.busy === true;
            this.#failedRunUnread =
              options.readsFailedRuns !== false &&
              refusal === undefined &&
              fromStream &&
              error instanceof ChatRunFailureError;
          }
          this.failureWasTransport = error instanceof TypeError;
          if (reading) {
            if (fromStream) this.runDropped = true;
            this.#scheduleReconnect(error);
          }
        },
      },
    });
    // The controller's own edit rewinds this thread in place, which the Bureau's thread cannot
    // follow, so it is removed: a sent message is changed by branching before it.
    const { editMessage: _editInPlace, ...adapter } = this.controller.adapter;
    this.adapter = {
      ...adapter,
      retryMessage: (messageId) => this.#retryMessage(messageId, adapter.retryMessage),
      sendMessage: async (message, attachments) => {
        // A deleted chat is not written to: the run would start it again under the same identifier.
        if (options.closed?.() === true) throw new Error(CHAT_COPY.gone.title);
        const resendAfter = this.#resendAfter;
        this.#resendAfter = undefined;
        this.#turnHadAttachments = attachments.length > 0;
        const outgoing = messageWithAttachments(message, attachments);
        // A rejoin can be slow, fail or never answer: the row is drawn before anything waits for
        // it, and reads as being sent. One sent again may not go out at all, so it gets none yet.
        const held =
          this.attaching && resendAfter === undefined
            ? this.controller.holdMessage(outgoing, attachments)
            : undefined;
        if (held !== undefined) this.#followUpIds.add(held);
        // Removed or retried while it waited.
        const taken = () => held !== undefined && !this.controller.isHeld(held);
        // The row to mark if this fails: the one above, or one drawn for a turn found going.
        let row = held;
        try {
          await this.#attachment;
          if (taken()) return;
          // What a refused resume still owes goes first, so the new message reaches the agent
          // after it, once, and not as a row of the resume, which the mount never reads.
          await this.#repeatOwedResume();
          if (taken()) return;
          // The chat went on meanwhile: a message sent again is neither input to that run nor an
          // answer to it.
          if (resendAfter !== undefined && (this.streaming || this.#failedRun() !== resendAfter))
            return;
          if (this.#answerWaitsForMore()) {
            if (held !== undefined) this.controller.releaseHeld(held);
            if (this.#holdsAsAnswer(message)) return;
          }
          // Waited for only when there is something to read, so that a send with nothing
          // unsettled reaches the controller as soon as it did.
          if (options.closed?.() === true) throw new Error(CHAT_COPY.gone.title);
          // A turn that began while this waited would refuse the message, and the composer has
          // already let go of it: it takes a row, and goes to that turn as input.
          row = held !== undefined && this.controller.isHeld(held) ? held : undefined;
          this.#resendAfter = resendAfter;
          if (row === undefined && this.streaming) {
            row = this.controller.holdMessage(outgoing, attachments);
            if (row !== undefined) this.#followUpIds.add(row);
          }
          const turn =
            row === undefined
              ? adapter.sendMessage(outgoing, attachments)
              : this.controller.sendHeld(row);
          // Named as its turn began, which is before the call above returns, or refused before that.
          this.#resendAfter = undefined;
          // Input to a turn already going is not a turn: `reconnect` must not wait on it.
          if (
            row === undefined ||
            this.conversation.messages[row]?.metadata[FOLLOW_UP_METADATA_KEY] !== true
          )
            this.#activeTurn = turn.catch(() => undefined);
          await turn;
        } catch (error) {
          if (this.#wasRefusedQuietly(error)) return;
          if (row !== undefined) this.controller.failHeld(row);
          throw error;
        }
      },
      ...(adapter.removeRunInput === undefined
        ? {}
        : {
            removeRunInput: async (messageId: string) => {
              this.#removing.add(messageId);
              try {
                // A message whose answer was lost may be in the thread: that row is not removed. A
                // thread that cannot be read holds nothing the page knows of. A row still being sent
                // is not asked about: the run holds it until it is taken.
                if (
                  this.conversation.messages[messageId]?.metadata['_deliveryStatus'] !== 'sending'
                ) {
                  const ids = await this.#wiring
                    .storedIds(this.sessionId, this.#abort.signal)
                    .catch(() => {
                      this.#removedUnread = true;
                      return [] as readonly string[];
                    });
                  if (ids.includes(messageId)) {
                    this.controller.markFollowUpsStored([messageId], ids);
                    return this.#readForItsAnswer();
                  }
                }
                await adapter.removeRunInput?.(messageId);
              } finally {
                this.#removing.delete(messageId);
              }
            },
          }),
      stopGenerating: async (...input: Parameters<NonNullable<typeof adapter.stopGenerating>>) => {
        if (!this.streaming && (this.reconnectAttempt > 0 || this.runDropped || this.#retryUnread))
          return this.#stopWhileReconnecting();
        if (this.streaming) {
          this.stopping = true;
          this.#cutUnansweredStart();
        }
        await adapter.stopGenerating?.(...input);
      },
      ...(adapter.sendRunInput === undefined
        ? {}
        : {
            sendRunInput: async (
              ...input: Parameters<NonNullable<typeof adapter.sendRunInput>>
            ) => {
              await this.#attachment;
              return adapter.sendRunInput?.(...input);
            },
          }),
    };
    // A turn that is being stopped takes no follow-up: with no way to send one, the chat disables its
    // composer.
    const {
      sendRunInput: _sendRunInput,
      ordersRunInput: _ordersRunInput,
      ...withoutRunInput
    } = this.adapter;
    this.#stoppingAdapter = withoutRunInput;
  }

  /**
   * Whether a transport of this session is open or opening: an attach reading the thread, or a turn
   * of the controller (an opener's request, a hidden turn, a promoted follow-up, a retry) whose
   * transport has not ended. A page that comes back to the session reads this rather than opening a
   * second attachment over the same run.
   */
  get transportActive(): boolean {
    return this.attaching || this.#controllerTransport !== undefined;
  }

  /** What the chat is given: the session's adapter, and while a stop is being held, one that sends no follow-up. */
  get chatAdapter(): ChatSessionController['adapter'] {
    return this.stopping ? this.#stoppingAdapter : this.adapter;
  }

  /**
   * Sends again what a refused resume kept, before the message the person has just typed. The
   * wiring holds every entry, so the resume is a turn of its own over a hidden row, as the attach
   * is, and needs no row of the person's to carry it. When what is owed leaves a question without an
   * answer, nothing is sent here: the message is that answer. A resume that is still refused leaves
   * the message unsent and says so, so the chat keeps what was typed.
   */
  async #repeatOwedResume(): Promise<void> {
    if (!this.#wiring.owesResume() || this.#wiring.owedResumeIncomplete()) return;
    await this.#sendHiddenTurn().catch(() => undefined);
    // A refusal is answered by reading the thread again, which decides what is still owed.
    await this.#attachment;
    if (this.#wiring.owesResume()) throw new Error(CHAT_COPY.answersNotApplied);
    // The resume may have succeeded without a terminal snapshot. Re-read the authoritative
    // transcript before admitting the new turn so an old action-required row cannot keep the
    // controller's ordinary pending-approval gate closed.
    if (!(await this.refresh())) throw new Error(CHAT_COPY.answersNotApplied);
  }

  /**
   * The row of the message that `error` kept from going out: an input to a run, a start the mount
   * turned away, or a start that got no answer. A resume and a hidden turn carry no message of the
   * person's, and a run that failed of itself is not a send that did.
   */
  #rowOfSendFailure(error: unknown, refusal: Refusal | undefined): string | undefined {
    const input = error instanceof Error ? this.#inputFailures.get(error) : undefined;
    if (input !== undefined) return input;
    if (refusal === undefined ? !(error instanceof TypeError) : refusal.resume) return undefined;
    const id =
      refusal?.opener ??
      this.conversation.ids.findLast((candidate) => {
        const message = this.conversation.messages[candidate];
        return message?.role === 'user' && message.metadata[FOLLOW_UP_METADATA_KEY] !== true;
      });
    const message = id === undefined ? undefined : this.conversation.messages[id];
    return message?.hidden === false && message.metadata['_deliveryStatus'] === 'failed'
      ? id
      : undefined;
  }

  /**
   * Retry on a message that reads not sent asks the thread first: an answer may have been lost on
   * its way back. A message the thread holds reads as sent and is not sent again, and one it could
   * not be asked about stays as it is, and its row says why (COR-3678). The row reads as not sent
   * until the thread answers, and a second press meanwhile does nothing.
   */
  async #retryMessage(
    messageId: string,
    retry: ChatSessionController['adapter']['retryMessage'],
  ): Promise<void> {
    const failed = (): boolean =>
      this.conversation.messages[messageId]?.metadata['_deliveryStatus'] === 'failed';
    if (this.#retrying.has(messageId)) return;
    if (!failed()) return retry?.(messageId);
    this.#retrying.add(messageId);
    this.uncheckedRetries.delete(messageId);
    let ids: readonly string[] | undefined;
    try {
      ids = await this.#wiring.storedIds(this.sessionId, this.#abort.signal);
    } catch {
      // Said below, on the row.
    } finally {
      this.#retrying.delete(messageId);
    }
    // Removed, being removed, or settled by something that happened meanwhile.
    if (this.#abort.signal.aborted || !failed() || this.#removing.has(messageId)) return;
    if (ids === undefined) {
      this.uncheckedRetries.add(messageId);
      return;
    }
    // The thread was read: what it holds is known of every row, and one removed while it could not
    // be read is read back onto the page.
    this.uncheckedRetries.clear();
    if (ids.some((id) => this.controller.isRemoved(id))) await this.#readForItsAnswer();
    if (!ids.includes(messageId)) {
      // The read may be behind a start the thread took since: a refusal of this one as repeated is
      // then asked of the thread before it is told.
      this.#followUpIds.add(messageId);
      await retry?.(messageId).catch((error: unknown) => {
        if (!this.#wasRefusedQuietly(error)) throw error;
      });
      return;
    }
    this.controller.markFollowUpsStored([messageId], ids);
    await this.#readForItsAnswer();
  }

  /**
   * After a turn: the thread is read again where a removed message may be in it, or where a run
   * may be going that nothing reads. A read that fails leaves it owed to the next turn's end.
   */
  #readForWhatIsOwed(): void {
    if (this.#removedUnread || this.#streamUnread) void this.refresh().catch(() => undefined);
  }

  /**
   * Reads the thread after a run failed while the page watched it (COR-3702). Only the run's record
   * says how the turn ended, and that line is what Retry is offered beside. The failure stays told
   * until the line says it, and is the line's from then on.
   */
  async #readAfterFailedRun(): Promise<void> {
    if (!this.#failedRunUnread) return;
    this.#failedRunUnread = false;
    if (this.#failedRunRead !== undefined && this.#failedRunRead.runId === this.#endedRun) return;
    this.#failedRunRead = { runId: this.#endedRun };
    const told = this.failure;
    const read = await this.refresh().catch(() => false);
    if (this.#abort.signal.aborted) return;
    if (!read && this.#opened && !this.streaming && !this.attaching) {
      await this.attach({ rereading: true });
    }
    if (told !== undefined && this.failure === told && this.#failedRun() !== undefined) {
      this.#failureOnLine = true;
    }
  }

  /** A message the thread turned out to hold: its answer, or the run writing one, may be missing. */
  async #readForItsAnswer(): Promise<void> {
    if (!this.streaming && !this.attaching) await this.refresh();
  }

  /** Reads the thread after a refused start, and tells of it only if the thread lacks its row. */
  async #readAfterRepeatedStart(opener: string, failure: string): Promise<void> {
    const read = this.#beginRead();
    const history = await this.#wiring
      .history(this.sessionId, this.#abort.signal)
      .catch(() => undefined);
    if (this.#abort.signal.aborted) return;
    if (history === undefined || !Object.hasOwn(history.messages, opener)) {
      this.failureWasTransport = false;
      this.failure = failure;
      if (this.conversation.messages[opener]?.metadata['_deliveryStatus'] === 'failed')
        this.#failureRow = opener;
      return;
    }
    this.#restoreHistory(history, read);
  }

  /**
   * After a turn, asks the thread about the follow-ups that still read as not sent: the run may
   * have taken one whose receipt was lost, or one sent while the page was not reading. Nothing
   * waits on the answer. It only marks and places rows the thread holds, and an answer that comes
   * after anything newer is dropped. A read that fails or never answers changes nothing; the next
   * turn's end, or the next read of the thread, asks again.
   */
  #readForUnsentFollowUps(): void {
    const unsent = this.conversation.ids.filter(
      (id) =>
        this.#followUpIds.has(id) &&
        this.conversation.messages[id]?.metadata['_deliveryStatus'] === 'failed',
    );
    if (unsent.length === 0 || this.#abort.signal.aborted) return;
    const historyToken = this.controller.captureHistoryToken();
    const historyGeneration = this.#historyGeneration;
    void this.#wiring.storedIds(this.sessionId, this.#abort.signal).then(
      (ids) => {
        if (
          this.#abort.signal.aborted ||
          this.streaming ||
          this.attaching ||
          !this.controller.isHistoryTokenCurrent(historyToken) ||
          this.#historyGeneration !== historyGeneration
        )
          return undefined;
        this.controller.markFollowUpsStored(unsent, ids);
        return undefined;
      },
      () => undefined,
    );
  }

  /**
   * Drops the rows that held answers the mount has taken. The run holds each answer as a row of its
   * own, and a typed row left beside it would show the answer twice and be sent to the agent again
   * by the next start.
   */
  #dropSettledAnswerRows(): void {
    const settled = this.#wiring.takeSettledAnswerRows();
    if (settled.length === 0) return;
    this.conversation = settled.reduce(
      (current, id) => (current.messages[id] === undefined ? current : removeMessage(current, id)),
      this.conversation,
    );
  }

  /** The schema of the question the answer row with `key` answered, when the page was shown it. */
  schemaOfAnswer = (key: string): Readonly<Record<string, unknown>> | undefined =>
    this.#questionSchemas.get(key);

  /**
   * Answers the question of `interruptId` with `value`, an answer given in the control its schema
   * drew (a choice, a number, a file's asset). It is held with the rest of what the run waits on,
   * like a typed answer, and when it is the last thing the run waits on the resume goes: it is a
   * turn of its own over a hidden row, as the attach is, since no row of the person's carries it.
   * Resolves `false` when the question is not waiting for an answer, the answers owed from a
   * refused resume could not be sent first, or the resume that carried the value was not applied:
   * the question is then asked again, with the reason in `failure`.
   */
  async answerQuestion(interruptId: string, value: unknown): Promise<boolean> {
    if (this.streaming || this.attaching || this.#abort.signal.aborted) return false;
    // The caller owns `value`, and this reads it after the awaits below.
    const answer = structuredClone(value);
    await this.#attachment;
    try {
      await this.#repeatOwedResume();
    } catch (error) {
      // The answer is not held on top of a resume that is still refused.
      this.failure = error instanceof Error ? error.message : String(error);
      return false;
    }
    // A turn that began while those finished would take the answer as a follow-up.
    if (this.streaming || this.#abort.signal.aborted) return false;
    // A deleted chat is not written to: the resume would start it again under the same identifier.
    if (this.#closed?.() === true) {
      this.failure = CHAT_COPY.gone.title;
      return false;
    }
    if (!this.#wiring.holdValue(interruptId, answer)) return false;
    if (this.humanRequests.length === 0 && this.approvals.length === 0) {
      this.#activeTurn = this.#sendHiddenTurn().catch(() => undefined);
      await this.#activeTurn;
      // A refusal is answered by reading the thread again, which decides what the run still waits on.
      await this.#attachment;
      // A value still held after the turn was not applied (a failed request, a refused or busy
      // thread). Nothing of the person's holds it, so it is let go and the control comes back with
      // the reason, rather than leaving a run parked with no question to answer.
      if (this.#wiring.releaseValue(interruptId)) {
        this.failure ??= CHAT_COPY.answerNotSent;
        return false;
      }
    }
    return true;
  }

  #answerWaitsForMore(): boolean {
    const waiting = this.humanRequests.length;
    if (this.streaming || waiting === 0) return false;
    return waiting > 1 || this.approvals.length > 0;
  }

  /**
   * A Stop before the mount answered a message's start. The message is not sent unless the mount
   * turns out to have taken it, so it reads as not sent until then.
   */
  #cutUnansweredStart(): void {
    const cut = this.#wiring.cutStart();
    if (cut === undefined) return;
    this.#followUpIds.add(cut.opener);
    this.openedTurns.add(cut.opener);
    this.controller.markUnsent(cut.opener);
    void cut.went.then((went) => {
      if (went && !this.#abort.signal.aborted) this.controller.markSent(cut.opener);
      return undefined;
    });
  }

  /**
   * Holds `message` as the answer to the next question when it cannot be the last thing a resume
   * waits for: another question still waits, or a tool approval does. The row is put in the
   * conversation as a sent one would be, and nothing is sent. Otherwise the controller sends it,
   * and the wiring finds the answer in it.
   */
  #holdsAsAnswer(message: MessageInput): boolean {
    if (!this.#answerWaitsForMore()) return false;
    const next = appendMessages(this.conversation, message);
    const rowId = next.ids.at(-1);
    if (rowId === undefined) return false;
    if (!this.controller.adoptHistory(next, this.controller.captureHistoryToken())) return false;
    return this.#wiring.holdAnswer(inputPayload(message), rowId);
  }

  #wasRefusedQuietly(error: unknown): boolean {
    return error instanceof Error && this.#refusedQuietly.has(error);
  }

  /** Ties the message Retry is sending again, whose row is drawn now, to the run it comes after. */
  #nameResend(): void {
    const runId = this.#resendAfter;
    this.#resendAfter = undefined;
    const id = runId === undefined ? undefined : this.#lastUserRowId();
    if (id !== undefined && runId !== undefined) this.#resends.set(id, runId);
  }

  /**
   * After the Bureau refused a message sent again, because the chat went on from the failed run or
   * was about to, takes the message's row off, since the chat holds the message already, and reads
   * how the chat went on (COR-3702).
   */
  #readAfterRefusedResend(): void {
    const id = this.#refusedResend;
    this.#refusedResend = undefined;
    const runId = id === undefined ? undefined : this.#resends.get(id);
    if (id === undefined || runId === undefined) return;
    this.#resends.delete(id);
    if (this.conversation.messages[id] !== undefined) {
      this.conversation = removeMessage(this.conversation, id);
    }
    // Once the refused turn has let go of the controller.
    queueMicrotask(() => {
      if (this.#abort.signal.aborted) return;
      this.#retryUnread = true;
      // The run that went on is not one this page started, so it has no ID for Stop until it is read.
      this.#startedRun = undefined;
      void this.#readAfterRetry(runId).then(({ found }) => {
        if (found === 'same' || found === 'unread') this.#tellRetryRead(found, runId);
        return undefined;
      });
    });
  }

  /**
   * After a resume the mount refused, reads what the thread is waiting on again, through the attach
   * the page makes when it opens. The entries still owed are kept and the others dropped, and a
   * question the page did not know is shown.
   */
  #readAgainAfterRefusal(): void {
    const refused = this.#refused ?? this.#wiring.takeRefusal();
    this.#refused = undefined;
    if (refused?.resume !== true || this.#abort.signal.aborted) return;
    void this.#readAgain();
  }

  /**
   * After a decision refused because nothing waits on the approval, reads the thread the Bureau
   * holds and what its run waits on, once the refused decision has let go of the controller.
   */
  async #readAfterRefusedDecision(): Promise<void> {
    await Promise.resolve();
    if (this.#abort.signal.aborted) return;
    // Nobody awaits this read (`void`), so a read that fails, or is cut off by leaving the page, is
    // not an unhandled rejection: the next read of the chat says what became of it.
    await this.refresh().catch(() => false);
  }

  async #readAgain(): Promise<boolean> {
    const reconnected = await this.attach({ rereading: true });
    this.#dropSettledAnswerRows();
    return reconnected;
  }

  #stampAnnouncedAssets(): void {
    const announced = this.#wiring.drainAssets();
    if (announced.length === 0) return;
    // On the rows the turn made, else the turn's last row: never on a reply of an earlier turn.
    this.conversation = withAnnouncements(this.conversation, announced, {
      owns: (id) => this.#wiring.ownsRow(id),
    });
  }

  /**
   * Reads the thread again and shows what the Bureau holds, replacing the rows on screen. A decision
   * made somewhere else (`/reviews`, a run's page, another tab) is written into the conversation by
   * the Bureau, and the rows here still show the approval as parked. A turn that is going, or a read
   * in progress, is left alone: it is the page's own.
   *
   * What the run waits on is not in the transcript, so it is read again the way the page reads it
   * when it opens (`attach`): a question answered elsewhere is no longer owed, and one the run still
   * waits on comes back. Without that, the person's next message would be sent as the answer to a
   * question the Bureau has settled, and the Bureau would refuse it.
   */
  async refresh(): Promise<boolean> {
    return (await this.#readThread()) === 'read';
  }

  /**
   * {@link refresh}, and why it read nothing: a turn or another read had the page (`superseded`),
   * or the thread could not be read in full (`unread`).
   */
  async #readThread(): Promise<'read' | 'superseded' | 'unread'> {
    // A new chat's thread is not kept until its first run begins: there is nothing to read yet.
    if (!this.#opened || this.#abort.signal.aborted) return 'unread';
    if (this.streaming || this.attaching) return 'superseded';
    // The messages alone do not say that the run of an accepted Retry goes on, and would show the
    // turn as one that ended with no answer (COR-3702). An attach reads the run first.
    if (this.#retryUnread) {
      await this.attach({ rereading: true });
      return this.#attachFailed ? 'unread' : 'read';
    }
    const readerGeneration = this.#retryGeneration;
    const read = this.#beginRead();
    const history = await this.#wiring.history(this.sessionId, this.#abort.signal);
    if (this.#abort.signal.aborted) return 'unread';
    if (readerGeneration !== this.#retryGeneration) return 'superseded';
    if (history === undefined) return 'unread';
    if (this.streaming || this.attaching) {
      this.#requestHistoryRepair();
      return 'superseded';
    }
    if (!this.#restoreHistory(history, read)) return 'superseded';
    await this.attach({ rereading: true });
    // A read that failed has not said what the run waits on, so the caller reads again.
    return this.#attachFailed ? 'unread' : 'read';
  }

  /**
   * Removes the last turn the person stopped, by its run, through the Bureau
   * (`bureau.contexts.discardturn`, COR-2437), then reads the thread again so the rows go. The
   * person's message stays. Resolves `false` when nothing was removed: the Bureau refused it, or it
   * could not be reached. A second call while one is in flight does nothing.
   */
  async discardTurn(runId: string): Promise<boolean> {
    if (
      this.#readOnly ||
      this.#closed?.() === true ||
      this.streaming ||
      this.attaching ||
      this.transportActive
    ) {
      return false;
    }
    if (this.discarding !== undefined) return false;
    // The command is kept for the next Discard only after the Bureau refused it outright
    // (`keepsCommandAfter`); after any other answer the next Discard is a new command.
    const earlier = this.#discardCommand;
    const commandId =
      earlier?.runId === runId ? earlier.commandId : `discard:${crypto.randomUUID()}`;
    this.#discardCommand = { runId, commandId };
    this.discarding = { runId, commandId };
    try {
      await discardContextTurn(
        { contextId: this.sessionId, commandId, runId },
        { signal: this.#abort.signal },
      );
      this.#discardCommand = undefined;
      await this.refresh();
      return true;
    } catch (error) {
      if (!keepsCommandAfter(error)) this.#discardCommand = undefined;
      return false;
    } finally {
      this.discarding = undefined;
    }
  }

  /**
   * Lets the last stopped turn go on, by its run, through the Bureau
   * (`bureau.contexts.resumeturn`, COR-2437): a continuation run starts on the thread with no
   * message from the person, and the page reads the thread again, which joins that run as it goes.
   * Resolves `false` when nothing was started: the Bureau refused it, or it could not be reached.
   * The command is kept for the next Continue only after the Bureau refused it outright
   * (`keepsCommandAfter`); after any other answer the next Continue is a new command.
   */
  async resumeTurn(runId: string): Promise<boolean> {
    if (
      this.#readOnly ||
      this.#closed?.() === true ||
      this.streaming ||
      this.attaching ||
      this.transportActive
    ) {
      return false;
    }
    if (this.resuming !== undefined || this.discarding !== undefined) return false;
    const earlier = this.#resumeCommand;
    const commandId =
      earlier?.runId === runId ? earlier.commandId : `resume:${crypto.randomUUID()}`;
    this.#resumeCommand = { runId, commandId };
    this.resuming = { runId, commandId };
    try {
      await resumeContextTurn(
        { contextId: this.sessionId, commandId, runId },
        { signal: this.#abort.signal },
      );
      this.#resumeCommand = undefined;
      await this.refresh();
      return true;
    } catch (error) {
      if (!keepsCommandAfter(error)) this.#resumeCommand = undefined;
      return false;
    } finally {
      this.resuming = undefined;
    }
  }

  /**
   * Replaces the latest ended answer through Bureau without starting an AG-UI/tool turn. Resolves
   * once the Bureau answered: the new answer is then read, and `regeneration` says so until it is on
   * screen. A press after that asks for another; {@link readAnswerAgain} only reads the one written.
   */
  async regenerateAnswer(messageId: string): Promise<void> {
    const previous = this.regeneration?.messageId === messageId ? this.regeneration : undefined;
    const written = previous?.status === 'reading' || previous?.status === 'unread';
    if (
      this.#readOnly ||
      this.#closed?.() === true ||
      this.streaming ||
      // The read of the last new answer looks for a run to join too, and may never be answered.
      (this.attaching && !written) ||
      this.transportActive
    )
      return;
    if (this.#regenerationPromise !== undefined) return this.#regenerationPromise;
    // One that failed is asked for under its own command, so the Bureau answers it once. One that
    // was written would only be given back.
    const commandId =
      previous === undefined || written ? `regenerate:${crypto.randomUUID()}` : previous.commandId;
    const asked = { messageId, commandId, replaced: wordsOf(this.conversation, messageId) ?? '' };
    this.regeneration = { ...asked, status: 'running' };
    const attempt = (async () => {
      try {
        await regenerateContext(
          { contextId: this.sessionId, commandId, messageId },
          { signal: this.#abort.signal },
        );
        if (this.#abort.signal.aborted) return;
        this.#regeneratedAt = this.#readSequence;
        void this.#readRegenerated({ ...asked, status: 'reading' });
      } catch (error) {
        if (this.#abort.signal.aborted || this.#closed?.() === true) return;
        this.regeneration = {
          ...asked,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();
    const settled = attempt.finally(() => {
      if (this.#regenerationPromise === settled) this.#regenerationPromise = undefined;
    });
    this.#regenerationPromise = settled;
    return settled;
  }

  /** Reads the new answer of `messageId` again, for a read that failed or is slow. Asks for no other. */
  readAnswerAgain(messageId: string): void {
    const written = this.regeneration;
    if (written?.messageId !== messageId) return;
    if (written.status !== 'reading' && written.status !== 'unread') return;
    if (this.#readOnly || this.#closed?.() === true) return;
    // A look for a run to join may never be answered, and the read would wait for it.
    if (this.attaching && !this.streaming) void this.attach({ rereading: true });
    void this.#readRegenerated({ ...written, status: 'reading', again: true });
  }

  /**
   * Reads the answer the Bureau has written, until any read that began after it was written is on
   * screen ({@link #settleRegenerated}). A read that a turn or another read took the page from is
   * made again once the page is free; one that failed is said, with a way to read again. The newest
   * call is the one that says so.
   */
  async #readRegenerated(reading: ChatRegenerationState): Promise<void> {
    this.regeneration = reading;
    const waits = () => this.regeneration === reading && !this.#abort.signal.aborted;
    while (waits()) {
      await this.#whenIdle();
      if (!waits()) return;
      const read = await this.#readThread().catch(() => 'unread' as const);
      if (!waits()) return;
      if (read !== 'superseded') this.regeneration = { ...reading, status: 'unread' };
    }
  }

  /**
   * Takes down what is said of a new answer once `restored`, which is going on the page, holds it: a
   * read that began after the Bureau wrote it does, whatever it says. A snapshot has no such order,
   * and of an answer said to have failed nobody knows when it was written, so there its words tell.
   */
  #settleRegenerated(restored: ConversationHistory, read: ThreadRead | undefined): void {
    const regeneration = this.regeneration;
    if (regeneration === undefined || regeneration.status === 'running') return;
    const words = wordsOf(restored, regeneration.messageId);
    const holds =
      read === undefined || regeneration.status === 'failed'
        ? words !== undefined && words !== regeneration.replaced
        : read.sequence > this.#regeneratedAt;
    if (holds) this.regeneration = undefined;
  }

  /** Begins a read of the thread: taken before it is asked for. */
  #beginRead(): ThreadRead {
    return {
      token: this.controller.captureHistoryToken(),
      generation: this.#historyGeneration,
      sequence: ++this.#readSequence,
    };
  }

  /** Resolves when no turn streams and no attach is out, or the page is gone. */
  #whenIdle(): Promise<void> {
    if (this.#abort.signal.aborted || (!this.streaming && !this.attaching)) {
      return Promise.resolve();
    }
    this.#idle ??= Promise.withResolvers<void>();
    return this.#idle.promise;
  }

  #settleIdle(): void {
    if (!this.#abort.signal.aborted && (this.streaming || this.attaching)) return;
    this.#idle?.resolve();
    this.#idle = undefined;
  }

  /**
   * Sends `content` as the person's next message, as if it had been typed in the composer. It waits
   * for the attach in progress, so it goes to the run the attach joins, or starts one when there is
   * none. A failure is shown on the row, which offers Retry, and in `failure`.
   */
  send(content: string): Promise<void> {
    if (this.#readOnly) return Promise.resolve();
    return this.adapter.sendMessage({ role: 'user', content }, []);
  }

  /**
   * Once a run whose stream broke is found over: says the run was not answered unless the thread
   * ends in a reply.
   */
  #tellDropIfUnanswered(): void {
    const dropped = this.#dropped;
    this.#dropped = false;
    // A run somebody stopped was not left unanswered. A failed run's own line does not stop this:
    // a page that draws that line with Retry leaves the failure unsaid above it.
    if (!dropped) return;
    const reason = failedStopReason(this.conversation);
    if (reason === undefined && hasStopLine(this.conversation)) return;
    const id = this.conversation.ids.findLast(
      (candidate) => this.conversation.messages[candidate]?.hidden === false,
    );
    const last = id === undefined ? undefined : this.conversation.messages[id];
    const replied = reason === undefined && last?.role === 'assistant' && last.content.length > 0;
    // A reply with no record of how its run ended may be whole or cut short, and says which of
    // those is not known.
    if (replied && !this.#recordUnread) return;
    // What broke the stream says nothing of the run.
    this.failure = replied
      ? CHAT_COPY.unknownEnding.reason
      : (reason ?? CHAT_COPY.stopReasons.failed);
    this.#failureHeading = replied ? CHAT_COPY.unknownEnding.title : undefined;
    this.#failureOnLine = reason !== undefined;
    this.#failureOutlivesTurn = reason === undefined;
    this.failureWasTransport = false;
  }

  /** Stops telling the person of the last failure. */
  dismissFailure(): void {
    this.failure = undefined;
    this.approvalNotice = undefined;
  }

  /**
   * Runs the last turn again. The Bureau starts a new run on the message the thread already has
   * (`bureau.contexts.resumeturn`, COR-3702), so the message stays where it is, once, and whatever
   * the failed run wrote stays before the answer (rows 20b and 20c). The command is named for the
   * failed run, so a second press, another tab, a press after an answer that was lost and one after
   * a reload are all the same command, which starts one run. After any answer but a refusal the page
   * reads the chat again and joins the run it finds.
   *
   * Only a refusal that says the turn cannot go on ({@link SENT_AGAIN_AFTER}), or an agent Bureau
   * does not run itself, has the message sent again, as a new turn after the failed attempt, which
   * stays on record, here and in the Bureau's thread, with its status line.
   * It never resumes a call the run was in the middle of: the agent decides again over a thread
   * that shows what happened, and a tool that may change things and was interrupted goes back
   * through its approval (row 20c), because the chat's "Allow for the rest of this chat" grant for
   * every tool `tools` classifies that way among the turn's unanswered calls is forgotten first
   * (`forgetContextGrants`), so a refund cannot be issued twice unasked. When the grant cannot be
   * forgotten, nothing is sent and the failure says so. A last message with files, or one that is
   * not plain text, is not offered again here (`canRetryTurn`).
   */
  async retryTurn(options: { readonly tools?: ReadonlyMap<string, ToolInfo> } = {}): Promise<void> {
    // A second Retry while the first is still asking the Bureau is the same retry, not a second
    // turn (COR-2725): it waits for the first to be prepared and sends nothing. The guard ends when
    // the turn is handed to `send`, so a run that parks or whose stream drops never holds it.
    if (this.#retryPreparation !== undefined) {
      await this.#retryPreparation;
      return;
    }
    // So is one after the Bureau accepted it, whose run could not be read yet: that is what it does.
    if (this.#retryUnread) {
      await this.reconnect();
      return;
    }
    // What an earlier Retry said is not said while this one asks.
    this.#retryUnchecked = undefined;
    if (this.failureOfRetry) this.failure = undefined;
    const preparation = this.#prepareRetry(options);
    this.#retryPreparation = preparation;
    this.retryPending = true;
    let resend: Resend | undefined;
    try {
      resend = await preparation;
    } finally {
      if (this.#retryPreparation === preparation) {
        this.#retryPreparation = undefined;
        this.retryPending = false;
      }
    }
    if (resend === undefined) return;
    this.#resendAfter = resend.afterRunId;
    return this.send(resend.text);
  }

  #retryPreparation: Promise<Resend | undefined> | undefined;

  /** The failed runs this page knows a Retry went on from, whose lines no longer say how a turn ended. */
  readonly #answeredRuns = new Set<string>();

  /** The run whose failure the last turn says, which is the one Retry answers for. */
  #failedRun(): string | undefined {
    const note = failedStopNoteId(this.conversation);
    return note === undefined ? undefined : stoppedRunIdOf(note);
  }

  /**
   * Asks the Bureau to answer the message the run `runId` failed on, and joins the run that does.
   * Resolves whether the message is to be sent again instead, which is so only after the Bureau
   * refused outright and nothing newer is on the thread: an unclear answer never sends it, since
   * the run it asked for may exist.
   */
  async #answerFailedRun(runId: string): Promise<boolean> {
    let refusedOutright = false;
    let accepted = false;
    let reason: string | undefined;
    try {
      const taken = await resumeContextTurn(
        { contextId: this.sessionId, commandId: `retry:${runId}`, runId },
        { signal: this.#abort.signal },
      );
      this.#noteRetried(runId);
      this.#acceptedRun = runId;
      this.#startedRun = taken.runId;
      accepted = true;
    } catch (error) {
      if (this.#abort.signal.aborted) return false;
      reason = forkRefusalReason(error);
      if (reason !== undefined && SENT_AGAIN_AFTER.has(reason)) return true;
      if (wireCodeOf(error) === 'UnsupportedCapability') return true;
      const missing = error instanceof HttpClientError ? error.data?.['resource'] : undefined;
      const lostRun = missing === 'run';
      if (isNotFound(error) && missing === 'agent') {
        this.#onAgentNotFound?.();
        this.#tellRetryFailure(CHAT_COPY.composer.agentWentAway, undefined);
        return false;
      }
      if (isNotFound(error) && !lostRun) {
        await this.#tellRetryNotFound(CHAT_COPY.stopLine.retryNotStarted);
        return false;
      }
      refusedOutright = lostRun || reason === 'not-latest-turn';
    }
    if (this.lastQuestionId === this.#retryRow) this.failure = undefined;
    this.#retryUnread = accepted;
    // The run itself may be what is going again, and then its line still says how the turn ends.
    const itsOwn = reason === 'turn-running' || reason === 'turn-recovering';
    const { found, atOnce } = await this.#readAfterRetry(runId, { accepted, itsOwn });
    if (accepted || found === 'left' || found === 'went-on') return false;
    if (found === 'same' && atOnce && refusedOutright) return true;
    if (reason === 'turn-recovering') this.#tellRetryFailure(CHAT_COPY.stopLine.retryWaits);
    else this.#tellRetryRead(found, runId);
    return false;
  }

  /**
   * Reads the chat for what became of the failed run `runId`: whether it `went-on`, still ends in
   * that failure (`same`), or could not be read, its last run's record included (`unread`). `left`
   * when the page is gone, or when Stop was pressed meanwhile: a read it cut short says nothing, and
   * Stop tells what became of the run. `atOnce` when the first read said it. That it went on is
   * noted, unless the Retry was `accepted`, which noted it, or the run found going may be the failed
   * one itself.
   */
  async #readAfterRetry(
    runId: string,
    { accepted = false, itsOwn = false }: { accepted?: boolean; itsOwn?: boolean } = {},
  ): Promise<{ readonly found: 'left' | 'went-on' | 'same' | 'unread'; readonly atOnce: boolean }> {
    const stops = this.#stopsWithoutStream;
    const left = () => this.#abort.signal.aborted || stops !== this.#stopsWithoutStream;
    const atOnce = await this.refresh().catch(() => false);
    if (left()) return { found: 'left', atOnce };
    let read = atOnce;
    if (!atOnce && !this.streaming && !this.attaching) {
      // A run may exist, so a read that failed is tried again like any other that finds a run going.
      const generation = this.#retryGeneration + 1;
      await this.attach({ rereading: true });
      if (left()) return { found: 'left', atOnce };
      read = !this.#attachFailed && this.#retryGeneration === generation;
    }
    if (read) this.#retryUnread = false;
    if (this.streaming || (read && this.#attachedRun)) {
      if (!accepted && !itsOwn) this.#noteWentOn(runId);
      return { found: 'went-on', atOnce };
    }
    if (read && this.#failedRun() !== runId) {
      if (!accepted) this.#noteWentOn(runId);
      return { found: 'went-on', atOnce };
    }
    // The run's record says why the thread still ends in this failure, so it has to have been read.
    return { found: read && !this.#recordUnread ? 'same' : 'unread', atOnce };
  }

  /** Says why a Retry started nothing: the chat was read and still ends in the failure, or was not. */
  #tellRetryRead(found: 'same' | 'unread', runId: string): void {
    if (found === 'same') {
      this.#tellRetryFailure(CHAT_COPY.stopLine.retryNotStarted);
      return;
    }
    this.#tellRetryFailure(CHAT_COPY.stopLine.retryUnknown, CHAT_COPY.stopLine.retryUnknownTitle);
    this.#retryUnchecked = runId;
  }

  /** Notes that a run went on from the failed run `runId`, whose line no longer says how the turn ended. */
  #noteWentOn(runId: string): void {
    this.#answeredRuns.add(runId);
    this.#noteRetried(runId);
    this.#setKeepingStopLines(this.conversation);
  }

  /** Once the thread is read, what became of a Retry that could not be checked is on it. */
  #settleUncheckedRetry(): void {
    const runId = this.#retryUnchecked;
    if (this.#recordUnread) return;
    this.#retryUnread = false;
    if (runId === undefined) return;
    this.#retryUnchecked = undefined;
    if (this.failureOfRetry) this.failure = undefined;
    if (this.#attachedRun || this.#failedRun() !== runId) this.#noteWentOn(runId);
  }

  /** What to send again, once the grants of interrupted calls are forgotten; `undefined` when nothing is sent. */
  async #prepareRetry(options: {
    readonly tools?: ReadonlyMap<string, ToolInfo>;
  }): Promise<Resend | undefined> {
    if (this.#readOnly) return undefined;
    const id = this.#lastUserRowId();
    const row = id === undefined ? undefined : this.conversation.messages[id];
    const text = row === undefined ? undefined : retryText(row);
    if (id === undefined || text === undefined) return undefined;
    this.#retryRow = id;
    const tools = this.interruptedCallsThatMayChange(options.tools);
    const failedRun = this.#failedRun();
    this.#retryAsks = failedRun !== undefined;
    if (failedRun !== undefined && !(await this.#answerFailedRun(failedRun))) return undefined;
    if (tools.length > 0) {
      try {
        await forgetContextGrants(
          { contextId: this.sessionId, tools },
          { signal: this.#abort.signal },
        );
      } catch (error) {
        if (this.#abort.signal.aborted) return undefined;
        if (isNotFound(error)) await this.#tellRetryNotFound(CHAT_COPY.stopLine.retryFailed);
        else this.#tellRetryFailure(CHAT_COPY.stopLine.retryFailed);
        return undefined;
      }
    }
    // A read that began meanwhile may join a run.
    while (this.attaching) await this.#attachment;
    // The chat went on while this waited: with a newer message, or with another run of the turn. The
    // old one would then be answered a second time, unasked.
    if (
      this.#abort.signal.aborted ||
      this.streaming ||
      this.#lastUserRowId() !== id ||
      this.#failedRun() !== failedRun
    ) {
      return undefined;
    }
    this.failure = undefined;
    return { text, afterRunId: failedRun };
  }

  /** Retries only an expired approval that belongs to the current final turn. */
  async retryExpiredApproval(
    toolCallId: string,
    options: {
      readonly tools?: ReadonlyMap<string, ToolInfo>;
      /** Durable review expiry can supersede a stale action deadline in the transcript. */
      readonly expiredAt?: number;
      /** The approval identity currently rendered by the chat, including its round. */
      readonly approvalKey?: string;
    } = {},
  ): Promise<void> {
    if (
      this.#readOnly ||
      this.streaming ||
      this.attaching ||
      this.transportActive ||
      this.#abort.signal.aborted
    ) {
      return;
    }
    const rows = this.conversation.ids
      .slice(lastTurnStart(this.conversation))
      .flatMap((rowId) => this.conversation.messages[rowId] ?? []);
    const pair = pairToolCallsWithResults(rows).findLast(({ call }) => call.id === toolCallId);
    const actionExpiresAt =
      pair?.result?.action?.type === 'approval' ? pair.result.action.expiresAt : undefined;
    if (pair === undefined || pair.result?.outcome !== 'action_required') {
      return;
    }
    const deadline =
      options.expiredAt ??
      (actionExpiresAt === undefined ? Number.NaN : Date.parse(actionExpiresAt));
    const now = this.clock.now();
    if (!Number.isFinite(deadline) || deadline > now) {
      return;
    }
    const changes = mayChange(options.tools?.get(pair.call.name)?.tier);
    const finalUserRowId = this.#lastUserRowId();
    const finalUserRow =
      finalUserRowId === undefined ? undefined : this.conversation.messages[finalUserRowId];
    const text = finalUserRow === undefined ? undefined : retryText(finalUserRow);
    const expectedAction = pair.result.action;
    if (expectedAction?.type !== 'approval') {
      return;
    }
    const expectedActionFingerprint = approvalActionFingerprint(expectedAction);
    const expectedCallFingerprint = approvalActionFingerprint(pair.call);
    const expectedResultRow = rows.find((row) => row.toolResult === pair.result);
    const expectedResultRowId = expectedResultRow?.id;
    const expectedRunId =
      expectedResultRowId === undefined
        ? undefined
        : parseStepRowIdentifier(expectedResultRowId)?.runId;
    const expectedRound = approvalRound(expectedResultRow);
    const expectedApprovalKey =
      expectedResultRowId === undefined || expectedRunId === undefined
        ? undefined
        : `approval:${expectedRunId}:${
            parseStepRowIdentifier(expectedResultRowId)?.callId ?? pair.result.callId
          }:${expectedResultRowId}:round:${expectedRound ?? 'unknown'}`;
    const expectedReviewId = this.approvals.find(({ result }) => result === pair.result)?.message
      .id;
    if (
      expectedActionFingerprint === undefined ||
      expectedCallFingerprint === undefined ||
      expectedResultRowId === undefined ||
      (options.approvalKey !== undefined && options.approvalKey !== expectedApprovalKey)
    )
      return;
    if (text === undefined) {
      return;
    }
    if (changes) {
      try {
        await forgetContextGrants(
          { contextId: this.sessionId, tools: [pair.call.name] },
          { signal: this.#abort.signal },
        );
      } catch (error) {
        if (this.#abort.signal.aborted) {
          return;
        }
        if (isNotFound(error)) this.#onNotFound?.();
        this.failure = CHAT_COPY.stopLine.askAgainFailed;
        return;
      }
    }
    // Replay the exact final user input only if the approval is still the one this operation read.
    // The result can be renewed in place while grant cleanup is awaiting the Bureau; its action
    // payload may be identical, so the row's Bureau round is part of this host-side fence.
    const latestRows = this.conversation.ids
      .slice(lastTurnStart(this.conversation))
      .flatMap((rowId) => this.conversation.messages[rowId] ?? []);
    const latestPair = pairToolCallsWithResults(latestRows).findLast(
      ({ call }) => call.id === toolCallId,
    );
    const latestResultRow = latestRows.find((row) => row.toolResult === latestPair?.result);
    const latestResultRowId = latestResultRow?.id;
    const latestRunId =
      latestResultRowId === undefined
        ? undefined
        : parseStepRowIdentifier(latestResultRowId)?.runId;
    const latestApprovalKey =
      latestResultRowId === undefined || latestRunId === undefined
        ? undefined
        : `approval:${latestRunId}:${
            parseStepRowIdentifier(latestResultRowId)?.callId ?? latestPair?.result?.callId
          }:${latestResultRowId}:round:${approvalRound(latestResultRow) ?? 'unknown'}`;
    const latestReviewId = this.approvals.find(({ result }) => result === latestPair?.result)
      ?.message.id;
    if (
      this.#lastUserRowId() !== finalUserRowId ||
      latestPair === undefined ||
      latestPair.result?.outcome !== 'action_required' ||
      latestPair.result.action?.type !== 'approval' ||
      latestResultRowId !== expectedResultRowId ||
      (expectedRunId !== undefined && latestRunId !== expectedRunId) ||
      (expectedReviewId !== undefined && latestReviewId !== expectedReviewId) ||
      (expectedApprovalKey !== undefined && latestApprovalKey !== expectedApprovalKey) ||
      approvalActionFingerprint(latestPair.call) !== expectedCallFingerprint ||
      approvalActionFingerprint(latestPair.result.action) !== expectedActionFingerprint ||
      approvalRound(latestResultRow) !== expectedRound
    ) {
      return;
    }
    const reconciled = this.controller.reconcileApprovalExpiry({
      toolCallId,
      expiresAt: new Date(deadline).toISOString(),
      expectedAction,
    });
    if (!reconciled) {
      return;
    }
    this.failure = undefined;
    await this.send(text);
  }

  /**
   * The names of the tools the last turn called that may change things (the catalog says so, or
   * says nothing) and that have no answer: the calls the run was interrupted on, which may have run
   * and which a retry must put back through their approval. A call that finished has its result on
   * record, which the agent reads when it decides again, so its grant stands.
   */
  interruptedCallsThatMayChange(tools: ReadonlyMap<string, ToolInfo> | undefined): string[] {
    const rows = this.conversation.ids
      .slice(lastTurnStart(this.conversation))
      .flatMap((rowId) => this.conversation.messages[rowId] ?? []);
    const names = pairToolCallsWithResults(rows)
      .filter((pair) => pair.result === undefined && mayChange(tools?.get(pair.call.name)?.tier))
      .map((pair) => pair.call.name);
    return [...new Set(names)];
  }

  /** Whether the last turn can be run again here: its message is plain text and nothing is going. */
  get canRetryTurn(): boolean {
    if (this.streaming || this.attaching) return false;
    const id = this.#lastUserRowId();
    const row = id === undefined ? undefined : this.conversation.messages[id];
    return row !== undefined && retryText(row) !== undefined;
  }

  /** Stops the native run while it is parked on an approval or question. */
  async stopParkedRun(): Promise<void> {
    if (this.streaming || this.stopping) return;
    await this.#stopWhileReconnecting();
  }

  /** The person's last message, which is the one Retry is about. */
  get lastQuestionId(): string | undefined {
    return this.#lastUserRowId();
  }

  #lastUserRowId(): string | undefined {
    return this.conversation.ids.findLast((rowId) => {
      const row = this.conversation.messages[rowId];
      return row !== undefined && row.role === 'user' && !row.hidden;
    });
  }

  /** Reopens an interrupted attach, preserving the last SSE cursor in the wiring. */
  async reconnect(): Promise<boolean> {
    if (this.#abort.signal.aborted) return false;
    const generation = ++this.#retryGeneration;
    this.#readerAbort?.abort();
    if (this.#retryTimer !== undefined) clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#setRetryFailures(0);
    this.failure = undefined;
    await this.#activeTurn;
    if (generation !== this.#retryGeneration || this.#abort.signal.aborted) return false;
    return this.attach({ rereading: true });
  }

  /** The tool approvals the conversation is waiting on. */
  get approvals() {
    return getUnresolvedToolApprovals(this.conversation);
  }

  /**
   * Joins the run the session has going, if it has one. The run's stream is read as a turn of the
   * controller, under a row the person never sees, so everything a turn does (streaming text,
   * follow-ups, approvals) works on a run the page did not start.
   */
  attach(options: { readonly rereading?: boolean } = {}): Promise<boolean> {
    if (this.#readOnly) return this.#readSharedHistory();
    // A removed message the thread holds comes back with a snapshot, not with what follows a cursor.
    if (this.#removedUnread) this.#wiring.forgetCursor();
    const attached = this.#attach(options.rereading === true);
    this.#attachment = attached.then(() => undefined);
    return attached;
  }

  async #readSharedHistory(): Promise<boolean> {
    const generation = ++this.#retryGeneration;
    try {
      const history = await this.#wiring.history(this.sessionId, this.#abort.signal);
      if (this.#abort.signal.aborted || generation !== this.#retryGeneration) return false;
      if (history === undefined) {
        this.historySettled = true;
        this.readFailed = true;
        this.failure = CHAT_COPY.load.errorDescription;
        this.#onSharedHistoryUnavailable?.();
        return false;
      }
      this.#restoreKeepingLocalInput(history, true);
      this.historySettled = true;
      this.readFailed = false;
      this.failure = undefined;
    } catch (error) {
      if (this.#abort.signal.aborted || generation !== this.#retryGeneration) return false;
      this.historySettled = true;
      this.readFailed = true;
      this.failure = error instanceof Error ? error.message : String(error);
      this.#scheduleReconnect(error);
    }
    return false;
  }

  /**
   * Whether the thread had a run to join. A thread that could not be read is the session's
   * failure, unless it is read again after a refusal: that one has a failure of its own to tell.
   */
  async #attach(rereading: boolean): Promise<boolean> {
    const generation = ++this.#retryGeneration;
    this.#recordUnread = false;
    this.#readerAbort?.abort();
    const readerAbort = new AbortController();
    this.#readerAbort = readerAbort;
    const signal = AbortSignal.any([this.#abort.signal, readerAbort.signal]);
    const read = this.#beginRead();
    this.attaching = true;
    this.#attachFailed = false;
    try {
      const restored = await this.#wiring.attach(this.sessionId, signal);
      if (generation !== this.#retryGeneration || signal.aborted) return false;
      if (restored === undefined) {
        // A new chat whose thread is not kept yet has no history to read, and the transcript on
        // screen is all there is.
        if (!this.#opened) {
          this.#attachedRun = false;
          return false;
        }
        // Nothing is going, so the transcript is what the Bureau holds of the thread.
        const historyRead = this.#beginRead();
        const history = await this.#wiring.history(this.sessionId, signal);
        if (generation !== this.#retryGeneration || signal.aborted) return false;
        if (history !== undefined) {
          this.#endAcceptedRun();
          if (!this.#restoreHistory(history, historyRead, true)) return false;
          this.disconnected = false;
        }
        // The Bureau answered: with the thread's rows, or with none for a thread it has no record of.
        this.historySettled = true;
        this.readFailed = false;
        this.#attachedRun = false;
        this.runDropped = false;
        this.#settleUncheckedRetry();
        this.#tellDropIfUnanswered();
        return false;
      }
      this.#endAcceptedRun();
      if (!this.#restoreHistory(restored, read)) return false;
      this.historySettled = true;
      this.readFailed = false;
      // A run was restored, so the Bureau holds the thread.
      this.#opened = true;
      this.disconnected = false;
      this.#attachedRun = true;
      this.#settleUncheckedRetry();
      this.#activeTurn = this.#sendHiddenTurn().catch(() => undefined);
      return true;
    } catch (error) {
      // The page opened on a session it could not read: it says so, and it is not an unhandled
      // rejection with an empty transcript.
      if (generation !== this.#retryGeneration || signal.aborted) return false;
      // The read has settled, though it failed: the page says so, as it always has, and does not
      // keep drawing the transcript as loading behind it.
      this.historySettled = true;
      this.readFailed = true;
      this.#attachFailed = true;
      if (isNotFound(error)) this.#onNotFound?.();
      if (!rereading) this.failure = error instanceof Error ? error.message : String(error);
      this.#scheduleReconnect(error);
      return false;
    } finally {
      if (this.#readerAbort === readerAbort) {
        this.attaching = false;
        if (this.#historyRepairPending) this.#requestHistoryRepair();
        this.#settleIdle();
      }
    }
  }

  /**
   * Starts a turn under a row the person never sees, which reads the run (an attach) or sends what
   * a refused resume still owes. The controller's hidden-turn entry point bypasses only the
   * ordinary new-turn approval gate; parked approval rows remain in the authoritative transcript
   * so attach and resume transport can preserve their identity (COR-1957).
   */
  #sendHiddenTurn(): Promise<void> {
    const carried = new Map(this.parkedApprovalRailIds);
    const carriedKeys = new Map(this.parkedApprovalKeys);
    for (const { message, result } of getUnresolvedToolApprovals(this.conversation)) {
      const parsed = parseStepRowIdentifier(message.id);
      if (parsed?.kind !== 'result') continue;
      const rawCallId = parsed.callId ?? result.callId;
      carried.set(result.callId, `approval:${parsed.runId}:${rawCallId}:call:${rawCallId}`);
      carriedKeys.set(
        result.callId,
        `approval:${parsed.runId}:${rawCallId}:${message.id}:round:${approvalRound(message) ?? 'unknown'}`,
      );
    }
    this.parkedApprovalRailIds = carried;
    this.parkedApprovalKeys = carriedKeys;
    return this.controller.sendHiddenMessage();
  }

  /** Replaces the transcript with the authoritative snapshot from the Bureau. */
  private restore(restored: ConversationHistory): void {
    // What the stream told this page about the run (a wakeup, a child run), and why an earlier
    // attempt stopped, are not in the Bureau's thread, so the rows that are still there keep them.
    this.#setKeepingStopLines(
      this.controller.settleDelivery(carryLiveNotes(this.conversation, restored)),
    );
    this.#historyGeneration += 1;
    this.#reconcileApprovalDeadlines();
  }

  /**
   * Keeps local input the server cannot report. A durable row always owns its message data.
   *
   * A follow-up the thread does not hold stays on the page while it is being sent or once it was
   * not sent, so its text is not lost and it can be sent again (COR-3678). After a read of a
   * thread with no run going (`runOver`), nothing will take it: it goes last, as not sent.
   */
  #restoreKeepingLocalInput(
    restored: ConversationHistory,
    streamingSnapshot: boolean,
    runOver = false,
    read?: ThreadRead,
  ): void {
    // A rejoin from a cursor answers with the page's own rows: nothing here is the Bureau's word.
    if (restored === this.conversation) {
      this.restore(restored);
      return;
    }
    this.#settleRegenerated(restored, read);
    // What the thread holds was sent, whatever mark a start once carried into it.
    restored = withoutDeliveryMarks(restored);
    // A snapshot's own events say what was taken, but a row the person removed is on it only
    // because the thread holds it.
    this.controller.markTaken(
      streamingSnapshot ? restored.ids.filter((id) => this.controller.isRemoved(id)) : restored.ids,
    );
    if (!streamingSnapshot) {
      this.uncheckedRetries.clear();
      this.#removedUnread = false;
      this.#streamUnread = false;
    }
    // Follow-ups the thread lacks once no run is going, which nothing will take.
    const abandoned: string[] = [];
    // The thread holds an input only once a step has taken it, so a follow-up a read of the thread
    // shows was taken, though the page may have missed the event that said so: it is not sent
    // again. A snapshot on a live stream is not such a read; its own events say what was taken.
    if (!streamingSnapshot) {
      this.controller.markFollowUpsDelivered(
        restored.ids.filter(
          (id) => this.conversation.messages[id]?.metadata[FOLLOW_UP_METADATA_KEY] === true,
        ),
      );
    }
    const before = new Map<string | undefined, string[]>();
    let nextDurableId: string | undefined;
    const carried = this.conversation.ids.toReversed().flatMap((id) => {
      const durable = Object.hasOwn(restored.messages, id) ? restored.messages[id] : undefined;
      if (durable !== undefined) nextDurableId = id;

      const local = this.conversation.messages[id];
      if (local?.role !== 'user') return [];
      const followUp = local.metadata[FOLLOW_UP_METADATA_KEY] === true;
      if (durable === undefined) {
        if (followUp) {
          if (!streamingSnapshot && local.metadata['_deliveryStatus'] === undefined) return [];
        } else {
          if (local.metadata['_deliveryStatus'] !== 'failed') return [];
          if (!streamingSnapshot && this.#wiring.holdsAnswerRow(id)) return [];
        }
        const unsent = followUp && runOver;
        if (unsent) abandoned.push(id);
        const anchor = unsent ? undefined : nextDurableId;
        const ids = before.get(anchor) ?? [];
        ids.push(id);
        before.set(anchor, ids);
        return [[id, local] as const];
      }
      if (!streamingSnapshot || !followUp || durable.role !== 'user') return [];

      // A snapshot can carry the row ahead of the input receipt. Keep only the controller's
      // local queue state until its receipt arrives, alongside the server's text and metadata.
      const metadata = {
        ...durable.metadata,
        [FOLLOW_UP_METADATA_KEY]: true,
        ...(local.metadata['_deliveryStatus'] === 'sending' ? { _deliveryStatus: 'sending' } : {}),
      };
      return [[id, { ...durable, metadata }] as const];
    });
    if (carried.length === 0) {
      this.restore(restored);
      return;
    }
    const restoredIds = restored.ids.flatMap((id) => [...(before.get(id)?.toReversed() ?? []), id]);
    this.restore({
      ...restored,
      ids: [...restoredIds, ...(before.get(undefined)?.toReversed() ?? [])],
      messages: { ...restored.messages, ...Object.fromEntries(carried) },
    });
    this.controller.abandonWaiting(abandoned);
  }

  /** Restores only a history read that still owns the transcript it began from. */
  #restoreHistory(restored: ConversationHistory, read: ThreadRead, runOver = false): boolean {
    if (
      !this.controller.isHistoryTokenCurrent(read.token) ||
      this.#historyGeneration !== read.generation
    ) {
      this.#requestHistoryRepair();
      return false;
    }
    this.#restoreKeepingLocalInput(restored, false, runOver, read);
    return true;
  }

  /** Coalesces a repair for a history read that lost its write or live-snapshot fence. */
  #requestHistoryRepair(): void {
    if (this.#abort.signal.aborted || !this.#opened) return;
    this.#historyRepairPending = true;
    if (this.streaming || this.attaching || this.#historyRepairQueued) return;
    this.#historyRepairQueued = true;
    queueMicrotask(() => {
      if (
        !this.#historyRepairPending ||
        this.streaming ||
        this.attaching ||
        this.#abort.signal.aborted
      ) {
        this.#historyRepairQueued = false;
        return;
      }
      this.#historyRepairPending = false;
      void this.refresh()
        .catch(() => undefined)
        .finally(() => {
          this.#historyRepairQueued = false;
          if (this.#historyRepairPending) this.#requestHistoryRepair();
        });
    });
  }

  /**
   * Imports each deadline the run's interrupts gave into the approval it is for (COR-2280), through
   * the controller, which writes only a deadline that changed and only onto the approval action the
   * transcript holds now: the action is read here, just before, so nothing older can land on it.
   * An approval that is no longer waiting, or a call the transcript does not hold, is left alone.
   */
  #reconcileApprovalDeadlines(): void {
    for (const { toolCallId, expiresAt } of this.#approvalDeadlines) {
      const row = findToolResultMessage(this.conversation, toolCallId, { includeHidden: true });
      const action = row?.toolResult?.action;
      if (action?.type !== 'approval') continue;
      this.controller.reconcileApprovalExpiry({ toolCallId, expiresAt, expectedAction: action });
    }
  }

  /** Every line this page was shown of why a run stopped, by its identity, at its row. */
  #stopLines: ReadonlyMap<string, HeldStopLine> = new Map();

  /**
   * Shows `next`, with the lines of why an earlier run stopped that it does not give, so the
   * status line of a failed attempt Retry kept stays on its row (B06, row 20b).
   */
  #setKeepingStopLines(next: ConversationHistory): void {
    this.#stopLines = holdStopLines(this.#stopLines, this.conversation);
    this.conversation = withHeldStopLines(this.#stopLines, next, this.#answeredRuns);
  }

  /** Counts the failed reads in a row, and says so to the composer's reconnect line. */
  #setRetryFailures(failures: number): void {
    this.#retryFailures = failures;
    this.reconnectAttempt = failures;
    if (failures === 0) this.reconnectSchedule = undefined;
    else this.lastReconnectAttempt = failures;
  }

  #giveUpReconnecting(): void {
    this.disconnected = true;
    this.reconnectAttempt = 0;
    this.reconnectSchedule = undefined;
  }

  #scheduleReconnect(error: unknown): void {
    if (this.#abort.signal.aborted) return;
    // A session that has given up is retried by the person, once per press: a `reconnect()` that
    // fails must not start the ladder again behind a page that still says it is disconnected.
    if (this.disconnected) return;
    if (error instanceof AgUiHttpError && [403, 404, 410].includes(error.status)) {
      this.#giveUpReconnecting();
      return;
    }
    this.#setRetryFailures(this.#retryFailures + 1);
    if (this.#retryFailures >= MAX_RECONNECT_ATTEMPTS) {
      this.#giveUpReconnecting();
      return;
    }
    if (this.#retryTimer !== undefined) clearTimeout(this.#retryTimer);
    const generation = ++this.#retryGeneration;
    const delay = Math.min(500 * 2 ** (this.#retryFailures - 1), 10_000);
    this.reconnectSchedule = {
      attempt: this.#retryFailures,
      attempts: RECONNECT_TRIES,
      wait: delay,
      nextTryAt: Date.now() + delay,
      runDropped: this.#attachedRun || this.reconnectSchedule?.runDropped === true,
    };
    // poll-reason: timer
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      void this.#retryAfter(generation);
    }, delay);
  }

  /**
   * A Stop while the page reconnects to a run whose stream dropped. Nothing is streaming, so the
   * controller has no turn to stop: the reconnect is retired (the scheduled one, and a read already
   * opening), so the page does not join the run again, and the run is cancelled through the route a
   * Stop on the live stream takes. The thread is then read as it is, which says why the run
   * stopped. So it is for the run a Retry started, which `resumeturn` named, while the page has not
   * read it (COR-3702). When the Bureau did not take the cancellation, or the page knows no run to
   * cancel because it never read one, the failure says so, and Reconnect shows what is going. A
   * press while another is being handled is the same Stop.
   */
  #stopWhileReconnecting(): Promise<void> {
    this.#stopPending ??= this.#stopWithoutStream().finally(() => {
      this.#stopPending = undefined;
    });
    return this.#stopPending;
  }

  #stopPending: Promise<void> | undefined;

  async #stopWithoutStream(): Promise<void> {
    const generation = ++this.#retryGeneration;
    this.#stopsWithoutStream += 1;
    const unread = this.#retryUnread ? this.#startedRun : undefined;
    this.#readerAbort?.abort();
    if (this.#retryTimer !== undefined) clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#setRetryFailures(0);
    this.stopping = true;
    try {
      // Without its ID, the run to stop is not one this page watched, so none of those is cancelled.
      const unknown = this.#retryUnread && unread === undefined;
      const cancelled = unknown ? undefined : await this.#wiring.cancelDroppedRun(unread);
      if (generation !== this.#retryGeneration || this.#abort.signal.aborted) return;
      // No run known to cancel (the page never read one before the reads failed) is no stop either.
      if (cancelled === undefined || cancelled === false) {
        this.#tellStopFailed();
        return;
      }
      const over = cancelled === true ? undefined : cancelled.over;
      this.#recordUnread = false;
      const read = this.#beginRead();
      if (over === undefined) this.#endStoppedRun();
      const history = await this.#wiring
        .history(this.sessionId, this.#abort.signal)
        .catch(() => undefined);
      if (generation !== this.#retryGeneration || this.#abort.signal.aborted) return;
      // The run was over before Stop, which then ended nothing: a newer message's run may go on
      // (COR-3742). It is told unless the thread says that none does.
      if (over !== undefined) {
        const going = this.#runGoing !== undefined && this.#runGoing !== over;
        if (history === undefined || this.#recordUnread || going) {
          if (history !== undefined) {
            if (unread !== undefined) this.#endAcceptedRun();
            this.#retryUnread = false;
            this.#restoreHistory(history, read);
          }
          // A run goes that this page does not read, or may, as after a stream that broke.
          this.runDropped = true;
          this.#tellStopFailed();
          return;
        }
        this.#endStoppedRun();
      }
      this.#retryUnread = false;
      if (history === undefined) {
        // The run is stopped, and the chat still shows the failure before it: Reconnect reads it.
        if (unread !== undefined) this.disconnected = true;
        return;
      }
      if (unread !== undefined) {
        this.#endAcceptedRun();
        this.disconnected = false;
      }
      this.#restoreHistory(history, read, true);
    } finally {
      this.stopping = false;
    }
  }

  /** The run a Stop without a stream was for is over, and nothing is left to say of it. */
  #endStoppedRun(): void {
    this.#attachedRun = false;
    this.runDropped = false;
    this.#dropped = false;
    this.failure = undefined;
  }

  /** Says that Stop stopped no run, with Reconnect to show what is going. */
  #tellStopFailed(): void {
    this.failure = CHAT_COPY.stopLine.stopFailed;
    this.#failureOfStop = true;
    this.#failureHeading = CHAT_COPY.stopLine.stopFailedTitle;
    this.disconnected = true;
  }

  async #retryAfter(generation: number): Promise<void> {
    if (generation !== this.#retryGeneration || this.#abort.signal.aborted) return;
    await this.#activeTurn;
    if (generation !== this.#retryGeneration || this.#abort.signal.aborted) return;
    await this.#readAgain();
  }

  dispose(): void {
    // Leaving the page is not a stop: the run is the Bureau's, and it goes on.
    this.#wiring.detach();
    this.#abort.abort();
    this.#settleIdle();
    this.#readerAbort?.abort();
    this.#retryGeneration += 1;
    if (this.#retryTimer !== undefined) clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.controller.dispose();
    this.turnCommands.dispose();
    void this.#wiring.discardAttach();
  }
}

/** The words of the message `id` in `history`, if it holds that message. */
function wordsOf(history: ConversationHistory, id: string): string | undefined {
  const row = Object.hasOwn(history.messages, id) ? history.messages[id] : undefined;
  return row === undefined ? undefined : messageText(row);
}

/** What a turn's message says when it is plain text, which is what a retry sends again; files are not repeated. */
function retryText(row: ConversationHistory['messages'][string]): string | undefined {
  return typeof row.content === 'string' && row.content.trim() !== '' ? row.content : undefined;
}
