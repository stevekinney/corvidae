import type {
  ApprovalResolution,
  CitationSource,
  Highlighter,
  MarkdownNodeOverride,
} from '@lostgradient/cinder';
import type { Snippet } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import type { HTMLAttributes } from 'svelte/elements';

import type {
  ChatAdapter,
  ChatAdapterErrorEvent,
  ChatReadReceiptEvent,
  ChatToolApprovalResolution,
} from './adapter/chat-adapter.ts';
import type { ResolvedChatArtifact } from './artifact/artifact-viewer.types.ts';
import type { ChatLabels } from './chat-labels.ts';
import type { ChatAvailability } from './container/chat-availability.ts';
import type {
  ChatScrollStateChangeEvent,
  ChatStopGeneratingEvent,
  ChatSubmitEvent,
  ChatUnreadIndicatorChangeEvent,
} from './container/chat-events.ts';
import type { ConversationHistory, Message, ToolCallPair } from './conversation-model.ts';
import type {
  ChatAttachment,
  ChatAttachmentErrorFormatter,
  ChatAttachmentUpload,
} from './input/chat-attachment.ts';
import type { ChatComposerControlsContext } from './input/composer-controls.ts';
import type { ChatComposerToolbarContext } from './input/composer-markdown.ts';
import type { ChatComposerStatus } from './input/composer-status.ts';
import type { MessagePartOverride } from './message/chat-message-parts.ts';
import type { ToolCallHost } from './message/tool-call-host.ts';
import type { TurnCommandAnswer, TurnCommands } from './message/turn-commands.ts';
import type { ChatTurnLabels } from './message/turn-labels.ts';
import type { ChatTurnState } from './message/turn-state.ts';
import type { ChatQuestionDockLabels } from './question/question-dock-labels.ts';
import type { ChatNotSent, MessageNoteInfo, ReasoningInfo, StepInfo } from './utilities/types.ts';

/**
 * A participant who is currently typing. Out-of-band UI state — NOT stored on
 * `Message` or `ConversationHistory`. Flows in as a plain (non-bindable) prop or
 * via the adapter's `onTypingChange` push handler.
 */
export type TypingParticipant = {
  /** Unique identifier for the participant (e.g. user id). */
  id: string;
  /** Display name shown in the typing indicator label. */
  name: string;
};

/**
 * Read-receipt state for a single message. Out-of-band UI state — NOT stored on
 * `Message`. Flows in as a plain (non-bindable) `readReceipts` prop keyed by
 * message id, or accumulated from the adapter's `onReadReceipt` push handler.
 *
 * Render rules: shown only on `user` messages; color alone never conveys state
 * (icon + text label always present).
 */
export type ReadReceipt = {
  /** Delivery/read status for this message. */
  status: 'sent' | 'delivered' | 'read';
  /**
   * Names of participants who have read the message. Used to compose the
   * accessible text (e.g. "Read by Alice, Bob"). May be empty when status is
   * `sent` or `delivered`.
   */
  readBy?: string[];
};

/** Live-region channel for imperative Chat announcements. */
export type ChatAnnounceLevel = 'polite' | 'assertive';

/**
 * Context shared by every snippet that renders a visible message row.
 *
 * Paired tool-result messages do not render duplicate rows. Instead, the visible
 * tool-call row receives the resolved pair, including its result, through
 * `toolCallPair`. Valid `cinder:artifact` metadata is exposed through `artifact`;
 * for a tool-call row, metadata on its folded result message is used when the
 * visible message does not define an artifact itself.
 */
export type ChatRowContext = {
  /** The message that owns the visible row. */
  message: Message;
  /** The tool call and its folded result for a visible tool-call row. */
  toolCallPair: ToolCallPair | undefined;
  /** Source-identified artifact metadata from the visible message or its folded tool result. */
  artifact: ResolvedChatArtifact | undefined;
};

/**
 * Full-row override snippet. Inversion of control: receives the row context AND a
 * `renderDefault` snippet that renders the built-in row, so a consumer can wrap
 * or replace a row while still delegating to the default when it chooses.
 */
export type ChatRowOverride = Snippet<[context: ChatRowContext, renderDefault: Snippet]>;

/** A question the host draws itself, such as the one a run parked on. */
export interface ChatHostQuestion {
  /** Stable identity of the question: the run's interrupt id. */
  id: string;
  /**
   * Whether the question may take the composer's place. A question with choices can; one answered
   * in the composer stays in the transcript. Default `false`.
   */
  dockable?: boolean | undefined;
}

/** Where Chat placed a {@link ChatHostQuestion}, and the way back to the transcript. */
export interface ChatHostQuestionPlacement {
  /** Whether the question is in the composer's place (`true`) or in the transcript (`false`). */
  docked: boolean;
  /** Gives the composer back and returns a docked question to the transcript. */
  replyInChat: () => void;
}

