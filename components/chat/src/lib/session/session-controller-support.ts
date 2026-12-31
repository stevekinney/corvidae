import type { ApprovalResolution } from '@lostgradient/cinder';
import type { JSONValue } from 'conversationalist';
import type { ChatAdapter, ChatToolResult } from '../components/chat/adapter/chat-adapter.ts';
import { isFollowUpMessage, removeMessage } from '../components/chat/builders.ts';
import type {
  ConversationHistory,
  MessageInput,
  ToolAction,
  ToolResult,
} from '../components/chat/conversation-model.ts';
import type { ChatAttachment } from '../components/chat/input/chat-attachment.ts';
import { getOwn } from '../utilities/get-own.ts';
import {
  decodeChatStreamEvents,
  guardChatStreamEvents,
  type ChatSerializedRunError,
  type ChatStreamEvent,
} from './stream-event-codec.ts';

/** Error raised when a transport emits a terminal `run.error` or `run.tripwire` frame. */
export class ChatRunFailureError extends Error {
  readonly runError: ChatSerializedRunError;

  constructor(runError: ChatSerializedRunError) {
    super(runError.message);
    this.name = 'ChatRunFailureError';
    this.runError = runError;
  }
}

/**
 * A holder's claim about how far the session had moved when it last looked.
 *
 * Carried by the host across an asynchronous fetch and handed back to
 * `adoptHistory`, which refuses anything captured before a write it has since
 * accepted. The shape is deliberately plain data so a host can put it in a
 * request, a store, or a closure without the controller caring.
 */
export type ChatHistoryToken = Readonly<{
  conversationId: string;
  generation: number;
  revision: number;
}>;

/**
 * Context supplied to each transport turn.
 *
 * `submissionId` names the user-initiated turn, so a host can correlate a
 * continuation with the submission that opened it. `historyToken` is the
 * token to hand back when this request's response carries an authoritative
 * snapshot. `isCurrent` is a LIVE reading, not a value: a long-lived
 * transport calls it again after every await to find out whether the work it
 * is about to do still has a reader.
 *
 * There is deliberately no `assistantMessageId` here. The authoritative
 * identifier for an assistant step belongs to the host and travels on the
 * `assistant.step.*` frames; a field on the request would invite a client to
 * mint one and would make the wire's identifier the second opinion.
 */
export type ChatSessionRequest = {
  conversation: ConversationHistory;
  signal: AbortSignal;
  turn: number;
  attachments: ChatAttachment[];
  submissionId: string;
  historyToken: ChatHistoryToken;
  isCurrent: () => boolean;
};
/** Supported transport return values, decoded lazily by the controller. */
export type ChatSessionTransportResult =
  AsyncIterable<ChatStreamEvent> | ReadableStream<Uint8Array> | Response;
/** Produces a stream for one controller turn. */
export type ChatSessionTransport = (
  request: ChatSessionRequest,
) => ChatSessionTransportResult | Promise<ChatSessionTransportResult>;
/**
 * Which side drives a conversation's execution for one submission.
 *
 * `browser` is the historical behaviour and stays the default: the client
 * owns the loop, so a turn that ended with every tool call resolved is the
 * cue to submit the next step. `server` says the host ran the whole turn
 * inside one response — every step already crossed the wire, so continuing
 * would either duplicate the turn or ask for a step the host has nothing to
 * answer with.
 *
 * Ownership is a property of the SUBMISSION, never of a frame. No terminal
 * frame promotes or demotes it: a host that wants the browser to continue
 * says so by being configured that way, not by what it happened to send.
 */
export type ChatExecutionOwner = 'browser' | 'server';

/**
 * What a `tool.*` activity frame reported about one call.
 *
 * Reduced per `toolCallId`, independent of transcript rows: the frames reach
 * the wire while the tool is still executing, ahead of the `tool_call` that
 * gives the call a row. Absent optional fields are omitted, never `undefined`.
 */
export type ChatToolActivity = { toolCallId: string; toolName: string } & (
  | { status: 'started' }
  | { status: 'progress'; percent?: number; message?: string }
  | { status: 'error'; error: JSONValue }
  | { status: 'policy-denied'; reason?: string }
);

/**
 * What an `elicitation.*` frame reported about one question.
 *
 * Each record carries exactly the fields of its own wire frame; `requestId`
 * is the sole correlation key between a request and its resolution.
 */
