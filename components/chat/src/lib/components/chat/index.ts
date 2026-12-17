/**
 * Chat feature components.
 *
 * Re-exports from all chat subdirectories for convenient access.
 *
 * @module
 */

// Top-level Chat wrapper — the public component consumers import as
// `@lostgradient/chat`. It composes the inner implementation in container/ with a
// custom class-merge layer.
import './chat.css';
import Chat from './chat.svelte';
import { CURRENT_SCHEMA_VERSION } from './schema-version.ts';

export default Chat;
export type { ChatNavigationRailProps } from '../chat-navigation-rail/chat-navigation-rail.types.ts';
export { default as ChatNavigationRail } from '../chat-navigation-rail/index.ts';
export type { ChatSubSessionProps } from '../chat-sub-session/chat-sub-session.types.ts';
export { default as ChatSubSession } from '../chat-sub-session/index.ts';
export { DEFAULT_CHAT_LABELS, resolveChatLabels } from './chat-labels.ts';
export type { ChatLabels } from './chat-labels.ts';
export type {
  ChatAnnounceLevel,
  ChatCapabilities,
  ChatCitationClaim,
  ChatHostQuestion,
  ChatHostQuestionPlacement,
  ChatProps,
  ChatRowContext,
  ChatRowOverride,
  ReadReceipt,
  TypingParticipant,
} from './chat.types.ts';
export {
  APPROVAL_PLACEMENT_RELEASE_INPUTS,
  approvalArrivalBox,
  approvalArrivalShift,
  approvalPlacementReleased,
  approvalPlacementRested,
  approvalPlacementShift,
  approvalTallerThanTranscript,
  approvalUnitBox,
  CHAT_OVERLAY_INSET_START_PROPERTY,
  holdApprovalPlacement,
  releaseApprovalPlacement,
} from './container/chat-approval-review.ts';
export { default as ChatNote } from './message/parts/note-part.svelte';
export type {
  ToolApprovalAppearance,
  ToolCallHost,
  ToolCallHostFacts,
} from './message/tool-call-host.ts';
export { TurnCommands } from './message/turn-commands.ts';
export type { TurnCommandAnswer, TurnCommandKind } from './message/turn-commands.ts';
export { DEFAULT_TURN_LABELS } from './message/turn-labels.ts';
export type { ChatTurnLabels } from './message/turn-labels.ts';
export { resolveTurnOutcome, turnStateOf } from './message/turn-outcome.ts';
export type {
  TurnOutcome,
  TurnOutcomeFacts,
  TurnReconnectFacts,
  TurnStop,
} from './message/turn-outcome.ts';
export { advanceTurnState, isChatTurnState, presentTurnState } from './message/turn-state.ts';
export type {
  ChatTurnEvent,
  ChatTurnPresentation,
  ChatTurnState,
  ChatTurnStateKind,
} from './message/turn-state.ts';
export type { AnswerSendResult } from './question/answer-hold.svelte.ts';
export { default as ChatQuestion } from './question/chat-question.svelte';
export type { ChatQuestionHoldCopy, ChatQuestionProps } from './question/chat-question.svelte';
export { ChatQuestionAnswerError, recordAnswer } from './question/question-answer.ts';
export type { ChatQuestionIssue, QuestionAnswerRecord } from './question/question-answer.ts';
export type { ChatQuestionDockLabels } from './question/question-dock-labels.ts';
export { classifyQuestion } from './question/question-kind.ts';
export type { QuestionKind } from './question/question-kind.ts';
export { Chat, CURRENT_SCHEMA_VERSION };

// Adapter seam — the optional event/transport boundary around <Chat>. Type-only.
export type {
  ChatAdapter,
  ChatAdapterErrorEvent,
  ChatApprovalDetails,
  ChatCommand,
  ChatPushHandlers,
  ChatReadReceiptEvent,
  ChatToolApprovalResolution,
  ChatToolResult,
} from './adapter/index.ts';

