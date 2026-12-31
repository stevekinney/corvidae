/**
 * Optional adapter event/transport seam for the Chat component.
 *
 * `ChatAdapter` names the send / retry / edit / stop / tool-approval / history /
 * real-time contract around the existing `conversation` prop WITHOUT coupling
 * Chat to any transport. It is purely an event boundary — NOT a second
 * conversation model. Every method parameter and every push payload uses the
 * Conversationalist types from `../conversation-model.ts`, so a consumer whose
 * authoritative transcript lives in `conversationalist` can pass a plain
 * `ConversationHistory` snapshot to `<Chat>` and wire an adapter with zero
 * adaptation. This module is TYPE-ONLY — it ships no runtime code and imports
 * nothing at runtime, so it is trivially SSR-safe.
 *
 * The adapter is always optional. When omitted, Chat behaves exactly as it does
 * with its plain callback props (`onSubmit` / `onRetry` / `onEdit` /
 * `onStopGenerating`); the internal command dispatcher routes both paths
 * identically (adapter method first, callback fallback).
 *
 * @module
 */

import type { ApprovalFact, ApprovalResolution } from '@lostgradient/cinder';
import type { TypingParticipant } from '../chat.types.ts';
import type { Message, MessageInput, ToolCall, ToolResult } from '../conversation-model.ts';
import type { ChatAttachment } from '../input/chat-attachment.ts';
import type { ToolApprovalAction, ToolCallPresentation } from '../utilities/types.ts';

/**
 * A read-receipt push event: a message was read at a point in time. The payload
 * is an object (not positional args) so later tasks can extend it — e.g. with a
 * participant id — without a breaking signature change.
 */
export type ChatReadReceiptEvent = {
  /** The id of the message that was read. */
  messageId: string;
  /** ISO-8601 timestamp at which the message was read. */
  readAt: string;
  /**
   * Optional list of reader display names. When present, the read receipt badge
   * will show "Read by Alice, Bob" in its accessible label.
   */
  readBy?: string[];
};

/** A tool result plus an optional JSON-safe provider extension for approval state. */
/**
 * Re-exported from the wire types, which own it now: the transport contract is
 * compiled by producers that render nothing, so it cannot depend on this file.
 */
export type { ChatToolResult } from '../../../session/stream-event-codec-types.ts';

/**
 * Push handlers Chat hands to {@link ChatAdapter.subscribe}. The adapter invokes
 * these as real-time transport events arrive.
 *
 * Streaming handlers drive Chat's own imperative streaming buffer
 * (`onStreamBegin`/`onTokenPush`/`onStreamEnd` → `beginStreaming`/`pushToken`/
 * `endStreaming`), so a push-driven stream is fully self-contained — the
 * consumer does not also have to call the imperative API by hand.
 *
 * Transcript/peripheral handlers (`onMessage`/`onTypingChange`/`onReadReceipt`)
 * concern state Chat does NOT own (the consumer owns `conversation`), so Chat
 * forwards them verbatim to the matching pass-through callback props. It never
 * mutates `conversation` in response.
 *
 * These handlers are ordinarily invoked later, out-of-band, as real transport
 * events arrive — by which point Chat's mount `$effect` has already finished
 * running, so a synchronous `$state` write inside a handler is safe. The one
 * exception: if `subscribe` itself calls a handler SYNCHRONOUSLY before
 * returning (e.g. replaying a buffered event during setup), that call still
 * runs inside the same `$effect` `subscribe` was invoked from.
 *
 * That matters even if the replaying code contains no `$state` write of its
 * own: `onTypingChange` and `onReadReceipt` write to Chat's OWN internal
 * typing/read-receipt state before forwarding to the matching consumer
 * callback prop, and that consumer callback may write `$state` too — neither
 * of those writes is something the adapter author controls or can "defer"
 * from inside their own code. Defer the CALL to the handler itself instead
 * (e.g. `queueMicrotask(() => handlers.onMessage(message))`) — the same
 * technique {@link ChatAdapter.subscribe}'s own doc uses for a synchronous
 * `$state` write inside `subscribe` itself.
 */
export type ChatPushHandlers = {
  /** A new (or updated) message arrived. Forwarded to the consumer; Chat does not mutate the transcript. */
  onMessage: (message: Message) => void;
  /** Complete snapshot of participants currently typing. Forwarded to the consumer. */
  onTypingChange: (participants: TypingParticipant[]) => void;
  /** A read receipt arrived. Forwarded to the consumer. */
  onReadReceipt: (event: ChatReadReceiptEvent) => void;
  /** Streaming began for a message — drives Chat's `beginStreaming(messageId)`. */
  onStreamBegin: (messageId: string) => void;
  /** A streaming token arrived — drives Chat's `pushToken(token)`. */
  onTokenPush: (token: string) => void;
  /** Streaming ended — drives Chat's `endStreaming()`. */
  onStreamEnd: () => void;
};

