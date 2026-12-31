/**
 * Chat data model types built on top of the published Conversationalist model.
 *
 * Core types live in `../conversation-model.ts`; this module provides only
 * project-specific extensions, including the cinder-OWNED render-part layer
 * (`ChatMessagePart`) that sits on top of the structural `Message` mirror.
 */

import type { ApprovalState } from '@lostgradient/cinder';
import type { ChatApprovalDetails } from '../adapter/chat-adapter.ts';
import type {
  Message,
  MultiModalContent,
  ToMarkdownOptions,
  ToolAction,
  ToolCall,
  ToolCallPair,
  ToolResult,
} from '../conversation-model.ts';
import type { QuestionAnswerRecord } from '../question/question-answer.ts';

/**
 * Delivery status for messages in the UI.
 * This is transient state stored in message metadata with a `_` prefix
 * (e.g., `_deliveryStatus`) so it's automatically stripped on export.
 */
export type DeliveryStatus = 'draft' | 'sending' | 'sent' | 'failed';

/**
 * Options for exporting a chat transcript. Equivalent to the published
 * {@link ToMarkdownOptions} (which already carries `includeHidden`,
 * `redactHiddenContent`, and the redaction controls); exposed under a
 * chat-specific name for the public `@lostgradient/chat` surface.
 */
export type ChatExportOptions = ToMarkdownOptions;

/**
 * A markdown render part — the effective body text of a message.
 *
 * `content` is always the full effective text (streaming `overrideContent` is
 * resolved into it by `deriveMessageParts`, so the part is render-ready). The
 * streaming/expanded flags are presentation hints the renderer forwards to the
 * markdown sub-component; they never become authoritative transcript data.
 */
export type MarkdownMessagePart = {
  type: 'markdown';
  /** Stable identity for the keyed `{#each}` over parts. */
  key: string;
  content: string;
  /** Whether this part is being streamed (drives the cursor/tail affordance). */
  streaming: boolean;
  /** Whether long content is fully expanded (drives truncation). */
  expanded: boolean;
};

/**
 * A tool-call render part — one tool invocation paired with its result, if one
 * exists yet.
 *
 * `pair` is the resolved {@link ToolCallPair} threaded in through
 * `MessagePartDerivationContext`. When no result has arrived (the pairing is
 * still pending), `pair.result` is `undefined` — the part is still emitted so a
 * pending tool call renders rather than silently falling back to text.
 */
export type ToolCallMessagePart = {
  type: 'tool-call';
  /** Stable identity, derived from the message id + the tool call id. */
  key: string;
  pair: ToolCallPair;
  presentation?: ToolCallPresentation;
  /** The call's approval state, when it asked for one; a denial reads Denied. */
  approvalState?: ApprovalState;
};

export type ToolCallKind = 'search' | 'fetch' | 'write' | 'execute' | 'reason' | 'other';
export type ToolCallTense = 'present' | 'past' | 'failed';
/**
 * How a host words one tool call: a verb in the form its tense needs, and what the call acted on.
 * Chat puts the two together as written and never inflects the verb.
 */
export type ToolCallPresentation = {
  /**
   * The verb, in the form `tense` reads it in: the present participle while the call runs
   * ("Fetching"), the past tense once it worked ("Fetched"), and the base form when it failed
   * ("fetch"), which Chat reads as "Failed to fetch". A failed verb's first capital is lowered
   * when the next letter is lowercase, so "Fetch" reads "Failed to fetch" and "SSH" stays.
   */
  verb: string;
  /** Whether the call is running (`present`), worked (`past`) or `failed`. */
  tense: ToolCallTense;
  /** What the call acted on, after the verb ("a source"). */
  detail?: string;
  /** What kind of work the call does, which picks its icon. */
  kind?: ToolCallKind;
};

/**
 * A tool-result render part — the outcome of a tool call rendered on its own.
 *
 * Used for tool-result messages that are NOT folded into a paired tool-call
 * card (the container hides paired results). Carries the structured
 * {@link ToolResult} so the renderer can branch on `outcome` for error /
 * action-required / success styling, exactly as the historical role-branch did.
 */