// Conversation builders — an ergonomic, immutable way to construct the
// ConversationHistory Chat renders, for apps without their own conversation state.
export {
  appendAssistantMessage,
  appendMessages,
  appendToolCall,
  appendToolCalls,
  appendToolResult,
  appendToolResultAsync,
  appendToolResults,
  appendToolResultsAsync,
  appendUserMessage,
  buildMessage,
  clearMessageDeliveryStatus,
  countQueuedFollowUps,
  createConversation,
  createConversationHistory,
  markMessageDeliveryFailed,
  markMessageDeliveryPending,
  prependMessages,
  removeMessage,
  replaceToolResult,
  rewindBeforeMessage,
  rewindBeforePosition,
  setMessageHidden,
  updateMessage,
} from './builders.ts';
export type { MessageUpdate, RewindOptions } from './builders.ts';

// Streaming conversation builders — keep the immutable snapshot and Chat's
// imperative streaming surface in sync through the package's own
// `conversationalist` dependency.
export {
  appendStreamingMessage,
  cancelStreamingMessage,
  finalizeStreamingMessage,
  isStreamingMessage,
  updateStreamingMessage,
} from './builders.ts';

// Conversationalist runtime helper — validates that values a consumer builds
// by hand (message content, metadata, tool call arguments) are JSON-compatible
// before handing them to the builders above.
export { isJSONValue } from 'conversationalist';

// Conversation data model — published Conversationalist shapes Chat renders.
// Public so consumers can type the `conversation` prop and construct messages
// without this package maintaining a stale local mirror.
export type {
  AssistantMessage,
  ContainerUploadContent,
  Conversation,
  ConversationActionType,
  ConversationEnvironment,
  ConversationEvent,
  ConversationEventMap,
  ConversationEventType,
  ConversationHistory,
  ConversationHistoryDraft,
  ConversationNodeSnapshot,
  ConversationSnapshot,
  ConversationStatus,
  ExportOptions,
  ImageContent,
  // JSONValue types the public `ToolCall.arguments` / `metadata` / `content`
  // fields, so consumers constructing those need it. (JSONPrimitive is an
  // internal building block and is intentionally not re-exported.)
  JSONValue,
  Message,
  MessageInput,
  MessageRole,
  MultiModalContent,
  RedactedThinkingContent,
  ServerToolResultContent,
  ServerToolResultType,
  ServerToolUseContent,
  TextContent,
  ThinkingContent,
  TokenUsage,
  ToMarkdownOptions,
  ToolAction,
  ToolCall,
  ToolCallInput,
  ToolCallPair,
  ToolError,
  ToolErrorCategory,
  ToolInteraction,
  ToolResult,
  ToolResultInput,
  WebSearchToolResultContent,
} from './conversation-model.ts';

// Utilities
export {
  CINDER_ARTIFACT_METADATA_KEY,
  CINDER_NOTES_METADATA_KEY,
  findToolResultMessage,
  formatMessageAsMarkdown,
  formatToolCallProse,
  getMessageRoleLabel,
  getMessages,
  getMessageText,
  getUnresolvedToolApprovals,
  messagesToMarkdown,
  normalizeArtifactTitle,
  pairToolCallsWithResults,
  resolveMessageArtifact,
  resolveMessageArtifactValue,
  resolveMessageNotes,
  type ChatExportOptions,
  type DeliveryStatus,
  type ToolResultMessage,
  type UnresolvedToolApproval,
} from './utilities/index.ts';
export type {
  ChatNotSent,
  ChildRunStatus,
  MessageNoteInfo,
  ReasoningInfo,
  StepInfo,
  ToolCallKind,
  ToolCallPresentation,
  ToolCallTense,
  TranscriptEntryInfo,
  TranscriptEntryKind,
} from './utilities/types.ts';

// Input
export {
  applyComposerFormat,
  ChatAttachmentPreview,
  ChatAttachmentUploadError,
  ChatComposerSettings,
  ChatInput,
  COMPOSER_FOLD_WIDTH,
  composerStatusText,
  deriveAttachmentKind,
  highlightComposerMarkdown,
  serializeChatAttachment,
  serializeChatAttachments,
} from './input/index.ts';
export type {
  AttachmentKind,
  ChatAttachment,
  ChatAttachmentErrorFormatter,
  ChatAttachmentFailure,
  ChatAttachmentFailureKind,
  ChatAttachmentReference,
  ChatAttachmentUpload,
  ChatComposerBlockedAction,
  ChatComposerControlsContext,
  ChatComposerFormat,
  ChatComposerStatus,
  ChatComposerToolbarContext,
  ComposerFormatEdit,
  ComposerMarkdownSegment,
  ComposerMarkdownSegmentKind,
  SerializedChatAttachment,
} from './input/index.ts';