/**
 * What a host knows about a tool approval that the approval action does not carry. Chat draws
 * every approval as the explicit decision surface: the action as the title, a danger badge when it
 * cannot be undone, a sentence about the pause, Tool, Target, Amount and Command facts, a named
 * primary action that arms on its first press when it is irreversible, and a retained receipt once
 * it is decided. The action carries the Tool and the Command, and may carry its own `irreversible`,
 * `consequence` and `why`; this adds the rest, and where both say something, this wins.
 */
export type ChatApprovalDetails = {
  /** How risky the tool is, when the host knows better. Overrides the approval action's own `risk`. */
  risk?: ToolApprovalAction['risk'] | undefined;
  /**
   * Whether the operation cannot be undone: an irreversible primary arms on its first press.
   * Overrides the approval action's own `irreversible`.
   */
  irreversible?: boolean | undefined;
  /**
   * Whether approving takes a second press although the operation is not known to be irreversible,
   * as for a dangerous tool. An irreversible operation always takes one.
   */
  requiresSecondPress?: boolean | undefined;
  /** The primary action's own words, such as `Refund $42.00`. Default `Approve`. */
  approveLabel?: string | undefined;
  /** One sentence about the pause, such as `The agent is paused until you decide.`. */
  pauseSentence?: string | undefined;
  /** Facts written after the tool, such as Target and Amount. The command comes from the action. */
  facts?: ApprovalFact[] | undefined;
  /** Why the agent wants to do this, offered as a disclosure. Overrides the approval action's own `why`. */
  why?: string | undefined;
};

/** Result of an adapter-owned tool approval command. */
export type ChatToolApprovalResolution = 'resolved' | 'pending';

/**
 * Optional command/transport boundary around `<Chat conversation={…}>`.
 *
 * Only `sendMessage` is required; everything else is optional so an adapter can
 * opt into exactly the capabilities its transport supports. Command methods
 * return `Promise<void>` — Chat awaits them and routes any failure (a rejected
 * promise OR a synchronous throw from the method) to `onAdapterError` rather
 * than swallowing it.
 *
 * The optional `resolveToolApproval` (consumed by the approval card) and
 * `loadOlderMessages` (consumed by the load-history task) are declared here so
 * the seam is complete.
 */