export type ToolResultMessagePart = {
  type: 'tool-result';
  /** Stable identity, derived from the message id + the result's call id. */
  key: string;
  result: ToolResult;
};

/**
 * An image render part — a single image segment of multi-modal message content.
 *
 * Carries the original {@link MultiModalContent} image so the renderer can hand
 * it to the existing attachment view (url, alt text, lightbox).
 */
export type ImageMessagePart = {
  type: 'image';
  /** Stable identity, derived from the message id + the image's content index. */
  key: string;
  image: Extract<MultiModalContent, { type: 'image' }>;
};

/** Optional decision context travels with newer approval actions; older stored actions omit it. */
export type ToolApprovalAction = Extract<ToolAction, { type: 'approval' }> & {
  readonly irreversible?: boolean | undefined;
  readonly consequence?: string | undefined;
  readonly why?: string | undefined;
};

/**
 * A tool-approval render part — emitted in place of a `tool-result` part only
 * when the result's `outcome === 'action_required'` and the action is an
 * explicit approval request. Input requests render as a
 * {@link ToolInputMessagePart}.
 *
 * The state is UI-only and comes from the container's approval state map; it is
 * never written back to the transcript.
 */
export type ToolApprovalMessagePart = {
  /** Discriminant for an approval card in the message. */
  type: 'tool-approval';
  /** Stable identity, derived from the message id + the tool result's call id. */
  key: string;
  /** Call identifier used to match the approval to the tool invocation. */
  toolCallId: string;
  /** Name of the tool waiting for approval. */
  toolName: string;
  /** Approval request supplied by the tool result. */
  action: ToolApprovalAction;
  /** Display state supplied by the approval state map. */
  state: ApprovalState;
  /** Whether the host is currently submitting the approval decision. */
  resolutionInFlight: boolean;
  /** What the adapter knows about the approval beyond its action. Present, the part draws the explicit decision surface. */
  details?: ChatApprovalDetails;
  /** The decision made here, kept so the part reads as a receipt: when, and the note that went with it. */
  receipt?: ToolApprovalReceipt;
};

/**
 * The decision a person made on a tool approval: in this chat, or (read from the result row's
 * `approvalDecision` metadata) wherever it was recorded.
 */
export type ToolApprovalReceipt = {
  /** When it was decided, in epoch milliseconds. */
  decidedAt: number;
  /** Who decided, as the receipt says it: "Approved by Priya Raman". Absent, the reader did (`you`). */
  decidedBy?: string;
  /** Where it was decided when that was not here, such as `Reviews`. */
  decidedIn?: string;
  /** Where `decidedIn` leads: the receipt writes the place as a link to it. */
  decidedInHref?: string;
  /** The note that went with the decision, when the person left one. */
  reason?: string;
  /** The host result received after the approval was applied, when one exists. */
  result?: string;
};

/**
 * A tool approval decided in this chat, kept by tool-call id so it stays in the transcript as a
 * receipt after the run resumes and its result stops asking.
 */
export type ToolApprovalReceiptRecord = {
  toolName: string;
  action: ToolApprovalAction;
  state: ApprovalState;
  receipt: ToolApprovalReceipt;
};

/**
 * A tool-input render part — emitted in place of a `tool-result` part when the
 * result's `outcome === 'action_required'` and the action asks for structured
 * input with a JSON Schema object. The renderer shows the schema as a Cinder
 * `SchemaForm` and forwards a valid submission as `(toolCallId, value)`.
 *
 * An input action without an object schema keeps the neutral tool-result
 * presentation, because there is no form to render.
 */
export type ToolInputMessagePart = {
  type: 'tool-input';
  /** Stable identity, derived from the message id + the tool result's call id. */
  key: string;
  toolCallId: string;
  toolName: string;
  /** The action's message: the question, which is the request's one visible heading and the name of its region. */
  message: string | undefined;
  /** The JSON Schema object the form renders and validates against. */
  schema: Record<string, unknown>;
  /**
   * Whether the run has moved on: the result no longer asks for input, so only the "You
   * answered" row remains. A resolved question cannot be changed or answered again.
   */
  resolved?: boolean;
};