export type ChatElicitationActivity =
  | {
      status: 'requested';
      requestId: string;
      message: string;
      toolCallId?: string;
      action?: ChatToolResult['action'];
    }
  | { status: 'resolved'; requestId: string; accepted: boolean; toolCallId?: string };

/** What a `run.aborted` terminal reported. */
export type ChatRunAbortedNotice = { reason?: string };

/**
 * Calls an observer and routes its failure to `reportError`, whether it
 * throws or hands back a promise that rejects.
 *
 * The hooks are typed `=> void`, which TypeScript still lets an `async`
 * function satisfy; its rejection would otherwise surface after the
 * surrounding `try` has finished, as an unhandled rejection no one reports.
 * A failing observer never fails the run.
 */
export function notifyObserver(invoke: () => unknown, reportError: (error: unknown) => void): void {
  try {
    const result = invoke();
    if (
      typeof result === 'object' &&
      result !== null &&
      'then' in result &&
      typeof result.then === 'function'
    ) {
      Promise.resolve(result).then(undefined, reportError);
    }
  } catch (observerError) {
    reportError(observerError);
  }
}

/** Optional observers and approval handlers for controller lifecycle events. */
export type ChatSessionHooks = {
  onToolResult?: (result: ChatToolResult) => void;
  /** Called with the new record each time a `tool.*` activity frame is reduced. */
  onToolActivity?: (activity: ChatToolActivity) => void;
  /** Called with the new record each time an `elicitation.*` frame is reduced. */
  onElicitation?: (activity: ChatElicitationActivity) => void;
  /** Called once when a run ends on a `run.aborted` terminal. */
  onRunAborted?: (aborted: ChatRunAbortedNotice) => void;
  resolveToolApproval?: (
    toolCallId: string,
    resolution: ApprovalResolution,
  ) => Promise<ToolResult | undefined>;
  onError?: (error: unknown) => void;
  onStreamingChange?: (streaming: boolean) => void;
  /**
   * Called with the run's token when one of its turns hands its request to the
   * transport: every turn the controller runs, a hidden turn, a follow-up
   * promoted to a turn, and a retry included. A host that must know whether a
   * transport of its own is in flight holds the token until
   * {@link ChatSessionHooks.onTransportEnd} names it. An exception it throws is
   * reported through `onError` and does not stop the turn.
   */
  onTransportStart?: (runToken: number) => void;
  /**
   * Called with the same token once that turn's transport has settled, however
   * it ended. A later turn has a token at least as new, so a host that releases
   * only an equal token cannot let an older turn's end release a newer one. An
   * exception it throws is reported through `onError` and does not stop the
   * turn's cleanup.
   */
  onTransportEnd?: (runToken: number) => void;
};
/**
 * Identifies the follow-up a {@link ChatSessionRunInput} call is for.
 *
 * `messageId` is the id of the transcript row the controller appended. A host
 * passes it on as the session input's own id (`submitSessionInput` accepts a
 * caller-supplied `id`), so a retry of the same row is the same input.
 */
export type ChatSessionRunInputOptions = { messageId: string };

/**
 * The host-facing hook the controller calls with a follow-up. A distinct type
 * from `ChatAdapter.sendRunInput`: the component's hook has no row id to give
 * (a raw adapter used without the controller gets none), while the controller
 * always knows the row it appended.
 */
/**
 * What the host may report back once it admitted a follow-up: its receipt. A
 * `promoted` receipt (the turn is already in the conversation, as when an
 * input is replayed) marks the follow-up delivered even if its run sends no
 * terminal history, so it is never resent as a new turn.
 */
export type ChatSessionRunInputReceipt = { readonly state: string };

export type ChatSessionRunInput = (
  conversationId: string,
  message: MessageInput,
  attachments: ChatAttachment[],
  options: ChatSessionRunInputOptions,
) => Promise<void | ChatSessionRunInputReceipt>;

/**
 * What taking back a held follow-up came to: `retracted` when it will never be
 * delivered, `delivered` when the run had already taken it and it stands.
 */
export type ChatSessionRunInputRetraction = 'retracted' | 'delivered';

/**
 * The host-facing hook the controller calls to take back a follow-up the host
 * accepted and the run has not taken yet. `options.messageId` is the row's id,
 * which the host sent the input under.
 */
export type ChatSessionRetractRunInput = (
  conversationId: string,
  options: ChatSessionRunInputOptions,
) => Promise<ChatSessionRunInputRetraction>;

