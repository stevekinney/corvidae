/**
 * The wiring between `@lostgradient/chat`'s session controller and the Bureau's AG-UI mount
 * (`packages/bureau/src/http/ag-ui-mount.ts`): the transport that sends each turn, the hook that
 * answers an approval, and the attach to a run that is already going.
 *
 * A turn is one of three requests, and the controller does not say which:
 *
 * - **start** (`POST <mount>/agents/<agent>/run`): the whole thread, whose last new message is the
 *   user's. The mount skips the rows it already holds.
 * - **resume** (the same route, with `resume`): what follows an approval the user decided. The
 *   decision is recorded by {@link ChatRunWiring.resolveToolApproval} and sent by the next turn,
 *   which the controller starts once it has the decision. It carries the user turn that opened the
 *   run and never a follow-up row: a follow-up sent while the run was waiting must not stand in for
 *   the turn the run answers.
 * - **attach** (`GET <mount>/threads/<thread>/run`): a run the page did not start, such as one
 *   still going when it reloaded. {@link ChatRunWiring.attach} opens the stream and the next turn
 *   reads it.
 *
 * The AG-UI transport drops the interrupts that end a run, so the wiring reads them from the raw
 * events. A run that stops on a tool approval is shown to the chat as a result row parked on
 * `action_required`, which is what puts the approval in the conversation. A run that stops on a
 * question for the person (a `human-wait` interrupt) is told to the page
 * ({@link ChatRunWiringOptions.onHumanRequests}), and the person's next message is sent as the
 * answer: a resume, not a new run, because the run is parked and a new run would be refused as busy.
 *
 * A resume carries an answer to every interrupt the run ended on, and the mount refuses one that
 * leaves any unanswered. So the wiring holds what the person has answered so far (a decision on an
 * approval, the text typed for a question, in the order the questions came) and sends one resume
 * once every interrupt has an entry. A turn the controller starts before that point is held, and
 * sends nothing.
 *
 * A request is committed only once the mount has answered it. The first event of the response is
 * the answer, so a request that failed before one keeps what it carried (the decisions on
 * approvals, the run identifier) for the retry, which the mount recognises by that identifier. A
 * refusal of a resume is not an answer to it either: the one-event `RUN_ERROR` with no run's
 * identifier keeps the entries, and the page reads again what is still pending
 * ({@link ChatRunWiring.attach}), which drops the entries whose interrupt is gone.
 *
 * A Stop before the response's first event does not abort the request: the run exists from the
 * moment the mount admits the request, and only its first event names it. The wiring reads to that
 * event, then cancels the run it names, or cancels nothing for a refusal.
 */
import {
  EventType,
  type Interrupt,
  type MessagesSnapshotEvent,
  type ResumeEntry,
  type RunAgentInput,
} from '@ag-ui/core';
import { EventSchemas } from '@ag-ui/core/schemas';
import {
  clearMessageDeliveryStatus,
  createConversationHistory,
  findToolResultMessage,
  mapAGUIEventsToChatStream,
  removeMessage,
  replaceToolResult,
  type ChatAttachment,
  type ChatSessionRequest,
  type ChatSessionTransport,
  type ChatStreamEvent,
  type ConversationHistory,
  type ToolResult,
} from '@lostgradient/chat';
import type { ApprovalResolution } from '@lostgradient/cinder';
import { HttpClientError } from '@lostgradient/weft/client';
import { agUiConversationAdapter, mergeAGUIMessages } from 'conversationalist';

import {
  ASSET_FILE_PROVIDER,
  ASSET_PART_EVENT_NAME,
  ASSET_PARTS_METADATA_KEY,
  type AssetPartReference,
} from '~/src/lib/bureau-assets.ts';
import { BUREAU_PATH, getThreadMessages, type Fetcher } from '~/src/lib/bureau-client.ts';
import type { BureauClock } from '~/src/lib/bureau-clock.ts';
import { getLastRun, getTask, listChildRuns, type TaskView } from '~/src/lib/bureau-tasks.ts';
import { accountingOf } from '~/src/lib/format/cost.ts';
import { acknowledgeEvent, readEvents } from './ag-ui-events.ts';
import {
  FOLLOW_UP_METADATA_KEY,
  hasLiveCodexChild,
  INPUTS_DELIVERED_EVENT_NAME,
  noteAnnouncementKey,
  noteAnnouncementOf,
  placeEventNotes,
  taskNoteAnnouncements,
  TOOL_GRANT_SETTLED_EVENT_NAME,
  withEventNotes,
  withStopReason,
  withStoredMemoryNotes,
  type NoteAnnouncement,
  type Placement,
} from './event-notes.ts';
import { ResumableMapper } from './resumable-mapper.ts';
import { DEFAULT_DENIAL, DENIED_CODE } from './tool-activity.ts';
import { withoutImportTimes } from './unrecorded-times.ts';

/** The AG-UI mount's path, under the Bureau's. */
export const AG_UI_PATH = `${BUREAU_PATH}/ag-ui`;

/** Whether `event` is a valid `MESSAGES_SNAPSHOT`. */
function isMessagesSnapshot(event: unknown): event is MessagesSnapshotEvent {
  const parsed = EventSchemas.safeParse(event);
  return parsed.success && parsed.data.type === EventType.MESSAGES_SNAPSHOT;
}

/**
 * The key of a start's `forwardedProps` that names the failed run its message is sent again after:
 * the Bureau's (`packages/bureau/src/http/ag-ui-vocabulary.ts`), restated as the event names are.
 */
const AFTER_RUN_FORWARDED_PROP = 'bureau.afterRunId';
/** The Bureau's refusal of such a start when the thread has a later run. */
export const THREAD_ADVANCED = 'THREAD_ADVANCED';

/**
 * What came of a cancellation: whether the Bureau took it, or the run that was `over` before it,
 * which the mount accepts too and which stopped nothing.
 */
type CancelAnswer = boolean | { readonly over: string };

/** The mount says `aborting` of a run it stops, and of a run that had ended how it did. */
async function cancelAnswerOf(runId: string, response: Response): Promise<CancelAnswer> {
  if (!response.ok) return false;
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    // An answer that cannot be read still says that the cancellation was taken.
    return true;
  }
  const status = isRecord(answer) ? answer['status'] : undefined;
  return typeof status !== 'string' || status === 'aborting' ? true : { over: runId };
}

/** A request the mount turned away at the door, as its `RUN_ERROR` says it. */
export type Refusal = {
  /** The mount's code (`THREAD_BUSY`, `RUN_FAILED`, ...), when it sent one. */
  readonly code: string | undefined;
  readonly message: string;
  /** Whether the request that was refused was a resume, which carried what the person had answered. */
  readonly resume: boolean;
  /**
   * Whether the mount only found the thread busy: the thread's lease is held, or an earlier attempt
   * at this very resume is still being applied. Nothing is wrong with the request, and the next send
   * repeats it. Every other refusal is a failure to be told.
   */
  readonly busy: boolean;
  /** The row a refused start was to open its turn with, unless an earlier start was admitted with it. */
  readonly opener?: string | undefined;
};

/**
 * The refusals of a resume that say an attempt is still going (`ag-ui-resume.ts`: "An earlier
 * attempt at this resume is still being applied; try again shortly", "Another attempt at this
 * resume is in progress; try again", "This resume lost its lease to another attempt before it
 * finished; try again"). The mount sends them as `RUN_FAILED`, as it does the refusals of an
 * attempt that failed ("The answers could not be applied; answer the interrupts again", "...send a
 * new message to continue the thread"), which are told to the person. They differ by their words.
 */
const ATTEMPT_STILL_GOING = /\b(?:attempt|resume)\b[^.]*\btry again\b/i;

function isBusyRefusal(code: string | undefined, message: string): boolean {
  return code === 'THREAD_BUSY' || (code === 'RUN_FAILED' && ATTEMPT_STILL_GOING.test(message));
}

/** A question a run is waiting on a person to answer. */
export type HumanRequest = {
  /** The interrupt the answer resolves. */
  readonly interruptId: string;
  /** What the agent asked, or nothing when it said no more than that it is waiting. */
  readonly message: string;
  /**
   * The JSON Schema the answer must satisfy, which says how the question is drawn (`ChatQuestion`).
   * Absent when the interrupt carries none: the generic resume schema takes any answer, so the
   * question is free text.
   */
  readonly schema?: Readonly<Record<string, unknown>>;
};

/**
 * What a run's terminal event reports it used, as the Bureau sends it (`usage` on `RUN_FINISHED`).
 * Each count is present only when the event carried it; none is worked out from another.
 */
export type RunUsage = {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  /**
   * What the run cost in US dollars (COR-2525), present only when the Bureau priced the run: a run
   * with no priced request sends `null`, which is no cost here, never `0`.
   */
  readonly costUsd?: number;
  /**
   * How the Bureau's record of the run worked that cost out, whether some of it is known to be
   * missing, who the run billed, and whether a count was not stated (COR-3266). Each is present only
   * when the event carried it.
   */
  readonly costBasis?: RecordedUsage['costBasis'];
  readonly costIncomplete?: true;
  readonly billing?: RecordedUsage['billing'];
  readonly tokensUnstated?: true;
};

type RecordedUsage = NonNullable<TaskView['usage']>;

/**
 * A tool approval the run waits on, and when it stops being answerable, as the Bureau's interrupt
 * gave it (COR-2280): the earlier of its action's deadline and its signed binding's.
 */
export type ApprovalDeadline = {
  /** The call the approval is for. */
  readonly toolCallId: string;
  /** The deadline, as the interrupt's ISO `expiresAt`. */
  readonly expiresAt: string;
};

/**
 * A decision refused because no approval is waiting for the call: it was decided on another page,
 * it expired, or its run stopped. Nothing was sent; the page reads the chat again to learn which
 * (COR-2438).
 */
export class ApprovalNotWaitingError extends Error {
  readonly toolCallId: string;

  constructor(toolCallId: string) {
    super('No approval is waiting for this tool call.');
    this.name = 'ApprovalNotWaitingError';
    this.toolCallId = toolCallId;
  }
}

