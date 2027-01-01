<script lang="ts" module>
  import type { Attachment } from 'svelte/attachments';
  import type { ChatAdapter } from '../adapter/chat-adapter.ts';

  import type { ChatAttachment } from '../input/chat-attachment.ts';

  // `ChatProps` is owned by `../chat.types.ts` (the analyzer + schema generator
  // read that symbol). The implementation extends it only with private callbacks
  // used by the public wrapper's binding bridge.
  import type { ChatAnnounceLevel, ChatProps } from '../chat.types.ts';

  // The public wrapper uses callbacks instead of component bindings so SSR can
  // render this subtree once while still forwarding bindable state changes.
  type ChatImplementationProps = ChatProps & {
    onatbottombindingchange?: (value: boolean) => void;
    onunreadcountbindingchange?: (value: number) => void;
    onNewMessageIndicatorVisibleBindingChange?: (value: boolean) => void;
  };

  export type { ChatAnnounceLevel, ChatProps };
  export type {
    ChatScrollStateChangeEvent,
    ChatStopGeneratingEvent,
    ChatSubmitEvent,
    ChatUnreadIndicatorChangeEvent,
  } from './chat-events.ts';
</script>

<script lang="ts">
  import { flushSync, tick, untrack, type Snippet } from 'svelte';
  import { isStreamingMessage } from '../builders.ts';
  import type { Message, MessageInput, ToolCallPair } from '../conversation-model.ts';
  import { isComposerNoticeStatus, type ChatComposerStatus } from '../input/composer-status.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { overflowFadeEdges } from '@lostgradient/foundation/utilities/attachments.ts';
  import {
    getMessageText,
    resolveMessageArtifactValue,
    resolveMessageNotes,
    resolveMessageReasoning,
    resolveMessageTranscriptEntries,
    resolveMessageSteps,
    resolveMessageSuggestions,
  } from '../utilities/index.ts';
  import { recordedApprovalReceipts } from '../utilities/recorded-approval-decision.ts';
  import { ChatMessage, ChatDateSeparator } from '../message/index.ts';
  import { ChatInput } from '../input/index.ts';
  import { DEFAULT_SCROLL_CONFIGURATION, isAtBottom } from './scroll-utilities.ts';
  import {
    ATTENTION_INSET,
    findAttentionTarget,
    focusIsInside,
    revealTopShift,
  } from './attention-reveal.ts';
  import { keepCommandFailureInView } from './command-failure-reveal.ts';
  import { useChatScrollState } from './use-chat-scroll-state.svelte.ts';
  import { useChatUnreadState } from './use-chat-unread-state.svelte.ts';
  import { useChatKeyboardNav } from './use-chat-keyboard-nav.svelte.ts';
  import { useChatSearch } from './use-chat-search.svelte.ts';
  import { useIntersection } from '@lostgradient/foundation/utilities/use-intersection.svelte.ts';
  import ChatApprovalDrawer from './chat-approval-drawer.svelte';
  import ChatAvailabilityState from './chat-availability-state.svelte';
  import { availabilityLabels, availabilityReplacesComposer } from './chat-availability.ts';
  import ChatFollowUpDiscardDrawer from './chat-follow-up-discard-drawer.svelte';
  import ChatFollowUpDrawer from './chat-follow-up-drawer.svelte';
  import { appendToDraft, followUpText, type QueuedFollowUp } from './chat-follow-up-queue.ts';
  import { useChatFollowUpQueue } from './use-chat-follow-up-queue.svelte.ts';
  import { useChatApprovalWait } from './use-chat-approval-wait.svelte.ts';
  import {
    APPROVAL_PLACEMENT_RELEASE_INPUTS,
    approvalActionRow,
    approvalArrivalBox,
    approvalPlacementLayoutChanged,
    approvalPlacementReleased,
    approvalPlacementRested,
    approvalPlacementRestTop,
    approvalPlacementShift,
    approvalRowVisible,
    focusPendingApproval,
    holdApprovalPlacement,
    PENDING_APPROVAL_CARD_SELECTOR,
    pendingApprovalCard,
    releaseApprovalPlacement,
    withLapsedApprovals,
  } from './chat-approval-review.ts';
  import ChatJumpControls from './chat-jump-controls.svelte';
  import { classifyQuestion } from '../question/question-kind.ts';
  import { provideQuestionStore, QuestionStore } from '../question/question-store.svelte.ts';
  import { provideToolCallHost } from '../message/tool-call-host.ts';
  import NotePart from '../message/parts/note-part.svelte';
  import ChatConnectionNotice from './chat-connection-notice.svelte';
  import ChatQuestionDock from '../question/chat-question-dock.svelte';
  import ChatHistoryTrigger from './chat-history-trigger.svelte';
  import ChatStatusAnnouncer from './chat-status-announcer.svelte';
  import ChatSearchBar from './chat-search-bar.svelte';
  import {
    chatRenderRowKey,
    findRenderRowIndexByMessageId,
    type ChatRenderRow,
    type ToolCallRunEntry,
  } from './use-chat-message-groups.svelte.ts';
  import { ChatVirtualizer } from './use-chat-virtualizer.svelte.ts';
  import { useChatDisclosureState } from './use-chat-disclosure-state.svelte.ts';
  import type { VirtualItem } from '../../../_internal/virtual-item.ts';
  import { useChatTypingIndicator } from './use-chat-typing-indicator.svelte.ts';
  import { useChatReadReceipts } from './use-chat-read-receipts.svelte.ts';
  import ChatParticipantTyping from './chat-participant-typing.svelte';
  import ChatReadReceipt from '../message/chat-read-receipt.svelte';
  import ToolCallTimeline from '../message/tool-call-timeline.svelte';
  import type { BodyMessagePart } from '../message/chat-message-parts.ts';
  import { resolveMessageTurnState } from '../message/turn-state.ts';
  import { TurnCommands } from '../message/turn-commands.ts';
  import { isTurnOutcomeAnchor, toolEndedTurnAnchor } from '../message/turn-outcome.ts';
  import { resolveChatLabels } from '../chat-labels.ts';
  import {
    ApprovalGroup,
    Button,
    ConfirmDialog,
    dockedToBottom,
    EmptyState,
    MessageSquare,
    preloadMarkdownPipeline,
    Quote,
    SelectionPopover,
  } from '@lostgradient/cinder';
  import { useChatStreamingState } from './use-chat-streaming-state.svelte.ts';
  import { useChatCommandActions } from './use-chat-command-actions.svelte.ts';
  import { useChatQuotes } from './use-chat-quotes.svelte.ts';
  import { useChatQuoteSelection } from './use-chat-quote-selection.svelte.ts';
  import ChatQuoteChips from './chat-quote-chips.svelte';
  import { MAX_QUOTES, composeQuotedContent } from '../utilities/quote-composition.ts';
  import { classifyAssistantText } from '../utilities/message-narration.ts';
  import { useChatHistoryLifecycle } from './use-chat-history-lifecycle.svelte.ts';
  import { useChatHistoryRestoration } from './use-chat-history-restoration.svelte.ts';
  import { useChatAutoScroll } from './use-chat-auto-scroll.svelte.ts';
  import { useChatAnnouncements } from './use-chat-announcements.svelte.ts';
  import { useChatAdapterSubscription } from './use-chat-adapter-subscription.svelte.ts';
  import { useChatTranscript } from './use-chat-transcript.svelte.ts';
  import ChatArtifactLayout from '../artifact/chat-artifact-layout.svelte';
  import ArtifactViewer from '../artifact/artifact-viewer.svelte';
  import type { ResolvedChatArtifact } from '../artifact/artifact-viewer.types.ts';
  import '@lostgradient/foundation/components/_scroll-fade.css';

  const noopAttachment: Attachment<HTMLElement> = () => {};
  type ChatMessageRenderRow = Extract<ChatRenderRow, { type: 'message' }>;

  let {
    id,
    conversation,
    atBottom = $bindable(true),
    unreadCount = $bindable(0),
    newMessageIndicatorVisible = $bindable(false),
    onatbottombindingchange,
    onunreadcountbindingchange,
    onNewMessageIndicatorVisibleBindingChange,
    class: className,
    surfaceMode = 'default',
    scrollFadeVisible = false,
    density = 'comfortable',
    variant = 'bubble',
    notSent,
    composerCompact = false,
    liveFollowUps = false,
    sendNowUnavailable = false,
    onRemoveQueued,
    noteAction,
    bottomThreshold = DEFAULT_SCROLL_CONFIGURATION.bottomThreshold,
    jumpThreshold = DEFAULT_SCROLL_CONFIGURATION.jumpThreshold,
    streaming = false,
    streamingStatus,
    capabilities,
    virtualized = false,
    virtualizationEstimatedRowHeight = 88,
    virtualizationOverscan = 3,
    virtualizationInitialHeight = 640,
    moreHistoryAvailable = true,
    loadEarlierLabel = 'Load earlier messages',
    loadingEarlierLabel = 'Loading earlier messages',
    header,
    composerActions,
    composerControls,
    composerHeader,
    composerFooter,
    composerLead,
    clearComposerOnSubmit = true,
    composerStarting,
    composerPlacement = 'docked',
    composerPlaceholder,
    composerAnswering = false,
    composerHint,
    composerToolbar,
    composerFormattingToolbar = false,
    composerStatus,
    availability,
    hostQuestions,
    hostQuestion,
    questionPlacement = 'inline',
    questionLabels,
    empty,
    trailing,
    trailingAskPending = false,
    lapsedApprovals,
    emptyTitle = 'No messages yet',
    emptyDescription,
    emptyPrompts,
    messageActions,
    messageStatus,
    row,
    keepToolCallGroups = false,
    toolCallOwnContent,
    toolCallHost,
    messagePart,
    markdownNode,
    onRollback,
    viewportAttachment,
    typingParticipants,
    readReceipts,
    sourcesByMessageId,
    claimSourcesByMessageId,
    adapter,
    onAdapterError,
    onPushMessage,
    onTypingChange,
    onReadReceipt,
    onSubmit,
    onRetry,
    onRegenerate,
    onEdit,
    onArtifactOpen,
    onApprovalResolve,
    onInputSubmit,
    answerInComposer = false,
    disabled = false,
    pausedReason,
    messageReasoning,
    messageSteps,
    messageSuggestions,
    onSuggestionSelect,
    messageTurnState,
    turnLabels,
    labels,
    currentPrincipal,
    approvalReceiptHref,
    onRetryConnection,
    onContinueTurn,
    onDiscardTurn,
    onRetryTurn,
    turnCommands: hostTurnCommands,
    onRetryStep,
    onApprovalRequestAgain,
    style,
    onLoadHistory,
    onStopGenerating,
    onStopParkedApproval,
    onJumpToLatest,
    onScrollStateChange,
    onUnreadIndicatorChange,
    onExpandedChange,
    uploadAttachment,
    maxFileSize,
    acceptedTypes,
    formatAttachmentError,
    onAttachmentAdd,
    onAttachmentRemove,
    onAttachmentFailure,
    onComposerInput,
    onComposerKeyDown,
    onComposerSelectionChange,
    onComposerBlur,
    composerRole,
    composerAriaExpanded,
    composerAriaControls,
    composerAriaActiveDescendant,
    composerAriaAutocomplete,
    ...rest
  }: ChatImplementationProps = $props();

  const chatLabels = $derived(resolveChatLabels(labels));
  // Shared Chat words provide defaults for the dock; an explicit questionLabels override always
  // wins so hosts can specialize question vocabulary without changing the rest of Chat.
  const questionDockLabels = $derived({
    answer: chatLabels.answer,
    failed: chatLabels.answerFailed,
    ownAnswer: chatLabels.yourOwnAnswer,
    yes: chatLabels.yes,
    no: chatLabels.no,
    ...questionLabels,
  });
  const initialCoarsePointer =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(any-pointer: coarse)').matches
      : false;
  let coarsePointer = $state(initialCoarsePointer);
  $effect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(any-pointer: coarse)');
    const update = (): void => {
      coarsePointer = media.matches;
    };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  });

  function updateAtBottomBinding(value: boolean): void {
    atBottom = value;
    onatbottombindingchange?.(value);
  }

  function updateUnreadCountBinding(value: number): void {
    unreadCount = value;
    onunreadcountbindingchange?.(value);
  }

  function updateNewMessageIndicatorVisibleBinding(value: boolean): void {
    newMessageIndicatorVisible = value;
    onNewMessageIndicatorVisibleBindingChange?.(value);
  }

  // ==========================================================================
  // Refs and Internal State
  // ==========================================================================

  let viewport = $state<HTMLElement | null>(null);
  let containerRef = $state<HTMLElement | null>(null);
  /** What the composer holds, so the approval reminder can say what sending it does now. */
  let composerDraft = $state('');
  let inputRef:
    | {
        focus: () => void;
        clear: () => void;
        addFiles: (files: File[]) => void;
        getAttachments: () => ChatAttachment[];
        getValue: () => string;
        setValue: (markdown: string) => void;
        submit: () => void;
      }
    | undefined;
  let searchBarRef = $state<{ focusInput: () => void } | undefined>(undefined);
  let historyTriggerRef = $state<{ focus: (options?: FocusOptions) => void } | undefined>(
    undefined,
  );

  // Container-level drag-and-drop state for full-window drop zone
  let isContainerDragOver = $state(false);

  // C3 — tool approval state. Keyed by tool call id. Both sets are UI-only and
  // are never written back to the transcript. A pending tool-approval part has
  // its call id in neither set (approved === undefined). Once the consumer or
  // adapter resolves the approval, the id moves into one of the sets and the
  // part re-derives to show the resolved state.

  // Per-message disclosure state (reasoning blocks + tool-call cards). UI-only;
  // never written to the transcript. Both are collapsed by default; toggling
  // triggers a virtualizer remeasure so the row's height tracks the expanded
  // content. Kept as separate instances so a message carrying both a reasoning
  // block and a tool-call card discloses each independently.
  function remeasureRow(messageId: string): void {
    if (!isVirtualized || !viewport) return;
    // Remeasure the message so the virtualizer tracks its height after disclosure.
    const rowNode = renderedMessageById(messageId);
    if (rowNode) {
      chatVirtualizer.measureElementNode(rowNode);
    }
  }
  const reasoningState = useChatDisclosureState({ onRemeasureRow: remeasureRow });
  const toolCallState = useChatDisclosureState({ onRemeasureRow: remeasureRow });
  const stepsState = useChatDisclosureState({
    onRemeasureRow: remeasureRow,
    defaultExpanded: true,
  });
  // The source lists opened in place under a message line, collapsed by default.
  const sourcesState = useChatDisclosureState({ onRemeasureRow: remeasureRow });

  /**
   * The message nearest the top of the viewport and how far below the viewport's top edge it sits,
   * so a change of height above it can be undone by scrolling.
   */
  function captureViewportAnchor(): { messageId: string; offset: number } | undefined {
    if (!viewport) return undefined;
    const viewportTop = viewport.getBoundingClientRect().top;
    for (const article of viewport.querySelectorAll<HTMLElement>('article[data-message-id]')) {
      const box = article.getBoundingClientRect();
      if (box.bottom <= viewportTop) continue;
      const messageId = article.dataset['messageId'];
      if (messageId === undefined) continue;
      return { messageId, offset: box.top - viewportTop };
    }
    return undefined;
  }

  /**
   * Opens or closes a message's source list and keeps the message at the top of the viewport where
   * it was. A list that opens above the viewport would otherwise push everything the reader is
   * looking at down; in a virtualized transcript nothing else corrects for it, because the rows
   * are positioned by the virtualizer rather than by the browser's scroll anchoring.
   */
  async function toggleSources(messageId: string): Promise<void> {
    const anchor = captureViewportAnchor();
    sourcesState.toggle(messageId);
    if (!anchor) return;
    await tick();
    const scroller = viewport;
    if (!scroller) return;
    const toggledRow = scroller
      .querySelector<HTMLElement>(`article[data-message-id="${CSS.escape(messageId)}"]`)
      ?.closest<HTMLElement>('.chat-virtual-row');
    if (toggledRow) {
      chatVirtualizer.measureElementNode(toggledRow);
      await tick();
    }
    const anchorElement = scroller.querySelector<HTMLElement>(
      `article[data-message-id="${CSS.escape(anchor.messageId)}"]`,
    );
    if (!anchorElement) return;
    const offset = anchorElement.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const drift = offset - anchor.offset;
    if (Math.abs(drift) >= 1) scroller.scrollTop += drift;
  }

  // Content-driven streams do not call beginStreaming, so warm the renderer
  // when streaming starts or when Chat mounts during an already-active stream.
  // Idle mounts remain lazy.
  let previousStreaming = $state(false);
  let streamingInitialized = $state(false);
  $effect(() => {
    if (streaming && (!streamingInitialized || !previousStreaming)) {
      void preloadMarkdownPipeline();
    }
    previousStreaming = streaming;
    streamingInitialized = true;
  });

  // Reset UI-only approval/disclosure/typing/receipt state on conversation change
  // so stale approved/denied sets, expanded reasoning/tool-call disclosures,
  // adapter-derived typing state, and accumulated read receipts from the previous conversation
  // are cleared (their message ids can collide). The void reference to
  // `conversationId` at the start of the effect body is the Svelte 5 pattern for
  // declaring a reactive dependency on a derived without reading its value.
  $effect(() => {
    void conversationId;
    reasoningState.reset();
    toolCallState.reset();
    stepsState.reset();
    sourcesState.reset();
    typingIndicatorState.reset();
    readReceiptsState.reset();
    announcements.clearAnnouncements();
    // Quotes belong to the conversation they were taken from.
    quotes.clear();
    quoteSelection.dismiss();
  });

  // Answers to questions belong to the conversation they were given in, and an answer still in
  // flight must not land in this one. A pre-effect runs before the new rows' own effects register
  // their questions, which a post-effect would wipe.
  let questionsConversationId = untrack(() => conversation.id);
  $effect.pre(() => {
    if (conversation.id === questionsConversationId) return;
    questionsConversationId = conversation.id;
    untrack(() => {
      questions.reset();
      // What the box holds, and the files waiting in it, were typed for the conversation just left.
      // A host that keeps a draft per conversation puts the right one back itself.
      inputRef?.clear();
    });
  });

  // ==========================================================================
  // Initialize Helpers
  // ==========================================================================

  const scrollState = useChatScrollState({
    getBottomThreshold: () => bottomThreshold,
    getJumpThreshold: () => jumpThreshold,
    // Jump to latest is not offered while the transcript rests where the page keeps it.
    getResting: () => autoScroll.resting(),
    getLatestHidden: () => autoScroll.latestHidden(),
    onScrollStateChange: handleScrollStateChange,
    onReachBottom: () => {
      // The sentinel fires when the user reaches the bottom via
      // IntersectionObserver, which does not emit onScrollStateChange.
      // Update the bindable prop here so it stays in sync with the sentinel path.
      updateAtBottomBinding(true);
      // The viewport really is at the bottom — release the prepend latch.
      autoScroll.resetPrependSuppression();
      if (unreadState.unreadCount > 0 || unreadState.newMessageIndicatorVisible) {
        unreadState.markAllAsRead();
      }
    },
  });

  const quotes = useChatQuotes();
  const quoteSelection = useChatQuoteSelection({
    getRoot: () => (allowQuote ? containerRef : null),
  });

  // Turning quoting off takes any quotes already gathered with it.
  $effect(() => {
    if (allowQuote) return;
    quotes.clear();
    quoteSelection.dismiss();
  });

  const questions = new QuestionStore(
    () => answerInComposer,
    () =>
      uploadAttachment === undefined
        ? undefined
        : async (file, signal) => {
            const reference = await uploadAttachment(file, { signal });
            return reference.id;
          },
    () => maxFileSize,
    // A composer that is replaced (blocked, archived, read only, or hidden by an availability state)
    // has nothing to give back, so a question then stays in its row rather than docking over it.
    () =>
      composerStatus?.kind === 'blocked' ||
      isComposerNoticeStatus(composerStatus) ||
      availabilityReplacesComposer(availability)
        ? 'inline'
        : coarsePointer
          ? 'docked'
          : questionPlacement,
  );
  provideQuestionStore(questions);
  // The host's facts about its calls and approvals reach every timeline and card beneath, by
  // context, whether a call is drawn in a group or on a row of its own (COR-2723).
  provideToolCallHost(() => toolCallHost);

  // The first open question that is docked takes the composer's place; Reply in chat puts
  // it back in its row and gives the composer back.
  // The dock shows the first open question, or the one the previous and next buttons moved it to,
  // which may be one already answered; it closes when none is open. `Question 2 of 4` counts through
  // the round: the open questions and the answered ones that can still be changed.
  const dockRound = $derived(questions.dockRound);
  const firstOpenQuestion = $derived(dockRound.find((target) => target.answer === undefined));
  const dockedQuestion = $derived(
    firstOpenQuestion === undefined
      ? undefined
      : (dockRound.find((target) => target.toolCallId === questions.viewedDock) ??
          firstOpenQuestion),
  );
  const dockedPosition = $derived(
    dockedQuestion === undefined ? 1 : dockRound.indexOf(dockedQuestion) + 1,
  );
  const dockedTotal = $derived(dockRound.length);
  // A host-owned question docks behind any Chat-owned question and only while the composer stays
  // present. Tell the host before DOM work so it retains the inline row whenever the dock is absent.
  // Each host question is placed once: the first dockable one the person has not sent back to the
  // transcript takes the dock, and every other one, or all of them while the composer is replaced,
  // is drawn at the end of the transcript.
  let hostRepliedInChat = $state<readonly string[]>([]);
  const hostQuestionList = $derived(hostQuestion === undefined ? [] : (hostQuestions ?? []));
  const hostDockAvailable = $derived(
    dockedQuestion === undefined &&
      composerStatus?.kind !== 'blocked' &&
      !isComposerNoticeStatus(composerStatus) &&
      !availabilityReplacesComposer(availability),
  );
  const dockedHostQuestion = $derived(
    hostDockAvailable
      ? hostQuestionList.find(
          (question) => question.dockable === true && !hostRepliedInChat.includes(question.id),
        )
      : undefined,
  );
  const hostDocksQuestion = $derived(dockedHostQuestion !== undefined);
  const inlineHostQuestions = $derived(
    hostQuestionList.filter((question) => question.id !== dockedHostQuestion?.id),
  );
  // A question that is no longer asked is forgotten, so one asked again under the same id docks.
  $effect.pre(() => {
    const asked = new Set(hostQuestionList.map((question) => question.id));
    const kept = untrack(() => hostRepliedInChat).filter((questionId) => asked.has(questionId));
    if (kept.length !== untrack(() => hostRepliedInChat).length) hostRepliedInChat = kept;
  });
  function replyInChatToHostQuestion(questionId: string): void {
    hostRepliedInChat = [...hostRepliedInChat, questionId];
    void tick().then(() => inputRef?.focus());
  }

  // Once every question of the round is answered the dock has nothing to ask: the round ends, so a
  // question asked later starts a new one.
  $effect(() => {
    if (dockRound.length > 0 && firstOpenQuestion === undefined) questions.closeDockRound();
  });

  function replyInChatInstead(toolCallId: string): void {
    questions.dismissDock(toolCallId);
    void tick().then(() => inputRef?.focus());
  }

  function moveDock(direction: -1 | 1): void {
    const target = dockRound[dockedPosition - 1 + direction];
    if (target !== undefined) questions.viewDock(target.toolCallId);
  }

  const commandActions = useChatCommandActions({
    getAdapter: () => adapter,
    getMessages: () => messages,
    getOnAdapterError: () => onAdapterError,
    getOnSubmit: () => onSubmit,
    getOnRetry: () => onRetry,
    getOnRemoveQueued: () => onRemoveQueued,
    getOnEdit: () => onEdit,
    getOnApprovalResolve: () => onApprovalResolve,
    getOnStop: () => onStopGenerating,
    getStreaming: () => streaming,
    invalidateHistory: () => getHistoryRestoration().invalidate(),
    afterSubmit: (editing) => {
      if (!editing) {
        scrollState.setAtBottom(true);
        updateAtBottomBinding(true);
        // A send is the person returning to the end, after a press or a scroll: what the run adds
        // after it is followed, as it is for a transcript nobody took (COR-3314).
        autoScroll.pageScrolled();
      }
      void tick().then(() => {
        if (editing) {
          scrollState.recomputeFromViewport(viewport);
          return undefined;
        }
        if (isVirtualized) {
          chatVirtualizer.scrollToOffset(chatVirtualizer.scrollSize, { behavior: 'instant' });
        } else {
          viewport?.scrollTo({ top: viewport.scrollHeight, behavior: 'instant' });
        }
        return undefined;
      });
    },
    getConversationIdentity: () => conversationId,
  });

  const streamingState = useChatStreamingState({
    getIsVirtualized: () => isVirtualized,
    getViewport: () => viewport,
    getEditing: () => commandActions.isEditing,
    getScrollState: () => scrollState,
    getVirtualizer: () => chatVirtualizer,
  });

  // Cancel any in-flight forced-layout/user-scroll-guard timers on unmount —
  // without this, a scroll animation still settling when the component tears
  // down could fire its cleanup against a gone-away viewport.
  $effect(() => () => {
    historyLifecycle.dispose();
    getHistoryRestoration().dispose();
    scrollState.destroy();
  });

  const unreadState = useChatUnreadState({
    onUnreadIndicatorChange: (event) => {
      // Update the bindable props at the mutation site rather than via a $effect.
      updateUnreadCountBinding(event.unreadCount);
      updateNewMessageIndicatorVisibleBinding(event.newMessageIndicatorVisible);
      onUnreadIndicatorChange?.(event);
    },
  });

  const keyboardNav = useChatKeyboardNav({
    onJumpToLatest: handleJumpToLatest,
    onJumpToStart: () => {
      if (isVirtualized) {
        // Leaving the bottom deliberately — but only if the viewport can
        // actually move (see the matching comment in scrollToTop() below for
        // why a transcript that fits entirely within the viewport must NOT
        // have atBottom flipped). Set synchronously rather than waiting for
        // the real scroll listener's rAF-deferred recompute, and update the
        // bindable prop too (matching the submit auto-scroll path).
        const canLeaveBottom = chatVirtualizer.scrollSize > (viewport?.clientHeight ?? 0);
        if (canLeaveBottom) {
          scrollState.setAtBottom(false);
          updateAtBottomBinding(false);
        }
        // Same destination as scrollToTop(): see that branch for why a
        // stale scrollend must not settle this guard mid-animation (#1236).
        scrollState.withUserScrollGuard(
          viewport,
          () => {
            chatVirtualizer.scrollToOffset(0, { behavior: scrollState.getScrollBehavior() });
          },
          undefined,
          () => 0,
        );
      }
    },
    getScrollBehavior: scrollState.getScrollBehavior,
    getHistoryTrigger: () => (showHistoryTrigger ? historyTriggerRef : null),
    onVirtualMessageNavigation: (direction) => navigateVirtualMessage(direction),
    getIsVirtualized: () => isVirtualized,
  });

  /**
   * Whether the streamed text ends inside an unclosed code fence. That code block says "Writing…"
   * itself, so the typing dots stay out of its way.
   */
  function streamingFenceIsOpen(content: string): boolean {
    return (content.match(/^ {0,3}```/gmu)?.length ?? 0) % 2 === 1;
  }

  let rollbackMessageId = $state<string | null>(null);
  let rollbackConversationIdentity: string | undefined;

  // The conversation id as a stable VALUE dependency. The subscribe effect keys
  // on this (not on `conversation.id` read inline) so a consumer passing a fresh
  // `conversation` snapshot on every transcript update—but with the same id—does
  // not tear down and reopen the real-time subscription each render.
  const conversationId = $derived(conversation.id);
  const transcript = useChatTranscript({
    getConversation: () => conversation,
    getRollbackMessageId: () => rollbackMessageId,
    getStreaming: () => streaming,
    getStreamingMessageId: () => streamingState.messageId,
    getStreamingContent: () => streamingState.content,
    getMessageReasoning: () => messageReasoning,
    getFirstUnreadId: () => unreadState.firstUnreadId,
    // The dots say work goes on when nothing else does: a reconnecting turn, a waiting approval, an
    // open question and an availability banner each already say so, and the dots stay out from under them.
    getSuppressTypingIndicator: () =>
      composerStatus?.kind === 'reconnecting' ||
      approvalWaiting ||
      questions.dockedQuestions.length > 0 ||
      questions.composerTarget !== undefined ||
      availability !== undefined ||
      streamingFenceIsOpen(streamingState.content),
    getMessageTurnState: () => messageTurnState,
    // The step's own row turns on the host's same word (ToolCallTimeline).
    isToolCallResuming: (toolCallId) => toolCallHost?.facts?.(toolCallId)?.status === 'approved',
    // A call whose question was answered here, or whose approval was decided here, keeps its own
    // row so the answer or the receipt stays readable once the run resumes. So does a call that
    // carries reasoning or steps of its own, which a group does not draw, and, while the host
    // draws message actions, one with an artifact those actions may act on.
    getAnsweredToolCallIds: () => [
      ...questions.answers.keys(),
      ...commandActions.approvalReceipts.keys(),
      ...recordedReceipts.keys(),
      ...toolCallIdsWithOwnContent(messages),
    ],
    // Only a host that draws rows or parts itself sees every tool call as its own row: the group
    // does not pass through `row` or `messagePart`. Actions, status, reasoning, steps and the
    // expansion callback leave grouping on (COR-2289).
    // A host that wraps rows can keep the group with `keepToolCallGroups` (COR-2723): its `row`
    // then sees every other row, and the calls it names in `toolCallOwnContent` keep their own.
    getUngroupAllToolCalls: () =>
      Boolean(
        (row && !keepToolCallGroups) || messagePart || searchState.isOpen || rollbackMessageId,
      ),
    // A settled turn's narration folds into its step group on the transcript presentation, and only
    // when the message draws nothing but its text: the group draws the text and nothing else.
    getCanFoldNarration: () =>
      variant === 'transcript'
        ? (message) =>
            (resolveMessageReasoning(message, messageReasoning) ?? '') === '' &&
            resolveMessageSteps(message, messageSteps) === undefined &&
            resolveMessageNotes(message) === undefined &&
            sourcesByMessageId?.get(message.id) === undefined &&
            ['complete', undefined].includes(
              resolveMessageTurnState(message, messageTurnState)?.kind,
            )
        : () => false,
    getDeferOutcome: () =>
      variant === 'transcript'
        ? (message) =>
            ['stopped', 'failed'].includes(
              resolveMessageTurnState(message, messageTurnState)?.kind ?? '',
            )
        : undefined,
    // A turn the run only called tools in has no assistant message: its stop, failure or empty
    // answer is drawn after its steps, on the anchor Chat makes for the turn (COR-2725).
    getTurnEndOutcome: () =>
      variant === 'transcript'
        ? (anchor) =>
            // A reconnecting anchor draws no notice of its own (the connection notice stands by the
            // composer), but is mounted so a Retry now that did not go through is said on it.
            ['stopped', 'failed', 'empty', 'reconnecting'].includes(
              resolveMessageTurnState(anchor, messageTurnState)?.kind ?? '',
            )
        : undefined,
  });

  /**
   * The tool calls that keep their own row so nothing of theirs is lost: one with reasoning or
   * steps, and, while the host draws message actions, one with an artifact.
   */
  function toolCallIdsWithOwnContent(candidates: readonly Message[]): string[] {
    return candidates.flatMap((message) => {
      const callId = message.toolCall?.id;
      if (message.role !== 'tool-call' || callId === undefined) return [];
      const reasoning = resolveMessageReasoning(message, messageReasoning);
      return (reasoning !== undefined && reasoning !== '') ||
        resolveMessageSteps(message, messageSteps) !== undefined ||
        (messageActions !== undefined && artifactForToolCallMessage(message) !== undefined) ||
        toolCallOwnContent?.(message) === true
        ? [callId]
        : [];
    });
  }
  const messages = $derived(transcript.messages);
  // Approvals the conversation records as decided (COR-2282 A5): read from each result row's
  // `approvalDecision` metadata, so a reload, or a decision made in Reviews, keeps its receipt
  // with who decided and where.
  const recordedReceipts = $derived.by(() => {
    const toolNames = new Map<string, string>();
    for (const message of messages) {
      if (message.toolCall !== undefined) toolNames.set(message.toolCall.id, message.toolCall.name);
    }
    return recordedApprovalReceipts(messages, {
      toolName: (toolCallId) => toolNames.get(toolCallId),
      currentPrincipal,
      you: chatLabels.you,
      reviews: chatLabels.decidedInReviews,
      reviewsHref: approvalReceiptHref,
    });
  });
  // The receipts every approval part reads. A decision made here wins over the record of it, and
  // its receipt names the reader in the host's word.
  const approvalReceipts = $derived.by(() => {
    const held = commandActions.approvalReceipts;
    if (recordedReceipts.size === 0 && held.size === 0) return held;
    const merged = new Map(recordedReceipts);
    for (const [toolCallId, record] of held) {
      merged.set(toolCallId, {
        ...record,
        receipt: { decidedBy: chatLabels.you, ...record.receipt },
      });
    }
    return merged;
  });
  const lastMessageId = $derived(transcript.lastMessageId);
  const rollbackBoundaryIndex = $derived(transcript.rollbackBoundaryIndex);
  const messageIndexById = $derived(transcript.messageIndexById);
  // A reply written in the same minute as the next reply of its turn draws no time when that one
  // visibly says it (the minute is the first 16 characters of the ISO timestamp). The person's
  // message always keeps its own. Narration, a tool row and a streaming reply draw no time of
  // their own, so nothing is hidden in favour of them.
  function sharesTimeWithNext(message: Message): boolean {
    if (message.role !== 'assistant' || message.toolCall !== undefined) return false;
    if (typeof message.createdAt !== 'string') return false;
    const next = messages[(messageIndexById.get(message.id) ?? -2) + 1];
    return (
      next !== undefined &&
      next.role === 'assistant' &&
      !next.hidden &&
      next.toolCall === undefined &&
      typeof next.createdAt === 'string' &&
      next.createdAt.slice(0, 16) === message.createdAt.slice(0, 16) &&
      assistantTextRoles.get(next.id) !== 'narration' &&
      !(streaming && next.id === lastMessageId) &&
      streamingState.messageId !== next.id
    );
  }
  // Regenerate rewrites the latest answer, so only the last assistant message offers it.
  const lastAssistantMessageId = $derived(
    messages.findLast((candidate) => candidate.role === 'assistant')?.id,
  );
  const activeTurnMessageIds = $derived(transcript.activeTurnMessageIds);
  // What each assistant text message is within its turn: narration (a tool message follows it) or
  // the answer. Derived from position alone, so nothing stored or sent changes.
  // Narration directly before a pending approval, question or tool input is the agent talking to
  // the person, so it is `asking` and keeps its message line. An ask the person has answered stops
  // counting before its result stops asking.
  const assistantTextRoles = $derived(
    classifyAssistantText(messages, {
      trailingAskPending,
      answeredCallIds: new Set([
        ...questions.answers.keys(),
        ...[...commandActions.approvalStates]
          .filter(([, state]) => state !== 'pending')
          .map(([callId]) => callId),
      ]),
    }),
  );
  const progressState = $derived(transcript.progressState);
  const toolCallPairsByCallId = $derived(transcript.toolCallPairsByCallId);
  const toolResultMessagesByResult = $derived(transcript.toolResultMessagesByResult);
  const renderRows = $derived(transcript.renderRows);
  // The messages whose notice is drawn after their step row, as a row of its own.
  const deferredOutcomeIds = $derived(
    new Set(
      renderRows.flatMap((entry) => (entry.type === 'turn-outcome' ? [entry.message.id] : [])),
    ),
  );
  let selectedArtifactId = $state<string | undefined>(undefined);
  const resolvedArtifactsById = $derived.by(() => {
    const artifacts = new Map<string, ResolvedChatArtifact>();
    for (const message of messages) {
      const artifact = resolveMessageArtifactValue(message);
      if (artifact) artifacts.set(artifact.id, artifact);
    }
    return artifacts;
  });
  const selectedArtifact = $derived(
    selectedArtifactId === undefined ? undefined : resolvedArtifactsById.get(selectedArtifactId),
  );

  // Expand capabilities object with per-feature defaults.
  const allowAttachments = $derived(capabilities?.attachments ?? true);
  const allowSearch = $derived(capabilities?.search ?? true);
  const allowCopy = $derived(capabilities?.copy ?? true);
  const allowEditing = $derived(capabilities?.editing ?? true);
  const allowRetry = $derived(capabilities?.retry ?? true);
  const allowQuote = $derived(capabilities?.quote ?? true);

  $effect(() => {
    if (rollbackConversationIdentity !== conversationId) {
      rollbackMessageId = null;
      rollbackConversationIdentity = conversationId;
      return;
    }
    if (rollbackMessageId && rollbackBoundaryIndex < 0) rollbackMessageId = null;
  });

  $effect(() => {
    void conversationId;
    selectedArtifactId = undefined;
  });

  $effect(() => {
    if (onArtifactOpen || (selectedArtifactId !== undefined && selectedArtifact === undefined)) {
      selectedArtifactId = undefined;
    }
  });

  function resolveArtifactForMessage(
    message: import('../conversation-model.ts').Message,
    pairedResultMessage: import('../conversation-model.ts').Message | undefined,
  ): ResolvedChatArtifact | undefined {
    return (
      resolveMessageArtifactValue(message) ??
      (pairedResultMessage ? resolveMessageArtifactValue(pairedResultMessage) : undefined)
    );
  }

  function artifactForToolCallMessage(
    message: import('../conversation-model.ts').Message,
  ): ResolvedChatArtifact | undefined {
    if (!message.toolCall?.id) return undefined;
    const pairs = toolCallPairsByCallId.get(message.toolCall.id) ?? [];
    const pair = pairs.find((candidate) => candidate.call === message.toolCall) ?? pairs[0];
    const pairedResultMessage = pair?.result
      ? toolResultMessagesByResult.get(pair.result)
      : undefined;
    return resolveArtifactForMessage(message, pairedResultMessage);
  }

  /** Each tool-call message in a group with its resolved pair. */
  function toolCallGroupPairs(
    groupMessages: readonly Message[],
  ): { message: Message; pair: ToolCallPair }[] {
    return groupMessages.flatMap((message) => {
      if (!message.toolCall?.id) return [];
      const pairs = toolCallPairsByCallId.get(message.toolCall.id) ?? [];
      const pair = pairs.find((candidate) => candidate.call === message.toolCall) ?? pairs[0];
      return pair ? [{ message, pair }] : [];
    });
  }

  /**
   * The lines a folded turn said between its steps, each with how many of the group's drawn steps
   * came before it, so the timeline draws it in its place among them.
   */
  function groupNarration(
    entries: readonly ToolCallRunEntry[] | undefined,
    drawnPairs: readonly { message: Message }[],
  ): { id: string; beforePairIndex: number; content: string }[] {
    if (entries === undefined) return [];
    const drawnIds = new Set(drawnPairs.map(({ message }) => message.id));
    let before = 0;
    const lines: { id: string; beforePairIndex: number; content: string }[] = [];
    for (const entry of entries) {
      if (entry.type === 'step') {
        if (drawnIds.has(entry.message.id)) before += 1;
      } else {
        lines.push({
          id: entry.message.id,
          beforePairIndex: before,
          content: getMessageText(entry.message),
        });
      }
    }
    return lines;
  }

  function actionRequiredApprovalMessages(groupMessages: readonly Message[]): Message[] {
    return toolCallGroupPairs(groupMessages)
      .filter(
        ({ pair }) =>
          pair.result?.outcome === 'action_required' && pair.result.action?.type === 'approval',
      )
      .map(({ message }) => message);
  }

  function actionRequiredInputMessages(groupMessages: readonly Message[]): Message[] {
    return toolCallGroupPairs(groupMessages)
      .filter(
        ({ pair }) =>
          pair.result?.outcome === 'action_required' && pair.result.action?.type === 'input',
      )
      .map(({ message }) => message);
  }

  /** How long each call took, from its message to its result's, when both have times. */
  function toolCallDurations(
    groupPairs: readonly { message: Message; pair: ToolCallPair }[],
  ): Map<string, number> {
    const durations = new Map<string, number>();
    for (const { message, pair } of groupPairs) {
      const resultMessage = pair.result ? toolResultMessagesByResult.get(pair.result) : undefined;
      if (!resultMessage) continue;
      const duration = Date.parse(resultMessage.createdAt) - Date.parse(message.createdAt);
      if (Number.isFinite(duration) && duration >= 0) durations.set(pair.call.id, duration);
    }
    return durations;
  }

  /**
   * When each call of a group started: its message's time. Only a call with no answer yet is read
   * from this, to show how long the step under way has run (COR-2283, R1).
   */
  function toolCallStartTimes(
    groupPairs: readonly { message: Message; pair: ToolCallPair }[],
  ): Map<string, number> {
    const startTimes = new Map<string, number>();
    for (const { message, pair } of groupPairs) {
      const start = Date.parse(message.createdAt);
      if (Number.isFinite(start)) startTimes.set(pair.call.id, start);
    }
    return startTimes;
  }

  function artifactsForToolCallMessages(
    toolCallMessages: readonly import('../conversation-model.ts').Message[],
  ): ResolvedChatArtifact[] {
    return toolCallMessages
      .map((message) => artifactForToolCallMessage(message))
      .filter((artifact): artifact is ResolvedChatArtifact => artifact !== undefined);
  }

  function openArtifact(artifact: ResolvedChatArtifact): void {
    if (onArtifactOpen) {
      onArtifactOpen(artifact);
      return;
    }
    selectedArtifactId = artifact.id;
  }

  function confirmRollback(): void {
    if (!rollbackMessageId) return;
    onRollback?.(rollbackMessageId);
    rollbackMessageId = null;
  }
  // Estimated sizes and the initial viewport height give SSR and the first client render the
  // same bounded window. Measurements refine it after mount without rendering every row first.
  const isVirtualized = $derived(virtualized && messages.length > 0);
  const timelineResetIdentity = $derived(
    `${conversationId}:${isVirtualized ? 'virtualized' : 'full'}`,
  );

  function describeToolCallSafely(
    call: import('../conversation-model.ts').ToolCall,
    result: import('../conversation-model.ts').ToolResult | undefined,
  ) {
    try {
      return adapter?.describeToolCall?.(call, result);
    } catch {
      return undefined;
    }
  }

  let previousHistoryConversationId: string | undefined;
  let previousHistoryAdapter: ChatAdapter | undefined;

  function handleScrollStateChange(event: {
    atBottom: boolean;
    scrollTop: number;
    scrollHeight: number;
  }): void {
    getHistoryRestoration().clearAnchorAfterScroll(event.scrollTop);
    reclaimFocusIfRowDetached();
    autoScroll.resetPrependSuppression();
    updateAtBottomBinding(event.atBottom);
    onScrollStateChange?.(event);
  }

  function virtualSpacerOffsetTop(): number {
    if (!viewport) return 0;
    const spacer = viewport.querySelector<HTMLElement>('.chat-virtual-spacer');
    if (!spacer) return 0;
    const offsetTop = spacer.offsetTop;
    const spacerRect = spacer.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const hasLayoutBox =
      spacerRect.top !== 0 ||
      spacerRect.bottom !== 0 ||
      viewportRect.top !== 0 ||
      viewportRect.bottom !== 0;
    if (!hasLayoutBox) return Math.max(0, offsetTop);
    const rectOffset = spacerRect.top - viewportRect.top + viewport.scrollTop;
    return Math.max(0, Number.isFinite(rectOffset) ? rectOffset : offsetTop);
  }

  const chatVirtualizer = new ChatVirtualizer({
    getScrollElement: () => viewport,
    getCount: () => (isVirtualized ? renderRows.length : 0),
    getItemKey: (index) => chatRenderRowKey(renderRows[index] ?? { type: 'typing' }),
    getEstimatedSize: () => virtualizationEstimatedRowHeight,
    getOverscan: () => virtualizationOverscan,
    getInitialHeight: () => virtualizationInitialHeight,
    getScrollPaddingStart: () => virtualSpacerOffsetTop(),
  });

  // Assigned once during initialisation and never read reactively, so it is a plain binding. As
  // `$state` the assignment is discarded when a failing child effect (a throwing adapter
  // `subscribe`) sends the boundary through teardown, and the teardown then read `undefined`.
  let historyRestoration: ReturnType<typeof useChatHistoryRestoration> | undefined;
  const getHistoryRestoration = (): ReturnType<typeof useChatHistoryRestoration> => {
    const value = historyRestoration;
    if (value === undefined) throw new Error('History restoration is not initialized');
    return value;
  };
  const historyLifecycle = useChatHistoryLifecycle({
    getConversationId: () => conversationId,
    getMessages: () => messages,
    getAdapter: () => adapter,
    getOnLoadHistory: () => onLoadHistory,
    getShowHistoryTrigger: () => showHistoryTrigger,
    getIsVirtualized: () => isVirtualized,
    getViewport: () => viewport,
    getScrollOffset: () => chatVirtualizer.scrollOffset,
    getScrollSize: () => chatVirtualizer.scrollSize,
    getFirstVisibleMessage: () => firstVisibleRenderedMessage(),
    getRenderedMessage: (messageId) => renderedMessageById(messageId),
    finishUserScrollGuard: () => scrollState.finishUserScrollGuard(),
    resetUserScrolling: () => getHistoryRestoration().resetUserScrolling(),
    restorePendingHistoryScroll: (pending) =>
      getHistoryRestoration().restorePendingHistoryScroll(pending),
    correctAnchorAfterSettle: (requestId) => getHistoryRestoration().correctAfterSettle(requestId),
    onAdapterError: (event) => onAdapterError?.(event),
    flushSync,
    tick,
  });
  historyRestoration = useChatHistoryRestoration({
    getConversationId: () => conversationId,
    getMessages: () => messages,
    getIsVirtualized: () => isVirtualized,
    getViewport: () => viewport,
    getVirtualizer: () => chatVirtualizer,
    getLifecycle: () => historyLifecycle,
    getRenderedMessage: (messageId) => renderedMessageById(messageId),
    getHistoryTrigger: () => historyTriggerRef ?? null,
    getShowHistoryTrigger: () => showHistoryTrigger,
    canRestoreTriggerFocus: canRestoreDeferredHistoryTriggerFocus,
    tick,
  });

  // The free-text question the composer answers lives in a mounted row, so a virtualized list
  // keeps that row rendered even when it scrolls out of range.
  const openComposerQuestionMessageId = $derived.by(() => {
    if (!answerInComposer) return undefined;
    let openCallId: string | undefined;
    for (const [callId, pairs] of toolCallPairsByCallId) {
      const action = pairs.find((pair) => pair.result?.outcome === 'action_required')?.result
        ?.action;
      const schema: unknown = action?.type === 'input' ? action.schema : undefined;
      if (
        typeof schema === 'object' &&
        schema !== null &&
        !Array.isArray(schema) &&
        ['text', 'choice-other'].includes(classifyQuestion(schema as Record<string, unknown>)) &&
        !questions.answers.has(callId)
      ) {
        openCallId = callId;
      }
    }
    return openCallId === undefined
      ? undefined
      : messages.find((message) => message.toolCall?.id === openCallId)?.id;
  });

  const virtualRows = $derived.by(() => {
    if (!isVirtualized) return [];

    const renderedIndexes = new Set<number>();
    const rows: { row: ChatRenderRow; virtualItem: VirtualItem }[] = [];
    for (const virtualItem of chatVirtualizer.virtualItems) {
      const renderRow = renderRows[virtualItem.index];
      if (!renderRow) continue;
      renderedIndexes.add(virtualItem.index);
      rows.push({
        row: renderRow,
        virtualItem: getHistoryRestoration().pinHistoryAnchorVirtualItem(renderRow, virtualItem),
      });
    }

    if (streamingState.messageId) {
      const streamingIndex = findRenderRowIndexByMessageId(renderRows, streamingState.messageId);
      if (streamingIndex >= 0 && !renderedIndexes.has(streamingIndex)) {
        const virtualItem = chatVirtualizer.getVirtualItem(streamingIndex);
        if (!virtualItem) return rows;
        rows.push({
          row: renderRows[streamingIndex]!,
          virtualItem,
        });
      }
    }

    const historyAnchorMessageId = getHistoryRestoration().historyAnchorMessageId;
    if (historyAnchorMessageId) {
      const historyAnchorIndex = findRenderRowIndexByMessageId(renderRows, historyAnchorMessageId);
      if (historyAnchorIndex >= 0 && !renderedIndexes.has(historyAnchorIndex)) {
        const virtualItem = chatVirtualizer.getVirtualItem(historyAnchorIndex);
        if (!virtualItem) return rows;
        const historyAnchorRow = renderRows[historyAnchorIndex];
        if (historyAnchorRow) {
          rows.push({
            row: historyAnchorRow,
            virtualItem: getHistoryRestoration().pinHistoryAnchorVirtualItem(
              historyAnchorRow,
              virtualItem,
            ),
          });
        }
      }
    }

    if (openComposerQuestionMessageId !== undefined) {
      const questionIndex = findRenderRowIndexByMessageId(
        renderRows,
        openComposerQuestionMessageId,
      );
      if (questionIndex >= 0 && !renderedIndexes.has(questionIndex)) {
        const virtualItem = chatVirtualizer.getVirtualItem(questionIndex);
        const questionRow = renderRows[questionIndex];
        if (virtualItem && questionRow) rows.push({ row: questionRow, virtualItem });
      }
    }

    rows.sort((a, b) => a.virtualItem.index - b.virtualItem.index);
    return rows;
  });

  const searchState = useChatSearch({
    getMessages: () => messages,
  });

  // ==========================================================================
  // C6 — Per-participant typing indicators + read receipts (out-of-band state)
  // ==========================================================================

  const typingIndicatorState = useChatTypingIndicator({
    getTypingParticipants: () => typingParticipants,
  });

  // Reconnecting already owns the visible progress state; a second typing bubble would duplicate
  // it and push the composer below the decision surface.
  const participantTypingCount = $derived(
    composerStatus?.kind === 'reconnecting' ||
      streaming ||
      (streamingStatus !== undefined && streamingStatus !== '') ||
      transcript.reasoningStreaming ||
      transcript.toolActivity
      ? 0
      : typingIndicatorState.participantCount,
  );

  // The empty state, composer and footer are one centered block only while nothing has been said.
  const composerCentered = $derived(
    composerPlacement === 'centered' &&
      messages.length === 0 &&
      typingIndicatorState.participantCount === 0,
  );

  const readReceiptsState = useChatReadReceipts({
    getReadReceipts: () => readReceipts,
  });

  // ==========================================================================
  // Derived Values
  // ==========================================================================

  const viewportAttach = $derived(viewportAttachment ?? noopAttachment);
  const effectiveHasMoreHistory = $derived(historyLifecycle.adapterHasMore ?? moreHistoryAvailable);
  const hasHistoryLoader = $derived(
    onLoadHistory !== undefined || adapter?.loadOlderMessages !== undefined,
  );
  const showHistoryTrigger = $derived(hasHistoryLoader && effectiveHasMoreHistory);
  const isRestoringNonVirtualHistory = $derived(
    getHistoryRestoration().isRestoringNonVirtualHistory,
  );

  $effect.pre(() => {
    if (!viewport || !historyLifecycle.pending || !isVirtualized) return;
    const pending = historyLifecycle.pending;
    void messages.length;
    void messages[0]?.id;
    void getHistoryRestoration().restorePendingHistoryScroll(pending);
  });

  $effect(() => {
    if (!viewport || !historyLifecycle.pending || isVirtualized) return;
    const pending = historyLifecycle.pending;
    void messages.length;
    void messages[0]?.id;
    const restored = getHistoryRestoration().restoreHistoryScroll(pending);
    if (restored) void getHistoryRestoration().stabilize(pending);
  });

  $effect(() => {
    chatVirtualizer.setScrollElement(isVirtualized ? viewport : null);
  });

  $effect(() => {
    for (const renderRow of renderRows) {
      chatRenderRowKey(renderRow);
    }
    chatVirtualizer.syncOptions();
  });

  $effect(() => {
    const currentConversationId = conversationId;
    const currentAdapter = adapter;
    if (previousHistoryConversationId === undefined) {
      previousHistoryConversationId = currentConversationId;
      previousHistoryAdapter = currentAdapter;
      return;
    }

    if (
      currentConversationId !== previousHistoryConversationId ||
      currentAdapter !== previousHistoryAdapter
    ) {
      historyLifecycle.invalidate();
      getHistoryRestoration().invalidate();
      historyLifecycle.setAdapterHasMore(undefined);
      historyLifecycle.setDeferredAdapterHasMore(null);
      // Or the latch leaks across conversation switches.
      autoScroll.resetPrependSuppression();
    }
    previousHistoryConversationId = currentConversationId;
    previousHistoryAdapter = currentAdapter;
  });

  $effect(() => {
    const deferredFocus = getHistoryRestoration().deferredTriggerFocus;
    if (deferredFocus === undefined || historyLifecycle.isLoading) return;

    getHistoryRestoration().clearDeferredTriggerFocus();
    void tick().then(() => {
      if (
        conversationId === deferredFocus.conversationId &&
        historyLifecycle.isRequestActive(deferredFocus.pending.requestId) &&
        canRestoreDeferredHistoryTriggerFocus()
      ) {
        getHistoryRestoration().focusAfterRestore(deferredFocus.pending, true);
      }
      return undefined;
    });
  });

  function canRestoreDeferredHistoryTriggerFocus(): boolean {
    const activeElement = document.activeElement;
    return (
      activeElement === null ||
      activeElement === document.body ||
      activeElement === document.documentElement ||
      (activeElement instanceof HTMLElement &&
        activeElement.closest('[data-cinder-history-trigger]') !== null)
    );
  }

  // A retry/edit affordance shows when EITHER a callback OR the adapter can
  // handle it — so an adapter-only consumer (no `onRetry`/`onEdit`) still gets
  // working buttons, and a callback-only consumer is unchanged.
  const canRetry = $derived(onRetry !== undefined || adapter?.retryMessage !== undefined);
  const canEdit = $derived(onEdit !== undefined || adapter?.editMessage !== undefined);

  // Stable bottom-sentinel attachment. Wrapping useIntersection in $derived (matching
  // load-more) means the IntersectionObserver is only torn down + recreated when
  // `viewport` or `bottomThreshold` actually change — NOT on every chat re-render
  // (which is frequent during streaming and would otherwise make bottom detection flicker).
  const sentinelAttach = $derived(
    isVirtualized
      ? noopAttachment
      : useIntersection(scrollState.handleSentinelEntry, {
          root: viewport,
          rootMargin: `0px 0px ${bottomThreshold}px 0px`,
        }),
  );

  // Accessibility IDs
  const timelineId = $derived(`${id}-timeline`);
  const inputId = $derived(`${id}-input`);
  const statusId = $derived(`${id}-status`);

  const announcements = useChatAnnouncements({
    getMessages: () => messages,
    getRenderRows: () => renderRows,
    getConversationId: () => conversationId,
    getApprovalStates: () => commandActions.approvalStates,
    getHistoryAnnouncement: () => historyLifecycle.announcement,
    getUnreadAnnouncement: () => unreadState.announcerMessage,
  });
  const assertiveAnnouncement = $derived(announcements.assertiveAnnouncement);
  const politeAnnouncement = $derived(announcements.politeAnnouncement);

  const autoScroll = useChatAutoScroll({
    getViewport: () => viewport,
    getMessages: () => messages,
    getIsVirtualized: () => isVirtualized,
    getBottomThreshold: () => bottomThreshold,
    getVirtualizationInitialHeight: () => virtualizationInitialHeight,
    getScrollState: () => scrollState,
    getVirtualizer: () => chatVirtualizer,
    getHistoryLifecycle: () => historyLifecycle,
    getHistoryRestoration: () => getHistoryRestoration(),
    getIsEditing: () => commandActions.isEditing,
    getStartSideRestAllowed: () => !(scrollFadeVisible && surfaceMode === 'default'),
  });

  // ==========================================================================
  // Process Messages for Unread Detection
  // ==========================================================================

  $effect(() => {
    // Pass a getter function for scrollState.atBottom to avoid creating a scroll dependency.
    // The effect should only re-run when messages change, not on every scroll.
    unreadState.processMessages(messages, conversation.id, () => scrollState.atBottom);
  });

  // ==========================================================================
  // Streaming rAF Cleanup
  // ==========================================================================

  // Cancel any pending animation frame when the component unmounts during active streaming.
  // Without this, the rAF callback fires after destruction and mutates orphaned $state.
  $effect(() => {
    return () => {
      streamingState.endStreaming();
      announcements.clearAnnouncements();
    };
  });

  // ==========================================================================
  // Adapter real-time subscription is keyed only by adapter identity and the
  // conversation id. Its owner preserves stale-event fencing, live callback
  // reads, and cleanup order while keeping streaming, typing, and receipt state
  // in their existing domains.
  useChatAdapterSubscription({
    getAdapter: () => adapter,
    getConversationId: () => conversationId,
    getOnMessage: () => onPushMessage,
    getOnTypingChange: () => onTypingChange,
    getOnReadReceipt: () => onReadReceipt,
    getStreamingActions: () => streamingState,
    getTypingActions: () => typingIndicatorState,
    getReceiptActions: () => readReceiptsState,
  });

  // ==========================================================================
  // Create Scroll Attachment
  // ==========================================================================

  const scrollAttachment = scrollState.createScrollAttachment();
  // Independent of the scroll/history-anchor attachments above — this owns
  // no chat scroll behavior, it only reads position to drive the shared
  // cinder scroll-fade recipe's fallback attributes, which the transparent surface's mask fade
  // reads too. Only active when scrollFadeVisible is set (see chat.types.ts). $derived so its
  // identity is stable across unrelated re-renders (Svelte tears down and re-runs an attachment
  // whenever its reference changes).
  const timelineScrollFadeAttachment = $derived(
    scrollFadeVisible ? overflowFadeEdges('block') : noopAttachment,
  );
  // ==========================================================================
  // Actions
  // ==========================================================================

  export function announce(message: string, level: ChatAnnounceLevel = 'polite'): void {
    announcements.announce(message, level);
  }

  function handleJumpToLatest(): void {
    // The person asked for the end: a waiting item does not lift the transcript back off it.
    releaseAttention();
    getHistoryRestoration().invalidate();
    if (isVirtualized) {
      // Supersede any stale guard from an earlier top-scroll (scrollToTop()/
      // Home) that hasn't expired yet. This jump's own target (the bottom)
      // already matches what the auto-stick-to-bottom effect wants, so it
      // needs no guard of its own — but leaving the OLDER guard active would
      // keep suppressing that effect's correction for up to its remaining
      // duration, even though the user's intent has already moved on.
      scrollState.clearUserScrollGuard();
      chatVirtualizer.scrollToIndex(Math.max(0, renderRows.length - 1), {
        align: 'end',
        behavior: scrollState.getScrollBehavior(),
      });
      // Reached the bottom — sync both the internal helper and the bindable
      // prop synchronously (matching the submit auto-scroll path) rather than
      // waiting for the real scroll listener's rAF-deferred recompute.
      scrollState.setAtBottom(true);
      updateAtBottomBinding(true);
      unreadState.markAllAsRead();
      onJumpToLatest?.();
      // Park focus on the timeline, NOT on the bottom row. A virtualized row is
      // a recycled window slot: the virtualizer's next window pass (a
      // post-mount remeasurement that shifts the offsets, or any subsequent
      // scroll) unmounts it, and removing the focused node hands focus back to
      // <body>. Since the keydown handler is bound on the container, focus
      // landing outside it silently kills EVERY shortcut — End, Home,
      // PageUp/PageDown, arrow navigation, Ctrl+F. The timeline is
      // `tabindex="0"`, lives above the recycled rows, and never unmounts while
      // the chat is alive, so shortcuts survive the pass.
      //
      // (The old row lookup was doubly wrong: every `.chat-message-wrapper` is
      // the only child of its `.chat-virtual-row`, so `:last-of-type` matches
      // all of them and `querySelector` returned the row at the TOP of the
      // window — the first row a downward pass recycles away.)
      void tick().then(() => {
        viewport?.focus({ preventScroll: true });
        return undefined;
      });
      return;
    }

    scrollState.jumpToLatest(
      viewport,
      () => {
        unreadState.markAllAsRead();
        onJumpToLatest?.();
      },
      // The jump rests where every other rest does (`useChatAutoScroll`), so a reply that streams
      // after it moves the transcript on, never back. The rest is read for the box the jump lands
      // in: the scroll state hides Jump to latest at the press, so the band the control floats in
      // is on its way back to the transcript, and what is left of it is taken off (`jumpBandRoom`).
      () =>
        viewport === null
          ? 0
          : Math.max(autoScroll.restingTop(viewport) - jumpBandRoom(viewport), 0),
      // Where the jump has landed is where the page rests the transcript, whatever was heard on
      // the way, and whatever arrives before the landing's own scroll is heard.
      () => autoScroll.pageScrolled(),
    );
    // The jump is the page's own scroll, whatever was pressed to ask for it.
    autoScroll.pageScrolled();
  }

  /**
   * The room `scroller` still gives up to the band Jump to latest floats in
   * (`.chat-container[data-jump-visible] > .chat-timeline`): its end margin as it is laid out
   * now. The control is hidden at the press of a jump, so the transcript has that room back where
   * the jump lands and rests that much nearer its start. It is read from the layout and not from
   * whether the control shows, so the jump is aimed by what is laid out when it is aimed. Chat's
   * own stylesheet takes the band back in the frame the control goes (the transcript's box never
   * transitions), so this is 0 there; a host whose styles hold the margin a moment longer is
   * still aimed right. A jump aimed at the rest of the shorter box landed the band's height past
   * the rest, and the first chunk of a reply then brought the transcript back.
   */
  function jumpBandRoom(scroller: HTMLElement): number {
    const room = Number.parseFloat(getComputedStyle(scroller).marginBottom);
    return Number.isFinite(room) ? room : 0;
  }

  /**
   * Backstop for focus orphaned by a row leaving the DOM.
   *
   * Any row inside the timeline can be unmounted while it holds focus — a
   * virtualizer window pass recycling it, a message removed from the
   * transcript, a keyed re-render. The browser then drops focus to `<body>`,
   * and because the keydown handler is bound on the container, every keyboard
   * shortcut dies with it. Pull focus back onto the timeline, which outlives
   * every row.
   *
   * The blur is NOT the trigger. When the focused element is *removed*, browsers
   * move focus to `<body>` without reliably dispatching `focusout` from the
   * detached node, so a design that waits for that event misses precisely the
   * case it exists for. Instead this records which row holds focus and re-checks
   * its connectivity from the two places a row can leave: a scroll-state
   * recompute (`handleScrollStateChange`, which is what recycling runs through)
   * and a change to the rendered set (the effect below, which covers removals
   * that never scroll — a message deleted from the conversation while the user
   * reads further up, a keyed re-render). A `MutationObserver` over the timeline
   * would catch both, and did originally, but `subtree: true` on a list that
   * mutates every scroll frame costs far more than this check is worth.
   *
   * `focusin`/`focusout` are still used, but only to track *which* row to watch,
   * never to decide that a reclaim is due. The guards keep this off the ordinary
   * paths: a click-away onto inert page chrome leaves the blurred node
   * CONNECTED, so it never reclaims, and window/tab blur is filtered by
   * `document.hasFocus` — reclaiming there would steal focus back from whatever
   * the user switched to.
   */
  let focusedRow: Node | null = null;

  function handleTimelineFocusIn(event: FocusEvent): void {
    const target = event.target;
    focusedRow = target instanceof Node && target !== viewport ? target : null;
  }

  function handleTimelineFocusOut(event: FocusEvent): void {
    // Focus moved somewhere real; stop tracking. A null `relatedTarget` is
    // ambiguous — it also covers the detach — so keep tracking in that case and
    // let `reclaimFocusIfRowDetached` decide.
    if (event.relatedTarget !== null) focusedRow = null;
  }

  // A deliberate click onto inert page chrome also reports `relatedTarget: null`
  // and leaves the row connected, so the handler above keeps tracking it. That is
  // correct at the time, but the tracking must not outlive the user's departure:
  // if that row is recycled by a later scroll, the reclaim would see `<body>`
  // focused and haul focus back into a chat the user had already left. A pointer
  // landing outside the container is the unambiguous signal that they left.
  $effect(() => {
    if (!containerRef) return;
    function clearTrackingOnOutsidePointer(event: PointerEvent): void {
      const target = event.target;
      if (target instanceof Node && containerRef?.contains(target)) return;
      focusedRow = null;
    }
    document.addEventListener('pointerdown', clearTrackingOnOutsidePointer, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', clearTrackingOnOutsidePointer, {
        capture: true,
      });
    };
  });

  // Rows can leave the DOM without any scroll: a message removed from the
  // conversation, a keyed re-render. Reading both rendered sets reruns this on
  // any add or remove, and an effect body runs after Svelte has applied the DOM
  // change, so `isConnected` is already accurate here.
  //
  // Not covered by a unit test, and the reason is worth recording: under
  // happy-dom a keyed `{#each}` whose body starts with a conditional stops
  // reconciling after its first render, so a row never leaves and this never
  // fires there. That is a harness artifact, not a Chat one — the same
  // component tracks adds and removes correctly in Chrome, verified against a
  // standalone repro. Testing this path wants a real browser.
  $effect(() => {
    void messages;
    void renderRows;
    reclaimFocusIfRowDetached();
  });

  function reclaimFocusIfRowDetached(): void {
    const timeline = viewport;
    if (!timeline || !focusedRow || focusedRow.isConnected) return;

    focusedRow = null;
    if (!timeline.isConnected) return;
    // Do not fight a window/tab blur, or a focus move that actually landed.
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;

    timeline.focus({ preventScroll: true });
  }

  // ==========================================================================
  // Command actions
  // ==========================================================================

  const handleSubmit = commandActions.handleSubmit;
  const quoteLimitNoteId = $derived(`${id}-quote-limit`);

  function handleQuote(selected: string): void {
    const result = quotes.add(selected);
    if (result === 'added') announcements.announce('Quote added');
    else if (result === 'duplicate') announcements.announce('That text is already quoted');
    else if (result === 'full') {
      announcements.announce(`Quote limit reached. Remove a quote to add another.`);
    }
  }

  function handleQuoteSelection(close: () => void): void {
    handleQuote(quoteSelection.text);
    // The quote is taken, so the selection has done its job.
    document.getSelection()?.removeAllRanges();
    close();
  }

  function handleRemoveQuote(quoteId: string): void {
    if (quotes.remove(quoteId)) announcements.announce('Quote removed');
  }

  async function answerQuestionFromComposer(
    question: NonNullable<typeof questions.composerTarget>,
    typed: string,
  ): Promise<void> {
    const origin = conversationId;
    const accepted = await question.submit(typed);
    // The text belongs to the conversation it was typed in; if the person has moved on, whatever
    // the host answered, it is not theirs to put in this composer.
    if (conversationId !== origin) return;
    if (!accepted && inputRef?.getValue() === '') {
      inputRef.setValue(typed);
      inputRef.focus();
    }
  }

  /**
   * Sends the typed message with the quoted excerpts on top. The quotes leave
   * the chip row at hand-off: the session controller settles `sendMessage` only
   * when the whole run ends, so waiting for it would let a follow-up sent
   * meanwhile repeat them. If the send fails they come back ahead of any chips
   * added since, without repeats and within the limit.
   */
  function handleComposerSubmit(message: MessageInput, attachments: ChatAttachment[]): void {
    // An open free-text question takes the typed text as its answer, not as a new message.
    const question = questions.composerTarget;
    const typed = typeof message.content === 'string' ? message.content.trim() : '';
    if (question !== undefined && typed !== '' && attachments.length === 0) {
      // A refused answer must not lose what was typed, so it goes back into the composer.
      void answerQuestionFromComposer(question, typed);
      return;
    }
    const carried = quotes.quotes;
    if (carried.length === 0) {
      submitOrQueue(message, attachments);
      return;
    }
    const content = composeQuotedContent(
      carried.map((quote) => quote.text),
      typeof message.content === 'string' ? message.content : '',
    );
    const origin = conversationId;
    quotes.removeAll(carried.map((quote) => quote.id));
    submitOrQueue({ ...message, content }, attachments, (succeeded) => {
      // Quotes belong to the conversation they were taken from, and are not
      // brought back once the host has turned quoting off.
      if (succeeded || conversationId !== origin || !allowQuote) return;
      const dropped = quotes.restore(carried);
      if (dropped > 0) {
        announcements.announce(
          `${dropped} ${dropped === 1 ? 'quote' : 'quotes'} could not be restored because the limit of ${MAX_QUOTES} was reached`,
        );
      }
    });
  }
  // The adapter opting in to run input is what keeps the composer live during a run.
  const followUpsEnabled = $derived(adapter?.sendRunInput !== undefined);
  // The line under the composer is the host's. A pending approval is shown in the transcript, so
  // the composer keeps its hint and stays live (a message sent now steers the run).
  const resolvedComposerStatus = $derived<ChatComposerStatus | undefined>(composerStatus);
  // A dropped stream is about the connection, so its notice stands by the composer and not under
  // the partial reply: the latest assistant turn the host reports as reconnecting supplies it.
  // What the person pressed on a turn's recovery controls (COR-2725): one command per turn at a
  // time, tied to the conversation it was pressed in, so an answer that arrives after another
  // conversation is shown, or after the turn moved on, changes nothing.
  // A host that outlives this Chat (a route that is drawn again at another width, a session kept
  // while its page is left) passes its own ledger, so a command under way and a refusal said on a
  // turn survive the Chat being made again; the host then owns the ledger's scope and its end.
  const ownTurnCommands = untrack(() =>
    hostTurnCommands === undefined ? new TurnCommands(id) : undefined,
  );
  const turnCommands = $derived(hostTurnCommands ?? ownTurnCommands!);
  $effect.pre(() => {
    ownTurnCommands?.setScope(id);
  });
  $effect(() => () => ownTurnCommands?.dispose());
  // What was said or held on an outcome anchor ends with its outcome: when the anchor's outcome
  // goes (not when its row is merely drawn again, as a resize does), the next outcome on the same
  // anchor starts clean.
  const outcomeAnchorId = $derived.by(() => {
    const anchor = toolEndedTurnAnchor(messages);
    if (anchor === undefined) return undefined;
    const kind = resolveMessageTurnState(anchor, messageTurnState)?.kind;
    return kind === 'stopped' || kind === 'failed' || kind === 'empty' || kind === 'reconnecting'
      ? anchor.id
      : undefined;
  });
  let drawnOutcomeAnchorId: string | undefined;
  $effect(() => {
    const current = outcomeAnchorId;
    if (drawnOutcomeAnchorId !== undefined && drawnOutcomeAnchorId !== current) {
      turnCommands.release(drawnOutcomeAnchorId);
    }
    drawnOutcomeAnchorId = current;
  });
  const reconnectingTurn = $derived.by(() => {
    const anchor = toolEndedTurnAnchor(messages);
    const anchorState =
      anchor === undefined ? undefined : resolveMessageTurnState(anchor, messageTurnState);
    if (anchor !== undefined && anchorState?.kind === 'reconnecting') {
      return { messageId: anchor.id, state: anchorState };
    }
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message === undefined || message.role !== 'assistant') continue;
      const state = resolveMessageTurnState(message, messageTurnState);
      if (state?.kind === 'reconnecting') return { messageId: message.id, state };
    }
    return undefined;
  });
  // A conversation that is not available (loading, canceled, failed or deleted) stands in the
  // transcript's place; a failed or deleted one has nothing to send to, so it takes the composer's
  // place too, while a loading or canceled one keeps the editor and Send waits for the history.
  // Both stay mounted but out of sight, so a draft and the scroll state survive.
  // A conversation with no model provider is the one exception that has history worth keeping: with
  // messages it stays readable, and answerable where a run waits on a person, and only the composer
  // gives way, to one blocked row with the provider action. Without messages the state stands in the
  // transcript's place as the others do.
  const unconfiguredWithHistory = $derived(
    availability?.kind === 'unconfigured' && messages.length > 0,
  );
  const placedAvailability = $derived(unconfiguredWithHistory ? undefined : availability);
  const transcriptHidden = $derived(placedAvailability !== undefined);
  const composerHidden = $derived(availabilityReplacesComposer(placedAvailability));
  const composerWaitsForHistory = $derived(
    availability?.kind === 'loading' ? availabilityLabels(availability).sendWaits : undefined,
  );
  // A canceled read is said once, by the state that stands in the transcript's place with its Retry:
  // the composer draws no notice of its own, and the reason Send is off sits beside Send
  // (COR-2327 B6).
  const composerSendDisabledReason = $derived(
    availability?.kind === 'canceled' ? availabilityLabels(availability).sendBlocked : undefined,
  );
  const availabilityComposerStatus = $derived.by<ChatComposerStatus | undefined>(() => {
    if (availability?.kind === 'unconfigured' && unconfiguredWithHistory) {
      const words = availabilityLabels(availability);
      return {
        kind: 'blocked',
        reason: words.unconfiguredTitle,
        action: { label: words.connectProvider, onclick: availability.onConnect, primary: true },
      };
    }
    return undefined;
  });
  // While a question Chat draws waits on the composer, its placeholder says what to do: a free-text
  // question just reads Answer; a choice says the choices are above and an answer of your own is
  // welcome. A host that draws its own question (`composerAnswering`) words the placeholder itself.
  const composerAnswerPlaceholder = $derived.by(() => {
    const target = questions.composerTarget;
    if (target === undefined) return undefined;
    return target.kind === 'text' ? 'Answer' : 'Choose an answer above, or type your own…';
  });
  // A dropped stream is a run that is still going on the server: while the host says it is
  // reconnecting, the composer keeps Stop, though nothing is streaming into the transcript now.
  const composerSending = $derived(streaming || composerStatus?.kind === 'reconnecting');
  const handleRetry = commandActions.handleRetry;
  const handleEdit = commandActions.handleEdit;
  const handleApprovalResolve = commandActions.resolveToolApproval;
  const handleStopGenerating = commandActions.handleStopGenerating;
  const handleEditingChange = commandActions.handleEditingChange;
  const canResolveToolApproval = $derived(commandActions.canResolveToolApproval);
  // An approval is waiting on the person: the composer says so in a drawer, and what is sent now
  // reads Queue. A blocked composer has no draft to queue and says why on its own row.
  // An approval the host knows no run waits on any more (`lapsedApprovals`) waits on nobody here
  // either, though its result still asks: no reminder over the composer and no Queue (COR-2438).
  const waitStates = $derived(withLapsedApprovals(commandActions.approvalStates, lapsedApprovals));
  const approvalWait = useChatApprovalWait({
    getMessages: () => messages,
    getApprovalStates: () => waitStates,
  });
  const approvalWaiting = $derived(
    approvalWait.waiting &&
      composerStatus?.kind !== 'blocked' &&
      !isComposerNoticeStatus(composerStatus),
  );
  // A host may stop a run parked on an approval without misrepresenting it as a stream. The
  // capability is deliberately scoped to a current, unresolved approval: lapsed and decided
  // approvals retain the ordinary composer, as do hosts that omit the callback.
  const composerStopping = $derived(
    composerSending || (approvalWaiting && onStopParkedApproval !== undefined),
  );
  let approvalFullyVisible = $state(false);
  // Whether the waiting approval's arrival placement has settled; the reminder is drawn only from
  // a settled placement, so it never takes room from the transcript while the card is being placed.
  let approvalArrivalSettled = $state(false);
  // The room the reminder takes from the transcript (its height and margins), last read while it
  // was on screen; the estimate holds until the first read. It is not state: nothing renders from
  // it, and it only keeps the box the row is judged against the same with the reminder on and off.
  // One row of the neutral Callout: a small button (28px) between its 12px insets and a hairline
  // each way, 4px of margin above and the docked stack's 12px gap below.
  let approvalReminderBlockSize = 70;
  /**
   * Reads the reminder from the page, not from state: what the transcript's box excludes is what is
   * drawn now, and a state update the page has not yet drawn would count the reminder twice.
   */
  function readApprovalReminder(): { shown: boolean; blockSize: number } {
    const reminder = containerRef?.querySelector<HTMLElement>('[data-chat-approval-drawer]');
    if (reminder === null || reminder === undefined) {
      return { shown: false, blockSize: approvalReminderBlockSize };
    }
    const reminderStyle = getComputedStyle(reminder);
    const blockSize =
      reminder.getBoundingClientRect().height +
      (Number.parseFloat(reminderStyle.marginTop) || 0) +
      (Number.parseFloat(reminderStyle.marginBottom) || 0);
    if (blockSize > 0) approvalReminderBlockSize = blockSize;
    return { shown: true, blockSize: approvalReminderBlockSize };
  }
  // The band Jump to latest floats in (its size and offset), last read while it was laid out; the
  // estimate (2rem and `--cinder-space-2`) holds until the first read. Not state, like the reminder's.
  let jumpBandBlockSize = 40;
  /**
   * The room to give the transcript's box back (positive) or take off it (negative) so the row is
   * judged with the band as it would be with the reminder off: laid out while Jump to latest is
   * offered (`approvalRowVisible`). Read from the page, as the reminder is.
   */
  function jumpBandShift(scroller: HTMLElement): number {
    const laidOut = containerRef?.hasAttribute('data-jump-visible') === true;
    if (laidOut) {
      const room = jumpBandRoom(scroller);
      if (room > 0) jumpBandBlockSize = room;
    }
    const offered = untrack(() => jumpOffered);
    if (offered === laidOut) return 0;
    return offered ? -jumpBandBlockSize : jumpBandBlockSize;
  }
  // Judges the waiting approval's row again, when what is offered changes without the layout.
  let rejudgeApprovalRow = (): void => {};
  $effect(() => {
    const scroller = viewport;
    const messageId = approvalWait.messageId;
    if (scroller === null || !approvalWaiting || messageId === undefined) {
      approvalFullyVisible = false;
      return undefined;
    }

    let observer: IntersectionObserver | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let detachScroll: (() => void) | undefined;
    const attach = (): void => {
      observer?.disconnect();
      resizeObserver?.disconnect();
      detachScroll?.();
      detachScroll = undefined;
      const card = pendingApprovalCard(containerRef, messageId);
      if (card === null) {
        approvalFullyVisible = false;
        return;
      }
      const updateVisibility = (): void => {
        const cardBox = card.getBoundingClientRect();
        const viewportBox = scroller.getBoundingClientRect();
        // Happy DOM and an initial browser layout can report zero-sized boxes before the first
        // real layout delivery. Treat that state as unknown so the safety drawer stays available;
        // the observer will replace it once measurable geometry arrives.
        if (
          cardBox.width <= 0 ||
          cardBox.height <= 0 ||
          viewportBox.width <= 0 ||
          viewportBox.height <= 0
        ) {
          approvalFullyVisible = false;
          return;
        }
        // The reminder is for a card whose decision buttons are out of reach: while its action
        // row is wholly in view there is nothing to point to. It is judged on the row alone, not
        // on the card's bottom and the clearance the arrival lift keeps under it: on a 320 by 640
        // phone the card is nearly as tall as the transcript, and requiring its bottom too kept
        // the reminder over Deny and Approve while both were in view (COR-2327 B1). A card that
        // draws no row falls back to the whole card.
        const actionRow = approvalActionRow(card);
        const reminder = readApprovalReminder();
        approvalFullyVisible = approvalRowVisible(
          actionRow === null ? cardBox : actionRow.getBoundingClientRect(),
          viewportBox,
          reminder.shown,
          reminder.blockSize,
          jumpBandShift(scroller),
        );
      };
      rejudgeApprovalRow = updateVisibility;
      observer = new IntersectionObserver(updateVisibility, { root: scroller, threshold: 1 });
      resizeObserver = new ResizeObserver(updateVisibility);
      resizeObserver.observe(card);
      resizeObserver.observe(scroller);
      // Keep the full context criterion. If the drawer itself reduced the viewport, its measured
      // block size is reclaimable; genuinely top-clipped or taller cards still keep the drawer.
      observer.observe(card);
      // The reminder follows the decision row, so the row's own visibility (not only the card's)
      // and any scroll re-read it: a card can stay partly out of view while its row crosses in.
      const decisionRow = approvalActionRow(card);
      if (decisionRow !== null) observer.observe(decisionRow);
      scroller.addEventListener('scroll', updateVisibility, { passive: true });
      detachScroll = () => scroller.removeEventListener('scroll', updateVisibility);
      updateVisibility();
    };
    const changes = new MutationObserver(attach);
    changes.observe(scroller, { childList: true, subtree: true });
    attach();
    return () => {
      observer?.disconnect();
      resizeObserver?.disconnect();
      detachScroll?.();
      changes.disconnect();
      rejudgeApprovalRow = () => {};
    };
  });
  // The reminder for an approval whose decision row is out of reach. While it shows it is the one
  // way back to the approval: Chat draws no Jump to latest beside it, nor the band that control
  // floats in, whose edge would wash out the card above the reminder.
  const approvalReminderShown = $derived(
    approvalWaiting && approvalArrivalSettled && !approvalFullyVisible,
  );

  // When an approval arrives the transcript settles it into view once: the whole card when it fits
  // the transcript, and otherwise its bottom, Deny and Approve, on the transcript's bottom with the
  // clearance to spare (COR-2327). The placement is judged against the box the transcript has
  // WITHOUT the reminder, the same box that decides whether the reminder shows, and the reminder is
  // drawn only once the placement has settled, so the reminder (which takes room from the
  // transcript) and the placement can never feed each other into a state that depends on timing.
  // The placement runs again whenever the transcript, the card or the fonts change its layout,
  // until a pass moves nothing, and never on a timer; it stops when the person scrolls, wheels,
  // touches or presses a key there, or when focus is inside the card.
  //
  // While it has a card to place, it holds the transcript (`holdApprovalPlacement`): it is the one
  // thing that rests it, and the pin to the last row (`useChatAutoScroll`) stands aside, so the
  // card is never carried past its place and brought back from the other side. The pin watches the
  // transcript's box and the box of every row, and says so as one changes (`placeNow`): the card is
  // placed again there, in the frame the layout changed and before that frame is painted. A pass
  // that waited for the next animation frame left one frame, and under a page clock that owns
  // animation frames any number of them, with the rows settled and the card where the rows before
  // them had left it. Only the scroll is made there: what is drawn from the placement (the
  // reminder, Jump to latest) is still settled by the pass in the next animation frame, so nothing
  // an observer of the layout is told changes the layout it is being told about.
  //
  // The person takes the transcript with any of `APPROVAL_PLACEMENT_RELEASE_INPUTS`, and, once the
  // arrival has settled, with a scroll this placement did not make that leaves the card off its
  // place (a script scrolling another row into view, as Playwright does before it clicks). The
  // release is the transcript's, shared with a host's placement (`releaseApprovalPlacement`): no
  // placement holds it again for the approvals that wait in it, not even this one starting over
  // when the wait or its message changes (COR-3110). The transcript says where the arrival is in
  // `data-chat-arrival`: `placing` until a pass finds the card drawn and measured and leaves it
  // resting (or the person takes the transcript), then `settled`; gone when nothing waits.
  $effect(() => {
    const scroller = viewport;
    const messageId = approvalWait.messageId;
    approvalArrivalSettled = false;
    if (scroller === null || !approvalWaiting || messageId === undefined) return undefined;
    let letGo: (() => void) | undefined;
    // The person took the transcript during this arrival, or from the approvals that wait in it
    // now, before it started.
    let releasedHere = false;
    const released = (): boolean => releasedHere || approvalPlacementReleased(scroller);
    const hold = (): void => {
      if (!released()) letGo ??= holdApprovalPlacement(scroller, placeNow, letGoForGood);
    };
    const unhold = (): void => {
      letGo?.();
      letGo = undefined;
    };
    let frame = 0;
    let observedCard: HTMLElement | null = null;
    // Where the card stood before the last scroll this placement made.
    let movedFrom: number | undefined;
    // Whether a pass has left a drawn, measured card resting: from then on, a scroll this
    // placement did not make is the person's.
    let arrived = false;
    const settled = (): void => {
      approvalArrivalSettled = true;
    };
    const arrive = (): void => {
      settled();
      arrived = true;
      approvalPlacementRested(scroller);
      scroller.setAttribute('data-chat-arrival', 'settled');
    };
    const settle = (): void => {
      frame = 0;
      if (released()) {
        unhold();
        return arrive();
      }
      const card = pendingApprovalCard(containerRef, messageId);
      const actionRow = card === null ? null : approvalActionRow(card);
      // Nothing drawn to place (a row not yet mounted, or a card with no decision row): the
      // reminder follows what is in view, and the transcript's own pin rests it meanwhile. A row
      // not yet mounted is still arriving; a card with no decision row has nothing to place.
      if (card === null || actionRow === null) {
        unhold();
        return card === null ? settled() : arrive();
      }
      hold();
      // A card drawn after the placement started (a new approval, where the person had taken the
      // transcript from the one before) is still being placed.
      if (!arrived) scroller.setAttribute('data-chat-arrival', 'placing');
      if (card !== observedCard) {
        if (observedCard !== null) resizes?.unobserve(observedCard);
        observedCard = card;
        resizes?.observe(card);
      }
      if (focusIsInside(card, scroller.ownerDocument.activeElement)) return arrive();
      // The placement, not the person, holds the transcript off its end, so Jump to latest stays
      // hidden, as it does after a lift: its band would shrink the transcript under the card and
      // feed the placement as the reminder did (COR-2327).
      attentionLifted = true;
      attentionLiftedTop = scroller.scrollTop;
      const viewportBox = approvalArrivalBox(scroller);
      const cardBox = card.getBoundingClientRect();
      // A layout not yet measured (zero-sized boxes) says nothing about where the card stands, so
      // the reminder stays available; the resize that measures it places the card.
      if (cardBox.height <= 0 || viewportBox.bottom - viewportBox.top <= 0) return settled();
      // The card and the row that labels it are one unit, and the box starts below the header
      // overlay. A unit that fits rests in one place from wherever the transcript stood: its top on
      // the header's line, or the transcript's end where that comes first (`approvalPlacementShift`).
      const shift = approvalPlacementShift(scroller, card) ?? 0;
      if (shift === 0) {
        movedFrom = undefined;
        return arrive();
      }
      // The last scroll did not move the card: the transcript is at its end or its start, where it
      // rests. Judged by the card, not by `scrollTop`, which a transcript may report unclamped.
      if (movedFrom !== undefined && Math.abs(cardBox.top - movedFrom) < 0.5) return arrive();
      movedFrom = cardBox.top;
      const before = scroller.scrollTop;
      scroller.scrollTop += shift;
      attentionLiftedTop = scroller.scrollTop;
      approvalPlacementRested(scroller);
      if (Math.abs(scroller.scrollTop - before) < 0.5) return arrive();
      // Look once more after the scroll lands, until a pass moves nothing.
      schedule();
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(settle);
    };
    // The layout changed under the placement (the pin saw the transcript's box or a row's change,
    // or a message arrive): the card is placed now, in this frame, by the same rule and under the
    // same conditions as a pass (`settle`), which then looks once more. Where the card stood
    // before the placement's last scroll says nothing about the new layout.
    const placeNow = (): void => {
      movedFrom = undefined;
      const card = released() ? null : pendingApprovalCard(containerRef, messageId);
      if (
        card !== null &&
        approvalActionRow(card) !== null &&
        !focusIsInside(card, scroller.ownerDocument.activeElement)
      ) {
        scroller.scrollTop += approvalPlacementShift(scroller, card) ?? 0;
        // Where the placement leaves the transcript, whether or not it had to move it: a scroll
        // heard from here (its own, the browser's as the box changed, a host's placement by the
        // same rule) is not the person moving away, so Jump to latest stays hidden.
        attentionLiftedTop = scroller.scrollTop;
        approvalPlacementRested(scroller);
      }
      schedule();
    };
    // Jump to latest is hidden from the moment there is a card to place, and not from the first
    // pass, an animation frame later: until that pass the control showed for a transcript placed
    // far from its end, and its band shrank the transcript under the card. It is said where no
    // observer of the layout is running: here, as the placement starts, and when the card is
    // drawn (a mutation, which the browser reports before it lays the card out). Never in
    // `placeNow`, which runs in an observer's callback.
    const lift = (): void => {
      if (released()) return;
      const card = pendingApprovalCard(
        untrack(() => containerRef),
        messageId,
      );
      if (card === null || approvalActionRow(card) === null) return;
      if (focusIsInside(card, scroller.ownerDocument.activeElement)) return;
      attentionLifted = true;
      attentionLiftedTop = scroller.scrollTop;
    };
    // The person took the transcript, here or from a host's placement: this placement lets go and
    // places nothing again.
    function letGoForGood(): void {
      releasedHere = true;
      unhold();
      arrive();
    }
    const take = (): void => {
      releaseApprovalPlacement(scroller);
      letGoForGood();
    };
    // A scroll no placement made, once the arrival has settled, that leaves the card off its
    // place: something other than a placement moved the transcript (a script scrolling another row
    // into view, as Playwright does before it clicks), and it is not carried back. A transcript
    // where a placement, this one or a host's, last left it (`approvalPlacementRested`) was not
    // moved, however the rows under it changed since; one that leaves the card where the rule puts
    // it (a host that places by the same rule without saying so, the browser holding the content
    // as the box changed) takes nothing either.
    //
    // Nor does a scroll heard under a layout other than the one a placement last rested the
    // transcript in (`approvalPlacementLayoutChanged`): the browser scrolls a transcript itself as
    // its box or its rows change, anchoring a row that need not be the card, and that scroll can be
    // heard before the observers say the layout changed (a window narrowed, a pointer that turns
    // coarse, a font). The card is placed again then. A script that scrolls another row into view
    // changes no layout, and still takes the transcript.
    const followScroll = (): void => {
      if (!arrived || released()) return;
      const placedTop = approvalPlacementRestTop(scroller);
      if (placedTop !== undefined && Math.abs(scroller.scrollTop - placedTop) <= 2) return;
      const card = pendingApprovalCard(containerRef, messageId);
      const shift = card === null ? null : approvalPlacementShift(scroller, card);
      if (shift === null || Math.abs(shift) <= 0.5) {
        approvalPlacementRested(scroller);
        return;
      }
      if (approvalPlacementLayoutChanged(scroller)) return placeNow();
      take();
    };
    scroller.setAttribute('data-chat-arrival', released() ? 'settled' : 'placing');
    hold();
    lift();
    for (const type of APPROVAL_PLACEMENT_RELEASE_INPUTS) {
      scroller.addEventListener(type, take, { passive: true });
    }
    scroller.addEventListener('scroll', followScroll, { passive: true });
    const resizes =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    resizes?.observe(scroller);
    const changes = new MutationObserver(() => {
      lift();
      schedule();
    });
    changes.observe(scroller, { childList: true, subtree: true });
    // Web fonts change every line's height once they load; place the card again then.
    let disposed = false;
    void scroller.ownerDocument.fonts?.ready.then(() => {
      if (!disposed) schedule();
      return undefined;
    });
    schedule();
    return () => {
      disposed = true;
      unhold();
      if (frame !== 0) cancelAnimationFrame(frame);
      resizes?.disconnect();
      changes.disconnect();
      for (const type of APPROVAL_PLACEMENT_RELEASE_INPUTS) {
        scroller.removeEventListener(type, take);
      }
      scroller.removeEventListener('scroll', followScroll);
      scroller.removeAttribute('data-chat-arrival');
    };
  });

  // A pending approval or question taller than the room left would land with only its buttons in
  // view when the transcript pins to its end. While the transcript sits at its end, the item's top
  // is lifted into view instead; once the person scrolls, wheels, touches or presses a key in the
  // transcript, or jumps to the latest message, that item is theirs to move, until another waits.
  // Nothing moves while focus is inside the item, so a keyboard user's control stays in view.
  let releaseAttention = (): void => {};
  // Whether the transcript sits where a waiting item's lift put it, and not where the person did.
  // Jump to latest stays hidden then: the lift is the end of what there is to read (C#7).
  let attentionLifted = $state(false);
  // Where the lift, or the arrival placement, left the transcript; moving away from it gives Jump
  // to latest back. Not state: nothing renders from it.
  let attentionLiftedTop = 0;
  // Whether Jump to latest is offered: the person has moved the transcript away from its end.
  const jumpOffered = $derived(scrollState.showJumpButton && !attentionLifted);
  // Whether Jump to latest is drawn: offered, and no approval reminder is drawn, which is then the
  // one way back. The transcript gives up the band the button floats in while it shows, so the
  // button never lies on a line of text; the band is not there otherwise.
  const jumpButtonShown = $derived(jumpOffered && !approvalReminderShown);
  // The row is judged with the band as it is while Jump to latest is offered (`jumpBandShift`), so
  // a change in what is offered, which moves no layout of its own, has it judged again.
  $effect(() => {
    void jumpOffered;
    untrack(() => rejudgeApprovalRow());
  });
  $effect(() => {
    const scroller = viewport;
    if (scroller === null || typeof ResizeObserver === 'undefined') return undefined;
    let target: HTMLElement | null = null;
    let released = false;
    let frame = 0;
    const reveal = (): void => {
      frame = 0;
      const next = findAttentionTarget(scroller);
      if (next !== target) {
        target = next;
        released = false;
        // The transcript stays where the lift put it while an item still waits there, even when
        // that item is drawn again; it is the person's again once nothing waits.
        if (next === null) attentionLifted = false;
      }
      if (target === null || released) return;
      if (focusIsInside(target, scroller.ownerDocument.activeElement)) return;
      const pinned = isAtBottom(
        {
          scrollTop: scroller.scrollTop,
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
        },
        untrack(() => bottomThreshold),
      );
      if (!pinned) return;
      const targetBox = target.getBoundingClientRect();
      // A waiting approval the arrival placement owns is placed there alone, by one rule against
      // one box; a lift by a second rule would pull against it (COR-2327).
      if (untrack(() => approvalWaiting) && target.matches(PENDING_APPROVAL_CARD_SELECTOR)) return;
      const shift = revealTopShift(
        {
          viewportTop: scroller.getBoundingClientRect().top,
          targetTop: targetBox.top,
          targetBottom: targetBox.bottom,
        },
        ATTENTION_INSET,
      );
      if (shift !== 0) {
        scroller.scrollTop += shift;
        attentionLiftedTop = scroller.scrollTop;
        attentionLifted = true;
      }
    };
    // Only the transcript moving away from where the lift left it gives Jump to latest back, so a
    // press inside the lifted card never brings the control in under the finger mid-press.
    const followScroll = (): void => {
      if (untrack(() => attentionLifted) && Math.abs(scroller.scrollTop - attentionLiftedTop) > 2) {
        attentionLifted = false;
      }
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(reveal);
    };
    const release = (): void => {
      released = target !== null;
    };
    releaseAttention = release;
    const resizes = new ResizeObserver(schedule);
    resizes.observe(scroller);
    const changes = new MutationObserver(schedule);
    changes.observe(scroller, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-cinder-state', 'data-question-phase'],
    });
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of inputs) scroller.addEventListener(type, release, { passive: true });
    // A pin to the end scrolls without any input from the person: look again after it.
    scroller.addEventListener('scroll', schedule, { passive: true });
    scroller.addEventListener('scroll', followScroll, { passive: true });
    schedule();
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      resizes.disconnect();
      changes.disconnect();
      for (const type of inputs) scroller.removeEventListener(type, release);
      scroller.removeEventListener('scroll', schedule);
      scroller.removeEventListener('scroll', followScroll);
      releaseAttention = () => {};
      attentionLifted = false;
    };
  });

  // A command that did not go through is said once, under the controls it was pressed on, and the
  // transcript keeps that line in view while it is said, however the page is resized meanwhile.
  const refusalsSaid = $derived(turnCommands.failed().join('\n'));
  $effect(() => {
    const scroller = viewport;
    if (scroller === null || refusalsSaid === '') return undefined;
    return keepCommandFailureInView(scroller);
  });

  // Follow-ups typed while a run works wait in the Up next drawer, on this page, until the run
  // finishes; only Send now instead hands them to the run as live input (owner decision, COR-2289).
  // A follow-up already waiting keeps the ones typed after it behind it, even once the host can
  // take live input again.
  function sendsLive(): boolean {
    return liveFollowUps && followUps.items.length === 0;
  }
  const followUps = useChatFollowUpQueue({
    isEnabled: () => followUpsEnabled && !composerCompact && !sendsLive(),
    isRunActive: () => composerSending || approvalWaiting,
    isSendNowAvailable: () => !sendNowUnavailable && composerStatus?.kind !== 'offline',
    getRunOutcome: () => {
      const anchor = toolEndedTurnAnchor(messages);
      const latestAssistant = messages.findLast((message) => message.role === 'assistant');
      const outcome =
        (anchor === undefined
          ? undefined
          : resolveMessageTurnState(anchor, messageTurnState)?.kind) ??
        (latestAssistant === undefined
          ? undefined
          : resolveMessageTurnState(latestAssistant, messageTurnState)?.kind);
      return outcome === 'stopped' || outcome === 'failed' ? outcome : undefined;
    },
    getConversationIdentity: () => conversationId,
    submit: (message, attachments, onOutcome) => handleSubmit(message, attachments, onOutcome),
  });

  /** Sends the composed message now, or holds it in the Up next drawer while a run works. */
  function submitOrQueue(
    message: MessageInput,
    attachments: ChatAttachment[],
    onOutcome?: (succeeded: boolean) => void,
  ): void {
    if (followUps.holding) {
      followUps.enqueue(message, attachments, onOutcome);
      announcements.announce('Follow-up queued. It sends when this run finishes.');
      return;
    }
    handleSubmit(message, attachments, onOutcome);
  }

  /** Stopping the run sets the waiting follow-ups aside, so they are not sent behind it. */
  function stopGenerating(): void {
    followUps.discard('stopped');
    if (composerSending) {
      handleStopGenerating();
      return;
    }
    void onStopParkedApproval?.();
  }

  /** Puts follow-ups back in the composer: their words after the draft, their files attached. */
  function returnToComposer(items: readonly QueuedFollowUp[]): void {
    if (items.length === 0 || inputRef === undefined) return;
    const draft = inputRef.getValue();
    const next = appendToDraft(draft, items.map(followUpText));
    if (next !== draft) inputRef.setValue(next);
    const files = items.flatMap((item) => item.attachments.map((attachment) => attachment.file));
    if (files.length > 0) inputRef.addFiles(files);
    inputRef.focus();
  }

  function editQueuedFollowUp(followUpId: string): void {
    const followUp = followUps.take(followUpId);
    if (followUp !== undefined) returnToComposer([followUp]);
  }

  // Messages the person removed as not sent that turned out to have been sent. The row says so.
  let foundSentIds = $state(new Set<string>());

  /**
   * Remove on a message of the transcript. On one that reads "Not sent", once the removal settles,
   * the person is told what became of it: the row is gone and focus moves to the next message not
   * sent, or else to the composer; or the message had been sent, and its row says so.
   */
  async function removeFromTranscript(messageId: string): Promise<void> {
    const unsent = messages
      .filter((message) => message.metadata['_deliveryStatus'] === 'failed')
      .map((message) => message.id);
    const position = unsent.indexOf(messageId);
    await commandActions.handleRemoveQueued(messageId);
    await tick();
    const kept = messages.find((message) => message.id === messageId);
    // A row that comes back after its removal was sent after all, and says so.
    if (kept === undefined) foundSentIds = new Set(foundSentIds).add(messageId);
    if (position === -1) return;
    if (kept === undefined) {
      announcements.announce('Message removed');
      const next = unsent[position + 1];
      const icon =
        next === undefined
          ? undefined
          : viewport
              ?.querySelector(`article[data-message-id="${CSS.escape(next)}"]`)
              ?.closest('.chat-message-wrapper')
              ?.querySelector<HTMLElement>('.chat-message-not-sent-icon');
      if (icon) icon.focus();
      else inputRef?.focus();
    } else if (kept.metadata['_deliveryStatus'] !== 'failed') {
      announcements.announce('This message was already sent');
      foundSentIds = new Set(foundSentIds).add(messageId);
    }
  }

  function removeQueuedFollowUp(followUpId: string): void {
    if (followUps.take(followUpId) === undefined) return;
    announcements.announce('Queued follow-up removed');
    if (followUps.items.length === 0) inputRef?.focus();
  }

  function restoreDiscardedFollowUps(): void {
    returnToComposer(followUps.restore());
  }

  /** Takes the person to the approval that waits: scrolls to it, then focuses its card. */
  async function reviewPendingApproval(): Promise<void> {
    const messageId = approvalWait.messageId;
    if (messageId !== undefined) scrollToMessage(messageId);
    await tick();
    if (focusPendingApproval(containerRef)) return;
    // A virtualized row mounts once the scroll has landed, so look again on the next frame.
    requestAnimationFrame(() => focusPendingApproval(containerRef));
  }

  async function handleLoadHistory(): Promise<void> {
    await historyLifecycle.loadHistory();
  }

  function handleSuggestionSelect(label: string): void {
    onSuggestionSelect?.(label);
    inputRef?.focus();
  }

  function handlePromptClick(prompt: string): void {
    // Filter to only ready attachments — pending ones have not yet resolved their
    // textContent, so forwarding them would produce an inconsistent payload compared
    // to the regular send-button flow which also filters on 'ready'.
    const currentAttachments = (inputRef?.getAttachments() ?? []).filter(
      (a) => a.status === 'ready',
    );
    handleSubmit({ role: 'user', content: prompt }, currentAttachments);
    inputRef?.clear();
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (
      event.key === 'Home' ||
      event.key === 'End' ||
      event.key === 'PageUp' ||
      event.key === 'PageDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown'
    ) {
      getHistoryRestoration().handleUserInput();
    }

    // Intercept Ctrl+F / Cmd+F to open in-app search instead of browser search.
    // If the search bar is already open, refocus its input rather than being a no-op.
    if (allowSearch && (event.ctrlKey || event.metaKey) && event.key === 'f') {
      event.preventDefault();
      if (searchState.isOpen) {
        searchBarRef?.focusInput();
      } else {
        searchState.open();
      }
      return;
    }

    // Let the chat keyboard nav helper handle all other shortcuts.
    // The keyboard nav only handles Home/End/PageUp/PageDown/Arrow keys, so
    // Enter and Escape pass through without conflict when the search bar is open.
    // The search bar's own onkeydown handles Enter/Escape directly on its input.
    keyboardNav.handleKeyDown(event, viewport);
  }

  function isRenderedNavigationRow(element: HTMLElement): boolean {
    if (!element.matches('.chat-navigation-row')) return false;
    const owningMessage = element.closest('.chat-message');
    return owningMessage === null || owningMessage === element;
  }

  function renderedNavigationRows(): HTMLElement[] {
    if (!viewport) return [];
    return Array.from(viewport.querySelectorAll<HTMLElement>('.chat-navigation-row')).filter(
      isRenderedNavigationRow,
    );
  }

  function renderedMessageById(messageId: string): HTMLElement | null {
    return (
      viewport?.querySelector<HTMLElement>(
        `.chat-navigation-row[data-message-id="${CSS.escape(messageId)}"]`,
      ) ?? null
    );
  }

  function firstVisibleRenderedMessage(): { messageId: string; viewportOffset: number } | null {
    if (!viewport) return null;

    const viewportRect = viewport.getBoundingClientRect();
    for (const message of renderedNavigationRows()) {
      const messageId = message.dataset['messageId'];
      if (!messageId) continue;

      const rect = message.getBoundingClientRect();
      if (rect.bottom <= viewportRect.top || rect.top >= viewportRect.bottom) continue;

      return {
        messageId,
        viewportOffset: rect.top - viewportRect.top,
      };
    }

    return null;
  }

  async function focusVirtualMessage(messageId: string): Promise<void> {
    const existing = renderedMessageById(messageId);
    if (existing) {
      existing.focus();
      existing.scrollIntoView({ behavior: scrollState.getScrollBehavior(), block: 'nearest' });
      return;
    }

    const targetIndex = findRenderRowIndexByMessageId(renderRows, messageId);
    if (targetIndex < 0) return;

    chatVirtualizer.scrollToIndex(targetIndex, {
      align: 'auto',
      behavior: scrollState.getScrollBehavior(),
    });
    await tick();
    const target = renderedMessageById(messageId);
    target?.focus();
    target?.scrollIntoView({ behavior: scrollState.getScrollBehavior(), block: 'nearest' });
  }

  function navigateVirtualMessage(direction: 'next' | 'previous'): boolean {
    if (!isVirtualized || !viewport) return false;
    const activeElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!activeElement || !isRenderedNavigationRow(activeElement)) return false;

    const currentMessageId = activeElement.dataset['messageId'];
    if (!currentMessageId) return false;

    const currentIndex = findRenderRowIndexByMessageId(renderRows, currentMessageId);
    if (currentIndex < 0) return false;

    const step = direction === 'next' ? 1 : -1;
    for (
      let targetIndex = currentIndex + step;
      targetIndex >= 0 && targetIndex < renderRows.length;
      targetIndex += step
    ) {
      const targetRow = renderRows[targetIndex];
      if (targetRow?.type !== 'message' && targetRow?.type !== 'tool-call-group') continue;
      const targetMessageId =
        targetRow.type === 'message' ? targetRow.message.id : targetRow.messages[0]?.id;
      if (!targetMessageId) continue;
      void focusVirtualMessage(targetMessageId);
      return true;
    }

    return true;
  }

  // Scroll to the currently matched message when the current match changes
  $effect(() => {
    const match = searchState.currentMatch;
    if (!match || !viewport) return;

    void scrollCurrentSearchMatch(match.message.id);
  });

  async function scrollCurrentSearchMatch(messageId: string): Promise<void> {
    if (!viewport) return;

    getHistoryRestoration().cancelStabilization();
    // Search navigation owns the viewport from here — a late loader
    // resolution must not re-anchor it back to the history anchor (#1237).
    // Deliberately NOT folded into getHistoryRestoration().cancelStabilization():
    // that helper also runs from the maybe-scroll input heuristic, where
    // dropping the snapshot on a single tap or zero-delta wheel would lose the
    // post-settle correction entirely.
    getHistoryRestoration().clearRestoredPending();
    if (isVirtualized) {
      const targetIndex = findRenderRowIndexByMessageId(renderRows, messageId);
      if (targetIndex >= 0) {
        chatVirtualizer.scrollToIndex(targetIndex, { align: 'center', behavior: 'auto' });
        await tick();
      }
    }

    const messageElement = renderedMessageById(messageId);
    if (messageElement) {
      messageElement.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    }
  }

  // ==========================================================================
  // Container-Level Drag and Drop
  // ==========================================================================

  function handleContainerDrop(event: DragEvent): void {
    // Only intercept file drops — text/URL drops should not have their
    // default behavior suppressed, matching the dragover guard above.
    if (!event.dataTransfer?.types.includes('Files')) return;
    isContainerDragOver = false;

    if (!allowAttachments) return;
    event.preventDefault();

    const files = event.dataTransfer.files;
    if (files.length > 0) {
      inputRef?.addFiles(Array.from(files));
    }
  }

  function handleContainerDragOver(event: DragEvent): void {
    // Only intercept file drags — text/URL drags should not show the file drop overlay
    // or have their default behavior suppressed.
    if (!event.dataTransfer?.types.includes('Files')) return;
    if (!allowAttachments) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    isContainerDragOver = true;
  }

  function handleContainerDragLeave(event: DragEvent): void {
    // Only clear if leaving the container entirely (not entering a child)
    const container = event.currentTarget as HTMLElement;
    if (!container.contains(event.relatedTarget as Node)) {
      isContainerDragOver = false;
    }
  }

  // Capture-phase drop listener: resets the overlay even when a child (e.g. ChatInput)
  // calls stopPropagation() on the drop event, which prevents the bubbling ondrop handler
  // on this container from ever firing.
  $effect(() => {
    if (!containerRef) return;
    function resetDragOver(event: DragEvent): void {
      if (event.dataTransfer?.types.includes('Files')) {
        isContainerDragOver = false;
      }
    }
    containerRef.addEventListener('drop', resetDragOver, { capture: true });
    return () => {
      containerRef?.removeEventListener('drop', resetDragOver, { capture: true });
    };
  });

  // ==========================================================================
  // Imperative API
  // ==========================================================================

  // Chat's own scroll commands move the transcript for whoever called them, so a waiting
  // approval's arrival placement lets go first (COR-3110). Left holding, it would carry the
  // transcript back: a command may change the layout before it scrolls (rows forced visible to be
  // measured), and a scroll heard under a changed layout is placed again, as the browser's own.
  function takeTranscript(): void {
    if (viewport !== null) releaseApprovalPlacement(viewport);
  }

  export function scrollToBottom(): void {
    takeTranscript();
    getHistoryRestoration().invalidate();
    // Reaching the bottom — sync both the internal helper and the bindable
    // prop synchronously (matching the submit auto-scroll path) rather than
    // waiting for the real scroll listener's rAF-deferred recompute.
    scrollState.setAtBottom(true);
    updateAtBottomBinding(true);
    // Whoever calls this is at the end again: what arrives after is followed, after a press too.
    autoScroll.pageScrolled();
    // Use the scroll-state guard for both transcript modes. It forces real row
    // geometry before capturing the smooth-scroll target and owns settlement
    // after the compositor finishes the animation.
    scrollState.scrollToBottom(viewport);
  }

  export function scrollToTop(): void {
    takeTranscript();
    getHistoryRestoration().invalidate();
    if (isVirtualized) {
      // Leaving the bottom deliberately — but only if the viewport can
      // actually move. A transcript short enough to fit entirely within the
      // viewport is always "at the bottom" by definition: scrollToOffset(0)
      // is a no-op there, so flipping atBottom would desync it from the real
      // (unchanged) position, and a message appended right after would be
      // wrongly marked unread. Set synchronously rather than waiting for the
      // real scroll listener's rAF-deferred recompute (matching the pattern
      // in the submit auto-scroll path, which sets both scrollState and the
      // bindable together).
      const canLeaveBottom = chatVirtualizer.scrollSize > (viewport?.clientHeight ?? 0);
      if (canLeaveBottom) {
        scrollState.setAtBottom(false);
        updateAtBottomBinding(false);
      }
      // Guard against the auto-stick-to-bottom $effect.pre (Scroll Anchoring
      // section, above) fighting this animation: it re-fires on every
      // virtualizer remeasurement, and without this guard it would keep
      // snapping the viewport back toward the bottom mid-scroll since
      // `isUserScrolling` was never set for this branch. The destination
      // keeps the guard armed through stale scroll/scrollend events left in
      // flight by an instant bottom correction issued just before this call —
      // without it, such a scrollend settles the guard milliseconds into the
      // animation and the next remeasurement re-pins the viewport to the
      // bottom (#1236) — and lets finishUserScrollGuard complete this scroll
      // instantly at the top before a history-prepend capture (#1237).
      scrollState.withUserScrollGuard(
        viewport,
        () => {
          chatVirtualizer.scrollToOffset(0, { behavior: scrollState.getScrollBehavior() });
        },
        undefined,
        () => 0,
      );
    } else {
      // Same canLeaveBottom reasoning as the virtualized branch above.
      const canLeaveBottom = !!viewport && viewport.scrollHeight > viewport.clientHeight;
      if (canLeaveBottom) {
        scrollState.setAtBottom(false);
        updateAtBottomBinding(false);
      }
      scrollState.scrollToTop(viewport);
    }
  }

  /** Scroll a message-aware target, including grouped and virtualized rows. */
  export function scrollToMessage(messageId: string): void {
    takeTranscript();
    getHistoryRestoration().invalidate();
    const targetIndex = findRenderRowIndexByMessageId(renderRows, messageId);
    const isEarlierMessage = targetIndex >= 0 && targetIndex < renderRows.length - 1;
    const navigate = (action: () => void): void => {
      if (isEarlierMessage && viewport) {
        const canLeaveBottom = viewport.scrollHeight > viewport.clientHeight;
        if (canLeaveBottom) {
          scrollState.setAtBottom(false);
          updateAtBottomBinding(false);
        }
        scrollState.withUserScrollGuard(viewport, action);
        return;
      }
      action();
    };
    const rendered = renderedMessageById(messageId);
    if (rendered) {
      navigate(() => {
        rendered.scrollIntoView({ behavior: scrollState.getScrollBehavior(), block: 'center' });
      });
      return;
    }
    // Grouped tool-call rows expose the first call's id as their DOM anchor.
    // Resolve later calls to that same rendered group in the non-virtual path.
    if (targetIndex >= 0 && !isVirtualized) {
      const targetRow = renderRows[targetIndex];
      if (targetRow?.type === 'tool-call-group') {
        const groupAnchor = renderedMessageById(targetRow.messages[0]?.id ?? '');
        if (groupAnchor) {
          navigate(() => {
            groupAnchor.scrollIntoView({
              behavior: scrollState.getScrollBehavior(),
              block: 'center',
            });
          });
        }
      }
      return;
    }
    if (targetIndex >= 0 && isVirtualized) {
      navigate(() => {
        chatVirtualizer.scrollToIndex(targetIndex, {
          align: 'center',
          behavior: scrollState.getScrollBehavior(),
        });
      });
    }
  }

  /**
   * Programmatically retry a failed message — the same guarded dispatch as the
   * UI Retry button. A call for a message id whose retry is still in flight is
   * ignored, so the adapter's `retryMessage` command (or the `onRetry`
   * callback) never double-fires for the same id regardless of entry point.
   */
  export function retryMessage(messageId: string): void {
    commandActions.retryMessage(messageId);
  }

  export function focusInput(): void {
    inputRef?.focus();
  }

  /** Clear the composer's current content. */
  export function clearInput(): void {
    inputRef?.clear();
  }

  /** Read the composer's current Markdown. */
  export function getComposerValue(): string {
    return inputRef?.getValue() ?? '';
  }

  /**
   * Replace the composer's content with `markdown`. Set before the composer's editor is ready, it
   * shows once it is.
   */
  export function setComposerValue(markdown: string): void {
    inputRef?.setValue(markdown);
  }

  /** Send what the composer holds, as Send would; nothing happens while it cannot be sent. */
  export function submitComposer(): void {
    inputRef?.submit();
  }

  /**
   * Begin streaming content for a specific message.
   * The message should already exist in the conversation.
   * Replaces the typing indicator dots with actual content.
   * Cancels any pending rAF from a prior pushToken call so a stale flush does
   * not overwrite the fresh stream if beginStreaming is called without a
   * preceding endStreaming.
   */
  export function beginStreaming(messageId: string): void {
    streamingState.beginStreaming(messageId);
  }

  /**
   * Append a token to the streaming content buffer. The owner batches rendering
   * and scroll work once per animation frame.
   */
  export function pushToken(token: string): void {
    streamingState.pushToken(token);
  }

  /**
   * End streaming for the current message.
   * The message's final content should already be committed to the Conversation.
   * Cancels any pending rAF flush so the stale buffer is not written after endStreaming.
   */
  export function endStreaming(): void {
    streamingState.endStreaming();
  }

  function virtualizedSpacerStyle(): string {
    return `height: ${chatVirtualizer.totalSize}px; position: relative; width: 100%;`;
  }

  function virtualizedRowStyle(virtualItem: VirtualItem): string {
    return `position: absolute; inset-inline: 0; top: 0; transform: translateY(${virtualItem.start}px);`;
  }

  function virtualRowAttachment(renderRow: ChatRenderRow): Attachment<HTMLElement> {
    return (node) => {
      const detachMeasurement = chatVirtualizer.measureElement(node);
      if (renderRow.type === 'message' && renderRow.message.id === streamingState.messageId) {
        streamingState.setStreamingRowElement(node);
      }

      return () => {
        detachMeasurement?.();
        streamingState.clearStreamingRowElement(node);
      };
    };
  }
