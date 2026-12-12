export {
  A2AMappingError,
  fromA2AArtifact,
  fromA2AArtifactReference,
  fromA2AMessage,
  fromA2APart,
  referenceA2AArtifact,
  resolveA2AArtifactReference,
  toA2AArtifact,
  toA2AArtifactReference,
  toA2AMessage,
  toA2APart,
  toA2AParts,
} from './adapters/a2a';
export type * from './adapters/a2a/types';
export { agUiConversationAdapter } from './adapters/ag-ui';
export { CREATED_AT_METADATA_KEY, type AGUIExportOptions } from './adapters/ag-ui/created-at';
export { AGUIMappingError } from './adapters/ag-ui/errors';
export {
  appendAGUIMessages,
  fromAGUIMessages,
  fromAGUIToolMessage,
  mergeAGUIMessages,
} from './adapters/ag-ui/inbound';
export { toAGUIMessages } from './adapters/ag-ui/outbound';
export { toAGUIToolMessage } from './adapters/ag-ui/tool-result';
export type * from './adapters/ag-ui/types';
export { anthropicConversationAdapter } from './adapters/anthropic';
export { appendAnthropicMessages, fromAnthropicMessages } from './adapters/anthropic/inbound';
export { toAnthropicMessages } from './adapters/anthropic/outbound';
export type * from './adapters/anthropic/types';
export { geminiConversationAdapter } from './adapters/gemini';
export { appendGeminiMessages, fromGeminiMessages } from './adapters/gemini/inbound';
export { toGeminiMessages } from './adapters/gemini/outbound';
export type * from './adapters/gemini/types';
export { parseDataUrl, resolvedSourceKey } from './adapters/media';
export type {
  MediaExportOptions,
  ResolvedMediaSource,
  ResolvedMediaSources,
} from './adapters/media';
export { openAIConversationAdapter } from './adapters/openai';
export {
  appendOpenAIMessages,
  fromOpenAIMessages,
  fromOpenAIResponsesOutput,
} from './adapters/openai/inbound';
export {
  toOpenAIMessages,
  toOpenAIMessagesGrouped,
  toOpenAIResponsesInput,
} from './adapters/openai/outbound';
export { OPENAI_RESPONSES_REASONING_METADATA_KEY } from './adapters/openai/types';
export type * from './adapters/openai/types';
export { createIdleCompactionSchedule, createTimerCompactionSchedule } from './compaction-schedule';
export type {
  CompactionScheduleAdapter,
  CompactionScheduleCancel,
  IdleCallbackHost,
  IdleCompactionScheduleOptions,
  TimerCompactionScheduleOptions,
} from './compaction-schedule';
export { DEFAULT_MAX_STALE_RETRIES, createCompactionScheduler } from './compaction-scheduler';
export type {
  CompactionCancelReason,
  CompactionRequestOptions,
  CompactionScheduler,
  CompactionSchedulerCounts,
  CompactionSchedulerOptions,
  CompactionSchedulerOutcome,
  CompactionSchedulerPhase,
  CompactionSchedulerState,
} from './compaction-scheduler';
export { compactConversation } from './compaction/compact';
export { stripToolResultDetails } from './compaction/stripping';
export type {
  CompactionAttempt,
  CompactionOptions,
  CompactionPreservePolicy,
  CompactionResult,
  ConversationCompactionResult,
  Summarizer,
} from './compaction/types';
export {
  createConditionalInstructionComposer,
  createInstructionComposer,
  createInstructionTemplate,
  extractTemplateVariables,
  renderTemplate,
  sectionsToMessageInputs,
  whenAnyToolAvailable,
  whenMetadata,
  whenMetadataPresent,
  whenStep,
  whenToolsAvailable,
} from './composition/index';
export type {
  ConditionalInstructionComposer,
  ConditionalInstructionComposerRenderOptions,
  ConditionalInstructionSection,
  InstructionComposer,
  InstructionComposerRenderOptions,
  InstructionContext,
  InstructionSection,
  InstructionTemplate,
  MissingVariableStrategy,
  SectionsToMessageInputsOptions,
  TemplateOptions,
} from './composition/index';
export * from './context';
export * from './context-recent';
export * from './context-rewind';
export * from './context-truncation';
export {
  appendAssistantMessage,
  appendMessages,
  appendSystemMessage,
  appendToolCall,
  appendToolCalls,
  appendToolResult,
  appendToolResultAsync,
  appendToolResults,
  appendToolResultsAsync,
  appendUnsafeMessage,
  appendUserMessage,
  assertConversationHistoryIntegrity,
  buildMessage,
  collapseSystemMessages,
  createConversationHistory,
  createConversationHistoryUnsafe,
  deserializeConversationHistory,
  getFirstSystemMessage,
  getMessageAtPosition,
  getMessageById,
  getMessageIds,
  getMessages,
  getPendingToolCalls,
  getStatistics,
  getSystemMessages,
  getToolInteractions,
  hasSystemMessage,
  materializeToolCall,
  materializeToolCalls,
  materializeToolResult,
  materializeToolResultAsync,
  materializeToolResults,
  materializeToolResultsAsync,
  prependMessages,
  prependSystemMessage,
  redactMessageAtPosition,
  removeMessage,
  replaceSystemMessage,
  replaceToolResult,
  resolveToolResult,
  resolveToolResultAsync,
  searchConversationMessages,
  setMessageHidden,
  toChatMessages,
  updateMessage,
  validateConversationHistoryIntegrity,
  withMessageId,
} from './conversation/index';
export type {
  AppendBatchOptions,
  AppendToolCallOptions,
  AppendToolResultOptions,
  BuildMessageOptions,
  ConversationEnvironment,
  IntegrityIssue,
  IntegrityIssueCode,
  MaterializeToolCallOptions,
  MessageUpdate,
  RedactMessageOptions,
  ToolInteraction,
} from './conversation/index';
export { currentConversationFromSnapshot } from './conversation/snapshot-format';
export { migrateConversationSnapshotV1 } from './conversation/snapshot-v1';
export {
  defineMessagePlugin,
  getMessagePluginIdentity,
  toSessionInfo,
  withEnvironment,
} from './environment';
export type { SessionInfo } from './environment';
export {
  ConversationalistError,
  UnsupportedContentError,
  createConversationLifecycleError,
  createDuplicateIdError,
  createInvalidInputError,
  createInvalidPositionError,
  createInvalidToolReferenceError,
  createLockedError,
  createNotFoundError,
  createOperationCancelledError,
  createRevisionConflictError,
  createSerializationError,
  createToolResultNotFoundError,
  createUnsupportedSchemaVersionError,
  createValidationError,
} from './errors';
export type {
  ConversationalistErrorCode,
  UnsupportedContentOptions,
  UnsupportedContentProvider,
  UnsupportedContentReason,
} from './errors';
export {
  CompactionCompletedEvent,
  CompactionStartedEvent,
  ConversationChangeEvent,
  ConversationPushEvent,
  ConversationRedoEvent,
  ConversationSwitchEvent,
  ConversationUndoEvent,
  MessagesAppendedEvent,
  MessagesRemovedEvent,
  MessagesUpdatedEvent,
  SessionForkedEvent,
  SessionRenamedEvent,
  SessionTaggedEvent,
  StreamCancelledEvent,
  StreamFinalizedEvent,
  StreamStartedEvent,
  StreamUpdatedEvent,
  ToolCallsAppendedEvent,
  ToolResultsAppendedEvent,
} from './events';
export type {
  ConversationActionType,
  ConversationEvent,
  ConversationEventDetail,
  ConversationEventMap,
  ConversationEventType,
} from './events';
export { exportMarkdown } from './export/index';
export {
  isConversation,
  isConversationHistory,
  isConversationStatus,
  isJSONValue,
  isMessage,
  isMessageInput,
  isMessageRole,
  isMultiModalContent,
  isTokenUsage,
  isToolCall,
  isToolResult,
} from './guards';
export { Conversation } from './history';
export type {
  ConversationLifecycle,
  ConversationMutationOptions,
  ConversationMutationResult,
  ConversationStoreSnapshot,
} from './history';
export { readMediaBody } from './media-body';
export type { MediaBody, MediaBodyReading } from './media-body';
export {
  baseMimeType,
  isDecodableBase64,
  isDocumentMimeType,
  isTextualMimeType,
  mimeTypeFitsModality,
} from './media-types';
export {
  contentSourceDisplayUrl,
  copyContent,
  copyMultiModalContent,
  isMediaContent,
  mediaDisplayUrl,
  messageMediaParts,
  renderMediaPlaceholder,
} from './multi-modal';
export type {
  AudioContent,
  ContainerUploadContent,
  ContentPartLineage,
  ContentSource,
  ContentTransform,
  DocumentContent,
  FileContent,
  ImageContent,
  MediaContent,
  MediaContentFields,
  MediaLimitScope,
  MediaLimits,
  MimeFamily,
  Modality,
  ModalityMatrix,
  MultiModalContent,
  RedactedThinkingContent,
  ServerToolResultContent,
  ServerToolResultType,
  ServerToolUseContent,
  TextContent,
  ThinkingContent,
  ToolResultPart,
  VideoContent,
  WebSearchToolResultContent,
} from './multi-modal';
export {
  DEFAULT_PII_RULES,
  createPIIRedaction,
  createPIIRedactionPlugin,
  redactPii,
} from './plugins/pii-redaction';
export type { PIIRedactionOptions, PIIRedactionRule } from './plugins/pii-redaction';
export {
  createProjection,
  createPublicConversationProjection,
  isProjectionPrefixExtension,
} from './projection';
export type {
  Projection,
  ProjectionApplyOptions,
  ProjectionEventIdentity,
  ProjectionOptions,
  ProjectionReducer,
  ProjectionReducerContext,
  ProjectionReducerResult,
  PublicConversationProjectionOptions,
  StatefulProjectionOptions,
  StatelessProjectionOptions,
} from './projection';
export * from './schemas';
export * from './streaming';
export * from './streaming-accumulator';
export type {
  AppendableToolAction,
  AppendableToolCallInput,
  AppendableToolError,
  AppendableToolResult,
  AssistantMessage,
  ChatMessage,
  ChatMessageRole,
  ConversationHistory,
  ConversationHistoryHeader,
  ConversationNodeSnapshot,
  ConversationNodeSnapshotV1,
  ConversationProvider,
  ConversationSnapshot,
  ConversationSnapshotIntegrity,
  ConversationSnapshotLineage,
  ConversationSnapshotV1,
  ConversationStatus,
  JSONValue,
  Message,
  MessageInput,
  MessagePlugin,
  MessagePluginIdentity,
  MessageRole,
  ToMarkdownOptions,
  TokenUsage,
  ToolAction,
  ToolActionInput,
  ToolCall,
  ToolCallInput,
  ToolError,
  ToolErrorCategory,
  ToolErrorInput,
  ToolResult,
  ToolResultInput,
} from './types';
export * from './utilities';
export { sortMessagesByPosition, sortObjectKeys } from './utilities/deterministic';
export { normalizeLineEndings } from './utilities/line-endings';
export * from './versioning';
export { pipeConversationHistory, withConversationHistory } from './with-conversation';
export type { ConversationHistoryDraft } from './with-conversation';

export { conversationFromMarkdown, conversationToMarkdown } from './markdown/index';
export { toMarkdown } from './utilities/markdown';
export { MarkdownParseError, fromMarkdown } from './utilities/markdown-parsing';
export {
  LABEL_TO_ROLE,
  ROLE_LABELS,
  getRoleFromLabel,
  getRoleLabel,
} from './utilities/markdown-roles';