/**
 * A reasoning render part — an extended thinking block shown before the
 * assistant's final answer.
 *
 * Renders as a collapsible disclosure with a left-accent border. While
 * streaming, the toggle is disabled and a pulsing dot is shown; the expanded
 * region uses `aria-live="off"` during streaming to avoid token-by-token
 * announcements, and one polite "Reasoning complete." fires when streaming ends.
 *
 * Source: `message.metadata['cinder:reasoning']` (a string) or the explicit
 * `messageReasoning` prop on Chat. Never a required transcript field.
 */
export type ReasoningMessagePart = {
  type: 'reasoning';
  /** Stable identity, derived from the message id. */
  key: string;
  content: string;
  /** Optional concise reasoning checkpoints rendered ahead of the full body. */
  summary?: string[] | undefined;
  /** Whether this reasoning block is currently streaming. */
  streaming: boolean;
};

export type ReasoningInfo = {
  content: string;
  summary?: string[] | undefined;
};

export type TranscriptEntryKind =
  'interrupted' | 'redirect' | 'stateChange' | 'slashCommand' | 'turnSummary';

export type TranscriptEntryInfo = {
  kind: TranscriptEntryKind;
  content: string;
};

export type TranscriptEntryMessagePart = TranscriptEntryInfo & {
  type: 'transcript-entry';
  key: string;
};

/** Where a child run stands: running, or one of the three ways it ends. */
export type ChildRunStatus = 'running' | 'completed' | 'failed' | 'aborted';

type ChildRunActivity = {
  readonly id: string;
  readonly text: string;
  readonly kind?: 'command' | 'file' | 'message';
  readonly running?: boolean;
  readonly durationMs?: number;
  readonly detail?: string;
  readonly added?: number;
  readonly removed?: number;
};

/**
 * A line a run leaves under a message, sourced from `message.metadata['cinder:notes']`: a memory
 * record the agent wrote (`memory`), a time the run parked itself until (`wakeup`), a run it handed
 * work to (`child-run`), or why the run stopped (`stopped`). `id` is the note's stable identity
 * within its message. An `href` is a path inside the host application; Chat renders it as a link
 * only when it starts with `/` and still resolves inside the host (not `//host` or `/\host`).
 */
export type MessageNoteInfo =
  | {
      kind: 'memory';
      id: string;
      /** The record's identifier. */
      recordId: string;
      /** The collection the record was written to. */
      collection: string;
      /** The record's memory class, for example `episodic`. */
      memoryClass: string;
      href?: string;
    }
  | {
      kind: 'wakeup';
      id: string;
      /** When the run is due to continue, in milliseconds since the Unix epoch. */
      wakeAt: number;
      /** The note the run left for itself, when it left one. */
      note?: string;
    }
  | {
      kind: 'child-run';
      id: string;
      childRunId: string;
      toolCallId?: string;
      /** The agent the child runs as. */
      agentName: string;
      status: ChildRunStatus;
      billing?: 'plan-token' | 'api-key';
      startedAt?: number;
      endedAt?: number;
      activity?: readonly ChildRunActivity[];
      review?: { readonly subject: string; readonly href: string };
      href?: string;
    }
  | {
      kind: 'stopped';
      id: string;
      /** Why the last run stopped, in words. */
      reason: string;
      /**
       * Whether the run failed rather than being stopped on purpose. A failed run's note is a
       * status line in danger text with an error glyph, and the host can put a Retry beside it
       * (`noteAction`); a stop the person asked for is a neutral line.
       */
      failed?: boolean;
      /**
       * Whether the line is a notice about the chat rather than a stop: it keeps the muted text
       * of a stop the person asked for, drops the "Stopped" label and leads with an info glyph.
       * Ignored on a note that `failed`.
       */
      notice?: boolean;
    };

/** A {@link MessageNoteInfo} as a render part. */
export type NoteMessagePart = MessageNoteInfo & {
  type: 'note';
  /** Stable identity, derived from the message id and the note's id. */
  key: string;
};

/**
 * Step status for a single step in a plan/step list.
 */
export type StepStatus = 'pending' | 'running' | 'done' | 'error';