export type ChatSessionControllerOptions = {
  transport: ChatSessionTransport;
  getConversation: () => ConversationHistory;
  setConversation: (conversation: ConversationHistory) => void;
  /**
   * Hands a follow-up to the run in flight. Follow-ups are supported only for
   * server-owned runs (`executionOwner: 'server'`): with a browser-owned run the
   * option is ignored and a second turn during a run throws, as before. For a
   * server-owned run, providing it makes the controller's adapter expose
   * `ChatAdapter.sendRunInput`: a message submitted while a run is
   * active, or while a tool approval is pending, is appended to the transcript as
   * a pending follow-up row and handed here instead of being refused.
   *
   * The promise resolving is the acknowledgement: the host accepted the input.
   * Resolve only when the input's receipt is `accepted`, `queued`, or `promoted`
   * (`assertRunInputAccepted` checks this), and reject with an error that names
   * the state for anything else, including a `canceled` receipt from a
   * self-cancel and a replay of an input already cancelled. A rejection marks
   * the row failed with a retry. Once the run ends, an accepted follow-up its
   * terminal history does not name (or that ended with no history) was
   * cancelled: the row is promoted to an ordinary turn after the run ends, or
   * failed with a retry when this client pressed stop.
   * Omit the option and a second turn during a run throws,
   * as before.
   */
  sendRunInput?: ChatSessionRunInput;
  /**
   * Takes back a follow-up the host accepted and its run has not taken (the
   * Remove on a queued row). It is also asked about a message that reads "Not
   * sent" when the person removes it, a failed turn's own included, where
   * `delivered` keeps the row. Providing it, beside `sendRunInput`, makes the
   * controller's adapter expose `ChatAdapter.removeRunInput`, and changes what
   * acceptance means: an accepted follow-up stays queued (pending) until the run
   * takes it, which the host reports with
   * `ChatSessionController.markFollowUpsDelivered` or the run's terminal history
   * shows, because until then it can still be taken back. Resolve `retracted`
   * when the input will never be delivered, so its row leaves the transcript,
   * and `delivered` when the run already had it, so the row reads as sent.
   * Reject when the host could not say, and the row stays queued.
   *
   * Also asked when the person removes a follow-up that reads as not sent, since
   * a send that failed may have arrived: on `delivered` the row stays, as sent;
   * any other answer, or a rejection, removes it.
   */
  retractRunInput?: ChatSessionRetractRunInput;
  /**
   * The time a row the person writes is stamped with, as an ISO 8601 string: a turn's message and
   * a follow-up. A host whose server keeps its own clock passes that clock, so the transcript reads
   * one clock throughout. Omitted, the browser's clock.
   */
  now?: () => string;
  executionOwner?: ChatExecutionOwner;
  maxContinuationTurns?: number;
  hooks?: ChatSessionHooks;
};
/**
 * The environment a row the person writes is appended under: the host's clock when it gave one
 * (`ChatSessionControllerOptions.now`), else the default.
 */
export function ownRowEnvironment(
  options: Pick<ChatSessionControllerOptions, 'now'>,
): { now: () => string } | undefined {
  return options.now === undefined ? undefined : { now: options.now };
}

/**
 * What a host learned about one approval's deadline from an authority the transcript does not
 * carry, such as the server's review of it (COR-2280). `expectedAction` is the approval action the
 * host read from the controller's own result before it asked, so an answer that comes back after
 * the approval changed cannot land on the new one.
 */
export type ChatApprovalExpiryObservation = {
  /** The call whose approval the observation is about. */
  toolCallId: string;
  /** When the approval stops being answerable, as an ISO 8601 time or anything `Date.parse` reads. */
  expiresAt: string;
  /** The approval action the observation was asked about, exactly as the transcript held it. */
  expectedAction: Extract<ToolAction, { type: 'approval' }>;
};