/** One self-contained Markdown block with the sources for its claim. */
export type ChatCitationClaim = {
  /** Stable among this message’s blocks, even if two claims have the same words. */
  readonly id: string;
  /** The exact Markdown for this block, including its original boundary whitespace. */
  readonly markdown: string;
  /** Sources to show beside this block. Empty for text between cited claims. */
  readonly sources: readonly CitationSource[];
};

/**
 * Feature-capability flags for the Chat component. Grouped here so consumers
 * pass a single object instead of six scattered boolean props.
 *
 * All flags default to `true` when the `capabilities` prop is omitted or when
 * an individual key is absent from the object.
 */
export type ChatCapabilities = {
  /** Whether file attachments are enabled in the composer. When `false`, the attachment button is hidden and drag-and-drop onto the chat surface is suppressed. Default `true`. */
  attachments?: boolean;
  /** Whether in-conversation search is enabled. When `true`, pressing Ctrl+F / Cmd+F opens a search bar that highlights matching messages. Default `true`. */
  search?: boolean;
  /** Whether per-message copy buttons are shown in the message action bar. Default `true`. */
  copy?: boolean;
  /** Whether user messages can be edited inline. Default `true`. */
  editing?: boolean;
  /** Whether failed assistant messages show a retry button. Default `true`. */
  retry?: boolean;
  /** Whether assistant messages can be quoted: the Quote message action, the Quote popover on a selection, and the chips above the composer. Default `true`. */
  quote?: boolean;
};