export type ChatRunWiringOptions = {
  /**
   * Told the deadlines of the tool approvals a run ended on, each time what the run waits on is
   * read (COR-2280), and none when a run begins. A conversation the Bureau stored holds the action
   * the tool asked with, which can lack a deadline only the signed binding set; these are what
   * the page imports into it.
   */
  readonly onApprovalDeadlines?: (deadlines: readonly ApprovalDeadline[]) => void;
  /**
   * Told the calls whose tool approval the run waits on, each time what the run waits on is read:
   * when a run ends, and when the page attaches to a thread with nothing waiting. A call parked on
   * an approval that is not among them is not waiting on anyone (COR-2438).
   */
  readonly onWaitingApprovals?: (toolCallIds: ReadonlySet<string>) => void;
  readonly onFrame?: () => void;
  /** Told that a stream ended: whether it was a refusal, and which run ended, when the stream named it. */
  readonly onTerminal?: (refused: boolean, runId: string | undefined) => void;
  /**
   * Told what a run's `RUN_FINISHED` reported it used, with the run's Bureau identifier (the one
   * `bureau.tasks.inspect` takes). Not told for a run whose event carries no count.
   */
  readonly onUsage?: (runId: string, usage: RunUsage) => void;
  readonly onSnapshot?: (history: ConversationHistory) => void;
  /**
   * The conversation on screen. A run that follows an approval shows its tool call again, and a
   * run attached to shows the thread it restores, for a client that did not watch them happen; the
   * calls the conversation holds when the stream's first event arrives are not added a second time.
   */
  readonly conversation: () => ConversationHistory;
  /** The agent a start request names. Read per request: it is the session's agent. */
  readonly agentName: () => string;
  /** Replaces `fetch`, for tests. */
  readonly fetch?: Fetcher;
  /** Reads the redacted transcript projection for a shared reader. */
  readonly sharedRead?: boolean;
  /**
   * Told when a run this page started has begun (its `RUN_STARTED` arrived). A run attached to
   * began elsewhere and does not call it.
   */
  readonly onRunStarted?: () => void;
  /** A read of the thread could not read its last run's record, so how that run ended is unknown. */
  readonly onRunRecordUnread?: () => void;
  /** Told the thread's last run, when a read of the thread read its record; `undefined` when it has none. */
  readonly onLastRun?: (run: TaskView | undefined) => void;
  /** Whether a request still carries this message, so nothing says yet that it was sent. */
  readonly isCarried?: (messageId: string) => boolean;
  /** A stream an attach opened is let go of unread, so the run it follows is not being read. */
  readonly onStreamUnread?: () => void;
  /** Whether the person has pressed Remove on this message and it is still being asked. */
  readonly beingRemoved?: (messageId: string) => boolean;
  /** The failed run after which the message `messageId` is sent again, when it is (COR-3702). */
  readonly sentAgainAfter?: (messageId: string) => string | undefined;
  /** A start is about to carry these messages: its own, and any not sent before. */
  readonly onStartCarries?: (messageIds: readonly string[]) => void;
  /** The mount took a start, so the thread holds every message of the person's it carried. */
  readonly onStartTaken?: (messageIds: readonly string[]) => void;
  /** A start announced by `onStartCarries` was refused or ended with no answer. */
  readonly onStartEnded?: (messageIds: readonly string[]) => void;
  /**
   * Told what the run is waiting on a person to answer: the questions a run ended on that have no
   * answer held yet, and none when a run begins. The person's next message answers the first of
   * them.
   */
  readonly onHumanRequests?: (requests: readonly HumanRequest[]) => void;
  /**
   * Told, once for each approval, when the Bureau reports that a grant the person asked for
   * (Allow for the rest of this chat) did not loosen the tool: the tool will ask again. The
   * grant was stored when `remembered` is true, and not stored when it is false. A repeat of the
   * announcement, as a retried resume sends, does not tell again.
   */
  readonly onGrantNotLoosened?: (notice: GrantNotLoosened) => void;
  /**
   * Told when the Bureau announces that the run's step took follow-ups the page sent
   * (`bureau.inputs-delivered`), with the ids they were sent under: from then on they are sent
   * messages, and can no longer be removed.
   */
  readonly onInputsDelivered?: (inputIds: readonly string[]) => void;
  /**
   * The Bureau's clock as the page reads it: every event a run's stream carries is shown to it,
   * because the Bureau stamps each with its own time (`bureau-clock.ts`).
   */
  readonly clock?: BureauClock;
  /**
   * Told when a call this page watched begin started: its `TOOL_CALL_START`, with the Bureau's
   * time on it. A call the conversation already held (one replayed after an approval) is not told.
   */
  readonly onCallStarted?: (callId: string, at: number) => void;
  /**
   * Told when a call this page watched answered: its `TOOL_CALL_RESULT`, with the Bureau's time
   * on it. Its row is written on the page until the run's snapshot brings the Bureau's.
   */
  readonly onCallSettled?: (callId: string, at: number) => void;
  /**
   * Told when a run ended, with the Bureau's time it ended at: a stream's `RUN_FINISHED` or
   * `RUN_ERROR`, or, for a thread read again, its last run's record when that run failed or was
   * stopped. A call the run left without an answer was interrupted then.
   */
  readonly onRunStopped?: (at: number) => void;
};

/** What the page is told when a grant the person asked for did not loosen the tool. */
export type GrantNotLoosened = {
  readonly interruptId: string;
  readonly toolName: string;
  readonly remembered: boolean;
};

/**
 * The notice a `bureau.tool-grant-settled` announcement makes, or `undefined` for any other event
 * and for a grant that loosened the tool.
 */
export function grantNotLoosenedOf(event: unknown): GrantNotLoosened | undefined {
  if (!isRecord(event) || event['type'] !== 'CUSTOM') return undefined;
  if (event['name'] !== TOOL_GRANT_SETTLED_EVENT_NAME) return undefined;
  const value = event['value'];
  if (!isRecord(value) || value['loosened'] !== false) return undefined;
  const { interruptId, toolName, remembered } = value;
  if (typeof interruptId !== 'string' || typeof toolName !== 'string') return undefined;
  if (typeof remembered !== 'boolean') return undefined;
  return { interruptId, toolName, remembered };
}

/**
 * The ids of the follow-ups a `bureau.inputs-delivered` announcement says the run's step took, or
 * `undefined` for any other event and for one that names none.
 */
export function inputsDeliveredOf(event: unknown): readonly string[] | undefined {
  if (!isRecord(event) || event['type'] !== 'CUSTOM') return undefined;
  if (event['name'] !== INPUTS_DELIVERED_EVENT_NAME) return undefined;
  const value = event['value'];
  if (!isRecord(value) || !Array.isArray(value['inputIds'])) return undefined;
  const ids = value['inputIds'].filter((id): id is string => typeof id === 'string' && id !== '');
  return ids.length === 0 ? undefined : ids;
}