export type ChatSessionController = {
  adapter: ChatAdapter;
  /** Starts an internal attach/resume transport turn without deleting visible pending history. */
  sendHiddenMessage: () => Promise<void>;
  stop: () => Promise<void>;
  /**
   * Imports an approval's deadline the host learned elsewhere (COR-2280). It applies only to a call
   * whose current result is an `action_required` approval whose action is structurally the
   * `expectedAction`, and only for a valid instant; anything else returns `false` and changes
   * nothing. An accepted observation rewrites the action's `expiresAt` as a canonical ISO time, in
   * place (the row keeps its id, order and metadata, and every other field), writes nothing when it
   * already reads so, and updates whether that one call still holds the next turn back, read on the
   * host's clock (`now`). It returns `true` then, an unchanged deadline included. It never decides
   * an approval, grants nothing, and leaves every other call's prepared decision and owner alone.
   * It fences the action, not a server round: a host checks its own round and generation first.
   */
  reconcileApprovalExpiry: (observation: ChatApprovalExpiryObservation) => boolean;
  /** The session's position right now, to carry across an asynchronous read. */
  captureHistoryToken: () => ChatHistoryToken;
  /** Whether a token still describes the session its holder last saw. */
  isHistoryTokenCurrent: (token: ChatHistoryToken) => boolean;
  /**
   * Installs a full-session snapshot, or refuses it.
   *
   * Refused while a run is in flight, when the token has been retired, and
   * when the snapshot belongs to another conversation. Returns whether it was
   * installed, so a caller can tell "applied" from "silently dropped".
   */
  adoptHistory: (history: ConversationHistory, token: ChatHistoryToken) => boolean;
  /**
   * The host's word that its run took these follow-ups (by row id) into the
   * conversation, as when its server announces the step that took them. Each
   * row reads as a sent message from then on, Remove no longer applies, and the
   * run's end does not resend it. Unless an answer is already being drawn, the
   * rows also move after everything drawn so far, ahead of the answer to them,
   * so call this before the first frame of the step that took them. Ids the
   * controller is not holding are ignored.
   */
  markFollowUpsDelivered: (messageIds: Iterable<string>) => void;
  /**
   * The host read its thread and found these rows, shown as not sent, in it:
   * `threadIds` is the thread's own order. Each of them still marked not sent
   * reads as sent and moves to where the thread holds it, and the run's end does
   * not resend it. No other row changes and none is removed, so a read can be
   * applied beside anything this session alone holds.
   */
  markFollowUpsStored: (messageIds: Iterable<string>, threadIds: readonly string[]) => void;
  /**
   * A request that starts a turn carries these messages and has had no answer. Each reads as the
   * turn's own message does, and as not sent if the turn ends before `markTaken` names it.
   */
  markCarried: (messageIds: Iterable<string>) => void;
  /**
   * A request announced by `markCarried` is over, and did not take these: it was refused, lost or
   * given up. Call it once for each request that `markTaken` did not answer. Until then a message
   * it carries reads as sent, whether or not the person stopped its turn.
   */
  markCarryEnded: (messageIds: Iterable<string>) => void;
  /** The host's thread holds these: they read as sent from now on, and are not sent again. */
  markTaken: (messageIds: Iterable<string>) => void;
  /**
   * The thread was read and no run is going that would take these: each follow-up among them that
   * was still on its way reads as not sent.
   */
  abandonWaiting: (messageIds: Iterable<string>) => void;
  /**
   * Whether the person removed this message and the thread has not been seen to hold it. A host
   * that reads the thread names such a message in `markTaken` when the thread has it after all.
   */
  isRemoved: (messageId: string) => boolean;
  /** Whether a request still carries this message, so it reads as sent with no word it is. */
  isCarried: (messageId: string) => boolean;
  /**
   * `conversation` with each row's delivery status saying what the session knows of the message.
   * A host that writes the conversation itself passes it through here.
   */
  settleDelivery: (conversation: ConversationHistory) => ConversationHistory;
  /**
   * Appends the row of a message the host is not ready to send, shown as being
   * sent, and returns its identifier. Nothing is sent until `sendHeld`. The
   * person may remove it meanwhile.
   */
  holdMessage: (message: MessageInput, attachments: ChatAttachment[]) => string | undefined;
  /**
   * Sends a held row as a turn of its own, or, if a turn of the person's is
   * running by now, as input to it. Does nothing for a row no longer held.
   * Rejects, leaving the row held, while a turn that cannot take it is working
   * (a hidden turn, or any turn without `sendRunInput`) and while a tool
   * approval waits.
   */
  sendHeld: (messageId: string) => Promise<void>;
  /** Whether a row is still held: not removed, sent, or marked not sent. */
  isHeld: (messageId: string) => boolean;
  /** Marks a held row not sent, with Retry and Remove. */
  failHeld: (messageId: string) => void;
  /** Takes a held row out, for a message that goes out as something else, such as an answer. */
  releaseHeld: (messageId: string) => void;
  /**
   * Marks the row of a turn that was stopped before the host heard of it as not
   * sent, with Retry and Remove.
   */
  markUnsent: (messageId: string) => void;
  /** The host took a row marked by `markUnsent` after all: it reads as sent, where it is. */
  markSent: (messageId: string) => void;
  /**
   * Retires every outstanding token and aborts work in flight.
   *
   * The host calls this when something it owns — a navigation, a surface
   * teardown — means nothing already in flight should be allowed to land. The
   * controller has no opinion about URLs, visibility or refresh cadence; this
   * is the one seam through which those decisions reach it.
   */
  invalidate: () => void;
  dispose: () => void;
};