</script>

<ChatArtifactLayout
  instanceId={`${id}-artifact`}
  open={!onArtifactOpen && selectedArtifact !== undefined}
  panelTitle={selectedArtifact?.title}
  onclose={() => (selectedArtifactId = undefined)}
  class={className}
  {style}
>
  <div
    bind:this={containerRef}
    {id}
    class={classNames('cinder-chat', 'chat-container')}
    data-surface-mode={surfaceMode}
    data-cinder-density={density}
    data-cinder-variant={variant}
    data-composer-placement={composerCentered ? 'centered' : 'docked'}
    data-jump-visible={jumpButtonShown ? '' : undefined}
    role="region"
    aria-label="Chat conversation"
    onkeydown={handleKeyDown}
    ondrop={handleContainerDrop}
    ondragover={handleContainerDragOver}
    ondragleave={handleContainerDragLeave}
    {...rest}
  >
    {#if isContainerDragOver && allowAttachments}
      <div class="chat-drop-overlay" aria-hidden="true">
        <span class="chat-drop-label">Drop files here</span>
      </div>
    {/if}
    {#if header}
      <div class="chat-header">
        {@render header()}
      </div>
    {/if}

    {#if allowSearch && searchState.isOpen}
      <ChatSearchBar
        bind:this={searchBarRef}
        instanceId={id}
        query={searchState.query}
        matchCount={searchState.matchCount}
        currentMatchIndex={searchState.currentMatchIndex}
        onquerychange={searchState.setQuery}
        onnext={searchState.nextMatch}
        onprevious={searchState.previousMatch}
        onclose={searchState.close}
      />
    {/if}

    {#snippet renderTypingIndicator()}
      <div
        class="chat-typing-indicator"
        role="status"
        aria-label={streamingStatus ?? 'Assistant is typing'}
      >
        {#if streamingStatus}
          <span class="chat-typing-status">{streamingStatus}</span>
        {:else}
          <span class="chat-typing-dot" aria-hidden="true"></span>
          <span class="chat-typing-dot" aria-hidden="true"></span>
          <span class="chat-typing-dot" aria-hidden="true"></span>
        {/if}
      </div>
    {/snippet}

    {#snippet renderArtifactAction(artifact: ResolvedChatArtifact)}
      <button
        type="button"
        class="chat-artifact-action"
        title={artifact.title}
        onclick={() => openArtifact(artifact)}
      >
        <span class="chat-artifact-action__label">Open artifact: {artifact.title}</span>
      </button>
    {/snippet}

    {#snippet renderApprovalPart(part: BodyMessagePart, renderDefault: Snippet<[BodyMessagePart]>)}
      {#if part.type !== 'tool-call'}
        {#if messagePart !== undefined}
          {@render messagePart(part, renderDefault)}
        {:else}
          {@render renderDefault(part)}
        {/if}
      {/if}
    {/snippet}

    {#snippet renderMessageRow(
      messageRow: ChatMessageRenderRow,
      suppressToolCall = false,
      approvalLayout: 'decision' | 'row' = 'decision',
      rowPart: 'whole' | 'outcome' = 'whole',
    )}
      {const message = $derived(messageRow.message)}
      {const pairs = $derived(
        message.toolCall?.id ? (toolCallPairsByCallId.get(message.toolCall.id) ?? []) : [],
      )}
      {const toolCallPair = $derived(
        pairs.find((pair) => pair.call === message.toolCall) ?? pairs[0],
      )}
      {const toolCallPresentation = $derived(
        message.toolCall
          ? describeToolCallSafely(message.toolCall, toolCallPair?.result)
          : undefined,
      )}
      {const pairedResultMessage = $derived(
        toolCallPair?.result ? toolResultMessagesByResult.get(toolCallPair.result) : undefined,
      )}
      {const artifact = $derived(resolveArtifactForMessage(message, pairedResultMessage))}
      {const rowContext = $derived({
        message,
        toolCallPair,
        artifact,
      })}
      {const isImperativeStreamingMessage = $derived(streamingState.messageId === message.id)}
      {const isContentDrivenStreamingMessage = $derived(
        streaming &&
          streamingState.messageId === null &&
          message.id === lastMessageId &&
          message.role === 'assistant' &&
          // A message marked as streaming, or one the host says is streaming: a turn picked up
          // again (Continue, Retry now) keeps its text and is written on without a streaming marker.
          (isStreamingMessage(message) ||
            resolveMessageTurnState(message, messageTurnState)?.kind === 'streaming') &&
          getMessageText(message).trim().length > 0,
      )}
      {const isPresentingStreamingMessage = $derived(
        (isImperativeStreamingMessage && streamingState.content.trim().length > 0) ||
          isContentDrivenStreamingMessage,
      )}
      {const streamingOverrideContent = $derived(
        isImperativeStreamingMessage ? streamingState.content : undefined,
      )}
      {const isCurrentSearchMatch = $derived(
        searchState.isOpen &&
          searchState.currentMatch !== null &&
          searchState.currentMatch.message.id === message.id,
      )}
      <!-- C4/C5: resolve reasoning/steps/suggestions overlays. Each prefers an
         explicit per-message prop over `cinder:`-namespaced metadata, validates
         both paths identically, and guards consumer-callback throws — so a
         malformed callback can never break the chat render (see resolve* in
         chat/utilities). A plain transcript yields `undefined` for all three. -->
      {const derivedReasoning = $derived(resolveMessageReasoning(message, messageReasoning))}
      <!-- A tool call on its own row reads its time the way a group's calls do. -->
      {const ownToolCallPairs = $derived(message.toolCall ? toolCallGroupPairs([message]) : [])}
      {const derivedEntries = $derived(resolveMessageTranscriptEntries(message))}
      {const derivedNotes = $derived(resolveMessageNotes(message))}
      {const derivedSteps = $derived(resolveMessageSteps(message, messageSteps))}
      {const derivedSuggestions = $derived(
        message.id === lastMessageId
          ? resolveMessageSuggestions(message, messageSuggestions)
          : undefined,
      )}

      <!-- The built-in row. Wrapped in a snippet so the optional `row`
         override can render it (inversion of control) or replace it. The
         per-part `messagePart` override flows through into the message's
         parts renderer. -->
      {#snippet renderDefaultRow()}
        {const receipt = $derived(
          message.role === 'user' ? readReceiptsState.getReceipt(message.id) : undefined,
        )}
        {#snippet readReceiptMetadata()}
          {#if receipt}
            <ChatReadReceipt {receipt} />
          {/if}
        {/snippet}
        <ChatMessage
          {message}
          {...receipt ? { metadata: readReceiptMetadata } : {}}
          toolCallPairs={pairs}
          messagePart={suppressToolCall ? renderApprovalPart : messagePart}
          labels={chatLabels}
          {approvalLayout}
          {markdownNode}
          onRetry={allowRetry && canRetry ? handleRetry : undefined}
          presentation={variant === 'transcript' ? 'transcript' : 'default'}
          narration={['narration', 'asking'].includes(assistantTextRoles.get(message.id) ?? '')}
          asking={assistantTextRoles.get(message.id) === 'asking'}
          timeShared={sharesTimeWithNext(message)}
          section={rowPart === 'outcome'
            ? 'outcome'
            : deferredOutcomeIds.has(message.id)
              ? 'body'
              : 'whole'}
          {notSent}
          onRemoveQueued={commandActions.canRemoveQueued &&
          (message.metadata['_deliveryStatus'] === 'failed' ||
            !commandActions.removingMessageIds.has(message.id))
            ? removeFromTranscript
            : undefined}
          foundSent={foundSentIds.has(message.id)}
          {noteAction}
          onEdit={allowEditing && canEdit ? handleEdit : undefined}
          onQuote={allowQuote ? handleQuote : undefined}
          onRegenerate={message.id === lastAssistantMessageId ? onRegenerate : undefined}
          {turnCommands}
          turnAnchor={isTurnOutcomeAnchor(message)}
          quoteDisabled={quotes.isFull}
          quoteDisabledDescriptionId={quotes.isFull ? quoteLimitNoteId : undefined}
          oneditingchange={(editing) => handleEditingChange(message.id, editing)}
          onRollback={onRollback ? (messageId) => (rollbackMessageId = messageId) : undefined}
          rollbackDiscarded={rollbackBoundaryIndex >= 0 &&
            (messageIndexById.get(message.id) ?? -1) >= rollbackBoundaryIndex}
          showDefaultActions={allowCopy}
          {onExpandedChange}
          streaming={isPresentingStreamingMessage}
          overrideContent={isPresentingStreamingMessage ? streamingOverrideContent : undefined}
          searchMatch={isCurrentSearchMatch}
          tabindex={-1}
          approvalStates={commandActions.approvalStates.size > 0
            ? commandActions.approvalStates
            : undefined}
          approvalResolutionInFlightIds={commandActions.approvalResolutionInFlightIds.size > 0
            ? commandActions.approvalResolutionInFlightIds
            : undefined}
          approvalReceipts={approvalReceipts.size > 0 ? approvalReceipts : undefined}
          describeApproval={adapter?.describeApproval
            ? (call, action) => adapter?.describeApproval?.(call, action)
            : undefined}
          {toolCallPresentation}
          onApprovalResolve={canResolveToolApproval ? handleApprovalResolve : undefined}
          {onInputSubmit}
          reasoning={derivedReasoning}
          entries={derivedEntries}
          notes={derivedNotes}
          steps={derivedSteps}
          suggestions={derivedSuggestions}
          reasoningExpanded={reasoningState.isExpanded(message.id)}
          onreasoning={() => reasoningState.toggle(message.id)}
          stepsExpanded={stepsState.isExpanded(message.id)}
          onsteps={() => stepsState.toggle(message.id)}
          toolCallExpanded={toolCallState.isExpanded(message.id)}
          ontoolcalltoggle={() => toolCallState.toggle(message.id)}
          toolActivityActive={progressState === 'tool' && activeTurnMessageIds.has(message.id)}
          onSuggestionSelect={handleSuggestionSelect}
          sources={message.role === 'assistant' ? sourcesByMessageId?.get(message.id) : undefined}
          claimSources={message.role === 'assistant'
            ? claimSourcesByMessageId?.get(message.id)
            : undefined}
          sourcesExpanded={sourcesState.isExpanded(message.id)}
          onsourcestoggle={() => void toggleSources(message.id)}
          turnState={resolveMessageTurnState(message, messageTurnState)}
          {turnLabels}
          {onContinueTurn}
          {onDiscardTurn}
          {onRetryTurn}
          {onRetryStep}
          onAnnounce={(text) => announcements.announce(text)}
          {onApprovalRequestAgain}
          toolCallDurations={ownToolCallPairs.length > 0
            ? toolCallDurations(ownToolCallPairs)
            : undefined}
          toolCallStartTimes={ownToolCallPairs.length > 0
            ? toolCallStartTimes(ownToolCallPairs)
            : undefined}
        >
          {#snippet actions()}
            {#if messageActions}
              {@render messageActions(rowContext)}
            {/if}
          {/snippet}
          {#snippet status()}
            {#if messageStatus}
              {@render messageStatus(rowContext)}
            {/if}
          {/snippet}
        </ChatMessage>
        {#if artifact && rowPart !== 'outcome'}
          <div class="chat-artifact-actions" role="group" aria-label="Artifact actions">
            {@render renderArtifactAction(artifact)}
          </div>
        {/if}
      {/snippet}

      {#if row}
        {@render row(rowContext, renderDefaultRow)}
      {:else}
        {@render renderDefaultRow()}
      {/if}
    {/snippet}

    {#snippet renderChatRow(renderRow: ChatRenderRow)}
      {#if renderRow.type === 'date'}
        <ChatDateSeparator
          date={renderRow.date}
          labels={{
            today: chatLabels.today,
            yesterday: chatLabels.yesterday,
            invalidDate: chatLabels.invalidDate,
            messagesFrom: chatLabels.messagesFrom,
          }}
        />
      {:else if renderRow.type === 'unread-divider'}
        <div class="chat-unread-divider" role="separator" aria-label={chatLabels.newMessagesBelow}>
          <span class="chat-unread-divider-line" aria-hidden="true"></span>
          <span class="chat-unread-divider-label">{chatLabels.newMessagesLabel}</span>
          <span class="chat-unread-divider-line" aria-hidden="true"></span>
        </div>
      {:else if renderRow.type === 'typing'}
        {@render renderTypingIndicator()}
      {:else if renderRow.type === 'tool-call-group'}
        {const artifacts = $derived(artifactsForToolCallMessages(renderRow.messages))}
        {const groupPairs = $derived(toolCallGroupPairs(renderRow.messages))}
        {const approvalMessages = $derived(actionRequiredApprovalMessages(renderRow.messages))}
        {const inputMessages = $derived(actionRequiredInputMessages(renderRow.messages))}
        {const compactApprovalMessages = $derived(
          approvalMessages.length > 1 ? approvalMessages : [],
        )}
        {const approvalIds = $derived(
          new Set(compactApprovalMessages.map((message) => message.id)),
        )}
        {const cardOwnedCallIds = $derived(
          new Set([
            ...approvalMessages.flatMap((message) =>
              message.toolCall ? [message.toolCall.id] : [],
            ),
            ...inputMessages.flatMap((message) => (message.toolCall ? [message.toolCall.id] : [])),
            ...questions.dockedQuestions.map((question) => question.toolCallId),
          ]),
        )}
        {const ordinaryPairs = $derived(
          groupPairs.filter(({ message }) => !approvalIds.has(message.id)),
        )}
        <div class="chat-tool-call-group">
          {#if ordinaryPairs.length > 0}
            <ToolCallTimeline
              messageId={renderRow.messages[0]!.id}
              activityActive={progressState === 'tool' &&
                renderRow.messages.some((message) => activeTurnMessageIds.has(message.id))}
              describeToolCall={adapter?.describeToolCall
                ? (pair) => describeToolCallSafely(pair.call, pair.result)
                : undefined}
              pairs={ordinaryPairs.map(({ pair }) => pair)}
              narration={groupNarration(renderRow.entries, ordinaryPairs)}
              {markdownNode}
              approvalStates={commandActions.approvalStates}
              durations={toolCallDurations(ordinaryPairs)}
              startTimes={toolCallStartTimes(ordinaryPairs)}
              {onRetryStep}
              labels={turnLabels}
              {cardOwnedCallIds}
              onToggle={onExpandedChange}
            />
          {/if}
          <div class="chat-approval-group-rows">
            {#if compactApprovalMessages.length > 1}
              <!-- Two or more approvals of one run wait together: Cinder's one bordered group of
                   compact rows under "2 approvals waiting", whichever message rows they came in
                   (COR-2282 A3). -->
              <ApprovalGroup
                heading={chatLabels.approvalsWaiting(compactApprovalMessages.length)}
                headingLevel={3}
              >
                {#each compactApprovalMessages as actionRequiredMessage (actionRequiredMessage.id)}
                  {@render renderMessageRow(
                    { type: 'message', message: actionRequiredMessage },
                    true,
                    'row',
                  )}
                {/each}
              </ApprovalGroup>
            {:else}
              {#each approvalMessages as actionRequiredMessage (actionRequiredMessage.id)}
                {@render renderMessageRow(
                  { type: 'message', message: actionRequiredMessage },
                  true,
                  'decision',
                )}
              {/each}
            {/if}
          </div>
          {#each inputMessages.filter((message) => !approvalIds.has(message.id)) as inputMessage (inputMessage.id)}
            {@render renderMessageRow({ type: 'message', message: inputMessage }, true)}
          {/each}
          <!-- A group stands in for its rows, so the lines a run left on them (what it will continue
               at, a child run, why an earlier attempt stopped) are shown with it. A turn that draws
               its own stop, the pill or the alert, leaves a stop line out, as a message does. -->
          {#each renderRow.messages as groupedMessage (groupedMessage.id)}
            {const turnDrawsItsStop = $derived(
              ['stopped', 'failed'].includes(
                resolveMessageTurnState(groupedMessage, messageTurnState)?.kind ?? '',
              ),
            )}
            {#each resolveMessageNotes(groupedMessage) ?? [] as groupedNote (groupedNote.id)}
              {#if !(turnDrawsItsStop && groupedNote.kind === 'stopped')}
                <NotePart note={groupedNote} action={noteAction} />
              {/if}
            {/each}
          {/each}
        </div>
        {#if artifacts.length > 0}
          <div class="chat-artifact-actions" role="group" aria-label="Artifact actions">
            {#each artifacts as artifact (artifact.id)}
              {@render renderArtifactAction(artifact)}
            {/each}
          </div>
        {/if}
      {:else if renderRow.type === 'turn-outcome'}
        {@render renderMessageRow(
          { type: 'message', message: renderRow.message },
          false,
          'decision',
          'outcome',
        )}
      {:else}
        {@render renderMessageRow(renderRow)}
      {/if}
    {/snippet}

    {#snippet connectionNotice()}
      {#if reconnectingTurn !== undefined}
        {const reconnecting = $derived(reconnectingTurn)}
        <ChatConnectionNotice
          turn={reconnecting.state}
          {turnLabels}
          busy={turnCommands.pending(reconnecting.messageId) === 'reconnect'}
          onRetry={onRetryConnection === undefined
            ? undefined
            : () =>
                void turnCommands.run('reconnect', reconnecting.messageId, reconnecting.state, () =>
                  onRetryConnection(reconnecting.messageId),
                )}
        />
      {/if}
    {/snippet}

    {#snippet emptyPromptButtons()}
      <!-- The buttons sit in EmptyState's own action group (named by `actionsLabel`), which wraps
           and starts at the title's edge: Chat draws no group, padding or alignment of its own. -->
      {#each emptyPrompts ?? [] as prompt, index (index)}
        <Button
          type="button"
          class="chat-empty-prompt"
          size="sm"
          variant="secondary"
          onclick={() => handlePromptClick(prompt)}
        >
          {prompt}
        </Button>
      {/each}
    {/snippet}

    {#key timelineResetIdentity}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        bind:this={viewport}
        id={timelineId}
        class={classNames(
          'chat-timeline',
          scrollFadeVisible &&
            (surfaceMode === 'default'
              ? 'cinder-_scroll-fade cinder-_scroll-fade-start'
              : 'chat-timeline-mask-fade'),
        )}
        role="log"
        aria-label={chatLabels.messages}
        aria-describedby={statusId}
        aria-live={isVirtualized ? 'off' : 'polite'}
        aria-relevant={isVirtualized ? undefined : 'additions'}
        data-cinder-virtualized={isVirtualized ? '' : undefined}
        data-cinder-history-restoring={isRestoringNonVirtualHistory ? '' : undefined}
        style:display={transcriptHidden ? 'none' : undefined}
        tabindex="0"
        onwheel={getHistoryRestoration().handleUserInput}
        ontouchstart={getHistoryRestoration().handleUserInput}
        onpointerdown={getHistoryRestoration().handleUserInput}
        onfocusin={handleTimelineFocusIn}
        onfocusout={handleTimelineFocusOut}
        {@attach scrollAttachment}
        {@attach getHistoryRestoration().historyAnchorScrollAttachment}
        {@attach viewportAttach}
        {@attach timelineScrollFadeAttachment}
      >
        <span class="chat-timeline-focus-label" data-label={chatLabels.messages} aria-hidden="true"
        ></span>
        {#if showHistoryTrigger}
          <ChatHistoryTrigger
            bind:this={historyTriggerRef}
            loading={historyLifecycle.isLoading}
            label={loadEarlierLabel}
            loadingLabel={loadingEarlierLabel}
            onLoad={() => void handleLoadHistory()}
          />
        {/if}

        {#if messages.length === 0 && typingIndicatorState.participantCount === 0}
          <!-- An availability state stands where the transcript is: an empty transcript then says
               nothing about the conversation, so no empty state is drawn behind it. -->
          {#if transcriptHidden}
            <!-- Nothing: the availability state is the conversation for now. -->
          {:else if empty}
            {@render empty()}
          {:else}
            <div class="chat-empty" role="status">
              <EmptyState
                kind="first-use"
                placement="page"
                headingLevel={2}
                title={emptyTitle}
                {...emptyDescription === undefined ? {} : { description: emptyDescription }}
                {...emptyPrompts && emptyPrompts.length > 0
                  ? { action: emptyPromptButtons, actionsLabel: 'Suggested prompts' }
                  : {}}
              >
                {#snippet icon()}
                  <MessageSquare />
                {/snippet}
              </EmptyState>
            </div>
          {/if}
        {:else if isVirtualized}
          <div class="chat-virtual-spacer" style={virtualizedSpacerStyle()}>
            {#each virtualRows as virtualRow (chatRenderRowKey(virtualRow.row))}
              <div
                class="chat-virtual-row"
                data-cinder-virtual-index={virtualRow.virtualItem.index}
                style={virtualizedRowStyle(virtualRow.virtualItem)}
                {@attach virtualRowAttachment(virtualRow.row)}
              >
                {@render renderChatRow(virtualRow.row)}
              </div>
            {/each}
          </div>
        {:else}
          {#each renderRows as renderRow (chatRenderRowKey(renderRow))}
            {@render renderChatRow(renderRow)}
          {/each}
        {/if}

        <!-- Per-participant typing indicator: above the bottom sentinel.
           Always in DOM regardless of message count — the aria-live region must
           exist before the first update fires so screen readers receive the
           announcement even in an empty chat. The outer wrapper is always rendered;
           the inner indicator mounts/unmounts via {#if isActive} inside the
           component to replay the entrance animation on each typing start.
           Virtualized path: sits outside the virtual spacer so it does not affect
           row measurement. The sentinel remains the last element so
           IntersectionObserver fires correctly when the typing region gains height. -->
        <ChatParticipantTyping
          typingLabel={typingIndicatorState.typingLabel}
          participantCount={participantTypingCount}
        />

        <!-- Drawn only with something in it: an empty box would take a row gap of its own, a
             band of empty space at the end of the transcript. -->
        {#if trailing || (hostQuestion && inlineHostQuestions.length > 0)}
          <div class="chat-trailing">
            {#if trailing}
              {@render trailing()}
            {/if}
            {#each inlineHostQuestions as question (question.id)}
              {@render hostQuestion?.(question, {
                docked: false,
                replyInChat: () => replyInChatToHostQuestion(question.id),
              })}
            {/each}
          </div>
        {/if}

        <!-- Bottom sentinel for IntersectionObserver -->
        <div class="chat-bottom-sentinel" aria-hidden="true" {@attach sentinelAttach}></div>
      </div>
    {/key}

    {#if placedAvailability !== undefined}
      <ChatAvailabilityState availability={placedAvailability} />
    {/if}

    <!-- Input Area with Jump Buttons -->
    <div class="chat-input-wrapper" style:display={composerHidden ? 'none' : undefined}>
      <ChatJumpControls
        showJumpButton={jumpButtonShown}
        hasNewMessageIndicator={unreadState.newMessageIndicatorVisible && !approvalReminderShown}
        unreadCount={unreadState.unreadCount}
        displayUnreadCount={unreadState.displayUnreadCount}
        hasLargeCount={unreadState.hasLargeCount}
        labels={chatLabels}
        onJumpToLatest={handleJumpToLatest}
      />

      <!-- Input Area: docked at the bottom (the composer, and the reminder and blocked row above
           it), so a toast sits above it; a centred composer is in the middle and not counted. -->
      <div
        class="chat-input-area"
        data-question-docked={dockedQuestion !== undefined || hostDocksQuestion ? '' : undefined}
        {@attach composerCentered ? undefined : dockedToBottom()}
      >
        {#if quotes.quotes.length > 0}
          <ChatQuoteChips
            quotes={quotes.quotes}
            full={quotes.isFull}
            limitNoteId={quoteLimitNoteId}
            onremove={handleRemoveQuote}
            onemptied={() => inputRef?.focus()}
          />
        {/if}
        {#if composerLead}
          <div class="chat-composer-lead">
            {@render composerLead()}
          </div>
        {/if}
        <div class="chat-composer-drawers" data-chat-composer-drawers>
          {#if approvalReminderShown}
            <ChatApprovalDrawer
              labels={chatLabels}
              draft={composerDraft.trim() !== ''}
              onreview={reviewPendingApproval}
            />
          {/if}
          {#if followUps.discarded !== undefined}
            <ChatFollowUpDiscardDrawer
              discarded={followUps.discarded}
              labels={chatLabels}
              onrestore={restoreDiscardedFollowUps}
              ondismiss={followUps.dismiss}
            />
          {/if}
          {#if followUps.items.length > 0}
            <ChatFollowUpDrawer
              id={inputId}
              items={followUps.items}
              labels={chatLabels}
              canSendNow={followUps.canSendNow}
              onsendnow={followUps.sendNow}
              onedit={editQueuedFollowUp}
              onremove={removeQueuedFollowUp}
            />
          {/if}
        </div>
        {#if dockedQuestion !== undefined && firstOpenQuestion !== undefined}
          <!-- One dock for the whole round, so focus stays on the previous or next button that was
               pressed; the dock resets its own choice when the question changes. Reply in chat
               gives back the composer, which only an open question can: on an answered one it
               puts the first open question back in its row. -->
          <ChatQuestionDock
            id={`${id}-question-dock`}
            question={dockedQuestion}
            position={dockedPosition}
            total={dockedTotal}
            onReply={() =>
              replyInChatInstead(
                (dockedQuestion.answer === undefined ? dockedQuestion : firstOpenQuestion)
                  .toolCallId,
              )}
            onNavigate={moveDock}
            labels={questionDockLabels}
          />
        {:else if dockedHostQuestion !== undefined}
          <div class="chat-host-question-dock" data-chat-question-dock="host">
            <!-- Each question mounts fresh, as the keyed inline list does. -->
            {#key dockedHostQuestion.id}
              {@render hostQuestion?.(dockedHostQuestion, {
                docked: true,
                replyInChat: () => replyInChatToHostQuestion(dockedHostQuestion.id),
              })}
            {/key}
          </div>
        {/if}
        <ChatInput
          labels={chatLabels}
          id={inputId}
          bind:this={inputRef}
          bind:value={composerDraft}
          queueNote={approvalWaiting && !sendsLive() ? chatLabels.approvalQueueNote : undefined}
          onsubmit={handleComposerSubmit}
          placeholder={composerAnswerPlaceholder ?? composerPlaceholder}
          answering={questions.composerTarget !== undefined || composerAnswering}
          hint={composerHint}
          controls={composerControls}
          header={composerHeader}
          connectionNotice={reconnectingTurn === undefined ? undefined : connectionNotice}
          disabled={streaming && (!followUpsEnabled || composerCompact)}
          paused={disabled}
          {pausedReason}
          sendDisabledReason={composerSendDisabledReason}
          sending={composerStopping}
          starting={composerStarting ?? composerWaitsForHistory}
          clearOnSubmit={clearComposerOnSubmit}
          allowFollowUp={followUpsEnabled && !composerCompact}
          liveFollowUps={sendsLive()}
          queueing={!sendsLive() && (approvalWaiting || followUps.holding)}
          compact={composerCompact}
          actions={composerActions}
          toolbar={composerToolbar}
          formattingToolbar={composerFormattingToolbar}
          status={resolvedComposerStatus ?? availabilityComposerStatus}
          {allowAttachments}
          onstop={composerStopping ? stopGenerating : undefined}
          {onComposerInput}
          {onComposerKeyDown}
          {onComposerSelectionChange}
          {onComposerBlur}
          {composerRole}
          {composerAriaExpanded}
          {composerAriaControls}
          {composerAriaActiveDescendant}
          {composerAriaAutocomplete}
          {uploadAttachment}
          {maxFileSize}
          {acceptedTypes}
          {formatAttachmentError}
          {onAttachmentAdd}
          {onAttachmentRemove}
          {onAttachmentFailure}
        />
        {#if composerFooter}
          <div class="chat-composer-footer">
            {@render composerFooter()}
          </div>
        {/if}
      </div>
    </div>

    {#if allowQuote}
      <SelectionPopover
        id={`${id}-quote-popover`}
        open={quoteSelection.open}
        position={quoteSelection.position}
        label="Quote selection"
        onDismiss={quoteSelection.dismiss}
      >
        {#snippet actions({ close })}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            label="Quote"
            disabled={quotes.isFull}
            aria-describedby={quotes.isFull ? quoteLimitNoteId : undefined}
            title={quotes.isFull
              ? `Quote limit reached (${MAX_QUOTES}). Remove a quote to add another.`
              : undefined}
            onclick={() => handleQuoteSelection(close)}
          >
            {#snippet leadingIcon()}
              <Quote class="cinder-icon-xs" />
            {/snippet}
          </Button>
        {/snippet}
      </SelectionPopover>
    {/if}

    <ChatStatusAnnouncer
      {statusId}
      messageCount={messages.length}
      announcerMessage={politeAnnouncement}
      assertiveMessage={assertiveAnnouncement}
    />

    <!-- Typing-participant live region: outside role="log" to avoid double announcement.
       (ChatStatusAnnouncer is similarly placed outside the log for the same reason.)
       Text is empty when nobody is typing, debounced for brief-burst suppression. -->
    <div class="cinder-sr-only" aria-live="polite" aria-atomic="true">
      {typingIndicatorState.announcedLabel}
    </div>
  </div>

  {#snippet panel()}
    {#if selectedArtifact}
      <ArtifactViewer
        type={selectedArtifact.type}
        content={selectedArtifact.content}
        title={selectedArtifact.title}
        {...selectedArtifact.language === undefined ? {} : { language: selectedArtifact.language }}
      />
    {/if}
  {/snippet}
</ChatArtifactLayout>

<ConfirmDialog
  open={rollbackMessageId !== null}
  title="Rollback conversation?"
  description="The dimmed transcript entries will be discarded before this message is retried."
  confirmLabel="Rollback conversation"
  destructive
  onConfirm={confirmRollback}
  onCancel={() => (rollbackMessageId = null)}
/>

<style>
  .chat-container {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    height: 100%;
    position: relative;
    background: var(--cinder-surface);
  }

  .chat-container[data-surface-mode='transparent'] {
    background: transparent;
  }

  /* Jump to latest floats over the transcript's bottom edge: its painted size and the space above
   * the composer are named here, for the button (chat-jump-controls.svelte) and for the band the
   * transcript gives up while it shows, so the one reads what the other draws. */
  .chat-container {
    --_cinder-chat-jump-size: 2rem;
    --_cinder-chat-jump-offset: var(--cinder-space-2);
  }

  /* While the button shows, the transcript ends above it: a line scrolled to the bottom edge is
   * cut there, never drawn under the button. The viewport's top and the scroll position do not
   * move, so the reader's place holds; with the button hidden there is no band. */
  .chat-container[data-jump-visible] > .chat-timeline {
    margin-block-end: calc(var(--_cinder-chat-jump-size) + var(--_cinder-chat-jump-offset));
  }

  /* ==========================================================================
   * Density tokens — intermediate contract between container and its children.
   * ONLY the container reads `data-cinder-density`; children consume the
   * custom properties below. The defaults match the historical hard-coded
   * --cinder-space values (comfortable = no visual change from before).
   * ========================================================================== */

  .chat-container {
    --cinder-chat-message-gap: var(--cinder-space-3);
    --cinder-chat-message-padding-inline: var(--cinder-space-4);
    --cinder-chat-timeline-padding: var(--cinder-space-4);
    /* Narrow-viewport tokens: tighter padding/gap at ≤480px (comfortable density). */
    --cinder-chat-narrow-padding: var(--cinder-space-3);
    --cinder-chat-narrow-gap: var(--cinder-space-2);
    --cinder-chat-reading-max-width: min(100%, var(--cinder-chat-message-max-width, 48rem));
    --cinder-chat-reading-inline-padding: max(
      var(--cinder-chat-timeline-padding),
      calc((100% - var(--cinder-chat-reading-max-width)) / 2)
    );
  }

  .chat-container[data-cinder-density='compact'] {
    --cinder-chat-message-gap: var(--cinder-space-1-5);
    --cinder-chat-message-padding-inline: var(--cinder-space-2);
    --cinder-chat-timeline-padding: var(--cinder-space-2);
    /* Narrow-viewport tokens: proportionally tighter for compact density. */
    --cinder-chat-narrow-padding: var(--cinder-space-1-5);
    --cinder-chat-narrow-gap: var(--cinder-space-1);
  }

  /* Full-window drop zone overlay */
  .chat-drop-overlay {
    position: absolute;
    inset: 0;
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in oklch, var(--cinder-accent-solid), transparent 90%);
    border: 2px dashed var(--cinder-accent-solid);
    border-radius: var(--cinder-radius-md);
    pointer-events: none;
  }

  .chat-drop-label {
    font-size: var(--_cinder-chat-text-lg, var(--cinder-text-lg));
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-accent-text);
    background: var(--cinder-surface);
    padding: var(--cinder-space-2) var(--cinder-space-4);
    border-radius: var(--cinder-radius-md);
  }

  .chat-header {
    flex-shrink: 0;
    border-bottom: 1px solid var(--cinder-border);
  }

  /* Timeline / Message Area */
  /* At phone widths the hover tray opens below the final message. Preserve space at
     the scroll boundary so Copy and Quote have room for their focus rings. Earlier
     turns can share this space with the following message. Touch rows reserve it
     themselves because their actions are always visible. */
  @media (max-width: 480px) and (hover: hover) and (pointer: fine) {
    .chat-timeline:has(
      > :global(
        .chat-message-wrapper:nth-last-child(1 of .chat-message-wrapper)
          > .chat-message-footer
          .chat-message-actions
          > *
      )
    ) {
      --_chat-trailing-actions: calc(var(--cinder-touch-target-min) + var(--cinder-space-1));
    }
  }

  .chat-timeline {
    position: relative;
    /* A stacking context of its own: a message line's z-index (chat-message.svelte) lifts its
     * hit-area overhang above the next bubble, and must never reach the jump controls, the
     * composer, or any surface outside the transcript. */
    isolation: isolate;
    flex: 1;
    overflow-y: auto;
    scroll-padding-block: var(--cinder-space-2);
    /* What is scrolled to rests clear of the fading end edge too. */
    scroll-padding-block-end: calc(var(--cinder-space-2) + var(--_chat-timeline-clear-end, 0px));
    padding: var(--cinder-chat-timeline-padding) var(--cinder-chat-reading-inline-padding);
    /* Where the end edge fades (`.chat-timeline-mask-fade`), the last row rests that far above the
     * transcript's end too, so its actions are never dimmed at rest, at its true end or at the
     * smallest scroll that clears it (`useChatAutoScroll`); 0 where nothing fades. */
    padding-block-end: calc(
      var(--cinder-chat-timeline-padding) + var(--_chat-timeline-clear-end, 0px) +
        var(--_chat-trailing-actions, 0px)
    );
    /* A header the host lays over the top of the transcript (so the transcript scrolls under it)
     * names its height here: the first row starts clear of it, and a row scrolled to rests
     * under it, never behind it. 0 when nothing is laid over. */
    --_cinder-chat-overlay-inset-start: var(--cinder-chat-overlay-inset-start, 0px);
    padding-block-start: calc(
      var(--cinder-chat-timeline-padding) + var(--_cinder-chat-overlay-inset-start)
    );
    scroll-padding-block-start: calc(
      var(--cinder-space-2) + var(--_cinder-chat-overlay-inset-start)
    );
    display: flex;
    flex-direction: column;
    /* The gap between rows, named so a row that adjusts its own spacing reads the width's value. */
    --_cinder-chat-row-gap: var(--cinder-chat-message-gap);
    gap: var(--_cinder-chat-row-gap);
  }

  /* The inner implementation is also rendered directly by package fixtures.
     Keep the clipped-scroll-region focus recipe at this rendering boundary so
     it is present before an asynchronously loaded public-wrapper stylesheet. */
  .chat-timeline:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: none;
  }

  .chat-timeline-focus-label {
    position: sticky;
    inset-block-start: calc(var(--cinder-space-2) + var(--_cinder-chat-overlay-inset-start));
    align-self: flex-start;
    z-index: 2;
    inline-size: 0;
    block-size: 0;
    min-inline-size: 0;
    min-block-size: 0;
    margin: 0;
    padding: 0;
    overflow: visible;
    font-size: 0;
    line-height: 0;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--cinder-duration-fast) var(--cinder-ease-standard);
  }

  .chat-timeline-focus-label::after {
    content: attr(data-label);
    position: absolute;
    inset-block-start: 0;
    inset-inline: 0;
    display: inline-flex;
    align-items: center;
    box-sizing: border-box;
    min-block-size: 24px;
    inline-size: 7rem;
    max-inline-size: calc(100vw - 2 * var(--cinder-chat-reading-inline-padding));
    padding: var(--cinder-space-1) var(--cinder-space-2);
    overflow: hidden;
    color: var(--cinder-accent-text);
    /* The accent tint sits on the surface, never on nothing, so the pill reads over the rows it floats above. */
    background: color-mix(in oklch, var(--cinder-accent-solid) 12%, var(--cinder-surface));
    border: 1px solid var(--cinder-accent-solid);
    border-radius: var(--cinder-radius-full);
    font-size: var(--cinder-text-xs);
    line-height: 1;
    white-space: nowrap;
  }

  .chat-timeline:focus-visible .chat-timeline-focus-label {
    opacity: 1;
  }

  @media (forced-colors: active) {
    .chat-timeline-focus-label::after {
      color: CanvasText;
      background: Canvas;
      border-color: ButtonText;
    }
  }

  .chat-timeline[data-cinder-history-restoring] {
    /* Chat owns prepend restoration while this marker is present. Native
       anchoring would otherwise apply a second offset as measurements settle. */
    overflow-anchor: none;
  }

  .chat-timeline[data-cinder-virtualized] {
    display: block;
    overflow-anchor: none;
  }

  .chat-timeline[data-cinder-virtualized] > :global(.chat-history-trigger) {
    margin-block-end: var(--cinder-chat-message-gap);
  }

  .chat-virtual-spacer {
    flex-shrink: 0;
  }

  .chat-virtual-row {
    box-sizing: border-box;
    width: 100%;
    padding-block-end: var(--cinder-chat-message-gap);
  }

  /* The spacer's size and each row's offset are written inline and never transition. Cinder's
   * reduced-motion rule once gave every element a 0.01ms `transition-duration` (it is 0s since
   * COR-3505) and left `transition-property` at `all`, so a row whose offset changed still reported its old position
   * until the next frame; the anchoring after a source list opens above the viewport read no drift
   * and the visible message jumped (COR-2259). Cinder's VirtualList does the same (COR-1535). */
  .chat-virtual-spacer,
  .chat-virtual-row {
    transition-property: none;
  }

  /* For the same reason, neither does the transcript's own box, nor a step row whose spacing
   * depends on what follows it. Both are sizes the transcript is rested by. Under reduced motion
   * the band Jump to latest floats in was still laid out for a frame after the control had gone,
   * and a collapsed step row took its spacing above an answer (below) a frame or two after the
   * answer's first chunk was drawn: the transcript was rested for the row as it had been, then
   * again for the row as it is, and a reply that had just started streaming stepped back by the
   * difference (COR-2725). None of the three has a transition of its own to lose. */
  .chat-timeline,
  .chat-tool-call-group > :global(.chat-tool-call-timeline),
  .chat-tool-call-group > :global(.chat-tool-call-timeline) :global(.chat-tool-call-toggle) {
    transition-property: none;
  }

  /* The shared transcript ground separates assistant bubbles (--cinder-surface)
   * from the page-level background. Light mode keeps the inset well. Dark mode
   * drops to the canvas (COR-2287): code headers, table headers and the Sources
   * count paint --cinder-surface-inset, and on an inset ground they vanished. On
   * the neutral dark ladder the canvas (14.5%) sits under the bubbles (18.5%)
   * and those inset bands (21%), so each steps up from the ground. Only applied
   * in default surfaceMode; embedded contexts using surfaceMode="transparent"
   * inherit their host's background. */
  .chat-container[data-surface-mode='default'] {
    --_cinder-chat-shared-surface: var(--cinder-surface-canvas);
    background: var(--_cinder-chat-shared-surface);
  }

  .chat-container[data-surface-mode='default'] .chat-timeline {
    background: var(--_cinder-chat-shared-surface);
  }

  .chat-container[data-surface-mode='default'] > :global(.chat-availability) {
    background: var(--_cinder-chat-shared-surface);
  }

  /* Availability and the composer occupy the same bounded reading measure. The surrounding
     container keeps the quiet canvas surface, so the old full-width white composer strip cannot
     split loading states from the transcript. */
  .chat-container[data-surface-mode='default'] > :global(.chat-availability),
  .chat-container[data-surface-mode='default'] .chat-input-wrapper {
    inline-size: min(calc(100% - 2rem), var(--cinder-chat-message-max-width, 48rem));
    align-self: center;
  }

  /* The bounded measure above is already the column the transcript and the composer stand on, so
   * the loading skeleton and the slow notice add no inline padding of their own beyond a phone's
   * (below 481px they take the whole width and the narrow padding, as the composer does): their
   * first letters stand on the column's edge, not one more inset in (V2, COR-2728). */
  @container (min-width: 481px) {
    .chat-container[data-surface-mode='default'] > :global(.chat-availability) {
      padding-inline: 0;
    }
  }

  /* Scroll-fade color must match the background set immediately above — the
   * fade is an opaque overlay, never a mask (see @lostgradient/cinder's
   * _scroll-fade.css). Scoped to the same [data-surface-mode='default']
   * selector so surfaceMode="transparent" (no owned background above) never
   * gets a var with no correct value to resolve to; the JS attachment is
   * also gated off entirely in that mode (see timelineScrollFadeAttachment). */
  .chat-container[data-surface-mode='default'] .chat-timeline.cinder-_scroll-fade {
    --_cinder-scroll-fade-color: var(--_cinder-chat-shared-surface);
  }

  /* A transparent surface paints no background, so it has no colour an opaque overlay could fade
   * toward; it masks instead. The mask is right here, where the overlay's rule against masks is not
   * at stake: the timeline paints nothing of its own, so the faded content shows the host's own
   * background behind it, whatever that is. An edge fades only while there is content past it (the
   * `data-cinder-overflows` attributes `overflowFadeEdges` sets), so a transcript at its end never
   * dims its last message (COR-2327). Short of its true end the fade is drawn, so the transcript
   * rests with its last row above it: `useChatAutoScroll` rests it at the smallest scroll that
   * clears the last row, when a message arrives and whenever its box or a row changes size (a
   * notice in the composer, a keyboard, a smaller window, a panel that sizes itself late). */
  .chat-timeline-mask-fade {
    --_chat-timeline-fade-size: var(--cinder-space-6);
    --_chat-timeline-clear-end: var(--_chat-timeline-fade-size);
    /* The start edge is the transcript's top edge as the person sees it: with a header laid over the
     * transcript (`--cinder-chat-overlay-inset-start`) that is the header's bottom edge, where a
     * scrolled message would otherwise meet the header in a flat line, and the fade begins there.
     * It is as long as the timeline's own top padding, so the first row at rest, which stands that
     * far under the header, is never dimmed (the end edge keeps the full size). */
    --_chat-timeline-fade-start-size: var(--cinder-chat-timeline-padding);
    --_chat-timeline-fade-top: var(--_cinder-chat-overlay-inset-start, 0px);
    --_chat-timeline-fade-start: 0px;
    --_chat-timeline-fade-end: 0px;

    /* Under the header the content stays (it shows through the header's ground); at the header's
     * bottom edge the mask drops to nothing and rises over the start size. With no header the top is
     * 0 and this is the plain transparent-to-black fade. */
    mask-image: linear-gradient(
      to bottom,
      black var(--_chat-timeline-fade-top),
      transparent var(--_chat-timeline-fade-top),
      black calc(var(--_chat-timeline-fade-top) + var(--_chat-timeline-fade-start)),
      black calc(100% - var(--_chat-timeline-fade-end)),
      transparent
    );
  }

  .chat-timeline-mask-fade[data-cinder-overflows-start] {
    --_chat-timeline-fade-start: var(--_chat-timeline-fade-start-size);
  }

  .chat-timeline-mask-fade[data-cinder-overflows] {
    --_chat-timeline-fade-end: var(--_chat-timeline-fade-size);
  }

  /* Reduced transparency and forced colours keep a plain edge rather than a dimmed one. */
  @media (prefers-reduced-transparency: reduce), (forced-colors: active) {
    .chat-timeline-mask-fade {
      mask-image: none;
    }
  }

  /* Prevent non-last messages from being scroll anchors */
  .chat-timeline > :not(:last-child) {
    overflow-anchor: none;
  }

  .chat-artifact-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-1);
    max-inline-size: min(100%, var(--cinder-chat-message-max-width, 48rem));
  }

  .chat-artifact-action {
    display: inline-flex;
    align-items: center;
    max-inline-size: min(100%, 24rem);
    position: relative;
    min-block-size: 2rem;
    padding: 0 var(--cinder-space-2);
    color: var(--cinder-text-default);
    background: var(--cinder-surface-raised);
    border: 1px solid var(--cinder-border-control);
    border-radius: var(--cinder-radius-sm);
    cursor: pointer;
    font: inherit;
    font-size: var(--_cinder-chat-text-xs, var(--cinder-text-xs));
    text-align: start;
  }

  /* The painted action stays compact; its 44px hit area is a pseudo-element that takes no layout. */
  .chat-artifact-action::after {
    content: '';
    position: absolute;
    inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));
    inset-inline: 0;
  }

  .chat-artifact-action__label {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (hover: hover) {
    .chat-artifact-action:hover {
      background: var(--cinder-surface-hover);
      border-color: var(--cinder-border-control);
    }
  }

  .chat-artifact-action:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width)
      var(--_cinder-chat-artifact-action-ring, var(--cinder-ring-color));
  }

  @media (forced-colors: active) {
    .chat-artifact-action:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
    }
  }

  /* Empty State */
  .chat-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--cinder-space-4);
    text-align: center;
    color: var(--cinder-text-muted);
  }

  /* Unread Divider */
  .chat-unread-divider {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-3);
    padding: var(--cinder-space-2) 0;
  }

  .chat-unread-divider-line {
    flex: 1;
    height: 1px;
    background: var(--cinder-accent-solid);
  }

  .chat-unread-divider-label {
    display: inline-flex;
    align-items: center;
    padding: var(--cinder-space-0-5) var(--cinder-space-2);
    font-size: var(--_cinder-chat-text-xs, var(--cinder-text-xs));
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-accent-text);
    background: color-mix(in oklch, var(--cinder-accent-solid), transparent 92%);
    border-radius: var(--cinder-radius-full);
  }

  /* The host's last item of the transcript, held to the same measure as a message. */
  .chat-trailing {
    inline-size: min(100%, var(--cinder-chat-message-max-width, 48rem));
    min-inline-size: 0;
  }

  /* Bottom Sentinel (invisible). It is not a row, so it takes back the row gap before it: that
   * gap stood under the last row as a band of empty space above the composer. */
  .chat-bottom-sentinel {
    height: 1px;
    flex-shrink: 0;
    margin-block-start: calc(-1 * var(--_cinder-chat-row-gap));
  }

  /* Typing Indicator */
  .chat-typing-indicator {
    display: flex;
    align-items: center;
    /* The dots are as far apart as they are wide, so they read as three marks and not one
     * smudge, and the row stands a full step clear of the text above it. */
    gap: 0.375rem;
    /* Quiet and inline: no bubble, on the same edge as the assistant's text above it. */
    padding: var(--cinder-space-2) 0 var(--cinder-space-1);
    max-width: max-content;
    animation: typing-indicator-enter var(--cinder-duration-base) var(--cinder-ease-decelerate);
  }

  @keyframes typing-indicator-enter {
    from {
      opacity: 0;
      transform: translateY(0.5rem);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .chat-typing-status {
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    color: var(--cinder-text-muted);
    /* A host's status may be a whole sentence, so it is upright like its other text. It may hold a
     * name with no space in it that is wider than the transcript. */
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* Drawn in the body text colour and never fainter than 55%: at rest a dot is then at least
   * 4:1 against the page in both themes. The muted colour at 40% fell under 3:1 on dark. */
  .chat-typing-dot {
    width: 0.375rem;
    height: 0.375rem;
    background: var(--cinder-text-default);
    border-radius: var(--cinder-radius-full);
    animation: typing-bounce 1.4s ease-in-out infinite;
  }

  .chat-typing-dot:nth-child(1) {
    animation-delay: 0s;
  }

  .chat-typing-dot:nth-child(2) {
    animation-delay: 0.2s;
  }

  .chat-typing-dot:nth-child(3) {
    animation-delay: 0.4s;
  }

  @keyframes typing-bounce {
    0%,
    60%,
    100% {
      opacity: 0.55;
      transform: translateY(0);
    }
    30% {
      opacity: 1;
      transform: translateY(-0.25rem);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .chat-typing-dot {
      animation: typing-pulse 1.4s ease-in-out infinite;
    }

    @keyframes typing-pulse {
      0%,
      100% {
        opacity: 0.55;
      }
      50% {
        opacity: 1;
      }
    }

    /* Disable entrance animations for reduced motion */
    .chat-typing-indicator {
      animation: none;
    }
  }

  /* Input Wrapper - positions jump buttons relative to input */
  .chat-input-wrapper {
    position: relative;
    flex-shrink: 0;
    inline-size: calc(100% - 2rem);
    max-inline-size: var(--cinder-chat-reading-max-width);
    margin-inline: auto;
  }

  @container (min-width: 481px) {
    .chat-input-wrapper {
      inline-size: calc(100% - 2rem);
      max-inline-size: var(--cinder-chat-message-max-width, 48rem);
    }
  }

  /* Centered placement: with nothing said yet, the empty state, the composer and the footer under
     it are one block in the middle of the surface instead of a composer docked at the bottom. */
  .chat-container[data-composer-placement='centered'] {
    justify-content: safe center;
    overflow-y: auto;
  }

  .chat-container[data-composer-placement='centered'] .chat-timeline {
    flex: 0 0 auto;
    overflow: visible;
    gap: 0;
    padding-block-end: 0;
  }

  .chat-container[data-composer-placement='centered'] .chat-input-wrapper {
    align-self: center;
    inline-size: calc(100% - 2rem);
    max-inline-size: 52rem;
  }

  @container (max-width: 64rem) {
    .chat-input-wrapper,
    .chat-container[data-composer-placement='centered'] .chat-input-wrapper {
      inline-size: calc(100% - 2rem);
    }
  }

  /* A narrow conversation, however wide the screen (a tablet's pane beside the list), gives the
     composer the transcript's own inset: the wrapper takes the whole width and the input area's
     narrow padding matches the timeline's, so the two share one left edge (COR-2327 B4). */
  @container (max-width: 480px) {
    .chat-input-wrapper,
    .chat-container[data-composer-placement='centered'] .chat-input-wrapper,
    .chat-container[data-surface-mode='default'] .chat-input-wrapper,
    .chat-container[data-surface-mode='default'] > :global(.chat-availability) {
      inline-size: 100%;
    }
  }

  .chat-composer-footer {
    margin-block-start: var(--cinder-space-4);
  }

  .chat-tool-call-group {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    inline-size: 100%;
    max-inline-size: var(--cinder-chat-message-max-width, 48rem);
    min-inline-size: 0;
  }

  /* A source marker reaches 10px below its 24px face on touch. The ordinary narrow row gap is
   * 8px, leaving a two-pixel overlap with the following step disclosure's 44px target. Reserve
   * the next spacing token only at this adjacent source-to-step boundary so either control keeps
   * its own upper and lower tap lane. */
  :global(.chat-message-wrapper:has(.chat-message-sources, .chat-message-line-sources))
    + .chat-tool-call-group {
    margin-block-start: var(--cinder-space-1);
  }

  /* An empty approval slot can be followed inside the same group by a message-details control.
   * Reserve this coarse-pointer boundary only; regular answer rows have no such sibling. */
  @media (any-pointer: coarse) {
    .chat-tool-call-group > .chat-approval-group-rows:empty + :global(.chat-message-wrapper) {
      margin-block-start: var(--cinder-space-1);
    }
  }

  /* The answer under a collapsed step row stands as far from the row's text as a message's own
   * text stands from the time under it, measured between the letters (R06, owner decision of
   * 2026-11-13), at every width. Between the baseline of the message's last line and the capitals
   * of its time stand the line's gap and pull, and the part of the line's height above the
   * time's capitals, half of what the height leaves round them. The answer's first line has the
   * same air above its capitals as the message's last line has below its baseline, so the two
   * cancel; the step row's own air below its last baseline is taken off its toggle (the browser
   * puts a baseline on a whole pixel, so that air is a whole number of pixels: half the leading
   * round the capitals, rounded down), and the gap to the answer is these terms less the row gap
   * the timeline puts between rows. The timeline takes the time's size for this one gap, so
   * `1cap` in it is the time's capitals. Only a collapsed row with nothing after it in its group
   * is spaced this way, and only above an assistant's text: an open row ends in a step's own box,
   * not in the row's text, and the notice that ends a stopped turn is a box with no leading above
   * its first ink, and the next person's message a bubble, so those keep the row gap. */
  .chat-tool-call-group:has(
      + :global(.chat-message-wrapper[data-role='assistant']:not([data-section='outcome']))
    )
    > :global(.chat-tool-call-timeline):has(
      :global(details:not([open]) > .chat-tool-call-toggle)
    ):has(+ .chat-approval-group-rows:empty:last-child)
    :global(.chat-tool-call-toggle) {
    margin-block-end: calc(round(down, (1lh - 1cap) / 2, 1px) * -1);
  }

  .chat-tool-call-group:has(
      + :global(.chat-message-wrapper[data-role='assistant']:not([data-section='outcome']))
    )
    > :global(.chat-tool-call-timeline):has(
      :global(details:not([open]) > .chat-tool-call-toggle)
    ):has(+ .chat-approval-group-rows:empty:last-child) {
    font-size: var(--_cinder-chat-text-xs, var(--cinder-text-xs));
    margin-block-end: calc(
      var(--_cinder-chat-line-gap, var(--cinder-space-1)) +
        var(--_cinder-chat-line-pull, calc(var(--cinder-space-1) * -1.5)) +
        (var(--_cinder-chat-line-block-size, 1.5rem) - 1cap) / 2 - var(--_cinder-chat-row-gap)
    );
  }

  .chat-approval-group-rows {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-inline-size: 0;
  }

  /* The band a step group keeps under itself stands it apart from the answer. An approval card in
   * the same group is the step's own decision, not the answer, so the card follows the step at the
   * group's gap: the band read as empty space between a waiting step and its card. */
  .chat-tool-call-group
    > :global(.chat-tool-call-timeline):has(+ .chat-approval-group-rows:not(:empty)) {
    padding-block-end: 0;
  }

  /* A group with no approval cards leaves no empty row at its end: the gap between its children
   * would otherwise stand under the step row as a band no one can see. */
  .chat-approval-group-rows:empty {
    display: none;
  }

  .chat-approval-group-rows :global(.chat-message-wrapper) {
    inline-size: 100%;
    max-inline-size: 100%;
  }

  /* A decision row has no message actions of its own. On a coarse pointer the message reserves a
   * touch-target row under any bubble whose footer holds actions, which left two batch cards
   * 36 to 40px apart: the rows of one batch sit a space apart and draw no footer. The doubled class
   * outranks the message's own reserve whichever stylesheet loads last. */
  .chat-approval-group-rows :global(.chat-message-wrapper.chat-message-wrapper) {
    margin-block-end: 0;
  }

  .chat-approval-group-rows :global(.chat-message-wrapper .chat-message-footer) {
    display: none;
  }

  /* What stood between two cards besides the gap: each bubble's own block padding (8px above and
   * below) and the message's empty actions line (a 24px minimum, drawn even when it holds nothing
   * because a decision row has no time or actions). With both gone the cards sit exactly one
   * group gap apart. */
  .chat-approval-group-rows :global(.chat-message-wrapper .chat-message) {
    padding-block: 0;
  }

  .chat-approval-group-rows :global(.chat-message-wrapper .chat-message-line),
  .chat-approval-group-rows :global(.chat-message-wrapper .chat-message-notes) {
    display: none;
  }

  /* The host's note above the composer, such as where a new chat was started from. */
  .chat-composer-lead {
    margin-block-end: var(--cinder-space-2);
  }

  /* Input Area */
  .chat-input-area {
    flex-shrink: 0;
    box-sizing: border-box;
    inline-size: 100%;
    padding: var(--cinder-chat-timeline-padding) 0;
    /* On a phone with a home indicator the composer keeps clear of it: the area's own bottom
       padding grows by the safe-area inset, which is 0 wherever the page has none. */
    padding-block-end: calc(
      var(--cinder-chat-timeline-padding) +
        var(--_cinder-chat-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))
    );
    background: var(--cinder-surface);
  }

  .chat-container[data-surface-mode='default'] .chat-input-area {
    background: var(--_cinder-chat-shared-surface);
  }

  .chat-container[data-surface-mode='transparent'] .chat-input-area {
    background: transparent;
  }

  .chat-input-area > :global(.chat-input-shell),
  .chat-input-area > .chat-composer-lead,
  .chat-composer-drawers > :global(.chat-follow-up-drawer),
  .chat-composer-drawers > :global(.chat-follow-up-discard),
  .chat-input-area > :global(.chat-question-dock),
  .chat-input-area > .chat-host-question-dock,
  .chat-input-area > .chat-composer-footer {
    max-inline-size: 100%;
    margin-inline: auto;
  }

  /* A docked question takes the composer's place. The composer stays mounted, so a draft and its
     attachments survive, and comes back when the question is answered or replied to in chat. */
  .chat-input-area[data-question-docked] > :global(.chat-input-shell) {
    display: none;
  }

  .chat-host-question-dock {
    box-sizing: border-box;
    inline-size: 100%;
    min-inline-size: 0;
    max-block-size: min(100%, 80dvh);
    overflow-y: auto;
  }

  /* A host's docked question follows the transcript at one ordinary message gap, at every width,
     instead of waiting at the bottom of the surface behind an empty band: the transcript takes its
     content's height (and still scrolls once the dock leaves it less room), and what is left over
     falls below the dock. While the transcript does not scroll, nothing reserves room after its
     last row: no end padding, no end fade, and no gap before the empty trailing wrapper or the
     sentinel; the input area's top padding supplies the one gap. */
  .chat-container:has(.chat-host-question-dock) > .chat-timeline {
    flex: 0 1 auto;
  }

  .chat-container:has(.chat-host-question-dock)
    > .chat-timeline:not([data-cinder-overflows])
    > .chat-trailing:empty {
    display: none;
  }

  .chat-container:has(.chat-host-question-dock) > .chat-timeline:not([data-cinder-overflows]) {
    --_chat-timeline-clear-end: 0px;
    padding-block-end: 0;
  }

  .chat-input-area[data-question-docked] {
    padding-block-start: var(--cinder-chat-message-gap);
  }

  @container (max-width: 480px) {
    .chat-input-area[data-question-docked] {
      padding-block-start: var(--cinder-chat-narrow-gap);
    }
  }

  .chat-composer-drawers {
    display: contents;
  }

  /* A narrow conversation with a host's question docked: the dock takes most of the screen, so the
     transcript keeps a short end fade, and its last message rests whole above the dock rather
     than under the header. */
  @container (max-width: 480px) {
    .chat-container:has(.chat-host-question-dock) .chat-timeline-mask-fade {
      --_chat-timeline-fade-size: var(--cinder-space-2);
    }
  }

  @container (max-width: 480px) {
    .chat-input-area:has(> .chat-composer-drawers > :global(:nth-child(2))) {
      display: flex;
      flex-direction: column;
      max-block-size: 40dvh;
      overflow-y: auto;
    }

    .chat-input-area:has(> .chat-composer-drawers > :global(:nth-child(2)))
      > :global(:not(.chat-composer-drawers)) {
      flex-shrink: 0;
    }

    .chat-input-area:has(> .chat-composer-drawers > :global(:nth-child(2)))
      > :global(.chat-input-shell) {
      inline-size: 100%;
    }

    .chat-composer-drawers:has(> :global(:nth-child(2))) {
      display: block;
      flex: 0 1 auto;
      min-block-size: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      scroll-padding-block: var(--cinder-space-1);
    }

    .chat-composer-drawers:has(> :global(:nth-child(2))) :global(.chat-follow-up-drawer-list) {
      max-block-size: none;
      overflow-y: visible;
    }
  }

  /* Responsive adjustments: tighten padding at narrow widths.
     Uses --cinder-chat-narrow-* tokens so each density gets an appropriate
     reduced value (comfortable → space-3/space-2; compact → space-1-5/space-1). */
  @container (max-width: 480px) {
    /* The start fade is as long as the timeline's top padding here too. */
    .chat-timeline-mask-fade {
      --_chat-timeline-fade-start-size: var(--cinder-chat-narrow-padding);
    }

    /* A phone keeps a short end fade, as it does with a question docked: the room kept clear of a
     * 24px fade stood empty under the last row at the transcript's end, where no fade is drawn. */
    .chat-timeline-mask-fade.chat-timeline-mask-fade {
      --_chat-timeline-fade-size: var(--cinder-space-2);
    }

    .chat-timeline {
      padding: var(--cinder-chat-narrow-padding);
      padding-block-start: calc(
        var(--cinder-chat-narrow-padding) + var(--_cinder-chat-overlay-inset-start)
      );
      padding-block-end: calc(
        var(--cinder-chat-narrow-padding) + var(--_chat-timeline-clear-end, 0px) +
          var(--_chat-trailing-actions, 0px)
      );
      --_cinder-chat-row-gap: var(--cinder-chat-narrow-gap);
    }

    .chat-input-area {
      padding-inline: var(--cinder-chat-narrow-padding);
      padding-block-start: var(--cinder-chat-narrow-padding);
      padding-block-end: calc(
        var(--cinder-chat-narrow-padding) +
          var(--_cinder-chat-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))
      );
    }
  }

  /* At high text zoom, keep both gutters proportional to the space left for words. */
  @container (width < 13rem) {
    .chat-timeline,
    .chat-input-area {
      padding-inline: min(var(--cinder-chat-narrow-padding), 4%);
    }
  }

  /* ==========================================================================
   * Variant — flat: remove bubble backgrounds; role is communicated via
   * alignment and role label only. Text renders on the shared transcript
   * ground (--cinder-surface-inset in light mode, --cinder-surface-canvas in
   * dark mode, the timeline background in default surfaceMode), which meets
   * WCAG AA for --cinder-text-default. The `:global()` reach is required because bubble CSS
   * lives in chat-message.svelte (a child component).
   * ========================================================================== */

  /* Strip user bubble background + distinctive border radius */
  .chat-container[data-cinder-variant='flat']
    :global(.chat-message-wrapper[data-role='user'] .chat-message) {
    background: transparent;
    border-radius: var(--cinder-radius-lg);
  }

  /* Strip assistant bubble background + border + shadow */
  .chat-container[data-cinder-variant='flat']
    :global(.chat-message-wrapper[data-role='assistant'] .chat-message) {
    background: transparent;
    border: none;
    box-shadow: none;
    border-radius: var(--cinder-radius-lg);
  }

  /* In flat mode, the user header must flow in-document (not absolutely
     positioned) so the role label appears above the message content.
     The label itself is un-clipped below so it reads as visible text. */
  .chat-container[data-cinder-variant='flat']
    :global(.chat-message-wrapper[data-role='user'] .chat-message-header) {
    position: static;
    inset: unset;
  }

  /* Un-hide the role label for user messages: in bubble mode alignment
     communicates role; in flat mode there is no colored background, so the
     label is the primary visible role signal. */
  .chat-container[data-cinder-variant='flat']
    :global(.chat-message-wrapper[data-role='user'] .chat-message-role) {
    position: static;
    width: auto;
    height: auto;
    padding: 0;
    margin: 0;
    overflow: visible;
    clip: auto;
    white-space: normal;
  }
</style>