export type ChatRunWiring = {
  readonly transport: ChatSessionTransport;
  /**
   * Records the user's decision on a tool approval, for the turn the controller starts next, and
   * answers with the result row that takes the approval's place in the transcript.
   */
  resolveToolApproval(toolCallId: string, resolution: ApprovalResolution): Promise<ToolResult>;
  /**
   * Opens the run `threadId` has going, or waiting on an approval, for the next turn to read.
   * Resolves the thread as the stream's snapshot gave it, or `undefined` when the thread has
   * nothing to attach to, and then opens nothing.
   */
  attach(threadId: string, signal?: AbortSignal): Promise<ConversationHistory | undefined>;
  /**
   * The thread's conversation as the Bureau holds it, run or no run, or `undefined` when the
   * Bureau has no such thread. It is how a finished session's transcript comes back. The caller
   * replaces the transcript with it, so the live cursor, which continues the transcript it replaces,
   * is forgotten: the next attach opens on the thread's snapshot.
   */
  history(threadId: string, signal?: AbortSignal): Promise<ConversationHistory | undefined>;
  /**
   * The ids of the thread's rows in the thread's own order, and nothing else: unlike `history`,
   * it replaces no transcript, so it leaves the cursor and what the page says of the run alone.
   * Rejects when the thread cannot be read.
   */
  storedIds(threadId: string, signal?: AbortSignal): Promise<readonly string[]>;
  /**
   * For a Stop: the message whose start the mount has not answered, if there is one. A start not
   * yet issued is never issued. `went` settles to whether the mount took one that was.
   */
  cutStart(): { readonly opener: string; readonly went: Promise<boolean> } | undefined;
  /** Makes the next attach ask for the thread as a snapshot, not for what follows a cursor. */
  forgetCursor(): void;
  /** Drops an attach that was opened and never read. */
  discardAttach(): Promise<void>;
  /**
   * Cancels the run whose stream dropped before it showed the run's end, which goes on on the
   * server while the page reconnects: a Stop while reconnecting, through the same route a Stop on
   * the live stream takes. Resolves once the run has ended, with what came of the cancellation, or
   * `undefined` when no stream left a run going.
   *
   * `unread` names a run the page knows was started and has not read, which is then the one to
   * cancel. A cancellation the Bureau did not take, or whose answer was lost, resolves at once: the
   * run may go on for long, and the person is to hear of it while Stop can still be pressed again.
   */
  cancelDroppedRun(unread?: string): Promise<CancelAnswer | undefined>;
  /**
   * Leaves the run it is reading going when the page's own signal ends, as it does when the person
   * leaves the chat. Without it the end of the signal is a Stop, which cancels the Bureau's run.
   */
  detach(): void;
  /**
   * Holds the person's answer, the text of the row `rowId`, to the first question still waiting,
   * for the resume that answers every interrupt. Answers the question as `false` when none waits.
   */
  holdAnswer(text: string, rowId: string): boolean;
  /**
   * Holds `value`, an answer to the question of `interruptId` that was given in the control the
   * question's schema drew, for the same resume. No row of the conversation holds it. Answers
   * `false` when that question is not waiting on an answer.
   */
  holdValue(interruptId: string, value: unknown): boolean;
  /**
   * Lets go of the value `holdValue` held for `interruptId` when the resume that carried it was not
   * applied, so the question is offered again. `false` when no such value is held (the resume was
   * applied, or the thread no longer waits on the question). A typed answer is not released: its
   * row holds it.
   */
  releaseValue(interruptId: string): boolean;
  /**
   * What the last turn was refused with, once: the one-event `RUN_ERROR` a mount answers a request
   * with that it did not admit, which carries no run's identifier. Nothing for a turn that was not
   * refused. The page reads the thread again after a refused resume.
   */
  takeRefusal(): Refusal | undefined;
  /**
   * Whether a refused resume still owes the mount what it carried, which the next send repeats
   * before anything new is sent.
   */
  owesResume(): boolean;
  /**
   * Whether what a refused resume still owes leaves an interrupt without an entry, so the person's
   * next message is the missing answer and completes it. When it is complete, the resume is sent as
   * a turn of its own, from the entries held, before anything new.
   */
  owedResumeIncomplete(): boolean;
  /** Whether a local row's input belongs to a held answer rather than a standalone message. */
  holdsAnswerRow(rowId: string): boolean;
  /**
   * The rows holding answers that no resume owes any longer, once: the mount took them, or the
   * question they answered is gone. The run holds each answer as a row of its own, so the typed
   * rows are dropped from the conversation, and no later start sends one a second time.
   */
  takeSettledAnswerRows(): readonly string[];
  /**
   * The assets the last turn announced that no terminal frame stamped on a row: a turn that ended
   * in an error or a stop carries no history to stamp them on. Answers them once, and the caller
   * puts them on the rows with {@link withAnnouncements}.
   */
  drainAssets(): readonly Announced[];
  /**
   * Whether the last turn made the row `id`, as opposed to the page holding it when the turn began.
   * The announcements {@link drainAssets} answers go on the turn's own rows.
   */
  ownsRow(id: string): boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The interrupts a `RUN_FINISHED` event carries, or none for any other event. */
function interruptsOf(event: unknown): Interrupt[] | undefined {
  if (!isRecord(event) || event['type'] !== 'RUN_FINISHED') return undefined;
  const outcome = event['outcome'];
  if (!isRecord(outcome) || outcome['type'] !== 'interrupt') return [];
  const interrupts = outcome['interrupts'];
  if (!Array.isArray(interrupts)) return [];
  return interrupts.filter(
    (entry): entry is Interrupt => isRecord(entry) && typeof entry['id'] === 'string',
  );
}

/** The key every event's `metadata` carries the Bureau's own fields under (`ag-ui-vocabulary.ts`). */
const BUREAU_METADATA_KEY = '@lostgradient/bureau';

/**
 * The round of an approval, as its interrupt shows it and a resume entry sends it back, under the
 * same key (`ag-ui-interrupts.ts`). A question has none.
 */
function roundOf(value: { readonly metadata?: unknown }): number | undefined {
  if (!isRecord(value.metadata)) return undefined;
  const fields = value.metadata[BUREAU_METADATA_KEY];
  return isRecord(fields) && typeof fields['round'] === 'number' ? fields['round'] : undefined;
}

/**
 * An entry that names the round of the approval the person decided, so the mount refuses it as
 * `REVIEW_ROUND_CHANGED` once the approval has been gated again (COR-1714).
 */
function onRoundOf(interrupt: Interrupt, entry: ResumeEntry): ResumeEntry {
  const round = roundOf(interrupt);
  return round === undefined ? entry : { ...entry, metadata: { [BUREAU_METADATA_KEY]: { round } } };
}

/**
 * The token counts a `RUN_FINISHED` event carries, or `undefined` for any other event and for one
 * that carries none. Only a count that is a finite number is kept; the entries are merged in order.
 * A run that reported nothing arrives as counts of zero (the Bureau fills them in), and a run that
 * called a model used at least one token, so counts that are all zero are no usage, not "0" tokens,
 * unless the event says a count was not stated (COR-3266): those are unknown, and kept.
 * The cost (`costUsd`, COR-2525) is kept when it is a finite, non-negative number and left out
 * when it is `null`, which is what a run with no priced request carries.
 */
export function usageOfTerminal(event: unknown): RunUsage | undefined {
  if (!isRecord(event) || event['type'] !== 'RUN_FINISHED' || !Array.isArray(event['usage'])) {
    return undefined;
  }
  const counts: { inputTokens?: number; outputTokens?: number; totalTokens?: number } = {};
  let costUsd: number | undefined;
  let accounting: Pick<RunUsage, 'costBasis' | 'costIncomplete' | 'billing' | 'tokensUnstated'> =
    {};
  for (const entry of event['usage'] as unknown[]) {
    if (!isRecord(entry)) continue;
    for (const key of ['inputTokens', 'outputTokens', 'totalTokens'] as const) {
      const value = entry[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) counts[key] = value;
    }
    const cost = entry['costUsd'];
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) costUsd = cost;
    // Where it ran is not a fact a reply's details say.
    const { runtime: _runtime, ...fields } = accountingOf(entry);
    accounting = { ...accounting, ...fields };
  }
  const used =
    accounting.tokensUnstated === true || Object.values(counts).some((count) => count > 0);
  if (!used && costUsd === undefined && accounting.costIncomplete !== true) return undefined;
  return {
    ...(used ? counts : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...accounting,
  };
}

/** The Bureau's own identifier for the run an event belongs to, which the cancel route takes. */
function nativeRunIdOf(event: unknown): string | undefined {
  if (!isRecord(event) || !isRecord(event['metadata'])) return undefined;
  const fields = event['metadata'][BUREAU_METADATA_KEY];
  return isRecord(fields) && typeof fields['runId'] === 'string' ? fields['runId'] : undefined;
}

/**
 * What a request was refused with, or `undefined` when `event` is not a refusal. A mount answers a
 * request it did not admit with one `RUN_ERROR` and nothing else, and no run's identifier: a
 * `RUN_ERROR` that ends a run carries the run's own.
 */
function refusalOf(event: unknown, resume: boolean): Refusal | undefined {
  if (!isRecord(event) || event['type'] !== 'RUN_ERROR' || nativeRunIdOf(event) !== undefined) {
    return undefined;
  }
  const code = event['code'];
  const message = event['message'];
  const refusedCode = typeof code === 'string' ? code : undefined;
  const refusedMessage = typeof message === 'string' ? message : '';
  return {
    code: refusedCode,
    message: refusedMessage,
    resume,
    busy: isBusyRefusal(refusedCode, refusedMessage),
  };
}

const CALL_EVENT_TYPES: ReadonlySet<unknown> = new Set([
  'TOOL_CALL_START',
  'TOOL_CALL_ARGS',
  'TOOL_CALL_END',
  'TOOL_CALL_CHUNK',
  'TOOL_CALL_RESULT',
]);

/** Whether `event` is about a tool call the conversation already holds. */
function isCallEventFor(event: unknown, held: ReadonlySet<string>): boolean {
  if (!isRecord(event) || !CALL_EVENT_TYPES.has(event['type'])) return false;
  const callId = event['toolCallId'];
  return typeof callId === 'string' && held.has(callId);
}

/**
 * The call a `TOOL_CALL_START` begins or a `TOOL_CALL_RESULT` answers, as `type` says, and the
 * Bureau's time on it; `undefined` for any other event.
 */
function callTimeOf(
  event: unknown,
  type: 'TOOL_CALL_START' | 'TOOL_CALL_RESULT',
): { readonly callId: string; readonly at: number } | undefined {
  if (!isRecord(event) || event['type'] !== type) return undefined;
  const callId = event['toolCallId'];
  const at = event['timestamp'];
  return typeof callId === 'string' && typeof at === 'number' && Number.isFinite(at)
    ? { callId, at }
    : undefined;
}

/** The identifiers of the tool calls a thread's snapshot holds. */
function snapshotCalls(snapshot: MessagesSnapshotEvent): ReadonlySet<string> {
  return new Set(
    snapshot.messages.flatMap((message) =>
      message.role === 'assistant' ? (message.toolCalls ?? []).map((call) => call.id) : [],
    ),
  );
}

/** The identifiers of the tool calls a conversation holds. */
function heldCalls(conversation: ConversationHistory): ReadonlySet<string> {
  return new Set(
    Object.values(conversation.messages).flatMap((message) =>
      message.toolCall === undefined ? [] : [message.toolCall.id],
    ),
  );
}

function isFollowUp(message: ConversationHistory['messages'][string] | undefined): boolean {
  return message?.metadata?.[FOLLOW_UP_METADATA_KEY] === true;
}

/**
 * The user turn that opened the run: the last user row that is not a follow-up, and not one of the
 * `ignored` rows (the answers typed to a run's questions). A follow-up row can come after it, and
 * the rows before it belong to turns that are over.
 */
export function openingTurn(
  conversation: ConversationHistory,
  ignored: ReadonlySet<string> = new Set(),
): ConversationHistory['messages'][string] | undefined {
  for (let index = conversation.ids.length - 1; index >= 0; index -= 1) {
    const message = conversation.messages[conversation.ids[index]!];
    if (message?.role === 'user' && !isFollowUp(message) && !ignored.has(message.id)) {
      return message;
    }
  }
  return undefined;
}

/** The conversation without the rows that are not the user's to see. */
function withoutHiddenRows(conversation: ConversationHistory): ConversationHistory {
  return conversation.ids.reduce(
    (current, id) => (conversation.messages[id]?.hidden ? removeMessage(current, id) : current),
    conversation,
  );
}

/**
 * The conversation without the follow-ups still being sent or marked as not sent. A start appends
 * the rows the thread lacks, so one left in would reach the thread along with another message,
 * carrying this page's mark that it was not there.
 */
function withoutUnsentFollowUps(conversation: ConversationHistory): ConversationHistory {
  return conversation.ids.reduce((current, id) => {
    const message = conversation.messages[id];
    return isFollowUp(message) && message?.metadata?.['_deliveryStatus'] !== undefined
      ? removeMessage(current, id)
      : current;
  }, conversation);
}

/** This page's marks of what was delivered are its own: a start records none of them (COR-3678). */
export function withoutDeliveryMarks(conversation: ConversationHistory): ConversationHistory {
  return conversation.ids.reduce(
    (current, id) =>
      conversation.messages[id]?.metadata?.['_deliveryStatus'] === undefined
        ? current
        : clearMessageDeliveryStatus(current, id),
    conversation,
  );
}

/** A conversation holding one row, so the AG-UI adapter can export just it. */
function onlyRow(
  conversation: ConversationHistory,
  message: ConversationHistory['messages'][string],
): ConversationHistory {
  return { ...conversation, ids: [message.id], messages: { [message.id]: message } };
}

/** Where the mount embeds a question's answer schema in the interrupt's response schema. */
const ANSWER_SCHEMA_BASE = '#/properties/answer';

/** Keywords whose value is one subschema (the mount's `SUBSCHEMA_KEYWORDS`). */
const SUBSCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  'items',
  'additionalProperties',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
  'unevaluatedItems',
  'unevaluatedProperties',
  'contentSchema',
]);
/** Keywords whose value is an array of subschemas (the mount's `SUBSCHEMA_LIST_KEYWORDS`). */
const SUBSCHEMA_LIST_KEYWORDS: ReadonlySet<string> = new Set([
  'allOf',
  'anyOf',
  'oneOf',
  'prefixItems',
]);
/** Keywords whose value maps a name the author chose to a subschema (the mount's `SUBSCHEMA_MAP_KEYWORDS`). */
const SUBSCHEMA_MAP_KEYWORDS: ReadonlySet<string> = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
]);

/**
 * `schema` with every local reference the mount rebased under {@link ANSWER_SCHEMA_BASE} moved
 * back, so the answer schema is a document of its own again: `#/properties/answer/$defs/x` is
 * `#/$defs/x` and `#/properties/answer` is `#`. It walks only where JSON Schema puts a subschema,
 * as the mount did when it rebased, so a `default`, `const`, `enum` or `examples` that holds such a
 * string is data and stays.
 */
function withReferencesRebasedToRoot(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  // Built with `fromEntries`, which defines each key, so a property named `__proto__` stays a key.
  return Object.fromEntries(
    Object.entries(schema).map(([key, entry]): [string, unknown] => {
      if (key === '$ref' && typeof entry === 'string') {
        if (entry === ANSWER_SCHEMA_BASE) return [key, '#'];
        if (entry.startsWith(`${ANSWER_SCHEMA_BASE}/`)) {
          return [key, `#${entry.slice(ANSWER_SCHEMA_BASE.length)}`];
        }
        return [key, entry];
      }
      if (SUBSCHEMA_KEYWORDS.has(key)) return [key, withReferencesRebasedToRoot(entry)];
      if (SUBSCHEMA_LIST_KEYWORDS.has(key) && Array.isArray(entry)) {
        return [key, (entry as unknown[]).map(withReferencesRebasedToRoot)];
      }
      if (SUBSCHEMA_MAP_KEYWORDS.has(key) && isRecord(entry)) {
        return [
          key,
          Object.fromEntries(
            Object.entries(entry).map(([name, child]) => [
              name,
              withReferencesRebasedToRoot(child),
            ]),
          ),
        ];
      }
      return [key, entry];
    }),
  );
}