export type ChatAdapter = {
  /** Supplies connector-neutral activity prose and an icon category for tool calls. */
  describeToolCall?: (toolCall: ToolCall, result?: ToolResult) => ToolCallPresentation | undefined;
  /**
   * Describes a tool approval beyond what its action carries (see {@link ChatApprovalDetails}).
   * Called while the transcript derives the approval's part, with the call's id and name and the
   * approval action. Return `undefined` to add nothing: the approval then reads as the action
   * alone. A throw is treated as `undefined`.
   */
  describeApproval?: (
    toolCall: { id: string; name: string },
    action: ToolApprovalAction,
  ) => ChatApprovalDetails | undefined;
  /** Send a composed message with its attachments. */
  sendMessage: (message: MessageInput, attachments: ChatAttachment[]) => Promise<void>;
  /**
   * Deliver a follow-up to the run that is already working on `conversationId`,
   * instead of starting a new turn. Takes the same message and attachments as
   * {@link ChatAdapter.sendMessage}.
   *
   * Providing it is the opt-in for follow-ups during an active run: Chat keeps
   * the composer enabled while `streaming` is `true` (and while a tool approval
   * is pending), shows Send beside Stop, and routes a submission here rather
   * than to `sendMessage`. The returned promise resolving is the
   * acknowledgement: the message shows as pending in the transcript until then,
   * and a rejection marks it failed with a retry action without touching the
   * run. Omit it and the composer stays disabled during a run, as before.
   *
   * Follow-ups are supported only for server-owned runs: the session controller
   * exposes this hook only when it was created with `executionOwner: 'server'`.
   *
   * This hook has three arguments and no row id. The session controller's
   * host-facing `sendRunInput` is a distinct type that also receives the id of
   * the transcript row it appended.
   */
  sendRunInput?: (
    conversationId: string,
    message: MessageInput,
    attachments: ChatAttachment[],
  ) => Promise<void>;
  /**
   * Set by an adapter that already hands its `sendRunInput` calls to the host one
   * at a time, in the order sent (the session controller's adapter does). Chat
   * otherwise queues the calls itself, which would hold a second follow-up out of
   * the transcript until the first is acknowledged.
   */
  ordersRunInput?: boolean;
  /**
   * Take back a message the agent does not have: the Remove on a queued
   * message, and beside Retry under "Not sent", in the transcript presentation.
   * The returned promise resolves once it is settled: its row has left the
   * transcript, or, when the run had already taken it, reads as a sent message.
   * A rejection leaves the row as it was. Chat offers Remove only when this is provided
   * (or the host passes `onRemoveQueued`). The session controller exposes it when
   * its host can retract input (`retractRunInput`).
   */
  removeRunInput?: (messageId: string) => Promise<void>;
  /** Retry a previously-failed message by id. */
  retryMessage?: (messageId: string) => Promise<void>;
  /** Commit an edit to a user message. */
  editMessage?: (event: { messageId: string; content: string }) => Promise<void>;
  /**
   * Stop an in-progress generation for a message: the latest reply, or the latest message when
   * no reply has a row yet (a run the host shows as reconnecting may have written none).
   */
  stopGenerating?: (messageId: string) => Promise<void>;
  /**
   * Load a page of older messages for the given conversation. Returns whether
   * more remain. (UI wired by the load-history task.)
   */
  loadOlderMessages?: (conversationId: string) => Promise<{ hasMore: boolean }>;
  /**
   * Subscribe to real-time events for a conversation. Receives the conversation
   * id (so the transport knows which channel to open) plus the push handlers,
   * and returns an unsubscribe function Chat calls on teardown.
   *
   * Chat calls `subscribe` from inside its own internal mount `$effect` (it
   * re-subscribes when the adapter reference or the conversation id changes).
   * That means `subscribe` runs WHILE that effect is still settling, so a
   * SYNCHRONOUS `$state` write inside `subscribe` (e.g. logging that it was
   * called, for a debug panel) can re-enter Svelte's effect flush and throw
   * `effect_update_depth_exceeded` — even a trivial, no-op `subscribe` that
   * writes state directly can trigger it as soon as another reactive update
   * (like composer input) is in flight alongside the mount-time call.
   *
   * Defer any `$state` write performed inside `subscribe` (or inside a handler
   * `subscribe` invokes synchronously before returning — see
   * {@link ChatPushHandlers}) out of the current flush, for example with
   * `queueMicrotask`:
   *
   * ```ts
   * subscribe: (conversationId, handlers) => {
   *   queueMicrotask(() => {
   *     eventLog = [...eventLog, `subscribed to "${conversationId}"`];
   *   });
   *   return transport.open(conversationId, handlers);
   * },
   * ```
   *
   * `tick()` also defers the write, if you need Svelte's own update cycle
   * rather than a microtask. Do NOT `await` it here — `subscribe` must return
   * its teardown function synchronously, so awaiting would make `subscribe`
   * async and break that contract. Kick it off without awaiting instead:
   *
   * ```ts
   * subscribe: (conversationId, handlers) => {
   *   void tick().then(() => {
   *     eventLog = [...eventLog, `subscribed to "${conversationId}"`];
   *   });
   *   return transport.open(conversationId, handlers);
   * },
   * ```
   *
   * Handlers invoked later, out-of-band, as real transport events arrive are
   * NOT subject to this constraint — by then Chat's mount effect has already
   * finished running.
   */
  subscribe?: (conversationId: string, handlers: ChatPushHandlers) => () => void;
  /** Resolve an action-required approval with the full decision payload. */
  resolveToolApproval?: (
    toolCallId: string,
    resolution: ApprovalResolution,
  ) => Promise<void | ChatToolApprovalResolution>;
};

/**
 * The set of commands the internal dispatcher routes. Used to tag an
 * {@link ChatAdapterErrorEvent} so a consumer can tell which command failed.
 */
export type ChatCommand =
  | 'sendMessage'
  | 'sendRunInput'
  | 'removeRunInput'
  | 'retryMessage'
  | 'editMessage'
  | 'stopGenerating'
  | 'loadOlderMessages'
  | 'resolveToolApproval';

/** Error event surfaced when an adapter command fails (rejection or sync throw). */
export type ChatAdapterErrorEvent = {
  /** Which command's adapter method failed. */
  command: ChatCommand;
  /** The thrown value. */
  error: unknown;
};

/** Re-export the mirror types an adapter author needs, from one place. */
export type { Message, MessageInput, ToolCall, ToolResult };