/**
 * A step render part — one entry in an ordered plan/step list shown before
 * the final answer.
 *
 * Renders as a vertical stepper `<ol>`/`<li>`. Status is communicated via
 * both an aria-hidden icon and a visually-hidden text suffix so it is not
 * color-only. `aria-current="step"` is set on the active (running) step.
 *
 * Source: `message.metadata['cinder:steps']` (an array of `{title, content, status}`)
 * or the explicit `messageSteps` prop on Chat. Never a required transcript field.
 */
export type StepMessagePart = {
  type: 'step';
  /** Stable identity, derived from the message id + the step index. */
  key: string;
  index: number;
  title: string;
  content: string;
  status: StepStatus;
};

/**
 * A suggestion render part — a single suggested follow-up reply chip shown
 * after the assistant's final answer.
 *
 * Renders as a button chip inside a `role="toolbar"` container. Selecting a
 * chip invokes `onSuggestionSelect(label)` if the prop is provided, then moves
 * focus to the composer input;
 * Chat does not remove the suggestion set automatically.
 * Consumers that want one-shot suggestions can update, remove, or empty
 * `message.metadata['cinder:suggestions']`, or track the selection and have the
 * `messageSuggestions` prop return `[]` for that message. The metadata value is
 * a JSONValue array of strings. The suggestion set is UI-only and never written
 * back to the transcript.
 */
export type SuggestionMessagePart = {
  type: 'suggestion';
  /** Stable identity, derived from the message id + the suggestion index. */
  key: string;
  /** Zero-based position of this suggestion in the list. */
  index: number;
  /** The label text displayed on the chip and passed to `onSuggestionSelect`. */
  label: string;
};

/**
 * The cinder-owned discriminated union of renderable message parts.
 *
 * This is a UI layer derived from the compatible {@link Message} shape — it is
 * never written back to the transcript. The union includes `markdown`,
 * `tool-call`, `tool-result`, `image`, `tool-approval`, `tool-input`, `reasoning`, `step`,
 * and `suggestion`. Each widening also adds a renderer branch so the static
 * part switch stays exhaustive (the renderer's `{:else}` sentinel + the
 * `never` narrowing there force the new branch to be added).
 */
export type ChatMessagePart =
  | MarkdownMessagePart
  | ToolCallMessagePart
  | ToolResultMessagePart
  | ImageMessagePart
  | ToolApprovalMessagePart
  | ToolInputMessagePart
  | ReasoningMessagePart
  | TranscriptEntryMessagePart
  | NoteMessagePart
  | StepMessagePart
  | SuggestionMessagePart;

/**
 * Per-message context threaded into `deriveMessageParts`.
 *
 * Keeps the bridge pure while informing it of conversation-global facts it
 * cannot compute from a single {@link Message}: the resolved tool-call pairing
 * (computed once at the container from the ordered transcript) and the live
 * streaming override buffer. Passing the already-resolved pair — rather than the
 * whole pairs-by-id map — avoids both a re-pairing pass inside derive and the
 * reactive-staleness trap of mutating a shared map in place.
 */