/**
 * The schema a question's answer must satisfy: the `answer` property of the interrupt's response
 * schema (`responseSchemaFor` in the mount), with its references moved back to its own root. The
 * generic resume schema leaves `answer` as `{}`, which says nothing about the answer, so it is no
 * schema.
 */
function answerSchemaOf(interrupt: Interrupt): Record<string, unknown> | undefined {
  const properties: unknown = isRecord(interrupt.responseSchema)
    ? interrupt.responseSchema['properties']
    : undefined;
  const answer =
    isRecord(properties) && Object.hasOwn(properties, 'answer') ? properties['answer'] : undefined;
  if (!isRecord(answer) || Object.keys(answer).length === 0) return undefined;
  const rooted = withReferencesRebasedToRoot(answer);
  return isRecord(rooted) ? rooted : undefined;
}

/** The deadlines of the tool approvals among `interrupts` that carry one (COR-2280). */
function approvalDeadlinesOf(interrupts: readonly Interrupt[]): ApprovalDeadline[] {
  return interrupts.flatMap((interrupt) =>
    interrupt.reason === 'tool-approval' &&
    interrupt.toolCallId !== undefined &&
    interrupt.expiresAt !== undefined
      ? [{ toolCallId: interrupt.toolCallId, expiresAt: interrupt.expiresAt }]
      : [],
  );
}

/** The questions among `interrupts`, as the page shows them. */
function humanRequestsOf(interrupts: readonly Interrupt[]): HumanRequest[] {
  return interrupts
    .filter(
      (interrupt) =>
        interrupt.reason === 'human-wait' && !interrupt.id.startsWith('child-approval:'),
    )
    .map((interrupt) => {
      const schema = answerSchemaOf(interrupt);
      return {
        interruptId: interrupt.id,
        message: interrupt.message ?? '',
        ...(schema === undefined ? {} : { schema }),
      };
    });
}