export async function decodeTransportResult(
  result: ChatSessionTransportResult,
  onProtocolError: (error: unknown) => void,
): Promise<AsyncIterable<ChatStreamEvent>> {
  const decodeOptions = { onProtocolError };
  if (result instanceof Response) {
    if (!result.ok || !result.body) throw new Error(await result.text());
    return decodeChatStreamEvents(result.body, decodeOptions);
  }
  if (result instanceof ReadableStream) return decodeChatStreamEvents(result, decodeOptions);
  return guardChatStreamEvents(result, decodeOptions);
}

export function cleanIncompleteToolRows(
  history: ConversationHistory,
  userMessageId?: string,
): ConversationHistory {
  const start = userMessageId ? history.ids.indexOf(userMessageId) : -1;
  const suffix = history.ids.slice(start + 1);
  const calls = new Set<string>();
  const results = new Set<string>();
  for (const id of suffix) {
    const message = getOwn(history.messages, id);
    if (message?.role === 'tool-call' && message.toolCall) calls.add(message.toolCall.id);
    if (message?.role === 'tool-result' && message.toolResult)
      results.add(message.toolResult.callId);
  }
  const incomplete = suffix.filter((id) => {
    const message = getOwn(history.messages, id);
    return (
      (message?.role === 'tool-call' && message.toolCall && !results.has(message.toolCall.id)) ||
      (message?.role === 'tool-result' &&
        message.toolResult &&
        !calls.has(message.toolResult.callId))
    );
  });
  return incomplete.toReversed().reduce((current, id) => removeMessage(current, id), history);
}

export function pruneMessageAttachments(
  history: ConversationHistory,
  attachments: Map<string, ChatAttachment[]>,
  resolvedApprovalOwners: Set<string>,
): void {
  const retainedOwners = new Set<string>();
  const callOwners = new Map<string, string>();
  let latestUserMessageId: string | undefined;
  for (const id of history.ids) {
    const message = getOwn(history.messages, id);
    latestUserMessageId = recordAttachmentOwnership(
      id,
      message,
      latestUserMessageId,
      retainedOwners,
      callOwners,
    );
  }
  for (const owner of resolvedApprovalOwners) retainedOwners.add(owner);
  for (const id of attachments.keys()) {
    if (!retainedOwners.has(id)) attachments.delete(id);
  }
}

function recordAttachmentOwnership(
  id: string,
  message: ConversationHistory['messages'][string] | undefined,
  latestUserMessageId: string | undefined,
  retainedOwners: Set<string>,
  callOwners: Map<string, string>,
): string | undefined {
  if (message?.role === 'user') {
    retainedOwners.add(id);
    // A follow-up keeps its own attachments, but never owns a tool call.
    return isFollowUpMessage(message) ? latestUserMessageId : id;
  }
  recordToolCallOwner(message, latestUserMessageId, callOwners);
  recordToolResultOwner(message, callOwners, retainedOwners);
  return latestUserMessageId;
}

function recordToolCallOwner(
  message: ConversationHistory['messages'][string] | undefined,
  latestUserMessageId: string | undefined,
  callOwners: Map<string, string>,
): void {
  if (message?.role === 'tool-call' && message.toolCall && latestUserMessageId)
    callOwners.set(message.toolCall.id, latestUserMessageId);
}

function recordToolResultOwner(
  message: ConversationHistory['messages'][string] | undefined,
  callOwners: Map<string, string>,
  retainedOwners: Set<string>,
): void {
  if (message?.role !== 'tool-result' || message.toolResult?.outcome !== 'action_required') return;
  const owner = callOwners.get(message.toolResult.callId);
  if (message.toolResult.action && owner) retainedOwners.add(owner);
}