// Message
export type { ChatMessageAssetsProps } from './message/chat-message-assets.svelte';
export {
  DEFAULT_CHAT_MESSAGE_ASSET_LABELS,
  messageAssetKind,
} from './message/chat-message-assets.ts';
export type {
  ChatMessageAsset,
  ChatMessageAssetKind,
  ChatMessageAssetLabels,
} from './message/chat-message-assets.ts';
export {
  ChatDateSeparator,
  ChatMessage,
  ChatMessageAssets,
  MessageAttachments,
  MessageContent,
} from './message/index.ts';

// Container — internal implementation utilities. The inner `Chat`
// implementation is intentionally NOT re-exported here; consumers should use
// the wrapper above. (The wrapper provides the documented public API and
// class-merge behavior the inner implementation lacks.)
// `formatUnreadCount` and `isLargeCount` are intentionally NOT re-exported:
// they encode this component's badge presentation policy (e.g. capping at
// "99+"), not reusable behavior a consumer building a custom chat container
// would depend on. They remain available internally from ./container.
export {
  calculateScrollToBottom,
  calculateUnreadCount,
  DEFAULT_SCROLL_CONFIGURATION,
  extractTimestamp,
  findUnreadBoundaryIndex,
  isAtBottom,
  shouldShowJumpToLatest,
} from './container/index.ts';
export type {
  ChatScrollStateChangeEvent,
  ChatStopGeneratingEvent,
  ChatSubmitEvent,
  ChatUnreadIndicatorChangeEvent,
  ScrollConfiguration,
  ScrollState,
} from './container/index.ts';

export type {
  ChatAvailability,
  ChatAvailabilityAction,
  ChatAvailabilityLabels,
} from './container/chat-availability.ts';

// Export
export {
  ConversationExportActions,
  DEFAULT_TRANSCRIPT_EXPORT_LABELS,
  downloadTranscript,
  hasTranscriptText,
  TRANSCRIPT_EXPORT_TYPE,
  transcriptFilename,
  transcriptMarkdown,
} from './export/index.ts';
export type { TranscriptExportLabels } from './export/index.ts';

// Usage: the context meter, the reply details and the optional Branch action
export {
  ChatBranchAction,
  ChatContextMeter,
  ChatReplyDetails,
  DEFAULT_CONTEXT_METER_LABELS,
  DEFAULT_REPLY_DETAILS_LABELS,
  formatCompactTokens,
  formatTokens,
  isEmptyReplyDetails,
  WINDOW_DANGER_FRACTION,
  WINDOW_WARNING_FRACTION,
  windowUse,
} from './usage/index.ts';
export type {
  ChatBranchActionProps,
  ChatContextCategory,
  ChatContextMeterLabels,
  ChatContextMeterProps,
  ChatContextReport,
  ChatContextTotal,
  ChatReplyDetailsContent,
  ChatReplyDetailsLabels,
  ChatReplyDetailsProps,
  ChatWindowTone,
  ChatWindowUse,
} from './usage/index.ts';

// Artifact
export { ArtifactPanel, ArtifactViewer, ChatArtifactLayout } from './artifact/index.ts';
export type {
  ArtifactContentType,
  ArtifactViewerProps,
  ChatArtifact,
  CodeRenderer,
  MermaidRenderer,
  ResolvedChatArtifact,
} from './artifact/index.ts';

// MCP App host: a sandboxed iframe behind a host-mediated JSON-RPC postMessage bridge.
export {
  buildMcpAppContentSecurityPolicy,
  buildMcpAppDocument,
  createMcpAppBridge,
  McpApp,
  resolveMcpAppPermissions,
  sanitizeDeclaredSources,
} from './mcp-app/index.ts';
export type {
  McpAppBridge,
  McpAppBridgeOptions,
  McpAppOpenLinkHandler,
  McpAppProps,
  McpAppResource,
  McpAppResourceLoader,
  McpAppToolCallHandler,
} from './mcp-app/index.ts';