/** The text of a message, which is what a question is answered with. */
function textOf(message: ConversationHistory['messages'][string]): string {
  if (typeof message.content === 'string') return message.content;
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

/** The result row an interrupt parks its tool call on, until the user decides. */
function approvalRow(interrupt: Interrupt, toolCallId: string): ToolResult {
  const detail =
    isRecord(interrupt.metadata) && isRecord(interrupt.metadata[BUREAU_METADATA_KEY])
      ? interrupt.metadata[BUREAU_METADATA_KEY]
      : {};
  const disclosure = detail as {
    readonly risk?: unknown;
    readonly irreversible?: unknown;
    readonly consequence?: unknown;
    readonly why?: unknown;
  };
  const { risk } = disclosure;
  return {
    callId: toolCallId,
    outcome: 'action_required',
    content: interrupt.message ?? 'This tool call needs your approval.',
    action: {
      type: 'approval',
      ...(interrupt.message === undefined ? {} : { message: interrupt.message }),
      // The risk the Bureau's own row carries, so the card reads the same live and reloaded.
      risk: risk === 'low' || risk === 'high' ? risk : 'medium',
      operation: { kind: 'other' },
      policyVersion: 'bureau',
      idempotencyKey: interrupt.id,
      ...(interrupt.expiresAt === undefined ? {} : { expiresAt: interrupt.expiresAt }),
      ...(typeof disclosure.irreversible === 'boolean'
        ? { irreversible: disclosure.irreversible }
        : {}),
      ...(typeof disclosure.consequence === 'string'
        ? { consequence: disclosure.consequence }
        : {}),
      ...(typeof disclosure.why === 'string' ? { why: disclosure.why } : {}),
    },
  };
}

/** A terminal conversation with each tool call that is waiting on the user parked on its approval. */
function withApprovalRows(
  conversation: ConversationHistory,
  interrupts: readonly Interrupt[],
): ConversationHistory {
  return interrupts.reduce((current, interrupt) => {
    const toolCallId = interrupt.toolCallId;
    if (interrupt.reason !== 'tool-approval' || toolCallId === undefined) return current;
    const row = findToolResultMessage(current, toolCallId, { includeHidden: true });
    if (row === undefined || row.toolResult?.outcome === 'action_required') return current;
    return replaceToolResult(current, toolCallId, approvalRow(interrupt, toolCallId));
  }, conversation);
}

/**
 * The turn's frames, with the history the run ends with made what the chat should show: each tool
 * call that is waiting on the user parked on its approval, and the person's answers to questions
 * left out. The run appends its own row for an answer (`ag-ui-resume.ts`), which is in the history
 * it ends with, so the row the person typed would be a second one, ahead of the call it answers.
 * The assets the run announced are put on the rows that carry them, as a reloaded thread's
 * snapshot has them.
 */
async function* parkApprovals(
  frames: AsyncIterable<ChatStreamEvent>,
  interrupts: () => readonly Interrupt[],
  answerRowIds: ReadonlySet<string>,
  announced: Announced[],
  agentName: () => string,
  owns: (id: string) => boolean,
  stamped: () => void,
): AsyncGenerator<ChatStreamEvent> {
  for await (const frame of frames) {
    if (frame.type !== 'run.completed') {
      yield frame;
      continue;
    }
    const placed = placeAnnouncements(
      withApprovalRows(frame.conversation, interrupts()),
      announced,
      { owns, ownedOnly: true },
    );
    const parked = withStoredMemoryNotes(placed.conversation, agentName());
    // Stamped, so nothing is left for the end of the turn to put on a row a second time. Two kinds
    // stay: what found no row of the run's own, and the end of a child run. The merge keeps the
    // page's copy of every row the page held, and the terminal's copy that took the end is thrown
    // away with it, so the end of the turn puts both on the page's rows. Changing a note to the
    // status it already has is no change, so an end that was stamped here is stamped again safely.
    const settled = announced.filter(
      (announcement) => isNoteAnnouncement(announcement) && announcement.kind !== 'note',
    );
    announced.splice(0, announced.length, ...new Set([...placed.unplaced, ...settled]));
    stamped();
    yield {
      ...frame,
      conversation: [...answerRowIds].reduce(
        (current, id) =>
          current.messages[id] === undefined ? current : removeMessage(current, id),
        parked,
      ),
    };
  }
}

function resumeEntryFor(interrupt: Interrupt, resolution: ApprovalResolution): ResumeEntry {
  return onRoundOf(interrupt, answerTo(interrupt, resolution));
}

function answerTo(interrupt: Interrupt, resolution: ApprovalResolution): ResumeEntry {
  if (resolution.decision === 'approve' || resolution.decision === 'approve_with_edits') {
    return {
      interruptId: interrupt.id,
      status: 'resolved',
      payload: {
        decision: 'approve',
        ...(resolution.decision === 'approve_with_edits' && resolution.editedArgs !== undefined
          ? { arguments: resolution.editedArgs }
          : {}),
        // Allow for the rest of this chat: the grant rides the same resume as the approval, so the
        // turn continues as Approve's does (COR-1990). The mount refuses it on a deny.
        ...(resolution.remember ? { remember: true } : {}),
        // The note typed on Approve ("Add a note") rides the resume, so
        // it lands on the decided row as Reviews' does.
        ...(resolution.reason === undefined || resolution.reason.trim() === ''
          ? {}
          : { reason: resolution.reason }),
        // The decision was made here, so the receipt names the chat after a reload (COR-2292).
        decisionSurface: 'chat',
      },
    };
  }
  return {
    interruptId: interrupt.id,
    status: 'resolved',
    payload: {
      decision: 'deny',
      ...(resolution.reason === undefined || resolution.reason.trim() === ''
        ? {}
        : { reason: resolution.reason }),
      decisionSurface: 'chat',
    },
  };
}

function resultFor(toolCallId: string, resolution: ApprovalResolution): ToolResult {
  if (resolution.decision === 'approve' || resolution.decision === 'approve_with_edits') {
    return { callId: toolCallId, outcome: 'success', content: { decision: 'approved' } };
  }
  return {
    callId: toolCallId,
    outcome: 'error',
    content: { decision: 'denied' },
    error: {
      code: DENIED_CODE,
      category: 'permission',
      retryable: false,
      message: resolution.reason ?? DEFAULT_DENIAL,
    },
  };
}

/** One `bureau.asset-part` event: an asset the assistant row `messageId` carries. */
export type AssetAnnouncement = AssetPartReference & { readonly messageId: string };

/**
 * What a run announced while it streamed that its history does not hold: an asset a row carries,
 * or a line under a message (memory written, a wakeup, a child run).
 */
export type Announced = AssetAnnouncement | NoteAnnouncement;

function isNoteAnnouncement(announced: Announced): announced is NoteAnnouncement {
  return 'kind' in announced;
}

function isLiveChildAnnouncement(announced: Announced): announced is NoteAnnouncement {
  return (
    isNoteAnnouncement(announced) &&
    (announced.kind !== 'note' || announced.note.kind === 'child-run')
  );
}

function announcedKey(announced: Announced): string {
  return isNoteAnnouncement(announced)
    ? noteAnnouncementKey(announced)
    : `asset:${announced.messageId}:${String(announced.index)}`;
}

/** The announcement a `CUSTOM` event carries, or `undefined` for any other event. */
function announcementOf(event: unknown): AssetAnnouncement | undefined {
  if (!isRecord(event) || event['type'] !== 'CUSTOM' || event['name'] !== ASSET_PART_EVENT_NAME) {
    return undefined;
  }
  const value = event['value'];
  if (
    !isRecord(value) ||
    typeof value['messageId'] !== 'string' ||
    typeof value['index'] !== 'number' ||
    typeof value['assetId'] !== 'string' ||
    typeof value['mediaType'] !== 'string'
  ) {
    return undefined;
  }
  return {
    messageId: value['messageId'],
    index: value['index'],
    assetId: value['assetId'],
    mediaType: value['mediaType'],
  };
}

/** One asset part per row and index, and one line per note, even if an announcement is replayed. */
function rememberAnnouncement(announcements: Announced[], announcement: Announced): void {
  const key = announcedKey(announcement);
  const index = announcements.findIndex((entry) => announcedKey(entry) === key);
  if (index < 0) announcements.push(announcement);
  else announcements[index] = announcement;
}

/**
 * The conversation with each announced asset on the row that carries it, under
 * {@link ASSET_PARTS_METADATA_KEY}, in part order: the key a reloaded thread's snapshot already
 * holds, so a live row and a reloaded one are read the same way. An announcement for a row the
 * conversation does not hold is dropped.
 */
export function withAssetParts(
  conversation: ConversationHistory,
  everything: readonly Announced[],
): ConversationHistory {
  const announced = everything.filter(
    (announcement): announcement is AssetAnnouncement => !isNoteAnnouncement(announcement),
  );
  if (announced.length === 0) return conversation;
  const messages = { ...conversation.messages };
  for (const messageId of new Set(announced.map((announcement) => announcement.messageId))) {
    const message = messages[messageId];
    if (message === undefined) continue;
    const assets = announced
      .filter((announcement) => announcement.messageId === messageId)
      .map(({ index, assetId, mediaType }): AssetPartReference => ({ index, assetId, mediaType }))
      .toSorted((left, right) => left.index - right.index);
    messages[messageId] = {
      ...message,
      metadata: { ...message.metadata, [ASSET_PARTS_METADATA_KEY]: assets },
    };
  }
  return { ...conversation, messages };
}

/**
 * `thread` with what the thread's tasks still say of the stream's announcements (COR-1987): the
 * wakeup `run` is parked on, and a card for each child run any run in the thread started. The
 * stream says neither again to a page that attaches late or reloads, so the tasks are read. It is a
 * courtesy: a task that cannot be read leaves the thread as it is rather than failing the read.
 */
async function withTaskNotes(
  thread: ConversationHistory,
  run: Pick<TaskView, 'id' | 'wakeAt'> | undefined,
  read: { readonly fetch: Fetcher; readonly signal?: AbortSignal },
): Promise<ConversationHistory> {
  const children = await listChildRuns(thread.id, read).catch(() => []);
  return withEventNotes(
    thread,
    taskNoteAnnouncements(run === undefined ? [] : [run], children, thread),
    { anchorAnywhere: true },
  );
}

/**
 * The conversation with everything the run announced on the rows it belongs to: the assets a row
 * carries, and the lines under a message (memory written, a wakeup, a child run). `unplaced` holds
 * the lines that found no row (see {@link placeEventNotes}).
 */
export function placeAnnouncements(
  conversation: ConversationHistory,
  announced: readonly Announced[],
  placement: Placement = {},
): { readonly conversation: ConversationHistory; readonly unplaced: NoteAnnouncement[] } {
  return placeEventNotes(
    withAssetParts(conversation, announced),
    announced.filter(isNoteAnnouncement),
    placement,
  );
}

/** {@link placeAnnouncements} without the lines it could not place. */
export function withAnnouncements(
  conversation: ConversationHistory,
  announced: readonly Announced[],
  placement: Placement = {},
): ConversationHistory {
  return placeAnnouncements(conversation, announced, placement).conversation;
}

/** Drops the assets from `announcements`: a snapshot holds them, and says nothing of the notes. */
function forgetAssets(announcements: Announced[]): void {
  announcements.splice(0, announcements.length, ...announcements.filter(isNoteAnnouncement));
}

/** The AG-UI part type an attachment of `mimeType` is sent as. A text file is a document. */
function partTypeOf(mimeType: string): 'image' | 'audio' | 'video' | 'document' {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  return 'document';
}

/** The AG-UI parts for the attachments that finished uploading, each naming its asset. */
function attachmentParts(attachments: readonly ChatAttachment[]): Record<string, unknown>[] {
  return attachments.flatMap((attachment) => {
    const { reference } = attachment;
    if (attachment.status !== 'ready' || reference === undefined) return [];
    if (attachment.restoreText !== undefined) return [];
    const mimeType =
      reference.mimeType ?? (attachment.file.type === '' ? undefined : attachment.file.type);
    return [
      {
        type: partTypeOf(mimeType ?? ''),
        source: {
          type: 'file',
          provider: ASSET_FILE_PROVIDER,
          value: reference.id,
          ...(mimeType === undefined ? {} : { mimeType }),
        },
      },
    ];
  });
}

/** The identifiers of the assets a message's content already names. */
function namedAssets(content: unknown): ReadonlySet<string> {
  if (!Array.isArray(content)) return new Set();
  return new Set(
    content.flatMap((part): string[] => {
      const source: unknown = isRecord(part) ? part['source'] : undefined;
      return isRecord(source) && source['provider'] === ASSET_FILE_PROVIDER
        ? [String(source['value'])]
        : [];
    }),
  );
}

/**
 * `messages` with the attachments' parts added to the message `openerId`, which keeps its text as
 * a text part. A file the message already names (the chat page puts it on the row it appends) is
 * not added twice. A message with no attachment to add is left as it is.
 */
function withAttachmentParts<T extends { id: string }>(
  messages: readonly T[],
  openerId: string | undefined,
  attachments: readonly ChatAttachment[],
): T[] {
  if (openerId === undefined) return [...messages];
  return messages.map((message) => {
    if (message.id !== openerId) return message;
    const content: unknown = Reflect.get(message, 'content');
    const named = namedAssets(content);
    const parts = attachmentParts(
      attachments.filter((attachment) => !named.has(attachment.reference?.id ?? '')),
    );
    if (parts.length === 0) return message;
    const lead =
      typeof content === 'string'
        ? content === ''
          ? []
          : [{ type: 'text', text: content }]
        : Array.isArray(content)
          ? content
          : [];
    return { ...message, content: [...lead, ...parts] };
  });
}

/**
 * The request a Stop must not abort before the response's first event. The mount admits a request
 * before it answers, and the run it began has no identifier a client can cancel it by until that
 * event names it, so a fetch aborted before it leaves a run nobody can stop and a thread that
 * refuses the next message as busy. The gate holds the fetch open until the first event has
 * arrived, and then lets a Stop end it as it always did.
 */
type FirstEventGate = {
  /** The signal the fetch carries. */
  readonly signal: AbortSignal;
  /** The response's first event has arrived. */
  arrived(): void;
  dispose(): void;
};

type UnansweredStart = {
  readonly opener: string;
  issued: boolean;
  /** Stopped before it was answered. */
  cut: boolean;
  answered: boolean;
  /** Settles to whether the mount took it. */
  readonly went: PromiseWithResolvers<boolean>;
};

export function createChatRunWiring(options: ChatRunWiringOptions): ChatRunWiring {
  const send = options.fetch ?? fetch;
  /** The interrupts the latest run ended on, read from its raw events. */
  let interrupts: readonly Interrupt[] = [];
  /** The decisions on approvals, by interrupt, that no request the mount answered has carried. */
  const decisions = new Map<string, ResumeEntry>();
  /** The approvals a grant that did not loosen the tool has been told for, by interrupt. */
  const toldGrants = new Set<string>();
  /** The text typed to answer each question, by interrupt, with the row it was typed in. */
  const answers = new Map<
    string,
    { readonly entry: ResumeEntry; readonly rowId: string | undefined }
  >();
  /** The start the mount has not answered, so a retry of the same request is the same run. */
  let unanswered: { readonly fingerprint: string; readonly runId: string } | undefined;
  /** The newest start of a message of the person's that the mount has not answered. */
  let unansweredStart: UnansweredStart | undefined;
  let attached: AsyncGenerator<unknown> | undefined;
  /** The rows that stood as sent, on the page or in the thread, when that stream was opened. */
  let attachedOver: ReadonlySet<string> = new Set();
  /** Ends the read of the attached run, so that a Stop need not wait for the run's next event. */
  let attachedReader = new AbortController();
  let lastAttachCursor: string | undefined;
  let attachGeneration = 0;
  let detached = false;
  /** The assets the turn on screen announced that no terminal frame has put on a row. */
  let unstamped: Announced[] = [];
  /** The rows on screen when the last turn began. */
  let turnStartIds: ReadonlySet<string> = new Set();
  /** Recovery survives an unsuccessful turn draining its UI handoff after rollback. */
  let assetRun: { readonly id: string; readonly announcements: Announced[] } | undefined;
  let transportGeneration = 0;
  /** What the last turn was refused with, until it is taken. */
  let refusal: Refusal | undefined;
  /** Whether a resume was refused and what it carried is still held, to be sent again. */
  let refusedResume = false;
  /** The rows of answers that are settled and not yet dropped from the conversation. */
  let settledAnswerRows: string[] = [];
  /**
   * The Bureau's identifier for the run the last stream read was reading, until that stream showed
   * the run's end or a Stop cancelled it: a stream that dropped leaves the run going on the server,
   * and this is the run {@link ChatRunWiring.cancelDroppedRun} cancels.
   */
  let unendedRunId: string | undefined;

  /** The questions the run waits on that no answer is held for, in the order the run asked them. */
  function unansweredRequests(): HumanRequest[] {
    return humanRequestsOf(interrupts).filter((request) => !answers.has(request.interruptId));
  }

  /**
   * Makes `next` what the run waits on. An answer held for an interrupt that is not among them is
   * dropped: the mount has settled it, so a resume that carried it would be refused. So is a
   * decision on an approval that is at another round now: it was gated again under the same id, and
   * the person decides the request they have not seen yet (COR-1714).
   */
  function setInterrupts(next: readonly Interrupt[]): void {
    interrupts = next;
    const pending = new Map(next.map((interrupt) => [interrupt.id, roundOf(interrupt)]));
    // Deleting from a map while it is walked is safe: the walk skips what it has already left.
    for (const [id, entry] of decisions) {
      if (!pending.has(id) || pending.get(id) !== roundOf(entry)) decisions.delete(id);
    }
    for (const [id, answer] of answers) {
      if (pending.has(id)) continue;
      answers.delete(id);
      settleAnswerRow(answer.rowId);
    }
    if (decisions.size === 0 && answers.size === 0) refusedResume = false;
    options.onHumanRequests?.(unansweredRequests());
    options.onApprovalDeadlines?.(approvalDeadlinesOf(next));
    options.onWaitingApprovals?.(
      new Set(
        next.flatMap((interrupt) =>
          interrupt.reason === 'tool-approval' && interrupt.toolCallId !== undefined
            ? [interrupt.toolCallId]
            : [],
        ),
      ),
    );
  }

  /** Notes that the row an answer was typed in is settled, when the answer was typed in one. */
  function settleAnswerRow(rowId: string | undefined): void {
    if (rowId !== undefined) settledAnswerRows.push(rowId);
  }

  /**
   * Holds `value`, the answer `ChatQuestion` drew a control for, as the answer to the question of
   * `interruptId`. Nothing was typed, so no row holds it. False when that question is not one the
   * run waits on without an answer.
   */
  function holdValue(interruptId: string, value: unknown): boolean {
    if (!unansweredRequests().some((request) => request.interruptId === interruptId)) return false;
    answers.set(interruptId, {
      entry: {
        interruptId,
        status: 'resolved',
        payload: { decision: 'approve', answer: value },
      },
      rowId: undefined,
    });
    options.onHumanRequests?.(unansweredRequests());
    return true;
  }

  function releaseValue(interruptId: string): boolean {
    const held = answers.get(interruptId);
    // A typed answer has a row that holds it, and the person's next message takes its place.
    if (held === undefined || held.rowId !== undefined) return false;
    answers.delete(interruptId);
    if (decisions.size === 0 && answers.size === 0) refusedResume = false;
    options.onHumanRequests?.(unansweredRequests());
    return true;
  }

  /** Holds `text`, typed in the row `rowId`, as the answer to the first question without one. */
  function holdAnswer(text: string, rowId: string): boolean {
    const waiting = unansweredRequests()[0];
    if (waiting === undefined) return false;
    answers.set(waiting.interruptId, {
      entry: {
        interruptId: waiting.interruptId,
        status: 'resolved',
        payload: { decision: 'approve', answer: text },
      },
      rowId,
    });
    options.onHumanRequests?.(unansweredRequests());
    return true;
  }

  /**
   * Stops the Bureau's run: a stop on this page ends this page's stream, and the run goes on
   * unless it is told to stop. Resolves once the run has ended, so a turn sent next finds the
   * thread free; with `tellsAtOnce`, a cancellation that was not accepted resolves without waiting
   * for that.
   */
  async function cancelRun(
    nativeRunId: string,
    { tellsAtOnce = false }: { readonly tellsAtOnce?: boolean } = {},
  ): Promise<CancelAnswer> {
    const encoded = encodeURIComponent(nativeRunId);
    const announcements = unstamped;
    const replay = assetRun?.id === nativeRunId ? assetRun.announcements : [];
    const childAnnouncements = [...replay, ...announcements].filter(isLiveChildAnnouncement);
    const live = withEventNotes(options.conversation(), childAnnouncements, {
      anchorAnywhere: true,
    });
    const hasCodexChild = hasLiveCodexChild(live, nativeRunId);
    const accepted = await send(`${AG_UI_PATH}/runs/${encoded}/cancel`, {
      method: 'POST',
    }).then(
      (response) => cancelAnswerOf(nativeRunId, response),
      () => false,
    );
    if (unendedRunId === nativeRunId) unendedRunId = undefined;
    if (!accepted && tellsAtOnce) return false;
    // The run's own stream ends when the run does.
    const ended = readEvents(() =>
      send(`${AG_UI_PATH}/runs/${encoded}`, { headers: { accept: 'text/event-stream' } }),
    );
    try {
      // Only the end matters.
      await Array.fromAsync(ended);
    } catch {
      // A run that is already over answers with an error event or none.
    }
    // The live stream can close before it delivers the child's outcome. Read the retained
    // settlements so a child that finished just before its parent stopped keeps that outcome.
    if (!accepted || !hasCodexChild) return accepted;

    // The parent can settle while the tool is still closing its client. Allow that close to
    // publish the child event, without waiting indefinitely if this process has lost the record.
    for (const delay of [0, 200, 500, 1_000, 2_000, 4_000]) {
      // poll-reason: fallback
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (announcements !== unstamped || detached) break;
      const retained: unknown = await send(`${AG_UI_PATH}/runs/${encoded}/child-settlements`)
        .then((response) => (response.ok ? response.json() : undefined))
        .catch(() => undefined);
      if (!isRecord(retained) || !Array.isArray(retained['events'])) break;
      if (announcements !== unstamped || detached) break;
      for (const event of retained['events']) {
        const note = noteAnnouncementOf(event, options.agentName());
        if (note?.kind !== 'child-settled') continue;
        rememberAnnouncement(replay, note);
        rememberAnnouncement(announcements, note);
      }
      const current = options.conversation();
      const updated = withEventNotes(current, announcements.filter(isLiveChildAnnouncement), {
        anchorAnywhere: true,
      });
      if (updated !== current) options.onSnapshot?.(updated);
      if (!hasLiveCodexChild(updated, nativeRunId)) break;
    }
    return accepted;
  }

  /** The gate a start's fetch runs behind, for the turn `stop` can end. */
  function firstEventGate(stop: AbortSignal): FirstEventGate {
    const fetching = new AbortController();
    let waiting = true;
    // Leaving the page is not a Stop and has nothing to cancel, so nothing is waited for.
    const onStop = (): void => {
      if (!waiting || detached) fetching.abort();
    };
    stop.addEventListener('abort', onStop, { once: true });
    return {
      signal: fetching.signal,
      arrived() {
        waiting = false;
      },
      dispose() {
        stop.removeEventListener('abort', onStop);
      },
    };
  }

  async function* observe(
    events: AsyncIterable<unknown>,
    signal: AbortSignal,
    started: boolean,
    announced: Announced[],
    gate: FirstEventGate | undefined,
    generation: number,
  ): AsyncGenerator<unknown> {
    let nativeRunId: string | undefined;
    let held: ReadonlySet<string> | undefined;
    try {
      for await (const event of events) {
        if (generation !== transportGeneration) return;
        let liveChildAnnouncement: NoteAnnouncement | undefined;
        gate?.arrived();
        options.clock?.observe(event);
        nativeRunId ??= nativeRunIdOf(event);
        if (nativeRunId !== undefined) unendedRunId = nativeRunId;
        // A Stop before this event is acted on here, now that the run it began has a name: the
        // run is cancelled below, and nothing of the turn is shown.
        if (signal.aborted) return;
        // Read at the first event, not when the turn started, and the calls this stream streams
        // itself arrive after, never before. A snapshot replaces the conversation, so the calls
        // it holds are the ones held from then on: an attach's turn starts before the thread is
        // back on screen, without the approvals it is parked on (`chat-session.svelte.ts`).
        held ??= heldCalls(options.conversation());
        if (isMessagesSnapshot(event)) held = snapshotCalls(event);
        if (isRecord(event) && event['type'] === 'RUN_STARTED') {
          const identity =
            nativeRunId ?? (typeof event['runId'] === 'string' ? event['runId'] : undefined);
          if (identity !== undefined) {
            if (assetRun?.id !== identity) assetRun = { id: identity, announcements: [] };
            announced.push(...assetRun.announcements);
          }
          if (started) options.onRunStarted?.();
          // A run that has begun is waiting on nobody.
          options.onHumanRequests?.([]);
        }
        if (
          isRecord(event) &&
          event['type'] === 'RUN_ERROR' &&
          (event['code'] === 'STREAM_DEADLINE' || event['code'] === 'STREAM_OVERFLOW')
        ) {
          throw new Error(String(event['message']));
        }
        const usage = usageOfTerminal(event);
        if (usage !== undefined && nativeRunId !== undefined) options.onUsage?.(nativeRunId, usage);
        if (
          isRecord(event) &&
          (event['type'] === 'RUN_FINISHED' || event['type'] === 'RUN_ERROR')
        ) {
          // A request turned away at the door ends no run.
          options.onTerminal?.(refusalOf(event, false) !== undefined, nativeRunId ?? assetRun?.id);
          // An interrupted run is parked, not over: its next input resumes the same native run and
          // Stop must still address that run while the transcript waits on an approval.
          if (unendedRunId === nativeRunId && (interruptsOf(event)?.length ?? 0) === 0) {
            unendedRunId = undefined;
          }
          // A refusal before any run began ends no run.
          const at = event['timestamp'];
          if (nativeRunId !== undefined && typeof at === 'number' && Number.isFinite(at)) {
            options.onRunStopped?.(at);
          }
        }
        if (isRecord(event) && event['type'] === 'MESSAGES_SNAPSHOT') {
          // A snapshot holds the rows' assets, and not the lines a run announced: a wakeup or a
          // child run is not in the thread, so an unusable cursor must not drop them.
          forgetAssets(announced);
          if (assetRun !== undefined) forgetAssets(assetRun.announcements);
        }
        const announcement =
          announcementOf(event) ?? noteAnnouncementOf(event, options.agentName());
        if (announcement !== undefined) {
          rememberAnnouncement(announced, announcement);
          if (assetRun !== undefined) rememberAnnouncement(assetRun.announcements, announcement);
          if (isLiveChildAnnouncement(announcement)) liveChildAnnouncement = announcement;
        }
        const delivered = inputsDeliveredOf(event);
        if (delivered !== undefined) options.onInputsDelivered?.(delivered);
        const ungranted = grantNotLoosenedOf(event);
        if (ungranted !== undefined && !toldGrants.has(ungranted.interruptId)) {
          toldGrants.add(ungranted.interruptId);
          options.onGrantNotLoosened?.(ungranted);
        }
        const ended = interruptsOf(event);
        if (ended !== undefined) setInterrupts(ended);
        // A run that follows an approval shows the call it was waiting on again, for a client that
        // did not watch it run. This conversation holds the call, and holds it only once.
        if (isCallEventFor(event, held)) continue;
        const callStart = callTimeOf(event, 'TOOL_CALL_START');
        if (callStart !== undefined) options.onCallStarted?.(callStart.callId, callStart.at);
        const callEnd = callTimeOf(event, 'TOOL_CALL_RESULT');
        if (callEnd !== undefined) options.onCallSettled?.(callEnd.callId, callEnd.at);
        yield event;
        // Apply the live note after the mapped frame for this event has been consumed. Otherwise
        // ChatSession's controller can immediately write its pre-snapshot conversation back over
        // the note through its normal frame update path.
        if (liveChildAnnouncement !== undefined) {
          const live = placeAnnouncements(
            options.conversation(),
            announced.filter(isLiveChildAnnouncement),
            {
              owns: (id) => !turnStartIds.has(id),
              anchorAnywhere: true,
            },
          );
          options.onSnapshot?.(live.conversation);
        }
      }
    } finally {
      gate?.dispose();
      // An abort is a Stop only while the page is still here: leaving it ends the signal too, and
      // the run goes on.
      if (signal.aborted && !detached && nativeRunId !== undefined) await cancelRun(nativeRunId);
    }
  }

  /** What a start carries: the entries of a resume, and the rows the person's answers are in. */
  type Resume = {
    readonly entries: readonly ResumeEntry[];
    /** The rows holding the answers typed to the run's questions. */
    readonly answerRowIds: ReadonlySet<string>;
    /** Whether an interrupt the run waits on has no entry yet, so a resume would be refused. */
    readonly incomplete: boolean;
  };

  /**
   * What a start's resume carries. The row the person has just typed answers the first question
   * still without an answer; a row typed earlier is already held, and a turn the controller starts
   * for a decision has no new row. Every interrupt the run waits on needs an entry before one
   * resume can carry them all.
   */
  function resumeFor(conversation: ConversationHistory): Resume {
    const last = conversation.messages[conversation.ids.at(-1) ?? ''];
    const held = new Set(
      [...answers.values()].flatMap((answer) => (answer.rowId === undefined ? [] : [answer.rowId])),
    );
    if (last?.role === 'user' && !isFollowUp(last) && !held.has(last.id)) {
      if (holdAnswer(textOf(last), last.id)) held.add(last.id);
    }
    const { entries, incomplete } = entriesOwed();
    return { entries, answerRowIds: held, incomplete };
  }

  /** The entries held for the interrupts the run waits on, and whether one of them has none yet. */
  function entriesOwed(): {
    readonly entries: readonly ResumeEntry[];
    readonly incomplete: boolean;
  } {
    const answerable = interrupts.filter(
      (interrupt) =>
        interrupt.reason === 'human-wait' ||
        (interrupt.reason === 'tool-approval' && interrupt.toolCallId !== undefined),
    );
    const entries = answerable.flatMap(
      (interrupt) => decisions.get(interrupt.id) ?? answers.get(interrupt.id)?.entry ?? [],
    );
    return { entries, incomplete: entries.length > 0 && entries.length < answerable.length };
  }

  function runInput(
    conversation: ConversationHistory,
    resume: Resume,
    attachments: readonly ChatAttachment[],
  ): RunAgentInput {
    const base = {
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
      threadId: conversation.id,
    };
    if (resume.entries.length === 0) {
      const opener = openingTurn(conversation)?.id;
      const afterRunId = opener === undefined ? undefined : options.sentAgainAfter?.(opener);
      return {
        ...base,
        // The mount refuses it once the thread went on from that run, as from another tab.
        ...(afterRunId === undefined
          ? {}
          : { forwardedProps: { [AFTER_RUN_FORWARDED_PROP]: afterRunId } }),
        runId: runIdFor(conversation.id, [], conversation.ids),
        messages: withAttachmentParts(
          agUiConversationAdapter.export(
            withoutDeliveryMarks(withoutBeingRemoved(withoutUnsentFollowUps(conversation))),
          ),
          opener,
          attachments,
        ),
      };
    }
    // The person's answers ride in the resume. As messages too they would be second rows, next to
    // the ones the run appends for them. A decision on an approval continues the turn that opened
    // the run, which the resume carries.
    const opener = decisions.size > 0 ? openingTurn(conversation, resume.answerRowIds) : undefined;
    const messages =
      opener === undefined
        ? []
        : withAttachmentParts(
            agUiConversationAdapter.export(withoutDeliveryMarks(onlyRow(conversation, opener))),
            opener.id,
            attachments,
          );
    return {
      ...base,
      runId: runIdFor(
        conversation.id,
        resume.entries,
        messages.map((message) => message.id),
      ),
      messages,
      resume: [...resume.entries],
    };
  }

  /** The conversation without the messages a Remove is being asked about: no start takes them. */
  function withoutBeingRemoved(conversation: ConversationHistory): ConversationHistory {
    return conversation.ids.reduce(
      (current, id) => (options.beingRemoved?.(id) ? removeMessage(current, id) : current),
      conversation,
    );
  }

  /** The run identifier a request goes under: the one an unanswered attempt of it already used. */
  function runIdFor(
    threadId: string,
    entries: readonly ResumeEntry[],
    messageIds: readonly string[],
  ): string {
    const fingerprint = JSON.stringify([threadId, messageIds, entries]);
    if (unanswered?.fingerprint === fingerprint) return unanswered.runId;
    unanswered = { fingerprint, runId: `run-${crypto.randomUUID()}` };
    return unanswered.runId;
  }

  /** What the mount's first event settles: the request it answered is no longer one to repeat. */
  function acknowledged(sent: readonly ResumeEntry[]): void {
    unanswered = undefined;
    for (const entry of sent) {
      if (decisions.get(entry.interruptId) === entry) decisions.delete(entry.interruptId);
      const answer = answers.get(entry.interruptId);
      if (answer?.entry === entry) {
        answers.delete(entry.interruptId);
        settleAnswerRow(answer.rowId);
      }
    }
    refusedResume = false;
    // The questions and approvals of the run before are answered, or refused as the mount sees fit.
    interrupts = [];
  }

  /**
   * The mount refused a resume as `INVALID_INPUT` (COR-1804): an answer typed to a question does not
   * fit the schema the question carries. Sending the same text again is refused the same way for
   * ever, so the answers a refused resume carried are dropped, and the questions are asked again;
   * the person's next message answers the first of them, and any approval already decided stays
   * held. The rows that held the typed answers go with them, so the agent is not sent them as a
   * message of their own.
   */
  function unfittingAnswers(sent: readonly ResumeEntry[]): void {
    unanswered = undefined;
    for (const entry of sent) {
      const answer = answers.get(entry.interruptId);
      if (answer?.entry !== entry) continue;
      answers.delete(entry.interruptId);
      settleAnswerRow(answer.rowId);
    }
    if (decisions.size === 0 && answers.size === 0) refusedResume = false;
    options.onHumanRequests?.(unansweredRequests());
  }

  const admitted = new Set<string>();

  async function* untilAnswered(
    events: AsyncIterable<unknown>,
    sent: readonly ResumeEntry[],
    opener: string | undefined,
    carried: readonly string[],
    start: UnansweredStart | undefined,
    end: () => void,
  ): AsyncGenerator<unknown> {
    try {
      yield* answeredBy(events, sent, opener, carried, start);
    } finally {
      // The request is over. What it took, `onStartTaken` has said already.
      end();
      // Ended with no answer: the mount took nothing that is known of.
      start?.went.resolve(false);
    }
  }

  async function* answeredBy(
    events: AsyncIterable<unknown>,
    sent: readonly ResumeEntry[],
    opener: string | undefined,
    carried: readonly string[],
    start: UnansweredStart | undefined,
  ): AsyncGenerator<unknown> {
    let answered = false;
    for await (const event of events) {
      if (!answered) {
        answered = true;
        if (start !== undefined) {
          start.answered = true;
          start.went.resolve(refusalOf(event, sent.length > 0) === undefined);
        }
        const refused = refusalOf(event, sent.length > 0);
        if (refused !== undefined)
          // A row a start of this page was admitted with is known to be in the thread, so a
          // refusal of it says something else.
          refusal =
            refused.resume || (opener !== undefined && admitted.has(opener))
              ? refused
              : { ...refused, opener };
        // The mount appends every message a start brought that the thread lacked.
        else {
          for (const id of carried) admitted.add(id);
          if (carried.length > 0) options.onStartTaken?.(carried);
        }
        if (refused?.resume === true) refusedResume = true;
        // A refusal is the mount's answer to a start, but not to a resume: the entries it carried
        // are still owed, and what is still pending is read again before they are sent.
        if (refused === undefined || sent.length === 0) acknowledged(sent);
        else if (refused.resume && refused.code === 'INVALID_INPUT') unfittingAnswers(sent);
      }
      yield event;
    }
  }

  function startEvents(
    request: ChatSessionRequest,
    gate: FirstEventGate,
  ): {
    readonly events: AsyncGenerator<unknown>;
    readonly answerRowIds: ReadonlySet<string>;
    /** Whether nothing is sent, because an interrupt the run waits on is still unanswered. */
    readonly held: boolean;
  } {
    unansweredStart = undefined;
    const conversation = withoutHiddenRows(request.conversation);
    const resume = resumeFor(conversation);
    if (resume.incomplete) {
      return { events: (async function* () {})(), answerRowIds: resume.answerRowIds, held: true };
    }
    const input = runInput(conversation, resume, request.attachments);
    const last = request.conversation.messages[request.conversation.ids.at(-1) ?? ''];
    const opener = input.messages.at(-1)?.id;
    // A message of the person's that no start has been admitted with: a Stop can catch it unsent.
    const start: UnansweredStart | undefined =
      opener !== undefined &&
      last?.role === 'user' &&
      !last.hidden &&
      resume.entries.length === 0 &&
      !admitted.has(opener)
        ? {
            opener,
            issued: false,
            cut: false,
            answered: false,
            went: Promise.withResolvers<boolean>(),
          }
        : undefined;
    unansweredStart = start;
    const carried = input.messages.flatMap((message) =>
      message.role === 'user' ? [message.id] : [],
    );
    // The opener, and any message not sent before that goes along with it.
    const announced =
      resume.entries.length === 0
        ? carried.filter(
            (id) =>
              id === opener || conversation.messages[id]?.metadata['_deliveryStatus'] !== undefined,
          )
        : [];
    if (announced.length > 0) options.onStartCarries?.(announced);
    // Said once. A Stop before the request leaves may end a turn that never reads this stream.
    let issued = false;
    let over = announced.length === 0;
    const end = (): void => {
      if (over) return;
      over = true;
      options.onStartEnded?.(announced);
    };
    const endUnlessIssued = (): void => {
      if (!issued) end();
    };
    request.signal.addEventListener('abort', endUnlessIssued, { once: true });
    const events = untilAnswered(
      readEvents(
        () => {
          // A Stop wins over a start about to leave.
          if (start?.cut === true) throw new DOMException('Stopped', 'AbortError');
          if (start !== undefined) start.issued = true;
          issued = true;
          return send(`${AG_UI_PATH}/agents/${encodeURIComponent(options.agentName())}/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
            body: JSON.stringify(input),
            signal: gate.signal,
          });
        },
        {
          onCursor: (cursor) => {
            if (!gate.signal.aborted) lastAttachCursor = cursor;
          },
          onFrame: () => {
            if (!gate.signal.aborted) options.onFrame?.();
          },
        },
      ),
      resume.entries,
      opener,
      carried,
      start,
      end,
    );
    return { events, answerRowIds: resume.answerRowIds, held: false };
  }

  /**
   * The turn the controller starts for a decision or an answer while another interrupt of the run
   * is still unanswered: a run that began and ended with the conversation as it was, and no request.
   * The run is not told to the page as one that began, because none did.
   */
  function heldTurn(request: ChatSessionRequest): AsyncGenerator<ChatStreamEvent> {
    const threadId = request.conversation.id;
    const runId = `held-${crypto.randomUUID()}`;
    return mapAGUIEventsToChatStream(
      [
        { type: EventType.RUN_STARTED, threadId, runId },
        { type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: 'success' } },
      ],
      { conversation: withoutHiddenRows(request.conversation) },
    );
  }

  const mapper = new ResumableMapper((history) => options.onSnapshot?.(history));

  const transport: ChatSessionTransport = (request) => {
    refusal = undefined;
    const last = request.conversation.messages[request.conversation.ids.at(-1) ?? ''];
    // A stream an attach opened and no turn read is for the turn that joins it. A message written
    // since, or one not yet sent then, which finds it left over, starts a run of its own: answered
    // by that stream, it would never reach the Bureau.
    const written = last?.role === 'user' && !last.hidden && !attachedOver.has(last.id);
    const attachedStream = written ? undefined : attached;
    // What was read and is not taken here is not on the page, so the next attach reads the snapshot.
    if (attached !== undefined && attachedStream === undefined) {
      lastAttachCursor = undefined;
      options.onStreamUnread?.();
    }
    attached = undefined;
    // Only a start has a fetch of its own for a Stop to wait on; an attach reads a stream the page
    // opened earlier, whose run already has a name, so a Stop lets go of it at once.
    let gate: FirstEventGate | undefined;
    let opened: { events: AsyncIterable<unknown>; answerRowIds: ReadonlySet<string> };
    if (attachedStream === undefined) {
      gate = firstEventGate(request.signal);
      const start = startEvents(request, gate);
      // Nothing was sent, so there is no fetch for a Stop to wait on and nothing to observe.
      if (start.held) {
        gate.dispose();
        return heldTurn(request);
      }
      opened = start;
    } else {
      const reader = attachedReader;
      const letGo = () => reader.abort();
      if (request.signal.aborted) letGo();
      else request.signal.addEventListener('abort', letGo, { once: true });
      opened = { events: attachedStream, answerRowIds: new Set() };
    }
    const generation = ++transportGeneration;
    const startIds = new Set(request.conversation.ids);
    turnStartIds = startIds;
    const announced: Announced[] = [];
    unstamped = announced;
    // An attach reads a thread the page may know nothing of yet: its first rows come from the
    // snapshot, and the row the controller appended to start the turn is not one of them.
    const frames = mapper.map(
      observe(
        opened.events,
        request.signal,
        attachedStream === undefined,
        announced,
        gate,
        generation,
      ),
      withoutHiddenRows(request.conversation),
      // A cursor is committed only for an event Chat's mapper accepted, and only while this is
      // still the current transport: an older one cannot move the cursor a newer one resumes from.
      // The reader's own signal and attachment checks run at this moment too.
      (event) => {
        if (generation === transportGeneration) acknowledgeEvent(event);
      },
    );
    return parkApprovals(
      frames,
      // An approval already decided here stays decided while the mount still has it pending.
      () => interrupts.filter((interrupt) => !decisions.has(interrupt.id)),
      opened.answerRowIds,
      announced,
      options.agentName,
      // The rows on screen when the turn began are the page's own: the terminal history leaves its
      // copy of them in place, so the run's notes belong on the rows the run made.
      (id) => !startIds.has(id),
      () => {
        if (generation === transportGeneration) assetRun = undefined;
      },
    );
  };

  return {
    transport,
    async resolveToolApproval(toolCallId, resolution) {
      const interrupt = interrupts.find((entry) => entry.toolCallId === toolCallId);
      if (interrupt === undefined) throw new ApprovalNotWaitingError(toolCallId);
      decisions.set(interrupt.id, resumeEntryFor(interrupt, resolution));
      return resultFor(toolCallId, resolution);
    },
    async attach(threadId, signal) {
      const current = ++attachGeneration;
      // One signal of the reader's own, ended by the caller's too. Safari collects the signal
      // `AbortSignal.any` makes once nothing else holds it, and then ending either ends no read.
      const reader = new AbortController();
      attachedReader = reader;
      if (signal?.aborted) reader.abort(signal.reason);
      signal?.addEventListener('abort', () => reader.abort(signal.reason), { once: true });
      // A row written while this read is out was written after it, whatever the answer holds.
      const before = options.conversation().ids;
      const unsent = new Set(
        before.filter((id) => {
          const metadata = options.conversation().messages[id]?.metadata;
          return (
            metadata?.[FOLLOW_UP_METADATA_KEY] === true ||
            metadata?.['_deliveryStatus'] !== undefined ||
            options.isCarried?.(id) === true
          );
        }),
      );
      const events = readEvents(
        () =>
          send(`${AG_UI_PATH}/threads/${encodeURIComponent(threadId)}/run`, {
            headers: {
              accept: 'text/event-stream',
              ...(lastAttachCursor === undefined ? {} : { 'Last-Event-ID': lastAttachCursor }),
            },
            signal: reader.signal,
          }),
        {
          onCursor: (cursor) => {
            if (!signal?.aborted && current === attachGeneration) lastAttachCursor = cursor;
          },
          onFrame: () => {
            if (!signal?.aborted && current === attachGeneration) options.onFrame?.();
          },
        },
      );
      const started = await events.next();
      // Even a thread with no run to attach to answers with an event the Bureau stamped.
      if (started.done !== true) options.clock?.observe(started.value);
      if (
        started.done === true ||
        !isRecord(started.value) ||
        started.value['type'] !== 'RUN_STARTED'
      ) {
        await events.return(undefined);
        // The thread has nothing going or waiting, so nothing answered for it can still be sent.
        setInterrupts([]);
        return undefined;
      }
      // An attach stream opens with the thread as a snapshot, which is what restores a transcript
      // the page never held.
      const snapshot = await events.next();
      const opening = [started.value, ...(snapshot.done === true ? [] : [snapshot.value])];
      if (signal?.aborted || current !== attachGeneration) {
        await events.return(undefined);
        return undefined;
      }
      const opened = opening;
      const messages =
        snapshot.done !== true && isMessagesSnapshot(snapshot.value) ? snapshot.value.messages : [];
      // A valid live-cursor resume has no snapshot: preserve the transcript already
      // on screen. A snapshot is authoritative and therefore starts from an empty
      // history so no stale row can survive the replacement.
      let restored: ConversationHistory;
      if (snapshot.done !== true && isMessagesSnapshot(snapshot.value)) {
        const read = { fetch: send, ...(signal === undefined ? {} : { signal }) };
        // The run the page attached to is the one whose wakeup it is parked on.
        // The event schema requires a `runId`, so the Bureau's own name for the run is only
        // preferred to it.
        const attachedRun = await getTask(
          nativeRunIdOf(started.value) ?? String(started.value['runId']),
          read,
        ).catch(() => undefined);
        // A thread stream can still replay RUN_STARTED after the run has settled. This is most
        // visible when review expiry closes an input-required run: its durable transcript still
        // contains the action-required receipt, but there is no live interrupt to re-park it.
        // Treat terminal task state as history-only so ChatSession does not strip that receipt for
        // a hidden attach turn that cannot produce another snapshot.
        if (
          attachedRun !== undefined &&
          (attachedRun.status === 'completed' ||
            attachedRun.status === 'failed' ||
            attachedRun.status === 'canceled') &&
          attachedRun.openWaits.length === 0
        ) {
          await events.return(undefined);
          setInterrupts([]);
          return undefined;
        }
        restored = await withTaskNotes(
          withStoredMemoryNotes(
            withoutImportTimes(
              mergeAGUIMessages(createConversationHistory({ id: threadId }), messages),
              messages,
            ),
            options.agentName(),
          ),
          attachedRun,
          read,
        );
        if (signal?.aborted || current !== attachGeneration) {
          await events.return(undefined);
          return undefined;
        }
      } else {
        restored = options.conversation();
      }
      // A rejoin from a cursor answers with the page's own rows, those written since among them.
      const since = new Set(options.conversation().ids.filter((id) => !before.includes(id)));
      attachedOver = new Set(
        [...before, ...restored.ids].filter((id) => !since.has(id) && !unsent.has(id)),
      );
      attached = (async function* () {
        try {
          for (const event of opened) {
            if (signal?.aborted || current !== attachGeneration) return;
            yield event;
          }
          for await (const event of events) {
            if (signal?.aborted || current !== attachGeneration) return;
            yield event;
          }
        } finally {
          await events.return(undefined);
        }
      })();
      return restored;
    },
    forgetCursor() {
      lastAttachCursor = undefined;
    },
    cutStart() {
      const start = unansweredStart;
      if (start === undefined || start.answered) return undefined;
      unansweredStart = undefined;
      start.cut = true;
      if (!start.issued) start.went.resolve(false);
      return { opener: start.opener, went: start.went.promise };
    },
    async storedIds(threadId, signal) {
      let messages: readonly unknown[];
      try {
        messages = await getThreadMessages(threadId, {
          fetch: send,
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (error) {
        // A thread the Bureau has no record of holds nothing.
        if (error instanceof HttpClientError && error.status === 404) return [];
        throw error;
      }
      const snapshot = { type: 'MESSAGES_SNAPSHOT', messages };
      if (!isMessagesSnapshot(snapshot)) {
        throw new Error('The server answered with messages this page cannot read.');
      }
      return mergeAGUIMessages(createConversationHistory({ id: threadId }), snapshot.messages).ids;
    },
    async history(threadId, signal) {
      // An attach that resumed from the old cursor would keep this history and replay the run from
      // past rows it does not hold, such as a parked call's result without its call.
      lastAttachCursor = undefined;
      let messages: readonly unknown[];
      try {
        messages = await getThreadMessages(threadId, {
          fetch: send,
          ...(options.sharedRead === true ? { shared: true } : {}),
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (error) {
        // A thread the Bureau has no record of, or that the caller may not read, has no history.
        if (error instanceof HttpClientError && error.status === 404) return undefined;
        throw error;
      }
      const snapshot = { type: 'MESSAGES_SNAPSHOT', messages };
      if (!isMessagesSnapshot(snapshot)) {
        throw new Error('The server answered with messages this page cannot read.');
      }
      const thread = withStoredMemoryNotes(
        withoutImportTimes(
          mergeAGUIMessages(createConversationHistory({ id: threadId }), snapshot.messages),
          snapshot.messages,
        ),
        options.agentName(),
      );
      // A shared reader receives the deliberately redacted transcript projection only. It must not
      // enrich that view through the owner's run or task routes, even when a separately privileged
      // reader could call those routes itself.
      if (options.sharedRead === true) return thread;
      // The stream said why a run stopped while it was watched and does not say it again, so the
      // run's own record is read. The line is a courtesy: a record that cannot be read leaves the
      // thread as it is rather than failing the page's read of it.
      const lastRun = await getLastRun(threadId, {
        fetch: send,
        ...(signal === undefined ? {} : { signal }),
      }).catch(() => {
        options.onRunRecordUnread?.();
        return undefined;
      });
      options.onLastRun?.(lastRun);
      const stoppedAt =
        lastRun === undefined || (lastRun.status !== 'failed' && lastRun.status !== 'canceled')
          ? undefined
          : Date.parse(lastRun.updatedAt);
      if (stoppedAt !== undefined && Number.isFinite(stoppedAt)) options.onRunStopped?.(stoppedAt);
      const noted = await withTaskNotes(thread, lastRun, {
        fetch: send,
        ...(signal === undefined ? {} : { signal }),
      });
      return withStopReason(noted, lastRun);
    },
    detach() {
      detached = true;
    },
    async cancelDroppedRun(unread?: string) {
      const runId = unread ?? unendedRunId;
      return runId === undefined ? undefined : cancelRun(runId, { tellsAtOnce: true });
    },
    holdAnswer,
    holdValue,
    releaseValue,
    owesResume: () => refusedResume && (decisions.size > 0 || answers.size > 0),
    owedResumeIncomplete: () => refusedResume && entriesOwed().incomplete,
    holdsAnswerRow: (rowId) => [...answers.values()].some((answer) => answer.rowId === rowId),
    takeSettledAnswerRows() {
      return settledAnswerRows.splice(0);
    },
    takeRefusal() {
      const taken = refusal;
      refusal = undefined;
      return taken;
    },
    drainAssets() {
      return unstamped.splice(0);
    },
    ownsRow: (id) => !turnStartIds.has(id),
    async discardAttach() {
      const dropped = attached;
      attached = undefined;
      await dropped?.return(undefined);
    },
  };
}