export type MessagePartDerivationContext = {
  /** Adapter-provided human-readable activity copy and semantic icon kind. */
  toolCallPresentation?: ToolCallPresentation | undefined;
  /**
   * The resolved tool-call pair for this message's `toolCall`, if the container
   * found one. A tool-call message renders as a card only when this is present
   * (mirroring the original `isToolCall && toolPair` guard); with no pair, derive
   * falls through to the text body. A still-pending call is represented by a pair
   * whose `result` is `undefined`, not by an absent pair.
   */
  toolCallPair?: ToolCallPair | undefined;
  /**
   * Live streaming buffer for this message. When present, it replaces the
   * message's text body so the markdown part is render-ready (no override
   * plumbing leaks into the part component).
   */
  overrideContent?: string | undefined;
  /** Whether this message is currently streaming (drives the markdown part's cursor/tail). */
  streaming?: boolean | undefined;
  /** Whether long content is expanded (drives the markdown part's truncation). */
  expanded?: boolean | undefined;
  /**
   * UI-only approval state keyed by tool-call id. Missing entries render as
   * pending; terminal entries are never written back to the transcript.
   */
  approvalStates?: ReadonlyMap<string, ApprovalState> | undefined;
  /** Tool-call ids currently submitting a resolution. Used to disable duplicate submits. */
  approvalResolutionInFlightIds?: ReadonlySet<string> | undefined;
  /**
   * UI-only approvals decided in this chat, keyed by tool-call id. An approval in this map keeps a
   * `tool-approval` part (its receipt) after its result stops asking for approval.
   */
  approvalReceipts?: ReadonlyMap<string, ToolApprovalReceiptRecord> | undefined;
  /** Describes an approval beyond its action; `undefined` adds nothing to what the action carries. */
  describeApproval?:
    | ((
        toolCall: { id: string; name: string },
        action: ToolApprovalAction,
      ) => ChatApprovalDetails | undefined)
    | undefined;
  /**
   * UI-only answers to questions, keyed by tool-call id. A question in this map keeps its
   * `tool-input` part (and so its "You answered" row) after its result stops asking for input.
   */
  questionAnswers?: ReadonlyMap<string, QuestionAnswerRecord> | undefined;
  /**
   * Pre-body extended thinking block. When present and non-empty, a
   * `reasoning` part is emitted before the markdown body part. An empty string
   * is an explicit suppression sentinel and also blocks transcript-native
   * `thinking` content from rendering as reasoning.
   *
   * Source: `message.metadata['cinder:reasoning']` (a JSONValue string) or the
   * explicit `messageReasoning` per-message prop on Chat. Never a required
   * transcript field — absent from a plain transcript, this is `undefined` and
   * zero visual change results.
   */
  reasoning?: string | ReasoningInfo | undefined;
  /** Additional structured transcript rows emitted before reasoning and body content. */
  entries?: ReadonlyArray<TranscriptEntryInfo> | undefined;
  /**
   * Lines a run left under this message (memory written, a wakeup, child runs, why it stopped),
   * emitted after the body and before any suggestions.
   *
   * Source: `message.metadata['cinder:notes']`. Never a required transcript field.
   */
  notes?: ReadonlyArray<MessageNoteInfo> | undefined;
  /**
   * Ordered plan/step list. When present and non-empty, one `step` part
   * per entry is emitted before the reasoning and markdown body parts.
   *
   * Source: `message.metadata['cinder:steps']` (a JSONValue array) or the
   * explicit `messageSteps` per-message prop on Chat. Never a required
   * transcript field.
   */
  steps?: ReadonlyArray<StepInfo> | undefined;
  /**
   * Suggested follow-up labels. When present and non-empty, one
   * `suggestion` part per entry is emitted after the markdown body part (and
   * before any image parts).
   *
   * Source: `message.metadata['cinder:suggestions']` (a JSONValue array of
   * strings) or the explicit `messageSuggestions` per-message prop on Chat.
   * Never a required transcript field — absent from a plain transcript, this
   * is `undefined` and zero visual change results.
   */
  suggestions?: ReadonlyArray<string> | undefined;
};

/** Re-export the part-relevant model types so part consumers import from one place. */
export type { Message, MultiModalContent, ToolAction, ToolCall, ToolCallPair, ToolResult };

/**
 * Shape of a single step entry as accepted by ChatProps.messageSteps and
 * stored in message.metadata['cinder:steps'].
 */
export type StepInfo = { title: string; content: string; status: StepStatus };

/**
 * What a message that was not sent says in the transcript presentation: the words in the popover
 * the red icon opens, and whether its Retry works. The host knows why delivery failed and whether
 * it can be tried again now.
 */
export type ChatNotSent = {
  /** The popover's text, such as "Not sent. Your message is kept." */
  summary?: string | undefined;
  /**
   * The popover's text for one message, where the host has something of its own to say of it, in
   * place of `summary`. A change while the popover is open is announced.
   */
  summaryFor?: ((messageId: string) => string | undefined) | undefined;
  /** Said beside the Retry button, such as "Retries when you're back online." */
  retryNote?: string | undefined;
  /**
   * Whether Retry is inert, for example while the server cannot be reached. It is `aria-disabled`,
   * so it keeps keyboard focus, and `retryNote` is its description.
   */
  retryDisabled?: boolean | undefined;
};