/** Props for the Chat component. */
// `onSubmit` (a custom camelCase callback, distinct from the native lowercase
// `onsubmit`) is redefined below with a ChatSubmitEvent payload; the native
// DOM SubmitEvent handler is still stripped from the base attributes here so
// a consumer cannot pass a native `onsubmit` that this component ignores.
export type ChatProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'onsubmit'> & {
  /** Unique identifier used to scope accessibility attributes across the chat surface. */
  id: string;
  /**
   * The conversation transcript to render. Pass a {@link ConversationHistory}
   * snapshot; consumers holding a stateful conversation object pass its current
   * snapshot (e.g. `conversation.current`).
   */
  conversation: ConversationHistory;
  /** Whether the message viewport is scrolled to the bottom. Bindable; updated automatically as the user scrolls. Default `true`. */
  atBottom?: boolean;
  /** Number of messages received while the viewport was scrolled away from the bottom. Bindable; resets to `0` when the user scrolls to the bottom. Default `0`. */
  unreadCount?: number;
  /** Whether the "new messages" indicator is currently visible above the composer. Bindable; cleared automatically when the viewport reaches the bottom. Default `false`. */
  newMessageIndicatorVisible?: boolean;
  /** Additional class name merged onto the outer Chat layout element. */
  class?: string;
  /** Controls the background of the chat surface. Use `'transparent'` to inherit the host element's background when embedding chat inside a card or panel. Default `'default'`. */
  surfaceMode?: 'default' | 'transparent';
  /**
   * Show a scroll-driven edge fade on the top and bottom of the message
   * timeline as it overflows, so a message cut at the edge never ends in a flat
   * line. On by default; pass `false` to turn it off. Presentation-only — never the sole
   * signal that more messages exist; the jump-to-latest button and unread
   * count remain the authoritative affordances. With `surfaceMode` `'default'`
   * it is an opaque overlay in the timeline's own surface colour; with
   * `surfaceMode="transparent"` the timeline paints no background, so it masks
   * the edge instead and the host's background shows through. Either edge
   * fades only while content lies past it, and reduced transparency or forced
   * colours keep a plain edge. Default `true`.
   */
  scrollFadeVisible?: boolean;
  /**
   * Controls spacing density of the message timeline.
   * - `'comfortable'` (default): standard padding and gap.
   * - `'compact'`: tighter spacing for data-dense contexts (e.g., embedded panels).
   *   Action buttons keep `min-height: var(--cinder-touch-target-min)` regardless.
   */
  density?: 'comfortable' | 'compact';
  /**
   * Visual treatment for message bubbles.
   * - `'bubble'` (default): colored backgrounds differentiate user from assistant.
   * - `'flat'`: no bubble backgrounds; role is communicated via alignment and role label.
   *   Text-on-surface contrast meets WCAG AA via `--cinder-text-default` on `--cinder-surface-inset`.
   * - `'transcript'`: a reply is plain text with no card or role label, a person's message keeps its
   *   tinted bubble, and one muted line under each message carries its time, Copy, Quote and
   *   Regenerate (when `onRegenerate` is set) as an icon and a word each, then `messageActions`. A
   *   message that was not sent keeps its bubble under a red icon
   *   (`notSent`), a follow-up the run has not taken yet is a dashed bubble marked Queued
   *   (`onRemoveQueued`), and a run's notes sit outside the bubble (`noteAction`).
   */
  variant?: 'bubble' | 'flat' | 'transcript';
  /** A one-line composer for a small surface, such as a test chat in a side panel: the field and Send (or Stop, while a reply streams and the field is disabled) share one row, with no controls, attachments or formatting; the hint stays under it. Default `false`. */
  composerCompact?: boolean;
  /** With `variant="transcript"`, the words of the "Not sent" popover on a message that was not delivered, and whether its Retry works now. */
  notSent?: ChatNotSent | undefined;
  /** With `variant="transcript"`, called when the person removes a queued follow-up, when the adapter has no `removeRunInput` (which Chat calls instead). Remove shows only when one of them is set, because only the host knows whether a message it has sent can still be taken back. */
  onRemoveQueued?: ((messageId: string) => void) | undefined;
  /** With `variant="transcript"`, drawn at the end of a run's note line, such as a Retry beside a failed run's stop note. Receives the note. */
  noteAction?: Snippet<[note: MessageNoteInfo]> | undefined;
  /** Distance in pixels from the bottom of the scroll viewport within which the chat is considered "at bottom" and will auto-scroll on new messages. Default `150`. */
  bottomThreshold?: number;
  /** Distance in pixels scrolled up from the bottom required before the jump-to-latest button appears. Must be greater than `bottomThreshold` to prevent button flickering. Default `200`. */
  jumpThreshold?: number;
  /** Whether a streaming response is currently in progress. When `true`, the composer is disabled and a stop-generating button is shown, unless the `adapter` provides `sendRunInput`: then the composer stays enabled, Send and Stop sit side by side, and a submission goes to `adapter.sendRunInput` as a follow-up to the running turn. Default `false`. */
  streaming?: boolean;
  /** Optional status label displayed in the typing indicator while `streaming` is `true` and no streaming content has arrived yet (e.g. `"Thinking…"` or `"Analyzing file…"`). When omitted, three animated dots are shown. */
  streamingStatus?: string;
  /**
   * Feature-capability flags. Pass a `ChatCapabilities` object to enable or disable
   * individual Chat features (attachments, search, copy, editing, retry, quote) as a group
   * rather than as six separate boolean props.
   */
  capabilities?: ChatCapabilities;
  /** Explicit role for the composer textarea, for overlay patterns such as ARIA comboboxes. */
  composerRole?: string | undefined;
  /** `aria-expanded` passed to the composer textarea for overlays such as slash-command menus. */
  composerAriaExpanded?: boolean | 'true' | 'false' | undefined;
  /** `aria-controls` passed to the composer textarea for overlays such as slash-command menus. */
  composerAriaControls?: string | undefined;
  /** `aria-activedescendant` passed to the composer textarea for overlays such as slash-command menus. */
  composerAriaActiveDescendant?: string | undefined;
  /** `aria-autocomplete` passed to the composer textarea for overlays such as slash-command menus. */
  composerAriaAutocomplete?: 'none' | 'inline' | 'list' | 'both' | undefined;
  /** Use the virtualized message render path for long transcripts. The complete `ConversationHistory` remains unchanged; only the DOM window is reduced. Default `false`. */
  virtualized?: boolean;
  /** Estimated row height in pixels for virtualized message rows. Default `88`. */
  virtualizationEstimatedRowHeight?: number;
  /** Number of extra virtual rows rendered before and after the viewport. Default `3`. */
  virtualizationOverscan?: number;
  /** Initial virtualized viewport height used before measurement. Default `640`. */
  virtualizationInitialHeight?: number;
  /** Whether the explicit "Load earlier messages" trigger is shown when a load handler exists. Default `true`. */
  moreHistoryAvailable?: boolean;
  /** Label for the history pagination trigger. Default `"Load earlier messages"`. */
  loadEarlierLabel?: string;
  /** Status text while older messages are loading. Default `"Loading earlier messages"`. */
  loadingEarlierLabel?: string;
  header?: Snippet;
  /** Controls rendered in the composer footer, beside Send. Use it for host-owned controls such as a model `Select`. The snippet takes no arguments, stays interactive while a run streams and while a tool approval is pending, and the caller owns the semantics inside it. When omitted, the composer renders as before. */
  composerActions?: Snippet;
  /** Controls at the start of the composer footer, right after the attach button: the host's own selects for the model, effort and permissions. The snippet stays interactive while a run streams; the caller owns the semantics inside it. It is told whether to fold (`folded`): the composer is narrower than `COMPOSER_FOLD_WIDTH`, or the controls with their values in full do not fit beside the meter and Send, so a host can draw one Settings control in place of several selects; the footer never wraps and never cuts a value to a stub. */
  composerControls?: Snippet<[ChatComposerControlsContext]> | undefined;
  /** The top row inside the composer's border, above the text: the host's own control for who the message goes to, such as an agent select. The snippet takes no arguments, and the caller owns the semantics inside it. */
  composerHeader?: Snippet | undefined;
  /** Content under the composer, after its hint or status line: the host's own next steps for an empty chat, such as example prompts and other agents to start with. The snippet takes no arguments, and the caller owns the semantics inside it. */
  composerFooter?: Snippet | undefined;
  /** Content above the composer, outside its border and at its width, after the transcript: the host's own note on where the conversation comes from, such as a chip that says a new chat was started from another page. It is drawn whether the composer is live or blocked. The snippet takes no arguments, and the caller owns the semantics inside it. */
  composerLead?: Snippet | undefined;
  /** Whether Send empties the composer's text and files. Default `true`. Set it to `false` while a host must keep what was typed until the message has gone through, such as the first message of a new conversation that is still being started, and empty the box itself with `clearInput()` once it has. */
  clearComposerOnSubmit?: boolean | undefined;
  /** Set while the host is starting what the message belongs to, such as the conversation its first message opens: Send reads this word with a spinner and is off, there is no Stop because nothing is running yet, and the typed text and files stay in the box. Left out, Send is Send. */
  composerStarting?: string | undefined;
  /** Where the composer sits. `'docked'` (default) keeps it at the bottom of the surface under the transcript. `'centered'` puts the empty state, the composer and `composerFooter` together in the middle of the surface while the conversation has no message, and docks the composer as soon as it has one. */
  composerPlacement?: 'docked' | 'centered' | undefined;
  /** The composer's placeholder, such as `Message Tool runner…`. While a question waits on an answer, the answer placeholder replaces it. Default `Type a message…`. */
  composerPlaceholder?: string | undefined;
  /** Whether the host is showing a question the run waits on, outside Chat's own transcript questions: the composer is then in answer mode and its button reads `Answer`; the placeholder stays the host's `composerPlaceholder`, since only the host knows whether its question draws choices. Chat sets answer mode itself, with its own placeholder, while a question it draws is open in the composer. Default `false`. */
  composerAnswering?: boolean;
  /** The line of help under the composer while no status shows. Default `Enter to send. Shift and Enter for a new line.`; `false` hides it. */
  composerHint?: string | false | undefined;
  /** Toolbar slot at the start of the composer footer, given a `format` command for the composer's selection. */
  composerToolbar?: Snippet<[ChatComposerToolbarContext]>;
  /** Show a row of Bold, Italic, Code, Link, and List buttons above the composer's text, with the words of their shortcuts at its right, while the composer has focus. Link is Cmd or Ctrl with Shift and K; plain Cmd or Ctrl with K is left to the host. Default `false`. */
  composerFormattingToolbar?: boolean;
  /** Style Markdown in place in the composer while it still sends Markdown. Default `true`. */
  composerMarkdownStyling?: boolean;
  /** The line under the composer, such as a reconnect, queued follow-ups or the host's own note; or, with `kind: 'blocked'`, the whole composer: one compact row that says why sending is off, in place of the text box and the controls. When omitted, the composer shows its hint. */
  composerStatus?: ChatComposerStatus | undefined;
  /** Deliver follow-ups to the current turn as soon as the person sends them. */
  liveFollowUps?: boolean;
  /** Set while the conversation cannot be shown as it is: `{ kind: 'loading' }` draws skeleton turns and a status line that counts the seconds, keeps the editor and has Send wait for the history, and once the read is slow adds Cancel (`onCancel`); `{ kind: 'canceled', onRetry }` offers Retry; `{ kind: 'error', cause, onRetry }` replaces the transcript and the composer with Cinder's `ErrorState`, with Try again and `allConversations`; `{ kind: 'deleted', allConversations }` does the same for a conversation that no longer exists; `{ kind: 'unconfigured', onConnect }` says a model provider is missing, in place of the transcript and the composer while the conversation has no message, and with messages keeps them readable and replaces only the composer, with one blocked row and the primary Connect provider. Left out, the conversation shows as usual. */
  availability?: ChatAvailability | undefined;
  empty?: Snippet;
  /** Content drawn as the last item of the transcript, after the final message and the typing indicator, such as the question a run is waiting on. It scrolls with the messages and is not part of the conversation. */
  trailing?: Snippet;
  /**
   * The questions the host asks itself, such as the one a run parked on, in the order they are
   * asked. Chat places each exactly once: a `dockable` one takes the composer's place (behind any
   * question Chat draws itself) while the composer stays present, and every other one, or one while
   * the composer is replaced, drawn in a blocked, unavailable or notice state, is drawn at the end
   * of the transcript. The host draws their content with {@link ChatProps.hostQuestion}.
   */
  hostQuestions?: readonly ChatHostQuestion[] | undefined;
  /** Draws one of {@link ChatProps.hostQuestions} where Chat placed it. */
  hostQuestion?:
    Snippet<[question: ChatHostQuestion, placement: ChatHostQuestionPlacement]> | undefined;
  /** Set while the `trailing` content is a pending ask of the host's own, such as the question a run parked on. The assistant text directly before it is the agent talking to the person, so it keeps its full message line instead of drawing as bare narration. Chat sees an approval or question in its own messages without this. Default `false`. */
  trailingAskPending?: boolean | undefined;
  /** The tool call ids whose approval the host knows no run waits on any more, though their result still asks (the run stopped, or the approval was decided or expired elsewhere and the history has not caught up). Chat treats each as no longer waiting: the composer draws no approval reminder for it and Send does not read Queue. Default none. */
  lapsedApprovals?: ReadonlySet<string> | undefined;
  /** The title of the default empty state, drawn with the first-use `EmptyState` of Cinder. Has no effect when a custom `empty` snippet is provided. Default `No messages yet`. */
  emptyTitle?: string | undefined;
  /** One sentence under the empty state title, such as what the agent does. Has no effect when a custom `empty` snippet is provided. Default none. */
  emptyDescription?: string | undefined;
  /** List of suggested starter prompt strings shown as clickable buttons in the default empty state. Clicking a prompt submits it immediately as a user message. Has no effect when a custom `empty` snippet is provided. */
  emptyPrompts?: string[];
  /** Actions rendered for a visible message row. Receives the same {@link ChatRowContext} as `messageStatus` and `row`, including resolved tool pairs and artifact metadata. A tool call drawn in a group of calls is not a message row and gets none; while this is set, a call with an artifact keeps its own row. */
  messageActions?: Snippet<[context: ChatRowContext]>;
  /** Status rendered for a visible message row. Receives the same {@link ChatRowContext} as `messageActions` and `row`, including resolved tool pairs and artifact metadata. A tool call drawn in a group of calls is not a message row and gets none. */
  messageStatus?: Snippet<[context: ChatRowContext]>;
  /**
   * Full-row override. Renders an entire message row; receives the shared row context and
   * a `renderDefault` snippet for the built-in row (inversion of control), so a
   * consumer can wrap or fully replace specific rows. Paired tool results are
   * folded into the visible tool-call row's `toolCallPair`, with validated
   * `cinder:artifact` metadata available as `artifact`. With this set, each tool call keeps its own
   * row so the override sees it, and the host groups them if it wants to; without it, contiguous
   * tool calls draw as one group.
   */
  row?: ChatRowOverride;
  /**
   * Keeps Chat's group of contiguous tool calls, with its approvals, while {@link ChatProps.row} is
   * set (COR-2723). `row` then sees every row but the calls Chat draws in a group, so a host that
   * wraps rows keeps the one shared tool timeline and approval placement. Default `false`: with
   * `row` set, each tool call keeps its own row.
   */
  keepToolCallGroups?: boolean | undefined;
  /**
   * Whether a tool call's message carries content the host draws itself in {@link ChatProps.row}
   * (a file the step returned, say). Such a call keeps its own row, where `row` sees it, even with
   * {@link ChatProps.keepToolCallGroups}.
   */
  toolCallOwnContent?: ((message: Message) => boolean) | undefined;
  /**
   * What the host knows of its tool calls and approvals beyond the messages (COR-2723): the status
   * and words it reads a call at, the clock its durations ran on, where a call's answer lives, a
   * panel under a finished call, and the card props it sets on an approval (why nobody can answer
   * it, the grant it offers, the note under it). Chat's one timeline and approval card draw them,
   * whether a call is in a group or on a row of its own.
   */
  toolCallHost?: ToolCallHost | undefined;
  /**
   * Per-message-part override. Replaces the rendering of an individual body part
   * (markdown, tool call, tool result) while delegating the rest to the built-ins
   * via the `renderDefault` snippet it receives. Image parts are excluded — they
   * render through the grouped attachment grid, not this override. With this set, each tool call
   * keeps its own row so the override sees it; without it, contiguous tool calls draw as one group.
   */
  messagePart?: MessagePartOverride;
  /** Per-node override for fenced code blocks, tables, and Mermaid blocks inside markdown messages. */
  markdownNode?: MarkdownNodeOverride;
  /**
   * Highlights every code block in the transcript: Markdown fences, tool payloads and approval
   * commands. Build one with Cinder's `shikiHighlighter` over the grammars and themes the
   * application renders, so its bundle carries only those. Read when Chat mounts. Omit it and Chat
   * highlights any language Shiki knows, which bundles every Shiki grammar and theme unless the
   * build sets the `explicit-code-highlighter` condition; then a Chat without this prop draws plain
   * code.
   */
  codeHighlighter?: Highlighter | undefined;
  viewportAttachment?: Attachment<HTMLElement>;
  /**
   * Participants who are currently typing. Out-of-band UI state — NOT stored on
   * `Message`. Pass an array of {@link TypingParticipant} objects; the component
   * renders a per-participant typing indicator above the input. While defined,
   * including as an empty array, this prop determines the visible indicator instead
   * of adapter-derived state. Adapter events still call `onTypingChange`, and their
   * derived state may continue updating and become visible if this prop later becomes
   * `undefined`. Omit the prop or pass `undefined` to show adapter-derived state.
   * Default `undefined` (indicator hidden until adapter state is available).
   */
  typingParticipants?: TypingParticipant[] | undefined;
  /**
   * Per-message read receipt state. Out-of-band UI state — NOT stored on `Message`.
   * Pass a `Map` keyed by message id with a {@link ReadReceipt} value; the
   * component renders a receipt badge on USER messages only. While defined,
   * including as an empty `Map`, this prop determines the visible receipts instead
   * of adapter-derived state. Adapter events still call `onReadReceipt`, and their
   * derived state may continue accumulating and become visible if this prop later
   * becomes `undefined`. Omit the prop or pass `undefined` to show adapter-derived
   * state. Default `undefined` (no receipts shown until adapter state is available).
   */
  readReceipts?: Map<string, ReadReceipt> | undefined;
  /** The sources behind assistant messages, keyed by message id, as Cinder `CitationSource` entries in the order to show them. An assistant message with at least one source shows a Sources control; an unknown id, an empty array or a non-assistant message shows none. Sources are presentation only: Chat never writes them to the transcript or an export, never removes duplicates and never fetches them, and only a safe web address becomes a link. */
  sourcesByMessageId?: ReadonlyMap<string, readonly CitationSource[]> | undefined;
  /**
   * Citations for ordered Markdown blocks, keyed by assistant message ID. The blocks must
   * reproduce the message's displayed text exactly. Chat falls back to `sourcesByMessageId`
   * when the mapping is absent or stale. Claim citations are presentation-only.
   */
  claimSourcesByMessageId?: ReadonlyMap<string, readonly ChatCitationClaim[]> | undefined;
  /**
   * Optional command/transport boundary around `conversation`. Its methods take
   * precedence over the matching callback props (e.g. `sendMessage` over
   * `onSubmit`); omit it and Chat behaves exactly as with plain callbacks.
   */
  adapter?: ChatAdapter;
  /** Called when an adapter command fails — either a rejected promise or a synchronous throw from the method. */
  onAdapterError?: (event: ChatAdapterErrorEvent) => void;
  /** Forwarded from the adapter's real-time `onMessage` push (consumer owns the transcript). */
  onPushMessage?: (message: Message) => void;
  /** Forwarded from the adapter's real-time `onTypingChange` participant snapshot push. */
  onTypingChange?: (participants: TypingParticipant[]) => void;
  /** Forwarded from the adapter's real-time `onReadReceipt` push. */
  onReadReceipt?: (event: ChatReadReceiptEvent) => void;
  onSubmit?: (event: ChatSubmitEvent) => void;
  onRetry?: (messageId: string) => void;
  /**
   * Called with the id of the latest assistant message, once it is finished, when the reader
   * chooses Regenerate. Chat draws a Regenerate action beside Copy and Quote on that message only
   * when this is set, because only the host knows how to write an answer again. Regenerating rewrites the answer itself: the tool results
   * and approvals earlier in the turn stay, and no tool runs again.
   */
  onRegenerate?: (messageId: string) => TurnCommandAnswer;
  onEdit?: (event: { messageId: string; content: string }) => void;
  /**
   * Overrides Chat's built-in artifact panel. When supplied, Chat calls this
   * once with the resolved artifact and does not open its local panel.
   */
  onArtifactOpen?: (artifact: ResolvedChatArtifact) => void;
  /** Commits a confirmed transcript rollback to immediately before the selected user message. */
  onRollback?: (messageId: string) => void;
  /**
   * Called when the user resolves an action-required approval. The complete
   * resolution payload is forwarded unchanged. When an adapter is also wired,
   * Chat calls `adapter.resolveToolApproval(toolCallId, resolution)` first and
   * uses this callback only when the adapter does not implement that method.
   */
  onApprovalResolve?: (
    toolCallId: string,
    resolution: ApprovalResolution,
  ) => void | ChatToolApprovalResolution | Promise<void | ChatToolApprovalResolution>;
  /** Asks the host to retry the interrupted turn with a fresh approval for this tool call. */
  onApprovalRequestAgain?: ((toolCallId: string) => void) | undefined;
  /**
   * Called when the user answers an action-required tool result that requests
   * input. Chat draws the action's JSON Schema as the control that fits it
   * (buttons for a choice, a field for a text, number, date, rating, secret or
   * file, Cinder's `SchemaForm` for an object) and calls this only with an answer
   * that passed validation. A rejected promise keeps the question open so the user
   * can try again; reject with `ChatQuestionAnswerError` to show the host's
   * reasons on the fields they name. Without this callback, Chat shows the
   * request's message but no control.
   */
  onInputSubmit?: (toolCallId: string, value: unknown) => void | Promise<void>;
  /**
   * Whether the composer answers an open free-text question. A free-text question then reads
   * "Answer below", the composer's placeholder reads "Answer", and sending from the composer
   * calls {@link ChatProps.onInputSubmit} with the typed text instead of {@link ChatProps.onSubmit}.
   * Without it (a reviews inbox, which has no composer) a text field is drawn in the question.
   * Every other kind of question is answered in place either way. Default `false`.
   */
  answerInComposer?: boolean | undefined;
  /**
   * Where a question that has choices (a choice, a choice with Something else, a yes or no) is
   * answered. `'inline'` (default) draws its controls in its transcript row. On a coarse pointer,
   * choice questions dock so phone users always get the explicit Reply and Answer controls.
   * `'docked'` draws the question in place of the composer: a Needs you warning, a fieldset named Question (its legend is visually hidden),
   * flat radio rows at least 52 px tall with the keys 1, 2 and 3 for the choices, Something else, a
   * quiet Reply in chat and a primary Answer, with `Question 2 of 3` and previous and next buttons
   * when several were asked together. A choice only selects; Answer sends it. Reply in chat gives the
   * composer back and returns the question to its row. Every other kind of question stays in its
   * row either way. Needs {@link ChatProps.onInputSubmit}.
   */
  questionPlacement?: 'inline' | 'docked' | undefined;
  /** The words of the docked question, any of which the host can replace. */
  questionLabels?: Partial<ChatQuestionDockLabels> | undefined;
  /** The composer's attachment and approval-drawer words, any of which the host can replace. */
  labels?: Partial<ChatLabels> | undefined;
  /**
   * The reader's own principal. An approval whose result row records (under its `approvalDecision`
   * metadata) that this principal decided it reads "Approved by you"; any other principal is
   * named as recorded: "Approved by Priya Raman".
   */
  currentPrincipal?: string | undefined;
  /**
   * Where an approval decided in Reviews can be read, by its tool call id. Its receipt then writes
   * "in Reviews" as a link there. Without it, or when it returns `undefined`, the place is plain
   * text.
   */
  approvalReceiptHref?: ((toolCallId: string) => string | undefined) | undefined;
  /**
   * Pauses the composer: typing, Send and Enter do nothing, but the editor keeps focus and its text (it is read-only, not disabled), so a draft survives and the composer takes keys again once this clears. A host sets it while the server is unreachable or the chat is disconnected. The composer is also disabled while a reply streams and the adapter has no `sendRunInput`. Default `false`.
   */
  disabled?: boolean | undefined;
  /**
   * Why the composer is paused, as muted text beside Send while {@link ChatProps.disabled} is set, such as "Off until it’s back" while the server is unreachable. Send's accessible description includes it. Without it the composer pauses with no visible reason.
   */
  pausedReason?: string | undefined;
  /**
   * Override or supplement the reasoning text for a message. Called per-message;
   * return a non-empty string or `{ content, summary? }` to show one reasoning
   * body, `undefined` to fall back to `message.metadata['cinder:reasoning']`,
   * or an empty string to suppress reasoning.
   */
  messageReasoning?: (message: Message) => string | ReasoningInfo | undefined;
  /**
   * Override or supplement the step list for a message. Called per-message;
   * return an array to show step indicators, `undefined` to fall back to
   * `message.metadata['cinder:steps']`. An empty array suppresses steps.
   */
  messageSteps?: (message: Message) => StepInfo[] | undefined;
  /**
   * Override or supplement the suggestion list for a message. Called
   * per-message; return an array of label strings to show suggestion chips,
   * `undefined` to fall back to `message.metadata['cinder:suggestions']`. An
   * empty array suppresses suggestions.
   */
  messageSuggestions?: (message: Message) => string[] | undefined;
  /**
   * Called when the user selects a suggestion chip. The label string is
   * passed back. The consumer is responsible for submitting it as a new user
   * message.
   */
  onSuggestionSelect?: (label: string) => void;
  /**
   * Where each assistant turn stands, as the host knows it (COR-2283). Called per assistant
   * message; return a {@link ChatTurnState} to draw the turn's outcome on the turn itself, or
   * `undefined` to leave it streaming while text arrives and complete after. `reconnecting`
   * mutes the partial text and drops its caret, and draws the warning "Connection lost.
   * Reconnecting, attempt 2 of 5. Next try in 8 s." with Retry and a bar that drains until the
   * next try by the composer, where the connection is felt, not under the partial text;
   * `stopped` draws a neutral card with Discard and Continue; `failed` a danger alert that says the
   * answer is incomplete, why, and what Retry keeps, with Retry; `empty` a neutral row with the
   * turn's time and Retry in place of its line. `advanceTurnState` moves a state on as the run
   * reports what happened. A callback that throws or returns something else draws the turn as
   * Chat sees it.
   */
  messageTurnState?: ((message: Message) => ChatTurnState | undefined) | undefined;
  /** The words of a turn's outcome and of the steps under it, any of which the host can replace. */
  turnLabels?: Partial<ChatTurnLabels> | undefined;
  /**
   * Called with a reconnecting turn's id when the person chooses Retry now. It shows only when this
   * is set. Like every turn command, it may return a promise: Chat runs one command per turn at a
   * time, shows the control busy until the host answers, and says once under the turn that the
   * command did not go through when the host returns or resolves `false` or throws.
   */
  onRetryConnection?: ((messageId: string) => TurnCommandAnswer) | undefined;
  /** Called with a stopped turn's id when the person chooses Continue. Continue shows only when this is set. Runs as {@link ChatProps.onRetryConnection} does. */
  onContinueTurn?: ((messageId: string) => TurnCommandAnswer) | undefined;
  /** Called with a stopped turn's id when the person chooses Discard. Discard shows only when this is set; the host removes the turn from the conversation. Runs as {@link ChatProps.onRetryConnection} does. */
  onDiscardTurn?: ((messageId: string) => TurnCommandAnswer) | undefined;
  /** Called with a failed turn's id when the person chooses Retry, or an empty turn's when they choose Try again. Each shows only when this is set. Runs as {@link ChatProps.onRetryConnection} does. */
  onRetryTurn?: ((messageId: string) => TurnCommandAnswer) | undefined;
  /**
   * The ledger of the commands pressed on this conversation's turns: which one is under way on a
   * turn, and which one a turn said did not go through. Left out, Chat keeps its own, for as long
   * as it is mounted. A host whose Chat is made again while a command runs (a page drawn again at
   * another width, a conversation kept while its page is left) creates one `TurnCommands` per
   * conversation and passes it on every mount, so the busy control and the refusal survive. The
   * host ends its life with `dispose()`.
   */
  turnCommands?: TurnCommands | undefined;
  /** Called with a failed tool call's id when the person chooses Retry under it. The button shows only when this is set; Copy error always shows. */
  onRetryStep?: ((toolCallId: string) => void) | undefined;
  /** Called when the explicit history trigger is activated. The consumer prepends compatible messages into `conversation`. */
  onLoadHistory?: () => void | Promise<void>;
  onStopGenerating?: (event: ChatStopGeneratingEvent) => void;
  /**
   * Called when a run is parked on an unresolved approval and the host can stop that parked run.
   * Chat shows the compact composer Stop control while the approval waits, without requiring the
   * host to report that it is streaming. Omit this to retain the usual Queue behavior for drafts
   * behind an approval. This is distinct from {@link onStopGenerating}, which stops an active or
   * reconnecting stream and identifies its message.
   */
  onStopParkedApproval?: () => void | Promise<void>;
  onJumpToLatest?: () => void;
  onScrollStateChange?: (event: ChatScrollStateChangeEvent) => void;
  onUnreadIndicatorChange?: (event: ChatUnreadIndicatorChangeEvent) => void;
  onExpandedChange?: (expanded: boolean) => void;
  /**
   * Uploads each file the person attaches, as soon as it is attached. The composer shows the
   * attachment as `uploading` (`data-state` on its preview), keeps Send disabled until every
   * upload has settled, and hands back the hook's reference on the attachment it submits as
   * `ChatAttachment.reference`. A rejection puts the attachment in the `error` state, shown with
   * {@link ChatProps.formatAttachmentError}'s words and omitted from a submitted message. A file
   * refused for its size or type never reaches the hook. The signal aborts when the person removes
   * the attachment.
   */
  uploadAttachment?: ChatAttachmentUpload | undefined;
  /** Largest file the composer takes, in bytes. A larger file shows as an `error` attachment and is never uploaded. Default 10 MiB. */
  maxFileSize?: number | undefined;
  /** MIME types the composer takes, as exact types or `type/*` families; also the file picker's `accept`. A file of another type shows as an `error` attachment and is never uploaded. */
  acceptedTypes?: string[] | undefined;
  /** The words shown for an attachment in the `error` state (too large, a type not accepted, or a failed upload). Defaults to plain English messages. */
  formatAttachmentError?: ChatAttachmentErrorFormatter | undefined;
  onAttachmentAdd?: (attachment: ChatAttachment) => void;
  onAttachmentRemove?: (attachment: ChatAttachment) => void;
  onAttachmentFailure?: (file: File, error: string) => void;
  /**
   * Called with the composer's current plain-text value after user input or
   * `insertAtRange()`. The optional event exposes the textarea for
   * composer-bound overlays without reaching into `.chat-input-editor` DOM
   * directly; programmatic range insertion omits the event.
   */
  onComposerInput?: (value: string, event?: Event) => void;
  /**
   * Called before Chat's internal composer key handling when a keydown
   * originates from the composer textarea. Call `event.preventDefault()` to
   * let an overlay consume Arrow keys, Enter, or Escape before Enter-to-send.
   * Chat does not call this hook during IME composition, so Enter can still
   * confirm the active candidate instead of sending.
   */
  oncomposerkeydown?: (event: KeyboardEvent) => void;
  /**
   * Called after pointer or selection activity may have moved the composer
   * caret without changing text. Overlay primitives can resync their active
   * token from the textarea selection.
   */
  oncomposerselectionchange?: (event: Event) => void;
  /**
   * Called when focus leaves the composer textarea. Overlay primitives can use
   * this to dismiss without preventing native focus movement.
   */
  oncomposerblur?: (event: FocusEvent) => void;
};
