<script lang="ts">
  /**
   * The conversation: the session's title and agent once, the approvals the run is waiting on, and
   * `@lostgradient/chat`'s surface over the session's controller (`chat-session.svelte.ts`). The
   * controller owns what is sent and when, so a message typed while the run is going is a
   * follow-up and a decision on an approval continues the run. A question the run is waiting on a
   * person to answer is shown above the transcript, and the next message answers it; when it waits
   * on several, the first without an answer is shown, and each message answers the next.
   *
   * What a person may attach comes from the selected agent's model (`bureau.agents.list`'s `media`):
   * the file picker is on for an agent whose model takes media and off for one that names no model,
   * and off while a run streams or waits on the person's answer, because a follow-up and an answer
   * carry text only. Files upload as they are attached (`../../lib/chat-attachments.ts`), and the
   * assets a row carries, returned by the agent or attached by the person, are shown under it.
   *
   * Quoting is on (`capabilities.quote`): a reader selects part of an agent's reply, or uses its Quote
   * message action, and the quotes go out as Markdown block quotes ahead of the typed text, as part
   * of the message itself, so the controller sends them like any other text.
   *
   * An agent's reply offers its details (`reply-details.svelte`): why it ran on its model and what the
   * model saw, from `bureau.tasks.inspect`, and the tokens its run used when this page watched the
   * run end. A reply the Bureau did not name as a step of a run has none.
   *
   * A session has a model picker in the composer (`model-picker.svelte`), and the final agent
   * message of each completed turn offers Branch from here (`branch-points.ts`), which opens a new
   * session that continues from that reply. A branch's header says where it came from
   * (`branch-origin.svelte`). The header's More menu (`chat-more-menu.svelte`) renames, branches,
   * exports and deletes the chat. A message the person sent offers Branch and Copy, and Branch
   * (`edit-fork.ts` finds where) opens a branch from just before it, where the person types again.
   * A chat deleted while its page is open closes the composer and says so, with a way back to the
   * list: the Bureau would start it again if it were sent to.
   *
   * A new chat (`isNew`, at `/chats/new`) has no session yet. The client names the thread, the agent
   * is chosen from the pill in the composer, the transcript's place shows the agent's avatar and a
   * greeting that is the page's only title (`new-chat-welcome.svelte`), the composer sits under it
   * in the middle of the page (`composerPlacement="centered"`), under the composer are the prompts
   * the agent suggests and the other agents (`new-chat-choices.svelte`; a prompt fills the composer
   * and sends nothing), and the first message starts the run. Home's Start a chat hands it a message, which is sent as that first message
   * (`new-chat-handoff.ts`). When the run has started
   * the address becomes `/chats/:chat` by replacing the history entry, with this page kept
   * mounted (`router.navigate`'s `keep`), and the agent is fixed from then on.
   */
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps/app-bridge';

  import {
    Alert,
    Badge,
    Banner,
    Button,
    Chip,
    CodeBlock,
    ConfirmDialog,
    countPatchChanges,
    EmptyState,
    Link,
    PageHeader,
    RotateCcw,
    Select,
    SourceDiffViewer,
    Stack,
    ToolCallPanel,
    VisuallyHidden,
    type ApprovalOperation,
    type ApprovalResolution,
  } from '@lostgradient/cinder';
  import {
    approvalPlacementReleased,
    approvalPlacementRested,
    approvalPlacementShift,
    Chat,
    CHAT_OVERLAY_INSET_START_PROPERTY,
    ChatBranchAction,
    ChatComposerSettings,
    ChatContextMeter,
    ChatMessageAssets,
    ChatQuestion,
    CINDER_NOTES_METADATA_KEY,
    classifyQuestion,
    createConversationHistory,
    DEFAULT_TURN_LABELS,
    downloadTranscript,
    hasTranscriptText,
    holdApprovalPlacement,
    McpApp,
    resolveMessageNotes,
    resolveTurnOutcome,
    turnStateOf as turnStateFromOutcome,
    type ChatApprovalDetails,
    type ChatAvailability,
    type ChatRowContext,
    type ChatToolApprovalResolution,
    type ChatTurnLabels,
    type ChatTurnState,
    type QuestionKind,
    type MessageNoteInfo,
    type Message,
    type ToolApprovalAppearance,
    type ToolCall,
    type ToolCallHost,
    type ToolCallHostFacts,
    type ToolCallPair,
    type ToolCallPresentation,
    type ToolResult,
  } from '@lostgradient/chat';
  import { parseStepRowIdentifier } from '@lostgradient/operative/message-identifiers';
  import { ChevronDown, Workflow } from '@lucide/svelte';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';

  import { useChatReadiness } from '~/src/application/chat-readiness.svelte.ts';
  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { agentNeedsProvider, CHAT_READINESS_PATHS } from '~/src/application/first-run.ts';
  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import { usePageDetails, usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import { showToast } from '~/src/application/toast-host.svelte';
  import { getConnection } from '~/src/application/connection.svelte.ts';
  import { useBureauEventsLive } from '~/src/application/live-polling.svelte.ts';
  import { browserWorkspaceStorage } from '~/src/application/workspace-lifetime.ts';
  import {
    forkContext,
    forkRefusalReason,
    getAgentModels,
    getContext,
    getContextWindow,
    listAgents,
    steerContext,
    wireCodeOf,
    type Effort,
    type PermissionMode,
  } from '~/src/lib/bureau-client.ts';
  import {
    attachmentSettings,
    chatAttachmentErrorMessage,
    createAttachmentUpload,
  } from '~/src/lib/chat-attachments.ts';
  import {
    enableAgent,
    getAgentCatalog,
    getAgentDefinition,
    listAgentDefinitions,
    codexSetupNeeded,
    unavailableHereText,
  } from '~/src/lib/agent-definitions.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { agentPath } from '~/src/lib/agent-paths.ts';
  import { approvalRisk } from '~/src/lib/approval-risk.ts';
  import { chatCodeHighlighter } from '~/src/lib/code-highlighter.ts';
  import { getPlugins } from '~/src/lib/host-plugins.ts';
  import { getProviders } from '~/src/lib/host-providers.ts';
  import { answerUndoMilliseconds } from '~/src/lib/answer-undo.ts';
  import { uploadAsset } from '~/src/lib/bureau-assets.ts';
  import { shortDate } from '~/src/lib/format/clock.ts';
  import { chatSessionPath } from '~/src/lib/identifier-paths.ts';
  import { NEW_CHAT_FROM_WORKFLOWS } from '~/src/lib/new-chat-address.ts';
  import { createPendingCommandKey } from '~/src/lib/pending-command-key.ts';
  import { isRunning, listAllTasks, listTasks, type TaskView } from '~/src/lib/bureau-tasks.ts';
  import { CHATGPT_RUN_FAILURE, chatgptRunFailure } from '~/src/lib/chatgpt-run-failure.ts';
  import { getChatgptConnection, openChatgptSignIn } from '~/src/lib/host-chatgpt.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { readMcpHostContext } from '~/src/lib/mcp-host-context.ts';
  import {
    chatToolsOf,
    getPanels,
    loadPluginApp,
    pluginToolCaller,
  } from '~/src/lib/host-panels.ts';
  import {
    approvalQuestion,
    declaredSummary,
    policyReasonOf,
    reasonSaysAlways,
  } from '~/src/lib/tool-text.ts';
  import {
    expiredAt,
    getBureauReview,
    listBureauReviews,
    resolveBureauReview,
  } from '~/src/lib/bureau-reviews.ts';
  import InlineMarkdown from '~/src/lib/inline-markdown.svelte';
  import { invalidateReviewQueries } from '~/src/lib/review-queries.ts';
  import { getPrincipalStore, hasPrincipalStore } from '~/src/lib/scopes.svelte.ts';
  import { failureExplanationPath, router } from '~/src/lib/router.svelte.ts';
  import { shortcuts } from '~/src/lib/shortcuts.ts';
  import { useMinuteClock } from '~/src/routes/home/home-clock.svelte.ts';
  import { modelInUse } from './agent-model.ts';
  import { createApprovalPlacement } from './approval-placement.ts';
  import BranchOrigin from './branch-origin.svelte';
  import { branchPointIds } from './branch-points.ts';
  import { choiceButtons, pickChoice } from '~/src/routes/reviews/choice-buttons.ts';
  import { fileChangeStep, inboxKey } from '~/src/routes/reviews/review-items.ts';
  import { setChatArchived } from './chat-archive.ts';
  import ChatDetails from './chat-details.svelte';
  import { approvalHoldsChat } from './chat-waiting.ts';
  import { panelResultText } from './tool-call-panel-result.ts';
  import ChatMoreMenu from './chat-more-menu.svelte';
  import { examplePrompts } from './new-chat.ts';
  import { takeFirstMessage } from './new-chat-handoff.ts';
  import AgentSelect from './agent-select.svelte';
  import { contextMeterLabels, contextReportOf, contextTotalOf } from './context-report.ts';
  import SettingSelect from './setting-select.svelte';
  import RestartDialog from '~/src/application/restart/restart-dialog.svelte';
  import { RestartFlow } from '~/src/application/restart/restart-flow.svelte.ts';
  import { withTypedAnswers } from './answer-rows.ts';
  import { assetsOf, hasContent, messageAssetsOf, withoutAssetParts } from './chat-assets.ts';
  import { chatSessions, openChatSession } from './chat-session-registry.svelte.ts';
  import type { GrantNotLoosened, HumanRequest } from './run-wiring.ts';
  import { decidedKey, SeenReviews } from './decided-elsewhere.ts';
  import {
    continuesAfterDecision,
    decidedPlace,
    deniedApprovalOutcome,
    type DecisionContext,
  } from './approval-decision-words.ts';
  import { editForkPoint, lastBranchPoint } from './edit-fork.ts';
  import { composerStatusOf } from './composer-state.ts';
  import { draftTime, forgetChatDraft, readChatDraft, writeChatDraft } from './chat-drafts.ts';
  import { changeSetting, type SteerNotices } from './steer-change.ts';
  import ModelPicker from './model-picker.svelte';
  import NewChatChoices from './new-chat-choices.svelte';
  import NewChatFailure from './new-chat-failure.svelte';
  import NewChatWelcome from './new-chat-welcome.svelte';

  import ReplyDetails from './reply-details.svelte';
  import { replyModelLabel, replyModelOf } from './reply-model.ts';
  import { replyStepOf } from './reply-details.ts';
  import ChatApprovalDeck from './chat-approval-deck.svelte';
  import {
    formatCallDuration,
    railCall,
    lastTurnStart,
    toolGroups,
    approvalLapsed,
    toolDisplayName,
    toolInfoByName,
    type ToolCallEntry,
  } from './tool-activity.ts';
  import {
    approvalNeedsSecondPress,
    approvalNaming,
    approvalReason,
    describeToolCall,
    toolCallFacts,
    withoutNamedFacts,
  } from './tool-call-host-facts.ts';
  import CodexChatApproval from './codex-chat-approval.svelte';
  import {
    codexActivity,
    codexCommandFailedToStart,
    codexDecisionLine,
    codexToolArguments,
    codexToolResult,
  } from './codex-tool-activity.ts';
  import {
    FOLLOW_UP_METADATA_KEY,
    hasLiveCodexChild,
    stoppedRunIdOf,
    withChildReviewNotes,
  } from './event-notes.ts';
  import { failedStopNoteId, withEndedLine, withStopLine } from './stop-line.ts';
  import { settledStatusWord } from './session-groups.ts';
  import { lapsedChats } from './lapsed-chats.svelte.ts';
  import SessionTasks from './session-tasks.svelte';

  type ApprovalDisclosure = {
    readonly irreversible?: boolean | undefined;
    readonly consequence?: string | undefined;
    readonly why?: string | undefined;
  };

  interface ChatConversationProps {
    sessionId: string;
    title: string | null;
    agentName: string;
    /** Whether this is a chat that has no session until its first run starts. */
    isNew?: boolean;
    /**
     * A new chat started from the Workflows page: a chip above the composer says so, the box holds
     * the start of a request for the person to finish, and the agent is one that can create
     * workflows. With no such agent the chat has none yet, the agent pill reads "Choose an agent",
     * and the composer says no agent can create workflows, with the way to Agents.
     */
    fromWorkflows?: boolean;
    /** What the person typed while the chat was read (`chat-unavailable.svelte`); the box starts with it. */
    draft?: string | undefined;
    /** A shared reader sees the scrubbed transcript and no mutable chat controls. */
    readOnly?: boolean;
    grantor?: string | undefined;
    /** A shared transcript disappeared after its dedicated status projection admitted this route. */
    onSharedHistoryUnavailable?: (() => void) | undefined;
  }

  let {
    sessionId,
    title,
    agentName,
    isNew = false,
    fromWorkflows = false,
    draft,
    readOnly = false,
    grantor,
    onSharedHistoryUnavailable,
  }: ChatConversationProps = $props();

  const queryClient = useQueryClient();
  // What a new chat shows while its first message is on its way: nothing yet. The message's row
  // exists in the session as soon as it is sent, but the chat page opens only when the run has
  // started, so until then the greeting stays and the box keeps what was typed.
  const unstartedConversation = createConversationHistory({ id: untrack(() => sessionId) });
  // The agent is chosen until the run starts, and fixed once the session exists.
  let agent = $state(untrack(() => agentName));
  let choosing = $state(untrack(() => isNew));
  // The session is constructed once for this route. Its unavailable callback belongs to this route
  // too, so it deliberately keeps the callback it opened with.
  const sharedHistoryUnavailable = untrack(() => onSharedHistoryUnavailable);
  let chat = $state<ReturnType<typeof Chat> | undefined>();
  // What the box held when the first message of a new chat was sent, so a start that finishes after
  // the person typed on can tell their later text from the message it started with.
  let submittedDraft: string | undefined;

  const connection = getConnection();
  /** A phone: a new chat's composer is docked to the bottom of the screen (board PageNewChat, frame l). */
  const phone = new MediaQuery('(max-width: 639.98px)', false);

  // The session is the registry's (COR-2293 B2): leaving the page releases it, and a route return
  // gets the same session back while its run is still going, with no second attach.
  const opened = openChatSession(
    chatSessions,
    {
      sessionId: untrack(() => sessionId),
      identity: untrack(() => {
        const identity = hasPrincipalStore() ? getPrincipalStore().principal?.workspace : undefined;
        return identity === undefined
          ? undefined
          : JSON.stringify([identity.workspaceId, identity.actorId]);
      }),
      // A new chat's thread is not kept until its first run begins, so nothing reads its history before.
      unopened: untrack(() => isNew),
      readOnly: untrack(() => readOnly),
    },
    {
      ...(sharedHistoryUnavailable === undefined
        ? {}
        : { onSharedHistoryUnavailable: sharedHistoryUnavailable }),
      agentName: () => agent,
      // A deleted chat is sent nothing, and a not-found is checked against a read of the chat.
      closed: () => gone,
      onNotFound: () => void context.refetch(),
      stillThere: async () => {
        const read = await context.refetch();
        if (read.isSuccess) return true;
        return wireCodeOf(read.error) === 'NotFound' ? false : undefined;
      },
      // The Bureau won't start the agent any more: what it says of the agent now is why.
      onAgentNotFound: () => {
        void agents.refetch();
        void definition.refetch();
      },
      // Another window archived the chat: reading it again turns the composer into the Archived bar.
      onArchived: () => void context.refetch(),
      onGrantNotLoosened: (notice) => grantNotLoosened(notice),
      discardUnstarted: () => choosing,
      onRunStarted: () => {
        if (!choosing) return;
        choosing = false;
        // The box kept what was typed until the chat started (`clearComposerOnSubmit`). It is emptied
        // only if it still holds what was sent: text typed after Send, while "Starting chat…" showed,
        // is the person's next message and stays.
        const submitted = submittedDraft;
        submittedDraft = undefined;
        if (submitted === undefined || chat?.getComposerValue() === submitted) chat?.clearInput();
        // The session exists now. Its address replaces the new chat's, so Back returns to where the
        // person came from, and this page stays mounted so the run carries on.
        router.navigate(chatSessionPath(sessionId), { replace: true, keep: true });
        void queryClient.invalidateQueries({ queryKey: ['contexts'] });
        void applyDraft();
      },
    },
  );
  const session = opened.session;

  // The draft store (`chat-drafts.ts`): what the person typed in this chat and has not sent, kept in
  // this browser. An open chat puts it back in the box, and Chat's draft-restored drawer says when it
  // was written (COR-2284 C7). A new chat has no session to keep a draft under until it starts.
  const draftStorage = browserWorkspaceStorage(
    hasPrincipalStore() ? getPrincipalStore().principal?.workspace : undefined,
    'localStorage',
  );
  const storedDraft = untrack(() =>
    isNew || (draft !== undefined && draft !== '')
      ? undefined
      : readChatDraft(draftStorage, sessionId),
  );
  /** When the draft put back in the box was written, until it is sent or discarded. */
  let restoredDraftAt = $state<number | undefined>(untrack(() => storedDraft?.savedAt));
  /** Keeps what the box holds as this chat's draft. */
  function rememberDraft(text: string): void {
    if (choosing) return;
    // Putting the stored draft back in the box is not writing it again.
    if (restoredDraftAt !== undefined && text === storedDraft?.text) return;
    restoredDraftAt = undefined;
    writeChatDraft(draftStorage, sessionId, text, Date.now());
  }
  /** Forgets this chat's draft: it was sent, or Discard draft emptied the box. */
  function forgetDraft(): void {
    restoredDraftAt = undefined;
    if (!choosing) forgetChatDraft(draftStorage, sessionId);
  }

  /**
   * The session's adapter. A message sent from an open chat forgets its draft; while the chat is new
   * it notes the box as the first message is sent.
   */
  const chatAdapter = $derived.by(() => {
    const adapter = session.chatAdapter;
    return {
      ...adapter,
      sendMessage: (...input: Parameters<typeof adapter.sendMessage>) => {
        if (choosing) submittedDraft = chat?.getComposerValue();
        else forgetDraft();
        return adapter.sendMessage(...input);
      },
      // The words of a call on Chat's timeline, and what an approval adds to its action: Chat draws
      // both, and the page says what it knows (COR-2723).
      describeToolCall: (call: ToolCall, result?: ToolResult) => describeCall(call, result),
      describeApproval: (call: { id: string; name: string }) => describeAsked(call.id),
      // A decision sent from the card is bookkept here: the page watches which approvals it
      // decided itself, and what came of the send.
      resolveToolApproval: (toolCallId: string, resolution: ApprovalResolution) =>
        resolveApproval(toolCallId, resolution),
    };
  });

  // The first message of a new chat is on its way and the run has not begun.
  const startingFirstMessage = $derived(choosing && session.streaming);
  // Why the first message of a new chat could not be sent, while nothing has started: the page says
  // so under its composer, where the text is kept. With Interborough unreachable the shell's banner
  // says it, and this line stays out (design row 24s).
  const startFailure = $derived(
    choosing && !session.streaming && !connection.unreachable && session.failure !== undefined
      ? session.failureWasTransport
        ? CHAT_COPY.newChatWelcome.startFailed.unanswered
        : session.failure
      : undefined,
  );

  const agents = createQuery(
    () => ({
      queryKey: queryKeys.agents.list(),
      queryFn: ({ signal }) => listAgents({ signal }),
    }),
    undefined,
  );
  // `bureau.agents.list` deliberately omits the code agents of disabled plugins because no chat
  // can start with them. The definitions list is the matching source for the picker’s disabled
  // “Unavailable” group. A caller without access receives an empty list, rather than an invented
  // unavailable state.
  const agentDefinitions = createQuery(
    () => ({
      queryKey: queryKeys.agents.definitions(),
      queryFn: ({ signal }) => listAgentDefinitions({ signal }),
      enabled: choosing,
      retry: false,
    }),
    undefined,
  );
  const unavailableAgents = $derived(
    (agentDefinitions.data ?? []).filter((entry) => entry.state === 'unavailable'),
  );
  // What the selected agent's model lets a person attach. An agent the Bureau has not listed yet,
  // or one that names no model, takes no attachment.
  const settings = $derived(
    attachmentSettings(agents.data?.find((entry) => entry.name === agent)?.media),
  );
  const upload = $derived(settings === null ? undefined : createAttachmentUpload(settings));
  // A follow-up and an answer to the run's question carry text only, so a file attached then
  // would be dropped without a word. The picker is off for both, and while the page is still
  // finding out whether the session has a run going, which would make the next message a
  // follow-up. While a new chat's first message is starting there is no run to follow up, and the
  // picker stays in the row, off with Send, so the row does not reflow (design row 24b).
  const attachable = $derived(
    settings !== null &&
      !session.attaching &&
      (!session.streaming || choosing) &&
      session.humanRequests.length === 0,
  );

  // Once the session exists its title comes from the Bureau, and it is read again when a run ends.
  const context = createQuery(
    () => ({
      queryKey: queryKeys.contexts.detail(sessionId),
      queryFn: ({ signal }) => getContext(sessionId, { signal }),
      enabled: !choosing && !readOnly,
      retry: false,
    }),
    undefined,
  );
  // How full the session's window is. Like the title, it is read when the page opens and again when
  // a run ends, since a run adds to the conversation; and when the model changes, which changes the
  // window (`reloadContext`).
  const contextWindow = createQuery(
    () => ({
      queryKey: queryKeys.contexts.window(sessionId),
      queryFn: ({ signal }) => getContextWindow(sessionId, { signal }),
      enabled: !choosing && !readOnly,
      retry: false,
    }),
    undefined,
  );
  // What the chat's runs used and cost in all, for the context meter's footer (design row 16w): each
  // run's own `usage`, summed. It is read again when a run ends, with the window.
  const contextRuns = createQuery(
    () => ({
      queryKey: ['bureau-tasks', 'context-usage', sessionId] as const,
      queryFn: ({ signal }) => listAllTasks({ contextId: sessionId }, { signal }),
      enabled: !choosing && !readOnly,
      retry: false,
    }),
    undefined,
  );
  const contextTotal = $derived(
    contextRuns.data === undefined ? undefined : contextTotalOf(contextRuns.data),
  );
  $effect(() => {
    // Only the end of a run asks again. Reading the queries here would make each answer ask again.
    if (!choosing && !readOnly && !session.streaming) {
      untrack(() => {
        void context.refetch();
        void contextWindow.refetch();
        void contextRuns.refetch();
      });
    }
  });
  // The chat was deleted, here or elsewhere: the Bureau reads `session.deleted` into the chats, this
  // read is asked again, and it says not-found. A send then would start the chat again under the
  // same identifier, with every row it had, so the composer is closed.
  // A shared reader deliberately cannot use the owner's private context projection. Its dedicated
  // status and transcript projections decide availability instead of treating that 404 as deletion.
  const gone = $derived(!readOnly && context.isError && wireCodeOf(context.error) === 'NotFound');
  const displayTitle = $derived(context.data?.title ?? title ?? CHAT_COPY.untitled);
  const clock = useMinuteClock();
  /** The model that wrote the chat's latest reply, which names the chat's model when nothing else does. */
  const lastReplyModel = $derived.by(() => {
    const { ids, messages } = session.conversation;
    for (let index = ids.length - 1; index >= 0; index -= 1) {
      const row = messages[ids[index] ?? ''];
      const recorded = row?.role === 'assistant' ? replyModelOf(row.metadata) : undefined;
      if (recorded !== undefined) return recorded;
    }
    return undefined;
  });
  /** A Bureau timestamp as epoch milliseconds, or `null` when it cannot be read. */
  function epochOf(timestamp: string): number | null {
    const milliseconds = Date.parse(timestamp);
    return Number.isNaN(milliseconds) ? null : milliseconds;
  }
  // The last breadcrumb names the chat and opens its details (`chat-details.svelte`). A new chat has
  // no session to name yet. A chat that is gone keeps the title it was last read with, or reads
  // "This chat", never its identifier, and has no details to give (COR-2327 B5).
  const crumbPath = $derived(chatSessionPath(sessionId));
  const crumbLabel = $derived(
    choosing
      ? undefined
      : gone
        ? (context.data?.title ?? title ?? CHAT_COPY.load.crumb)
        : displayTitle,
  );
  usePageLabel(() => ({ path: crumbPath, label: crumbLabel }));
  usePageDetails(() => ({
    path: crumbPath,
    content: choosing || gone ? undefined : detailsPopover,
  }));

  /** Reads the session again, for the settings' controls, and says whether it could. */
  async function reloadContext(): Promise<boolean> {
    const result = await context.refetch();
    // A new model has a window of its own.
    void contextWindow.refetch();
    return !result.isError;
  }

  // The settings the header shows and the composer changes. The model is always shown: the session's
  // own, else its agent's default.
  const SETTINGS = CHAT_COPY.settings;
  const models = createQuery(
    () => ({
      queryKey: queryKeys.agents.models(agent),
      queryFn: ({ signal }) => getAgentModels(agent, { signal }),
      enabled: !choosing,
      retry: false,
    }),
    undefined,
  );
  // The agents are read once and then known; until then the composer holds Model and Effort back, so
  // a scripted agent's composer never shows them for a moment, and no provider is asked for.
  // Whether the agent runs on a model, which is what needs a provider and what Model and Effort
  // change. A scripted agent names none (`media` is null) and offers no model to switch to, so its
  // composer has Permissions only.
  const agentSummary = $derived(agents.data?.find((entry) => entry.name === agent));
  const agentKnown = $derived(!agents.isPending);
  const usesModel = $derived(
    agentKnown &&
      (agentSummary === undefined ||
        agentSummary.media !== null ||
        (models.data?.models.length ?? 0) > 0),
  );
  // Whether any provider holds a key, the rule the first-run checklist states. Until the host has
  // answered, the composer is not blocked.
  const providers = createQuery(
    () => ({
      queryKey: queryKeys.hostProviders(),
      queryFn: ({ signal }) => getProviders({ signal }),
      retry: false,
    }),
    undefined,
  );
  // An agent that isn't listed is taken for one on this host's models.
  const noProvider = $derived(
    agentKnown &&
      (agentSummary === undefined || agentNeedsProvider(agentSummary)) &&
      providers.data !== undefined &&
      !providers.data.providers.some((provider) => provider.connected),
  );
  // A new chat with no agent it could work with says why and links to the missing step instead of
  // drawing a composer (COR-2438), by the one readiness rule every place that starts a chat reads.
  const readiness = useChatReadiness();
  const chatMissing = $derived.by(() => {
    const ready = readiness();
    return choosing &&
      !codexAgent &&
      refusedHere === undefined &&
      ready !== undefined &&
      ready !== 'ready'
      ? ready
      : undefined;
  });

  // An agent that a disabled plugin ships (`plugin:name`) cannot run, and the composer says so with
  // the way back: enable the plugin and restart the host.
  const definition = createQuery(
    () => ({
      queryKey: queryKeys.agents.definition(agent),
      queryFn: ({ signal }) => getAgentDefinition(agent, { signal }),
      // COR-2429: an agent the list leaves out may also be one a person disabled, which the
      // definition says.
      enabled:
        agent !== '' &&
        (agentSummary?.kind === 'file' ||
          (!choosing &&
            (agent.includes(':') ||
              (agents.data !== undefined && !agents.data.some((entry) => entry.name === agent))))),
      retry: false,
    }),
    undefined,
  );
  // Why the chat's agent can't run: this kind of host never runs it (COR-3660), or Codex isn't using
  // the account it names (COR-3265). The chat stays readable, and offers nothing that would start its
  // agent. A new chat reads it from the list its picker already asked for.
  const refusal = $derived(
    definition.data ?? agentDefinitions.data?.find((entry) => entry.id === agent),
  );
  const codexSetup = $derived(codexSetupNeeded(refusal?.problem));
  // COR-3265: any other agent the Bureau lists for nobody to start, or will not show this person. The
  // Bureau answers a person who may not use the agent's model as if there were no such model, and says
  // no more, so neither does the chat: every one of them reads the same. An agent that is being tried
  // (`try:`) is in no list, and the Bureau starts it.
  const agentNotAvailable = $derived(
    agent !== '' &&
      !agent.startsWith('try:') &&
      agents.data !== undefined &&
      agentSummary === undefined &&
      (refusal?.state === 'invalid' ||
        (!choosing && definition.isError && wireCodeOf(definition.error) === 'NotFound')),
  );
  const cannotStart = $derived(
    codexSetup ?? (agentNotAvailable ? CHAT_COPY.composer.agentNotAvailable : undefined),
  );
  // Only a new run asks whether the agent can be started. A message sent while a run is going, or
  // waits on the person, joins that run, and Stop is in the composer, so the composer stays until
  // the next message would start a run. That takes a reading of the chat from after the run stopped
  // streaming, and from after the page opened: an older one may still say idle, of the time before
  // the run. While the page is still joining the chat's run, none is taken for an answer.
  const openedAt = Date.now();
  const nextMessageStartsRun = $derived(
    choosing ||
      (!session.streaming &&
        !session.attaching &&
        context.data?.activity === 'idle' &&
        context.dataUpdatedAt >= Math.max(openedAt, session.streamEndedAt)),
  );
  /** Why nothing here may start the agent, whether or not a run is going: no Retry, no Regenerate. */
  const noNewRun = $derived(unavailableHereText(refusal?.problem) ?? cannotStart);
  /** Why the composer is replaced. */
  const refusedHere = $derived(
    unavailableHereText(refusal?.problem) ?? (nextMessageStartsRun ? cannotStart : undefined),
  );
  const codexAgent = $derived(
    refusedHere === undefined && definition.data?.definition?.codex != null,
  );
  $effect(() => {
    if (!codexAgent || readOnly || session.streaming || context.data?.activity !== 'running')
      return;
    // A Codex stream can finish before the Bureau records terminal activity. Retry the read only
    // while the local stream is idle and the Bureau still reports work in progress.
    // poll-reason: fallback
    const retry = setInterval(() => void context.refetch({ cancelRefetch: false }), 1000);
    return () => clearInterval(retry);
  });
  const codexModelName = $derived(
    definition.data?.definition?.model.replace(/^codex\//u, '') ?? '',
  );
  const agentUnavailable = $derived(definition.data?.state === 'unavailable');
  // COR-2429: a person disabled the agent, so the chat is read-only until it is enabled again.
  const agentDisabled = $derived(definition.data?.state === 'disabled');
  // What the agent is called where a person reads it: its display name, in words (`tool-runner`
  // reads "Tool runner"). An agent held back by a plugin is not in the catalog, so its name is the
  // definition's, without the plugin's prefix.
  const unavailableName = $derived(agentLabel(refusal?.name ?? agent, undefined));
  const agentShown = $derived(
    agentUnavailable || agentDisabled || refusedHere !== undefined
      ? unavailableName
      : agentLabel(agent, agents.data),
  );
  /** Enables the disabled agent, from the composer, and reads the agent again. */
  async function enableDisabledAgent(): Promise<void> {
    try {
      await enableAgent(agent);
    } finally {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.definition(agent) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.list() });
    }
  }
  // The server stopped the chat when it restarted, so its run cannot continue.
  const endedByRestart = $derived(context.data?.endReason === 'host-stopped');
  // What the catalog says of each tool, for its name as a person reads it and for what an
  // interrupted call may have done. A catalog that cannot be read leaves the identifiers as names and
  // treats every tool as one that may change things.
  const catalog = createQuery(
    () => ({
      queryKey: queryKeys.agents.catalog(),
      queryFn: ({ signal }) => getAgentCatalog({ signal }),
      enabled: !choosing,
      retry: false,
    }),
    undefined,
  );
  const toolInfo = $derived(toolInfoByName(catalog.data?.tools ?? []));
  const plugins = createQuery(
    () => ({
      queryKey: queryKeys.hostPlugins(),
      queryFn: ({ signal }) => getPlugins({ signal }),
      enabled: agentUnavailable || unavailableAgents.length > 0,
      retry: false,
    }),
    undefined,
  );
  const pluginName = $derived(agent.split(':')[0] ?? agent);
  const pluginTitle = $derived(
    plugins.data?.plugins.find((entry) => entry.descriptor.name === pluginName)?.descriptor.title ??
      /^Plugin (.+) is disabled$/.exec(definition.data?.unavailable?.message ?? '')?.[1] ??
      pluginName,
  );
  // A locked host cannot apply the footer’s action, and neither can a caller who may not change
  // plugin settings. Keep the unavailable rows readable, but do not offer the action.
  const mayEnableUnavailablePlugin = $derived(
    plugins.data !== undefined &&
      plugins.data.lockReason === undefined &&
      plugins.data.configurationLockReason === undefined,
  );
  const restart = new RestartFlow();
  let confirmingEnable = $state(false);
  let pluginToEnable = $state<string | undefined>(undefined);
  const enablingPlugin = $derived(pluginToEnable ?? pluginName);
  const enablingPluginTitle = $derived(
    plugins.data?.plugins.find((entry) => entry.descriptor.name === enablingPlugin)?.descriptor
      .title ??
      (enablingPlugin === pluginName ? pluginTitle : agentLabel(enablingPlugin, undefined)),
  );
  /** Keeps the existing selected-agent recovery action available while plugin settings load. */
  function openCurrentPluginEnable(): void {
    pluginToEnable = pluginName;
    confirmingEnable = true;
  }
  /** The picker footer names a new action, so it appears only once its target can be changed. */
  function openUnavailablePluginEnable(plugin: string): void {
    if (!mayEnableUnavailablePlugin) return;
    pluginToEnable = plugin;
    confirmingEnable = true;
  }
  // Once the host answers again the plugin is on, so the agent is available and the chat reads the
  // host again.
  $effect(() => {
    if (restart.phase !== 'back') return;
    untrack(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.definition(agent) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.list() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.hostPlugins() });
    });
  });

  // The settings share one revision, so while one is being changed the others wait for it.
  let steering = $state(false);
  // Whether a new chat's list of other agents is cut off by the end of the scroll box (the phone
  // says so in a band above the composer; `new-chat-choices.svelte` measures it).
  let moreAgents = $state(false);
  // When the change the person made takes effect, as the line under the composer says it: which
  // setting, which value, and from when, which depends on whether a run is going.
  let appliesNote = $state<string | undefined>(undefined);
  // How many rows the transcript held when the note was made. A step of the run adds rows, and
  // the note is out of date once the next one does.
  let notedRows = 0;
  const rowCount = $derived(Object.keys(session.conversation.messages).length);
  // A run is going while it streams, and also while it is parked on an approval or a question: it
  // streams nothing then, but it resumes into the same run, which reads a mode at each tool call
  // and the model and effort at each step. Only the Bureau's reading of the chat says it is parked
  // (`activity`), and the page reads it again as the run stops streaming.
  const runGoing = $derived(session.streaming || (context.data?.activity ?? 'idle') !== 'idle');
  $effect(() => {
    // A note about a run's next step is out of date once the run starts or ends.
    void runGoing;
    untrack(() => (appliesNote = undefined));
  });
  $effect(() => {
    // ...and once the next step has started, which adds to the transcript.
    const rows = rowCount;
    untrack(() => {
      if (appliesNote !== undefined && rows > notedRows) appliesNote = undefined;
    });
  });
  function noted(setting: 'step' | 'toolCall', name: string, value: string): void {
    notedRows = untrack(() => rowCount);
    appliesNote = runGoing
      ? SETTINGS.applies[setting](name, value)
      : SETTINGS.applies.nextRun(name, value);
  }

  // An archived chat (COR-2285 V5) takes no message until it is unarchived: Chat's neutral Archived
  // bar stands in for the composer, with New chat and the primary Unarchive, and the conversation
  // stays readable. Archive is refused while a run goes or waits on the person, so no approval or
  // question can wait under the bar.
  const archivedAt = $derived(choosing ? null : (context.data?.archivedAt ?? null));
  // A read-only chat offers no Regenerate or Try again: either would start a run its agent may not
  // start (COR-2429, design review 2).
  const mayRegenerate = $derived(
    !readOnly &&
      archivedAt === null &&
      !agentDisabled &&
      !agentUnavailable &&
      noNewRun === undefined,
  );
  const canRetryTurn = $derived(session.canRetryTurn && noNewRun === undefined);
  // A Retry keeps its button, and the focus on it, while the chat is read for what became of it
  // (COR-3702). The button is busy while it asks, and a press then is the same Retry.
  const offersRetry = $derived(
    noNewRun === undefined && (session.canRetryTurn || session.retryHeld),
  );
  let archiving = $state(false);
  /**
   * Archives the chat or unarchives it (`chat-archive.ts`). Unarchived from the bar, the composer
   * comes back with the focus in its box, where the person was about to write.
   */
  async function setArchived(archive: boolean, focusComposer: boolean): Promise<void> {
    if (archiving) return;
    archiving = true;
    try {
      const done = await setChatArchived(queryClient, sessionId, archive);
      if (done && !archive && focusComposer) {
        await tick();
        chat?.focusInput();
      }
    } finally {
      archiving = false;
    }
  }

  const composerStatus = $derived(
    composerStatusOf({
      unreachable: connection.unreachable,
      restarting: restart.running,
      archived:
        archivedAt === null
          ? undefined
          : {
              when: shortDate(epochOf(archivedAt) ?? clock(), clock()),
              unarchive: () => void setArchived(false, true),
            },
      refused:
        refusedHere === undefined
          ? undefined
          : {
              reason: refusedHere,
              newChat: !choosing,
              setup:
                codexSetup === undefined
                  ? undefined
                  : {
                      label: CHAT_COPY.composer.openModelSettings,
                      href: router.href('/settings/models'),
                    },
            },
      unavailable: agentUnavailable
        ? {
            agent: unavailableName,
            plugin: pluginTitle,
            enable:
              plugins.data?.configurationLockReason === undefined
                ? openCurrentPluginEnable
                : undefined,
          }
        : undefined,
      disabledAgent: agentDisabled
        ? { agent: unavailableName, enable: () => void enableDisabledAgent() }
        : undefined,
      ended: endedByRestart && !codexAgent,
      // A missing model provider is Chat's `unconfigured` availability here (COR-2285 V4), not the
      // blocked row the other composers draw.
      noProvider: false,
      noWorkflowAgent: choosing && fromWorkflows && agent === '',
      agentsHref: router.href('/agents'),
      connectHref: router.href('/settings/models'),
      newChatHref: router.href('/chats/new'),
      reconnectAttempt: session.reconnectAttempt,
      reconnectOnTurn: reconnectOnTurn(),
      restoredDraft:
        restoredDraftAt === undefined
          ? undefined
          : { when: draftTime(restoredDraftAt, clock()), discard: forgetDraft },
      queuedFollowUps: codexAgent ? 0 : session.queuedFollowUps,
      note:
        codexAgent && session.streaming && !session.runDropped
          ? `A message sent now reaches ${agentShown} while it works, unless one is waiting under Up next.`
          : appliesNote,
      working: session.streaming && !choosing,
    }),
  );

  /**
   * What stands in for the conversation when it cannot be shown, by precedence (COR-2285): a chat
   * deleted while its page is open has Chat's deleted state, with All conversations and no
   * composer (V3); an agent that needs a model with no provider connected has Chat's unconfigured
   * state (V4), Connect a model provider with a primary Connect provider. Chat draws that one in
   * place of an empty chat, and beside a chat with messages replaces only the composer, so the
   * history stays readable and a waiting approval answerable (ChatStates rows 19f and 19h). A
   * offline drawer or a blocked row the page draws (restarting, a disabled plugin) says what is wrong
   * first.
   */
  const availability = $derived.by<ChatAvailability | undefined>(() => {
    if (gone) {
      return {
        kind: 'deleted',
        allConversations: {
          label: CHAT_COPY.load.allConversations,
          onclick: () => router.navigate('/chats'),
        },
        labels: {
          deletedTitle: CHAT_COPY.gone.title,
          deletedDescription: CHAT_COPY.gone.description,
        },
      };
    }
    // Until the first read of the thread settles, an empty transcript is not an empty chat: it is
    // still loading, in the words the stand-in used before the chat was read (`index.svelte`).
    // Shared history is a complete, read-only projection. Its controller does not join the live
    // stream, so it intentionally never reaches the owner's live-history settled flag.
    if (!session.historySettled && !readOnly) {
      return {
        kind: 'loading',
        labels: { loading: CHAT_COPY.load.loading, slow: CHAT_COPY.load.stillLoading },
      };
    }
    if (readOnly && session.readFailed) {
      return {
        kind: 'error',
        cause: session.failure ?? CHAT_COPY.load.errorDescription,
        onRetry: () => {
          onSharedHistoryUnavailable?.();
          void session.reconnect();
        },
        allConversations: {
          label: CHAT_COPY.load.allConversations,
          onclick: () => router.navigate('/chats'),
        },
        labels: { errorTitle: CHAT_COPY.load.errorTitle, tryAgain: CHAT_COPY.load.tryAgain },
      };
    }
    // An archived chat's bar outranks the missing provider: nothing can be sent until it is
    // unarchived, and Unarchive is the way back.
    // The offline drawer, which keeps the box and its draft, outranks it as the blocked rows do.
    if (
      !readOnly &&
      noProvider &&
      composerStatus?.kind !== 'blocked' &&
      composerStatus?.kind !== 'archived' &&
      composerStatus?.kind !== 'offline'
    ) {
      return {
        kind: 'unconfigured',
        onConnect: () => router.navigate('/settings/models'),
        labels: { unconfiguredDescription: CHAT_COPY.composer.unconfiguredDescription },
      };
    }
    return undefined;
  });

  const sharedComposerStatus = $derived(
    readOnly
      ? {
          kind: 'read-only' as const,
          tooltip: grantor === undefined ? undefined : `Read access granted by ${grantor}`,
        }
      : undefined,
  );

  // An open chat with no message yet is Chat's first-use state (COR-2285 V1): the agent's own
  // description, and the prompts it suggests as buttons that send. None is offered while a prompt
  // could not be sent: the composer is a blocked row or the Archived bar, paused, or the chat is gone.
  const listedAgent = $derived(agents.data?.find((entry) => entry.name === agent));
  const emptyDescription = $derived(
    listedAgent?.description ?? CHAT_COPY.emptyTranscript.description,
  );
  const emptyPrompts = $derived(
    listedAgent === undefined ||
      // Until a read of the thread has succeeded the chat may hold history, and a waiting decision a
      // prompt would send past: the first read is out, or the last one failed and no read has
      // succeeded since.
      !session.historySettled ||
      session.readFailed ||
      composerStatus?.kind === 'blocked' ||
      composerStatus?.kind === 'archived' ||
      noProvider ||
      session.disconnected ||
      connection.unreachable ||
      gone
      ? []
      : [...examplePrompts(listedAgent)],
  );

  // What the person chose in the composer before the chat had a session. A session is what the
  // Bureau steers, so the choices wait here and are applied, one after the other, as soon as the
  // first message has started it (`applyDraft`); they take effect from the run's next step.
  let draftModel = $state<{ provider: string; model: string; displayName: string } | undefined>();
  let draftEffort = $state<string | undefined>();
  let draftPermission = $state<string | undefined>();
  const settingNotices = {
    model: {
      staleRevision: CHAT_COPY.modelPicker.staleRevision,
      denied: CHAT_COPY.modelPicker.modelNotAllowed,
      sessionTerminal: CHAT_COPY.modelPicker.sessionTerminal,
      unsupportedCapability: CHAT_COPY.modelPicker.unsupportedCapability,
      notChanged: CHAT_COPY.modelPicker.notSwitched,
      fault: CHAT_COPY.modelPicker.fault,
    },
    effort: SETTINGS.effortNotices,
    permission: SETTINGS.permissionNotices,
  } satisfies Record<string, SteerNotices>;

  /** Applies what was chosen before the session existed, each change under the revision the last left. */
  async function applyDraft(): Promise<void> {
    const model = draftModel;
    const effort = draftEffort;
    const permission = draftPermission;
    draftModel = draftEffort = draftPermission = undefined;
    if (model === undefined && effort === undefined && permission === undefined) return;
    const commands = createPendingCommandKey();
    const first = await context.refetch();
    let revision = first.data?.configVersion;
    const changes = [
      ...(model === undefined
        ? []
        : [
            {
              name: SETTINGS.model,
              label: model.displayName,
              kind: 'step' as const,
              notices: settingNotices.model,
              request: (commandId: string, expectedRevision: number) =>
                steerContext({
                  contextId: sessionId,
                  commandId,
                  expectedRevision,
                  override: { provider: model.provider, model: model.model },
                }),
            },
          ]),
      ...(effort === undefined
        ? []
        : [
            {
              name: SETTINGS.effort,
              label:
                SETTINGS.effortOptions.find((entry) => entry.value === effort)?.label ?? effort,
              kind: 'step' as const,
              notices: settingNotices.effort,
              request: (commandId: string, expectedRevision: number) =>
                steerContext({
                  contextId: sessionId,
                  commandId,
                  expectedRevision,
                  effort: effort as Effort,
                }),
            },
          ]),
      ...(permission === undefined
        ? []
        : [
            {
              name: SETTINGS.permission,
              label:
                SETTINGS.permissionOptions.find((entry) => entry.value === permission)?.label ??
                permission,
              kind: 'toolCall' as const,
              notices: settingNotices.permission,
              request: (commandId: string, expectedRevision: number) =>
                steerContext({
                  contextId: sessionId,
                  commandId,
                  expectedRevision,
                  permissionMode: permission as PermissionMode,
                }),
            },
          ]),
    ];
    for (const change of changes) {
      if (revision === undefined) {
        appliesNote = change.notices.fault;
        return;
      }
      const expected = revision;
      const result = await changeSetting({
        commands,
        scope: sessionId,
        content: `${change.name}:${change.label}`,
        send: (commandId) => change.request(commandId, expected),
        reload: reloadContext,
        notices: change.notices,
      });
      if (!result.applied) {
        appliesNote = result.notice ?? change.notices.notChanged;
        return;
      }
      revision = context.data?.configVersion;
      noted(change.kind, change.name, change.label);
    }
  }

  // Steering admits only the chat's own principal (`bureau.contexts.steer`). The page knows who that
  // is only for the one local caller, whose subject is the owner of every chat it started; for any
  // other credential the owner's form is the Bureau's to compare, so the controls stay and a refusal
  // is shown when it comes.
  const principals = hasPrincipalStore() ? getPrincipalStore() : undefined;
  const cannotSteer = $derived.by(() => {
    const principal = principals?.principal;
    const owner = context.data?.owner;
    if (principal === null || principal === undefined || owner === undefined) return undefined;
    if (principal.unauthenticatedAccess === null || typeof principal.subject !== 'string') {
      return undefined;
    }
    return owner !== null && owner !== principal.subject ? SETTINGS.notYours : undefined;
  });

  let route = $state<HTMLElement | undefined>();
  let head = $state<HTMLElement | undefined>();
  /** The header band's height on the route, for `.weft-chat-alerts` in `chat.css`. */
  const HEAD_BLOCK_SIZE_PROPERTY = '--weft-chat-head-block-size';
  // The header is laid over the top of the conversation on a translucent ground, so the transcript
  // scrolls under it. Its height is the transcript's top inset (Chat's overlay inset property,
  // read by Chat for the first row, for scrolling to a row and for placing an approval), kept as
  // the header grows and shrinks with its banners and alerts.
  $effect(() => {
    const element = head;
    const owner = route;
    if (element === undefined || owner === undefined || typeof ResizeObserver === 'undefined')
      return;
    const write = (): void => {
      const height = `${element.getBoundingClientRect().height}px`;
      owner.style.setProperty(CHAT_OVERLAY_INSET_START_PROPERTY, height);
      // The page's own copy, which the errors laid over the conversation sit under (COR-2438).
      owner.style.setProperty(HEAD_BLOCK_SIZE_PROPERTY, height);
      approvalPlacement.headerChanged();
    };
    write();
    const observer = new ResizeObserver(write);
    observer.observe(element);
    return () => {
      observer.disconnect();
      owner.style.removeProperty(CHAT_OVERLAY_INSET_START_PROPERTY);
      owner.style.removeProperty(HEAD_BLOCK_SIZE_PROPERTY);
    };
  });
  /** The frames to wait for the approval's row to be drawn before giving up on bringing the person to it. */
  const ARRIVAL_FRAMES = 20;
  /**
   * The row of an approval that still waits. An expired card stays open (`data-chat-approval-open`)
   * with its settled row, but nothing waits on it: after a reload that holds an expired approval
   * above a new one, the arrival is for the new one. Brought to the expired card, this page's
   * placement rested the transcript on it while Chat's rested it on the waiting card, and the two
   * pulled the transcript between them on every layout change (COR-3110). The first waiting card
   * is the one Chat places when the host draws the calls (`pendingApprovalCard`).
   */
  const WAITING_APPROVAL_ROW = '[data-chat-approval-open][data-cinder-state="pending"]';
  /**
   * Whether the chat has opened on a run it joined and the page has not yet seen whether that run is
   * waiting on an approval. The approvals arrive with the run's own events, after the join.
   */
  let arriving = $state(false);

  // Opening a chat that is waiting on an approval brings the person to it (board ChatPage frame a):
  // the row scrolls into view and takes focus, which reads its question, and nothing is answered.
  // It happens once, as the chat opens: an approval that arrives while the person is in the
  // conversation never takes their focus, so the question is settled when the joined run stops.
  $effect(() => {
    if (!arriving) return;
    if (session.approvals.length > 0) {
      untrack(() => {
        arriving = false;
        void focusApproval();
      });
    } else if (!session.streaming && !session.attaching) {
      untrack(() => (arriving = false));
    }
  });

  /**
   * Brings a waiting approval into view (COR-2327) by Chat's arrival rule: the whole card while it
   * fits the transcript without the reminder, and otherwise its bottom, where Deny and Approve are,
   * on the transcript's bottom with Chat's clearance to spare, its top free to scroll off.
   */
  function bringApprovalIntoView(row: HTMLElement): void {
    const transcript = row.closest<HTMLElement>('.chat-timeline');
    if (transcript !== null) {
      // The person took the transcript (here, or from Chat's own arrival placement, which shares
      // this release): it is theirs, and nothing carries it back to the card (COR-3110).
      if (approvalPlacementReleased(transcript)) return;
      // Chat's own rule (the card and the row that labels it as one unit, in the box under the
      // header, resting at the end only where that clears the header), so this and Chat's arrival
      // placement agree and the reminder cannot move the card (COR-2327).
      const shift = approvalPlacementShift(transcript, row);
      // A layout not yet measured says nothing about fit: centre the card.
      if (shift !== null) {
        transcript.scrollTop += shift;
        // Where this placement left it, so Chat does not hear this scroll as the person's.
        approvalPlacementRested(transcript);
        approvalPlacement.placed(transcript);
        placedApprovalRow = row;
        return;
      }
    }
    row.scrollIntoView?.({ block: 'center' });
  }

  // The header's title and status arrive after the chat opens, so it is taller when it settles than
  // when the approval was placed: while the arrival placement is in force (until the person's first
  // scrolling input; never the placement's own scroll, nor where focus is), a change in the header's
  // height places the approval again (`approval-placement.ts`).
  let placedApprovalRow: HTMLElement | undefined;
  // Only while the row still waits: one decided (here or somewhere else) is no target, and placing
  // it against Chat's placement of the next waiting card would pull the transcript two ways again.
  const approvalPlacement = createApprovalPlacement(() => {
    if (placedApprovalRow?.isConnected && placedApprovalRow.matches(WAITING_APPROVAL_ROW)) {
      bringApprovalIntoView(placedApprovalRow);
    }
  }, holdApprovalPlacement);
  onDestroy(() => approvalPlacement.release());

  // A command that answers after the person left this chat says nothing: its toast would land over
  // the chat they went to (COR-2725).
  let left = false;
  onDestroy(() => {
    left = true;
  });
  function warnUnlessLeft(text: string): void {
    if (!left) showToast(text, { variant: 'warning', duration: 0 });
  }

  /** Scrolls the first waiting approval's row into view and focuses it, once it is drawn. */
  async function focusApproval(): Promise<void> {
    let approvalOwnedFocus = false;
    for (let frame = 0; frame < ARRIVAL_FRAMES; frame += 1) {
      await tick();
      const row = route?.querySelector<HTMLElement>(WAITING_APPROVAL_ROW);
      if (row !== null && row !== undefined) {
        // The row is drawn again when its state or deadline arrives with the joined run, which
        // drops the focus it held. Chat then parks the focus on the transcript (its scroller holds
        // every row, so it is a place focus rests, not one a person chose). While focus is on
        // nothing, on the list row that opened this chat, or on something that holds the row, the
        // new row takes it back. The opening row is navigation focus, not a choice inside the
        // conversation; it is only an arrival exception before the approval has owned focus. Once
        // the person has moved focus anywhere else, it is theirs.
        const active = document.activeElement;
        const lost =
          active === null || active === document.body || (active !== row && active.contains(row));
        const openedFromThisChat =
          !approvalOwnedFocus &&
          active?.closest('[data-chat]')?.getAttribute('data-chat') === sessionId;
        if (lost || openedFromThisChat) {
          bringApprovalIntoView(row);
          row.focus({ preventScroll: true });
          approvalOwnedFocus = true;
        } else if (!row.isConnected || document.activeElement !== row) {
          return;
        }
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  }

  /** Sends the first message again: the box kept it, so this submits the composer as it stands. */
  function retryStart(): void {
    chat?.submitComposer();
  }

  /**
   * Whether the composer's box is drawn, so text put in it can be sent from it: a blocked row or a
   * notice bar stands in its place without one.
   */
  function composerDrawn(): boolean {
    return route?.querySelector('form.chat-input') != null;
  }

  /**
   * Sends the message Home handed over as the chat's first, through the composer: it is typed into
   * the box and the box is submitted, exactly as a person's own first message is. A start that
   * fails therefore leaves the text in the box ("Your text is kept."), and Retry submits it again.
   * Sent around the composer, the text would be gone with the failed start and Retry would submit
   * an empty box. With no live box to put it in (a blocked row), it waits as a prefill for the
   * composer that can send it, and nothing is queued.
   */
  async function sendFirstFromComposer(text: string): Promise<void> {
    for (let frame = 0; frame < ARRIVAL_FRAMES; frame += 1) {
      await tick();
      if (composerDrawn()) {
        fillComposer(text);
        await tick();
        chat?.submitComposer();
        return;
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    prefill = text;
  }

  function chooseAgent(value: string): void {
    // The agent is fixed once the first message is on its way.
    if (startingFirstMessage) return;
    agent = value;
    const search = new URLSearchParams({ agent: value });
    // The chip stays: the person came from Workflows whichever agent they take their text to.
    if (fromWorkflows) search.set('from', NEW_CHAT_FROM_WORKFLOWS);
    router.navigate(`/chats/new?${search.toString()}`, { replace: true });
  }

  // A chat started from Workflows holds the start of a request for the person to finish. It waits
  // for a composer to put it in: a blocked row has no box, so with no provider (or no agent that can
  // create workflows) it appears once there is one, and it never replaces what the person typed.
  // An open chat starts with what the person typed while it was read, which waits the same way.
  let prefill = $state<string | undefined>(
    untrack(() =>
      isNew && fromWorkflows
        ? CHAT_COPY.newChatWelcome.workflowPrefill
        : draft === undefined || draft === ''
          ? storedDraft?.text
          : draft,
    ),
  );
  $effect(() => {
    const text = prefill;
    const live =
      chat !== undefined &&
      agent !== '' &&
      composerStatus?.kind !== 'blocked' &&
      availability === undefined;
    if (text === undefined || !live) return;
    untrack(() => void putPrefillInComposer(text));
  });
  /** Waits for the composer's box to be drawn, then fills it with `text` and leaves the caret after it. */
  async function putPrefillInComposer(text: string): Promise<void> {
    for (let frame = 0; frame < ARRIVAL_FRAMES; frame += 1) {
      await tick();
      if (prefill === undefined) return;
      if (composerDrawn()) {
        prefill = undefined;
        if (chat?.getComposerValue() === '') fillComposer(text);
        return;
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  }

  /**
   * Puts a suggested prompt in the composer for the person to send or change; it sends nothing.
   * The prompt replaces whatever was typed. Put there while the composer's editor loads, it shows,
   * and takes the focus, once the editor is ready.
   */
  function fillComposer(prompt: string): void {
    chat?.setComposerValue(prompt);
    chat?.focusInput();
  }

  // Chat lays out the conversation without the Bureau's files in it; they are shown under their
  // rows (`ChatMessageAssets`). An answer to a question is shown as it was typed (`answer-rows.ts`).
  // The status line under a reply that stopped is worded here, from what the run was in the middle
  // of, so it is drawn on the row it belongs to (`withStopLine`). A chat the server stopped when it
  // restarted says so under what arrived, in place of the plain line the canceled run left
  // (`withEndedLine`).
  const codexRestartMessage = $derived(
    `Interborough closed while ${agentShown} was working. What it finished is kept.`,
  );
  // Where the Bureau can't go on with the failed turn, Retry sends the message again, and the line
  // says so (COR-3702): for a Codex agent, and after a step or cost limit.
  const retrySendsAgain = $derived(codexAgent || session.failedOnLimit);
  const lined = $derived(
    withoutAssetParts(
      withTypedAnswers(
        withEndedLine(
          withStopLine(session.conversation, {
            tools: toolInfo,
            again: session.failedAgain,
            ...(readOnly || noNewRun !== undefined
              ? {}
              : { retry: retrySendsAgain ? ('sends' as const) : ('answers' as const) }),
          }),
          endedByRestart,
          codexAgent ? codexRestartMessage : undefined,
        ),
        session.schemaOfAnswer,
      ),
    ),
  );
  let reconnectNow = $state(Date.now());
  $effect(() => {
    if (session.reconnectSchedule === undefined) return;
    reconnectNow = Date.now();
    // The reconnect countdown is a local display that advances once per second.
    // poll-reason: clock
    const timer = setInterval(() => (reconnectNow = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  // Chat owns the last turn's outcome (a dropped stream, a stop, a failure partway, no answer at
  // all) and removes the stop line it draws as that state. The page supplies only what the Bureau
  // says: whether a run is going, the retry its stream waits on, and whether something else (an
  // approval, a question, a failure shown above) holds the turn. Earlier failures keep their
  // recorded note in the transcript.
  const outcome = $derived(
    resolveTurnOutcome(lined, {
      running: session.streaming,
      reconnect: session.reconnectSchedule,
      now: reconnectNow,
      holding: turnHeld(),
    }),
  );
  const lastStop = $derived(outcome.stop);
  const shown = $derived(outcome.conversation);
  // A dropped run says it once, on its turn: with the retry and its countdown. The composer does not
  // count the attempts again and the failure the drop left does not stand above the chat.
  function reconnectOnTurn(): boolean {
    return outcome.assistantId !== undefined && outcome.state?.kind === 'reconnecting';
  }
  const currentTurnMessageIds = $derived(new Set(shown.ids.slice(lastTurnStart(shown))));
  const failedTurnExplanation = $derived.by(() => {
    if (readOnly || lastStop?.state.kind !== 'failed') return undefined;
    const runId = stoppedRunIdOf(lastStop.noteId);
    return runId === undefined
      ? undefined
      : {
          href: router.href(failureExplanationPath(runId)),
          label: CHAT_COPY.stopLine.explain,
        };
  });

  // The status line Retry is offered beside: the last turn's, when its run failed before it made a
  // single step, so the turn is the person's message alone and Chat has no turn to draw the outcome
  // on. Every other last turn's stop is Chat's (`outcome`). A failed attempt of an earlier turn
  // keeps its line (row 20b) with nothing beside it, since Retry runs the last turn again.
  const retryNoteId = $derived(readOnly ? undefined : failedStopNoteId(shown));
  let reconnectAttempt = $state<string>();
  let openingChatgpt = $state(false);
  // The outcome reads chat controls declared below this query. Wait for initialization.
  let canInspectChatgptFailure = $state(false);
  onMount(() => {
    canInspectChatgptFailure = true;
  });
  const latestPlanFailure = $derived.by(() => {
    if (noNewRun !== undefined) return undefined;
    if (lastStop?.state.kind === 'failed') return chatgptRunFailure(lastStop.state.cause);
    if (retryNoteId === undefined) return undefined;
    for (const id of shown.ids.slice(lastTurnStart(shown))) {
      const row = shown.messages[id];
      if (row === undefined) continue;
      const note = resolveMessageNotes(row)?.find((entry) => entry.id === retryNoteId);
      if (note?.kind === 'stopped') return chatgptRunFailure(note.reason);
    }
    return undefined;
  });
  const chatgptConnection = createQuery(
    () => ({
      queryKey: ['host', 'chatgpt'],
      queryFn: ({ signal }) => getChatgptConnection(signal),
      enabled:
        !readOnly &&
        (reconnectAttempt !== undefined ||
          (canInspectChatgptFailure && latestPlanFailure === 'not-eligible')),
      // poll-reason: fallback
      refetchInterval: (query) =>
        reconnectAttempt !== undefined && query.state.data?.pending !== false ? 1000 : false,
    }),
    undefined,
  );
  const reconnectedChatgpt = $derived(
    reconnectAttempt !== undefined &&
      chatgptConnection.data?.pending === false &&
      chatgptConnection.data.signedIn,
  );
  const waitingForChatgpt = $derived(
    openingChatgpt || (reconnectAttempt !== undefined && chatgptConnection.data?.pending !== false),
  );
  async function reconnectChatgpt(): Promise<void> {
    if (waitingForChatgpt) return;
    openingChatgpt = true;
    try {
      const started = await openChatgptSignIn();
      reconnectAttempt = started.attemptId;
      await chatgptConnection.refetch();
    } catch {
      void showToast('ChatGPT sign-in didn’t finish. Try again.', { variant: 'danger' });
    } finally {
      openingChatgpt = false;
    }
  }
  const ineligiblePlanCopy = $derived.by(() => {
    const account = chatgptConnection.data;
    return account?.email && (account.issue === 'not-eligible' || account.planUse === 'not_granted')
      ? `The plan of ${account.email} doesn’t include use outside ChatGPT.`
      : 'Agents can’t run on this account’s ChatGPT plan.';
  });
  function planRecovery(cause: string): Extract<ChatTurnState, { kind: 'failed' }>['recovery'] {
    const failure = chatgptRunFailure(cause);
    if (failure === undefined || readOnly || noNewRun !== undefined) return undefined;
    const failureTitle = CHATGPT_RUN_FAILURE[failure];
    // Nothing is wrong with the account: the plain Retry is the whole recovery.
    if (failure === 'try-again') return { title: failureTitle };
    if (failure === 'usage-limit')
      return {
        title: failureTitle,
        action: { label: 'Use an API key', href: router.href('/settings/models?connect=openai') },
      };
    if (failure === 'not-eligible')
      return {
        title: failureTitle,
        hideRetry: true,
        action: { label: 'Open model settings', href: router.href('/settings/models') },
      };
    return reconnectedChatgpt
      ? { title: failureTitle }
      : {
          title: failureTitle,
          hideRetry: true,
          action: {
            label: waitingForChatgpt ? 'Signing in…' : 'Sign in again',
            disabled: waitingForChatgpt,
            onclick: () => void reconnectChatgpt(),
          },
        };
  }
  const planFailureBeforeReply = $derived.by(() => {
    if (retryNoteId === undefined) return undefined;
    for (const messageId of shown.ids.slice(lastTurnStart(shown))) {
      const message = shown.messages[messageId];
      if (message === undefined) continue;
      const notes = resolveMessageNotes(message) ?? [];
      const note = notes.find((entry) => entry.id === retryNoteId);
      if (note?.kind !== 'stopped') continue;
      const failure = chatgptRunFailure(note.reason);
      const recovery = planRecovery(note.reason);
      if (failure === undefined || recovery === undefined) return undefined;
      return { messageId, message, notes, note, failure, recovery };
    }
    return undefined;
  });

  const transcript = $derived.by(() => {
    const early = planFailureBeforeReply;
    if (early === undefined) return shown;
    return {
      ...shown,
      messages: {
        ...shown.messages,
        [early.messageId]: {
          ...early.message,
          metadata: {
            ...early.message.metadata,
            [CINDER_NOTES_METADATA_KEY]: early.notes.filter((note) => note.id !== early.note.id),
          },
        },
      },
    };
  });

  function turnState(message: Message): ChatTurnState | undefined {
    const state = turnStateFromOutcome(outcome, message);
    if (state?.kind !== 'failed') return state;
    // Nothing can be retried while the agent can't run, and a cause that says to send the message
    // again has said what to do, as has a line that says Retry sends it again (`withStopLine`), so
    // none of these turns adds what Retry keeps.
    if (
      noNewRun !== undefined ||
      state.cause?.includes('Send the message again') ||
      state.cause?.includes(CHAT_COPY.stopLine.retrySendsAgain)
    ) {
      const explained = failedTurnExplanation && { explanationLink: failedTurnExplanation };
      return { ...state, ...explained, keeps: '' };
    }
    const recovery = planRecovery(state.cause);
    if (recovery !== undefined) {
      const failure = chatgptRunFailure(state.cause);
      const cause =
        failure === 'not-eligible'
          ? ineligiblePlanCopy
          : failure === 'sign-in-again' && !reconnectedChatgpt
            ? 'This answer is incomplete. Sign in again, then retry.'
            : 'This answer is incomplete.';
      return {
        ...state,
        recovery,
        cause,
        keeps:
          failure === 'not-eligible'
            ? ''
            : retrySendsAgain
              ? CHAT_COPY.stopLine.retrySendsAgain
              : CHAT_COPY.stopLine.retryKeeps,
      };
    }
    return failedTurnExplanation === undefined
      ? state
      : { ...state, explanationLink: failedTurnExplanation };
  }

  const discardableRun = $derived(
    !readOnly && lastStop?.state.kind === 'stopped' && outcome.rowId !== undefined
      ? parseStepRowIdentifier(outcome.rowId)?.runId
      : undefined,
  );
  // Discard and Continue answer Chat whether the Bureau took them: Chat holds the turn's controls
  // while one runs, says a refusal once on the turn in these words, and ignores an answer that
  // arrives after this chat was left.
  async function discardTurn(): Promise<boolean> {
    return discardableRun !== undefined && (await session.discardTurn(discardableRun));
  }
  let continuingCodex = $state(false);
  async function resumeTurn(): Promise<boolean> {
    if (!codexAgent)
      return discardableRun !== undefined && (await session.resumeTurn(discardableRun));
    if (continuingCodex || session.streaming) return false;
    continuingCodex = true;
    try {
      await session.send('Continue from where you stopped.');
      return session.failure === undefined;
    } finally {
      continuingCodex = false;
    }
  }
  const turnLabels = $derived<Partial<ChatTurnLabels>>({
    ...(codexAgent
      ? {
          stopped: 'Stopped by you',
          stoppedBeforeAnswer: 'Stopped by you',
          continueDescription: `Changes ${agentShown} already made stay in the folder.`,
        }
      : {}),
    commandFailed: (command, beforeAnswer) =>
      command === 'discard'
        ? beforeAnswer
          ? CHAT_COPY.discardTurn.failedBeforeAnswer
          : CHAT_COPY.discardTurn.failed
        : command === 'continue'
          ? beforeAnswer
            ? CHAT_COPY.resumeTurn.failedBeforeAnswer
            : CHAT_COPY.resumeTurn.failed
          : DEFAULT_TURN_LABELS.commandFailed(command, beforeAnswer),
  });

  // The messages that offer a branch. A run that is going, or that the page is still reading, has
  // not finished its last message.
  const branchPoints = $derived(
    branchPointIds(session.conversation, session.streaming || session.attaching),
  );
  const retryCommands = createPendingCommandKey();

  /** How long the read of a new answer may take before the page says so and offers to read again. */
  const SLOW_READ_MILLISECONDS = 1_000;
  /** The command whose new answer is slow to load. */
  let slowRead = $state<string | undefined>();
  const readingCommand = $derived(
    session.regeneration?.status === 'reading' ? session.regeneration.commandId : undefined,
  );
  $effect(() => {
    const command = readingCommand;
    if (command === undefined) return;
    // poll-reason: timer
    const timer = setTimeout(() => (slowRead = command), SLOW_READ_MILLISECONDS);
    return () => clearTimeout(timer);
  });
  /** What is said of the answer being written again. An ordinary read of it is part of the writing. */
  const regenerationSays = $derived.by(() => {
    const regeneration = session.regeneration;
    if (regeneration?.status !== 'reading') return regeneration?.status;
    if (regeneration.again === true) return 'readingAgain';
    return slowRead === regeneration.commandId ? 'reading' : 'running';
  });

  /**
   * Replaces the latest completed answer through the host-owned Bureau operation. While the page
   * says that the answer is being written, a press is the same request.
   */
  async function regenerateAnswer(messageId: string): Promise<void> {
    if (readingCommand !== undefined && regenerationSays === 'running') return;
    await session.regenerateAnswer(messageId);
  }

  /** The button last pressed in an alert that may go, and where the focus on it goes then. */
  let pressed: { readonly button: HTMLElement; readonly leave: () => void } | undefined;
  function leadFocus(event: MouseEvent, leave: () => void): void {
    const button = event.currentTarget;
    if (button instanceof HTMLElement && document.activeElement === button) {
      pressed = { button, leave };
    }
  }
  $effect(() => {
    // What an alert that holds such a button is drawn from.
    void [session.regeneration, session.failure, session.disconnected, connection.unreachable];
    if (pressed === undefined || pressed.button.isConnected) return;
    const { leave } = pressed;
    pressed = undefined;
    // Lost to the page, or caught by Chat's timeline; anywhere else the person has moved it.
    const active = document.activeElement;
    if (active === document.body || active?.getAttribute('role') === 'log') leave();
  });
  /**
   * Leaves the focus where a press of Regenerate on the answer's own row does. Only the latest
   * answer's row has one; an answer a newer message has come after leaves it in the message field.
   */
  function focusRegenerate(): void {
    const button = route?.querySelector<HTMLElement>('.chat-message-regenerate-button');
    if (button) button.focus({ preventScroll: true });
    else chat?.focusInput();
  }
  /**
   * Leaves the focus on the Reconnect of the alert that took the first one's place, and in the
   * message field once the chat is back: until then the field is off.
   */
  function focusAfterReconnect(): void {
    const button = route?.querySelector<HTMLElement>('[data-reconnect]');
    if (button) {
      button.focus({ preventScroll: true });
      pressed = { button, leave: focusAfterReconnect };
    } else void tick().then(() => chat?.focusInput());
  }

  /** Where an approval decided in Reviews can be read: its review, in the Done tab. */
  function reviewHrefOf(callId: string): string | undefined {
    const reviewId = entriesByCall.get(callId)?.reviewId;
    return reviewId === undefined
      ? undefined
      : router.href(
          `/reviews?tab=done&review=${encodeURIComponent(inboxKey({ source: 'bureau', id: reviewId }))}`,
        );
  }

  /** Ask again on an expired approval of the call. */
  function askAgainOf(callId: string): void {
    const entry = entriesByCall.get(callId);
    if (entry !== undefined) void askAgain(entry);
  }

  /** Retry this step on a failed call, of the turn it is in. */
  function retryStepOf(callId: string): void {
    const group = [...activity.groups.values()].find((candidate) =>
      candidate.entries.some((entry) => entry.callId === callId),
    );
    if (group !== undefined) void retryFailedStep(group.entries, callId);
  }

  /** Replays the exact interrupted turn only when its approval deadline has elapsed. */
  function askAgain(entry: ToolCallEntry): Promise<void> {
    return session.retryExpiredApproval(entry.callId, {
      tools: toolInfo,
      ...(entry.approvalKey === undefined ? {} : { approvalKey: entry.approvalKey }),
      // The rail state is already derived from the canonical expired review. Use this session's
      // clock as the retry fence so a stale/future action timestamp cannot block Ask again.
      expiredAt: session.clock.now(),
    });
  }

  /**
   * Runs the last turn again (Retry on the status line under a reply that stopped): a new run
   * answers the message the thread has, or, when the Bureau cannot do that, the message is sent
   * again (`ChatSessionState.retryTurn`). A call the run was interrupted on that may change things
   * goes back through its approval, so a chat set to Allow all is set to On changes first, and the
   * composer says so (the chat's "Allow for the rest of this chat" grant for the tool is forgotten,
   * `ChatSessionState.retryTurn`). When the setting cannot be changed, nothing is sent: the call
   * would otherwise run unasked.
   */
  async function retryTurn(): Promise<void> {
    const changing = session.interruptedCallsThatMayChange(toolInfo);
    const data = context.data;
    const question = session.lastQuestionId;
    if (changing.length > 0 && data?.permissionMode === 'allow-all') {
      const result = await changeSetting({
        commands: retryCommands,
        scope: sessionId,
        content: 'on-changes',
        send: (commandId) =>
          steerContext({
            contextId: sessionId,
            commandId,
            expectedRevision: data.configVersion,
            permissionMode: 'on-changes',
          }),
        reload: reloadContext,
        notices: SETTINGS.permissionNotices,
      });
      if (!result.applied) {
        warnUnlessLeft(result.notice ?? SETTINGS.permissionNotices.notChanged);
        return;
      }
      const onChanges = SETTINGS.permissionOptions.find((entry) => entry.value === 'on-changes');
      noted('toolCall', SETTINGS.permission, onChanges?.label ?? 'On changes asks');
      // The composer stayed open meanwhile, and a Retry now would be of the newer message (COR-3702).
      if (session.lastQuestionId !== question) return;
    }
    await session.retryTurn({ tools: toolInfo });
  }

  /**
   * The ordinary message a failed step asks the agent to handle. It deliberately identifies only
   * the call a person can see, never its arguments: the agent still decides how to retry under
   * the chat's current approval rules.
   */
  function failedStepRetryMessage(entry: ToolCallEntry, position: number, total: number): string {
    const details = toolInfo.get(entry.name);
    const name = toolDisplayName(entry.name, details?.title);
    return `Retry only failed step ${String(position + 1)} of ${String(total)}: ${name}. Keep completed work and follow the current approval rules.`;
  }

  /**
   * The retry message is available only for a failed call in the current final tool turn. Both
   * the rail and the selected-call panel ask this question before exposing their action; the
   * action itself fences the same group again after a permission change.
   */
  function retryMessageForFailedStep(
    entries: readonly ToolCallEntry[],
    callId: string,
  ): string | undefined {
    if (readOnly || !canRetryTurn || session.streaming) return undefined;
    const finalGroup = [...activity.groups.values()]
      .filter((group) => group.messageIds.some((id) => currentTurnMessageIds.has(id)))
      .at(-1);
    if (finalGroup?.entries !== entries) return undefined;
    const position = entries.findIndex((entry) => entry.callId === callId);
    const entry = entries[position];
    if (entry === undefined || entry.state !== 'failed') return undefined;
    return failedStepRetryMessage(entry, position, entries.length);
  }

  /**
   * Sends a new, ordinary chat request for one failed call in the final tool turn. This is not a
   * resume: the selected call is fenced to the current final turn before its human-readable
   * ordinal and tool name are sent as a normal request under its current permission and approval
   * rules.
   */
  async function retryFailedStep(entries: readonly ToolCallEntry[], callId: string): Promise<void> {
    const retryMessage = retryMessageForFailedStep(entries, callId);
    if (retryMessage === undefined) return;
    const position = entries.findIndex((entry) => entry.callId === callId);
    const entry = entries[position];
    if (entry === undefined || entry.state !== 'failed') return;

    const details = toolInfo.get(entry.name);
    // A failed changing call may already have made a partial change. Reset Allow all before the
    // ordinary request is submitted, exactly as a whole-turn retry does, so the next call asks.
    if (context.data?.permissionMode === 'allow-all' && details?.tier !== 'read-only') {
      const data = context.data;
      const result = await changeSetting({
        commands: retryCommands,
        scope: sessionId,
        content: 'on-changes',
        send: (commandId) =>
          steerContext({
            contextId: sessionId,
            commandId,
            expectedRevision: data.configVersion,
            permissionMode: 'on-changes',
          }),
        reload: reloadContext,
        notices: SETTINGS.permissionNotices,
      });
      if (!result.applied) {
        warnUnlessLeft(result.notice ?? SETTINGS.permissionNotices.notChanged);
        return;
      }
      const onChanges = SETTINGS.permissionOptions.find((option) => option.value === 'on-changes');
      noted('toolCall', SETTINGS.permission, onChanges?.label ?? 'On changes asks');
    }

    // Permission changes await a durable command. Do not let a formerly current row submit after
    // a newer tool turn replaces it while that command is in flight.
    const currentGroup = [...activity.groups.values()]
      .filter((group) => group.messageIds.some((id) => currentTurnMessageIds.has(id)))
      .at(-1);
    const currentEntry = currentGroup?.entries.find((candidate) => candidate.callId === callId);
    if (
      currentGroup?.entries !== entries ||
      currentEntry !== entry ||
      currentEntry.state !== 'failed'
    ) {
      return;
    }

    // Sending through the session adds a normal user turn without replacing the unsent composer
    // draft. Recheck the ordinary-send authority at this final fence: another turn may have begun
    // while a changing tool's permission reset was pending.
    if (!session.canRetryTurn || session.streaming) return;
    await session.send(retryMessage);
  }

  let branching = $state(false);
  let branchFailure = $state<string | undefined>(undefined);
  const branchCommands = createPendingCommandKey();
  // The reply the More menu's Branch branches from: the last one a branch can be made from.
  const lastBranchTarget = $derived(lastBranchPoint(session.conversation, branchPoints));

  /**
   * Where Branch on a message branches: a reply branches from itself, and a message the person sent
   * from just before it. `undefined` where the Bureau offers no branch (a run is going, or the
   * message follows no finished reply).
   */
  function branchTargetOf(message: { readonly id: string; readonly role: string }) {
    if (choosing || gone) return undefined;
    if (message.role === 'assistant') {
      return branchPoints.has(message.id) ? { messageId: message.id } : undefined;
    }
    if (message.role !== 'user') return undefined;
    const before = editForkPoint(session.conversation, message.id, branchPoints);
    return before === undefined ? undefined : { messageId: before };
  }

  /**
   * The model a reply was written by, by its name for a person: the one the Bureau recorded on the
   * reply's row, never the one the chat runs on now. `undefined` for a reply that records none.
   */
  function replyModelName(metadata: Readonly<Record<string, unknown>>): string | undefined {
    const replyModel = replyModelOf(metadata);
    return replyModel === undefined
      ? undefined
      : replyModelLabel(replyModel, models.data?.models ?? []);
  }

  /** What a refused or failed branch says: the Bureau's reason when it gave one, else `fault`. */
  function branchFailureText(error: unknown, fault: string): string {
    const reason = forkRefusalReason(error);
    const refused: Readonly<Record<string, string>> = CHAT_COPY.branch.refused;
    return (reason === undefined ? undefined : refused[reason]) ?? fault;
  }

  /**
   * Branches the chat through `messageId`, or before its first message when that is `null`, and
   * opens the branch. The original chat keeps what it had.
   */
  async function branchThrough(messageId: string | null): Promise<void> {
    branching = true;
    branchFailure = undefined;
    try {
      const branchId = await forkContext({
        contextId: sessionId,
        commandId: branchCommands.keyFor(sessionId, messageId ?? ''),
        throughMessageId: messageId,
      });
      branchCommands.confirmed();
      void queryClient.invalidateQueries({ queryKey: ['contexts'] });
      router.navigate(chatSessionPath(branchId));
    } catch (error) {
      // A conflict is the Bureau's final answer for that command, so the next attempt is a new one.
      // Any other fault, a Bureau that was shutting down included, may have come after the Bureau
      // created the branch, so the retry keeps its identifier and finds it.
      const reason = forkRefusalReason(error);
      if (reason !== undefined && Object.hasOwn(CHAT_COPY.branch.refused, reason)) {
        branchCommands.confirmed();
      }
      branchFailure = branchFailureText(error, CHAT_COPY.branch.fault);
    } finally {
      branching = false;
    }
  }

  /** Saves the conversation as a Markdown file. */
  function exportChat(): void {
    try {
      downloadTranscript({ title: displayTitle, agent, conversation: shown });
    } catch {
      showToast(CHAT_COPY.more.exportFault, { variant: 'danger', duration: 0 });
    }
  }

  let deciding = $state(false);
  /**
   * The last answer this page sent: while it is on its way, and while the run it continues streams,
   * the row says which one (Approving… or Denying…) and holds both buttons.
   */
  let decidingAs = $state<'approve' | 'deny' | undefined>();
  /** The calls this page decided itself, which are not "decided elsewhere" when their approval leaves the Bureau's list. */
  const decidedHere = new Set<string>();
  /**
   * Whether this page decided an approval since the thread was last read. The run it continues
   * streams the call's result, which carries no record of who decided; reading the thread when that
   * run stops shows the decision as it is kept (the denied row and its note), as a reload would.
   */
  let ownDecisionUnread = false;
  let wasStreaming = false;
  $effect(() => {
    const streaming = session.streaming;
    const stopped = wasStreaming && !streaming;
    wasStreaming = streaming;
    if (stopped && ownDecisionUnread) {
      ownDecisionUnread = false;
      void untrack(() => session.refresh()).catch(() => false);
    }
  });
  /** The calls whose approval was decided on another page while this one showed it waiting (`/reviews`). */
  let decidedAway = $state<ReadonlySet<string>>(new Set());
  /**
   * The calls decided on another page whose continuing run has not stopped since (design row 18i):
   * each says "running…" in place of its result. A call joins when its decision is told here
   * (`sayDecidedAway`), and every call leaves when the run the chat joined for it stops, or when
   * the chat waits on a person again, so a later message never reads an older decision as running.
   */
  let continuingCalls = $state<ReadonlySet<string>>(new Set());
  /** What a polite live region says about a decision made on another page: said once, then left. */
  let announcement = $state('');

  /** What a question that declares no schema takes: free text, answered in the composer. */
  const FREE_TEXT_SCHEMA = { type: 'string', title: CHAT_COPY.questionAnswerLabel } as const;
  let questionElement = $state<HTMLElement | undefined>();
  // How many of the open question's choices have number keys. It is read again
  // for each question, because the page stays mounted while the open question changes.
  let numberedChoices = $state(0);
  $effect(() => {
    void session.humanRequests[0]?.interruptId;
    numberedChoices = Math.min(9, choiceButtons(questionElement).length);
  });

  /** Whether an answer is held for its Undo window, which keeps the composer from taking a second. */
  let answerHeld = $state(false);
  // The composer answers while a question waits (or its answer is held for the Undo window): it reads
  // the choices above when the question draws some, and Answer when it takes free text.
  const answering = $derived(
    (session.humanRequests.length > 0 && !session.streaming) || answerHeld,
  );
  /** The question whose answer was just sent, kept on show as "You answered" while the run goes on. */
  let sentRequest = $state.raw<(typeof session.humanRequests)[number] | undefined>();
  // The run reports a question as it parks, a moment before the turn that carried it is over; a
  // message sent in between would be a follow-up, so the question waits for the turn's end. Once its
  // answer is sent the question stays, answered, while the run continues.
  const shownRequests = $derived.by(() => {
    if (!session.streaming) return session.humanRequests.slice(0, 1);
    return sentRequest === undefined ? [] : [sentRequest];
  });
  $effect(() => {
    // A question that is open again, or none at all, is not the one that was sent.
    if (!session.streaming && sentRequest !== undefined) {
      const open = session.humanRequests[0];
      if (open?.interruptId !== sentRequest.interruptId) sentRequest = undefined;
    }
  });

  // Choice questions can occupy Chat's composer dock. A text question remains in its transcript
  // row because its answer belongs in the composer. Chat places each question exactly once, in the
  // dock or in the transcript (`hostQuestions`); this page says which may dock and draws them.
  const DOCKED_QUESTION_KINDS: ReadonlySet<QuestionKind> = new Set([
    'choice',
    'choice-other',
    'boolean',
    'multiple',
  ]);
  const hostQuestions = $derived(
    shownRequests.map((request) => ({
      id: request.interruptId,
      dockable:
        !session.streaming &&
        sentRequest === undefined &&
        request.schema !== undefined &&
        DOCKED_QUESTION_KINDS.has(classifyQuestion(request.schema as never)),
    })),
  );

  /** How many files the rows before `messageId` carry, so each tile names its own position. */
  function filesBefore(messageId: string): number {
    let count = 0;
    for (const id of session.conversation.ids) {
      if (id === messageId) break;
      const earlier = session.conversation.messages[id];
      if (earlier !== undefined) count += assetsOf(earlier).length;
    }
    return count;
  }

  async function uploadQuestionFile(file: File, signal: AbortSignal): Promise<string> {
    const asset = await uploadAsset(file, { signal });
    return asset.assetId;
  }

  /** When a row was written, in epoch milliseconds, or `undefined` when it carries no readable time. */
  function askedAt(createdAt: unknown): number | undefined {
    if (typeof createdAt !== 'string') return undefined;
    const time = Date.parse(createdAt);
    return Number.isFinite(time) ? time : undefined;
  }

  /** The Bureau round carried by a result row, used to fence same-row approval renewals. */
  function approvalRound(
    row: (typeof session.conversation.messages)[string] | undefined,
  ): number | undefined {
    const bureau = row?.metadata['@lostgradient/bureau'];
    if (typeof bureau !== 'object' || bureau === null) return undefined;
    const round = Reflect.get(bureau, 'round');
    return typeof round === 'number' ? round : undefined;
  }

  // Review expiry is authoritative only for the matching run, call and round. A later pending
  // review must clear the old terminal marker so a stale read cannot expire fresh approval.
  let expiredApprovalAt = $state<Record<string, string>>({});
  let observedPendingApprovalExpiry = $state<
    Record<string, { readonly expiresAt: string; readonly round: number }>
  >({});
  const historicalReviewReads = new Set<string>();
  const historicalReviewTerminalReads = new Map<string, number>();
  const historicalReviewKeyByIdentity = new Map<string, string>();
  let historicalReviewGeneration = 0;

  const approvalReviewCandidates = $derived.by(() =>
    Object.values(session.conversation.messages).flatMap((row) => {
      const result = row.toolResult;
      if (result?.outcome !== 'action_required' || result.action?.type !== 'approval') return [];
      const parsed = parseStepRowIdentifier(row.id);
      if (parsed?.kind !== 'result') return [];
      const rawCallId = parsed.callId ?? result.providerCallId ?? result.callId;
      return [
        {
          callId: result.callId,
          rawCallId,
          rowId: row.id,
          expectedAction: result.action,
          reviewId: `approval:${parsed.runId}:${rawCallId}`,
          runId: parsed.runId,
          key: `approval:${parsed.runId}:${rawCallId}:${row.id}:round:${approvalRound(row) ?? 'unknown'}`,
          round: approvalRound(row),
        },
      ];
    }),
  );

  function approvalKeyForResult(
    result: (typeof session.approvals)[number]['result'],
  ): string | undefined {
    const row = Object.values(session.conversation.messages).find(
      (candidate) =>
        candidate.toolResult === result && candidate.toolResult.action?.type === 'approval',
    );
    const parsed = row === undefined ? undefined : parseStepRowIdentifier(row.id);
    const rawCallId = parsed?.callId ?? result.providerCallId ?? result.callId;
    return parsed?.kind === 'result' && row !== undefined
      ? `approval:${parsed.runId}:${rawCallId}:${row.id}:round:${approvalRound(row) ?? 'unknown'}`
      : undefined;
  }

  /** Each approval the conversation waits on, as the question it asks and the call it belongs to. */
  const approvals = $derived(
    session.approvals.map(({ message, result }) => {
      const call = Object.values(session.conversation.messages).find(
        (row) => row.toolCall?.id === result.callId,
      )?.toolCall;
      const content = typeof message.content === 'string' ? message.content : undefined;
      const declared = result.action.type === 'approval' ? result.action.message : undefined;
      // The name the approval reports the tool by (`plugin:tool` for a plugin's tool), not the
      // provider's `plugin__tool` the model called it by (COR-1879); the call's name until the
      // Bureau's pending reviews have been read.
      // Of this chat only: a call's identifier is the model's or the tool's, so another chat's
      // pending review can carry the same one, and the grant would be made on that chat's.
      const reviewed = pendingReviews.data?.find(
        (review) =>
          review.kind === 'tool-approval' &&
          review.sessionId === sessionId &&
          review.approval.callId === result.callId,
      );
      const toolName = reviewed?.kind === 'tool-approval' ? reviewed.approval.toolName : call?.name;
      // The policy's reason, from the review when it has been read, else from the parked row or the
      // message the Bureau fell back to it with (COR-2438): never the question, and it says the mode.
      const reviewedReason =
        reviewed?.kind === 'tool-approval' ? reviewed.approval.reason : undefined;
      const reason = policyReasonOf(reviewedReason, content, declared);
      const summary = declaredSummary(declared, content, reviewedReason);
      const approvalKey =
        approvalKeyForResult(result) ?? session.parkedApprovalKeys.get(result.callId);
      const observedExpiry =
        approvalKey === undefined
          ? undefined
          : observedPendingApprovalExpiry[approvalKey]?.expiresAt;
      const durableExpiry = approvalKey === undefined ? undefined : expiredApprovalAt[approvalKey];
      return {
        toolCallId: result.callId,
        reviewId: reviewed?.id,
        ofTask: reviewed?.caller?.task === true,
        approvalKey,
        action:
          result.action.type === 'approval'
            ? {
                ...result.action,
                ...(observedExpiry !== undefined
                  ? { expiresAt: observedExpiry }
                  : result.action.expiresAt === undefined && durableExpiry !== undefined
                    ? { expiresAt: durableExpiry }
                    : {}),
              }
            : undefined,
        toolName,
        // When the Bureau's review says so; else when the thread recorded the ask, which is the same
        // moment for an approval that was parked on a call.
        requestedAt: reviewed?.requestedAt ?? askedAt(message.createdAt),
        // A tool set to Always asks on every call, so allowing it for the chat is not offered.
        alwaysAsks: reasonSaysAlways(reason),
        // Asked by the tool's name as a person reads it ("Run Discover agents?"), not its identifier.
        question: approvalQuestion({
          toolName:
            call === undefined
              ? (toolName ?? 'a tool')
              : toolDisplayName(call.name, toolInfo.get(call.name)?.title),
          arguments: call?.arguments,
          summary,
        }),
      };
    }),
  );
  const approvalsByCall = $derived(
    new Map(approvals.map((entry) => [entry.toolCallId, entry] as const)),
  );
  /**
   * Whether what the run waits on is known and nothing is reading or deciding it now, so a call
   * parked on an approval the run does not wait on can be told apart from one about to be.
   */
  const approvalsSettled = $derived(
    session.historySettled && !session.streaming && !session.attaching && !deciding,
  );
  /** Whether `entry` waits on an approval no run waits on any more (COR-2438). */
  function lapsed(entry: ToolCallEntry): boolean {
    return approvalLapsed(entry, {
      waiting: session.waitingApprovals,
      refused: session.refusedApprovals,
      reviewed: reviewedCalls,
      parked: context.data?.activity === 'awaiting-input',
      settled: approvalsSettled,
    });
  }
  function displayEntry(original: ToolCallEntry): ToolCallEntry {
    // A parked call no run waits on is shown as what it is: no Waiting badge, no Deny or Approve.
    const entry = lapsed(original) ? { ...original, lapsed: true } : original;
    if (entry.railId !== undefined) return entry;
    // The rail keys its rows by this id, so an id that changed under a drawn row would remount it
    // and drop what the approver had ticked or typed: the first id a call is shown with stays.
    let drawnId = shownRailIds.get(entry.callId);
    if (drawnId === undefined) {
      const reviewId = approvalsByCall.get(entry.callId)?.reviewId;
      drawnId = reviewId === undefined ? entry.callId : `${reviewId}:call:${entry.callId}`;
      shownRailIds.set(entry.callId, drawnId);
    }
    return drawnId === entry.callId ? entry : { ...entry, railId: drawnId };
  }
  /** Not reactive on purpose: it only remembers, so a render never reads its own write. */
  const shownRailIds = new Map<string, string>();
  /**
   * The calls whose review said they are a remote agent's, which a decision made here takes off the
   * list before the outcome's row says so. Not reactive, as above.
   */
  const taskCalls = new Set<string>();
  function approvalIsLive(approval: (typeof approvals)[number]): boolean {
    const expiry = approval.action?.expiresAt;
    return expiry === undefined || Date.parse(expiry) > Date.now();
  }
  // A call with no answer that nothing is working on any more was interrupted.
  // A failure the transcript already says, on the row it belongs to, is not said again above it: a
  // message that never got an answer is marked "Not sent". A Retry that sent nothing, or a
  // Stop that stopped nothing, is a failure of its own, which the failed turn's line does not say. A
  // chat that is gone says why by itself.
  const failureShownInTranscript = $derived(
    (session.failureOfRetry || session.failureOfStop ? gone : retryNoteId !== undefined) ||
      (!session.failureOfStop && reconnectOnTurn()) ||
      session.failureSaidByRow ||
      (session.failureOnLine && lastStop?.state.kind === 'failed') ||
      (session.failureWasTransport &&
        Object.values(session.conversation.messages).some(
          (row) => row.metadata['_deliveryStatus'] === 'failed',
        )),
  );
  /** Whether the alert of a Stop that failed is on screen and carries the chat's Reconnect. */
  const stopFailureReconnects = $derived(
    session.failureOfStop &&
      session.approvalNotice === undefined &&
      !failureShownInTranscript &&
      !choosing &&
      session.disconnected &&
      !connection.unreachable,
  );
  // Something other than the stream holds the last turn, so it has not finished: a run the Bureau
  // still reports going, an approval or a question waiting, or a failure shown above the chat.
  // A function, read inside the derived values that decide the outcome, which come before the
  // approvals and questions it reads.
  function turnHeld(): boolean {
    // A Retry holds it too: the run it joins has begun a reply and written nothing yet, which is not
    // an agent that finished without an answer (COR-3702).
    return (
      runGoing ||
      session.retryHoldsTurn ||
      approvals.length > 0 ||
      shownRequests.length > 0 ||
      session.failure !== undefined
    );
  }
  // The Bureau's time, which a running call's duration counts to. It moves only while a call runs,
  // a tenth of a second at a time, which is the precision the rail prints.
  const RUNNING_CALL_TICK_MILLISECONDS = 100;
  let bureauNow = $state(session.clock.now());
  const activity = $derived(
    toolGroups(session.conversation, {
      runActive: runGoing,
      tools: toolInfo,
      expiredApprovalAt: new Map([
        ...Object.entries(expiredApprovalAt).flatMap(([key, value]) => {
          const timestamp = Date.parse(value);
          if (!Number.isFinite(timestamp)) return [];
          const approval = approvals.find((candidate) => candidate.approvalKey === key);
          const candidate = approvalReviewCandidates.find((entry) => entry.key === key);
          const toolCallIds = new Set(
            [approval?.toolCallId, candidate?.callId, candidate?.rawCallId].filter(
              (id): id is string => id !== undefined,
            ),
          );
          return toolCallIds.size === 0
            ? [[key, timestamp] as const]
            : [
                [key, timestamp] as const,
                ...[...toolCallIds].map((id) => [id, timestamp] as const),
              ];
        }),
        ...approvals.flatMap((approval) => {
          const key = approval.approvalKey;
          const expiresAt = approval.action?.expiresAt;
          const timestamp = expiresAt === undefined ? Number.NaN : Date.parse(expiresAt);
          if (!Number.isFinite(timestamp) || timestamp > bureauNow) return [];
          return key === undefined
            ? [[approval.toolCallId, timestamp] as const]
            : [[key, timestamp] as const, [approval.toolCallId, timestamp] as const];
        }),
      ]),
      observedApprovalAt: new Map(
        Object.entries(observedPendingApprovalExpiry).flatMap(([key, value]) => {
          const timestamp = Date.parse(value.expiresAt);
          return Number.isFinite(timestamp) ? [[key, timestamp] as const] : [];
        }),
      ),
      carriedApprovalRailIds: session.parkedApprovalRailIds,
      timing: {
        now: bureauNow,
        callStarts: session.callStarts,
        callEnds: session.callEnds,
        ...(session.stoppedAt === undefined ? {} : { stoppedAt: session.stoppedAt }),
      },
    }),
  );
  // Whether an approval holds the chat on its person, for the status and for what holds Archive.
  const approvalWaits = $derived(
    approvalHoldsChat(
      [...activity.groups.values()]
        .flatMap((group) => group.entries)
        .filter((entry) => !lapsed(entry)),
      context.data?.activity,
    ),
  );
  // The chat's state beside its title, in the shared status words: a person's turn first, then a
  // run going, then how the last one ended. A new chat, and one with nothing said yet, has none.
  // The approval the chat was parked on lapsed and nothing else waits (COR-2438): the Bureau may
  // still say the chat is parked on input, but no run goes and nobody can answer. The header says
  // so and the chat list reads it from `lapsedChats`, so both say what the card says.
  /**
   * The calls drawn as no longer waiting, which Chat is told too: its result still asks, and Chat
   * would otherwise keep reminding over the composer of an approval nobody can answer (COR-2438).
   */
  const lapsedCalls = $derived(
    new Set(
      [...activity.groups.values()]
        .flatMap((group) => group.entries)
        .filter((entry) => lapsed(entry))
        .map((entry) => entry.callId),
    ),
  );
  /** Every call of the transcript as the page reads it, by id: what Chat's one timeline and card are told (COR-2723). */
  const entriesByCall = $derived(
    new Map(
      [...activity.groups.values()].flatMap((group) =>
        group.entries.map((entry) => [entry.callId, displayEntry(entry)] as const),
      ),
    ),
  );
  /** The call's sentence on the timeline, in the tense the call is in. */
  function describeCall(call: ToolCall, result?: ToolResult): ToolCallPresentation {
    if (call.name === 'codex:command' || call.name === 'codex:file-change') {
      const args = codexToolArguments(call.arguments);
      if (call.name === 'codex:command' && args?.command !== undefined) {
        if (result === undefined)
          return { verb: 'Running', detail: `${args.command}…`, kind: 'execute', tense: 'present' };
        const commandResult = codexToolResult(call.name, result);
        const command = commandResult?.kind === 'command' ? commandResult : undefined;
        const verb =
          command?.status === 'declined'
            ? 'Asked to run'
            : codexCommandFailedToStart(command)
              ? 'Failed to run'
              : 'Ran';
        return {
          verb,
          detail: args.command,
          kind: 'execute',
          tense: 'past',
        };
      }
      if (call.name === 'codex:file-change' && args?.paths !== undefined) {
        const paths = args.paths;
        return {
          verb: result === undefined ? 'Editing' : 'Edited',
          detail: paths.length === 1 ? (paths[0] ?? 'a file') : `${paths.length} files`,
          kind: 'write',
          tense: result === undefined ? 'present' : 'past',
        };
      }
    }
    const entry = entriesByCall.get(call.id);
    return describeToolCall(
      call,
      result,
      entry,
      toolInfo,
      entry !== undefined && continuesAfterDecision(entry, decisionContext),
    );
  }
  /** What the page knows of an approval that its action does not carry: whether it can be undone, and why the agent asks. */
  function describeAsked(callId: string): ChatApprovalDetails | undefined {
    const disclosure = approvalsByCall.get(callId)?.action as ApprovalDisclosure | undefined;
    // An action whose arguments name its amount has its facts listed and, where the page can name
    // it (a refund), its primary named, whether or not it can be undone; any other keeps plain
    // Approve and the input rows.
    const entry = entriesByCall.get(callId);
    const irreversible = disclosure?.irreversible;
    const named = approvalNaming(entry);
    // The agent's own reason in its arguments is why it asks, when the Bureau recorded none.
    const why = disclosure?.why ?? (named.facts.length === 0 ? undefined : approvalReason(entry));
    const risk = approvalRisk(entry?.tier, undefined);
    return {
      ...(risk === undefined ? {} : { risk }),
      ...(irreversible === undefined ? {} : { irreversible }),
      requiresSecondPress: approvalNeedsSecondPress(irreversible, entry),
      ...(why === undefined ? {} : { why }),
      // The action's own name on the primary, and the facts a person weighs it by (Tool, Target,
      // Amount).
      ...(named.approveLabel === undefined ? {} : { approveLabel: named.approveLabel }),
      ...(named.facts.length === 0 ? {} : { facts: named.facts }),
    };
  }
  /** What the page knows of one call beyond its messages: where the page reads it differently, the clock its time ran on, and where its answer lives. */
  function factsOf(callId: string, pair?: ToolCallPair): ToolCallHostFacts | undefined {
    const entry = entriesByCall.get(callId);
    const name = pair?.call.name ?? entry?.name;
    if (name === 'codex:command' || name === 'codex:file-change') {
      const nativeResult =
        codexToolResult(name, pair?.result) ?? codexActivity(name, entry?.result);
      const decision = codexDecisionLine(nativeResult?.approvalDecision);
      const command = nativeResult?.kind === 'command' ? nativeResult : undefined;
      const exit = command?.exitCode;
      let resultSummary = exit == null ? undefined : `exit ${exit}`;
      if (nativeResult?.kind === 'files' && nativeResult.changes.length > 0) {
        let added = 0;
        let removed = 0;
        for (const { diff } of nativeResult.changes) {
          const counts = countPatchChanges(diff);
          added += counts.added;
          removed += counts.removed;
        }
        resultSummary = `${added} added, ${removed} removed`;
      }
      const resultLine = [decision, resultSummary].filter((part) => part !== undefined).join(', ');
      const status =
        command?.status === 'declined' || nativeResult?.approvalDecision?.outcome === 'deny'
          ? 'denied'
          : command?.status === 'failed' ||
              (exit != null && exit !== 0) ||
              pair?.result?.outcome === 'error'
            ? 'failed'
            : entry?.state === 'interrupted'
              ? 'interrupted'
              : undefined;
      const startedAt = session.callStarts.get(callId);
      return {
        pinned: true,
        inlineDuration: name === 'codex:command',
        inlineOutput: nativeResult !== undefined,
        resultLine,
        ...(status === undefined ? {} : { status }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(command?.durationMs == null ? {} : { durationMilliseconds: command.durationMs }),
      };
    }
    if (entry === undefined) return undefined;
    const group =
      entry.state === 'failed'
        ? [...activity.groups.values()].find((candidate) =>
            candidate.entries.some((candidateEntry) => candidateEntry.callId === callId),
          )
        : undefined;
    const facts = toolCallFacts(entry, {
      decisions: decisionContext,
      opensPanel:
        chatToolPanelFor(entry) !== undefined && structuredResultText(entry) !== undefined,
      startedAt: session.callStarts.get(callId),
      retryable:
        group !== undefined && retryMessageForFailedStep(group.entries, callId) !== undefined,
    });
    if (entry.name.replace('__', ':') === 'codex:delegate' && entry.state === 'done') {
      return { ...facts, resultLine: '' };
    }
    return facts;
  }
  /** What the page sets on an approval's card: who asked, why nobody can answer it, the grant it offers, and what is true of the connection. */
  function approvalAppearanceOf(callId: string): ToolApprovalAppearance | undefined {
    const entry = entriesByCall.get(callId);
    const asked = approvalsByCall.get(callId);
    if (entry === undefined && asked === undefined) return undefined;
    const disclosure = asked?.action as ApprovalDisclosure | undefined;
    const unavailableReason = agentUnavailable
      ? CHAT_COPY.approval.unavailable(unavailableName, pluginTitle)
      : entry?.lapsed === true
        ? CHAT_COPY.approval.lapsed
        : undefined;
    // A decision made on another page while this one was open is a receipt that names the place.
    const decidedIn = entry === undefined ? undefined : decidedPlace(entry, decisionContext);
    const decidedInHref = reviewHrefOf(callId);
    // What the call was given is read in the open, whatever else the action says of the operation.
    const askedOperation = asked?.action?.operation;
    const operation = (
      entry === undefined
        ? undefined
        : {
            ...(askedOperation ?? { kind: 'other' }),
            // What the card lists as facts (the order, the amount in dollars) and as why is not
            // also read as raw input.
            argsPreview: withoutNamedFacts(
              (askedOperation as { argsPreview?: unknown } | undefined)?.argsPreview ??
                entry.arguments,
              describeAsked(callId)?.facts !== undefined,
            ),
          }
    ) as ApprovalOperation | undefined;
    const denialOutcome = entry === undefined ? undefined : deniedApprovalOutcome(entry);
    if (asked?.ofTask === true) taskCalls.add(callId);
    const decision = entry?.decision;
    const noteWithheld =
      decision === undefined ? taskCalls.has(callId) : decision.noteWithheld === true;
    return {
      // The note on a remote agent's task is kept for people, and its agent isn't given it.
      ...(noteWithheld ? { noteDescription: REVIEWS_COPY.taskNote.field } : {}),
      ...(noteWithheld && decision?.outcome !== 'approved'
        ? { decisionNoteCaption: REVIEWS_COPY.taskNote.denied }
        : {}),
      source: agentShown,
      // The tool's name for a person, in the card's own words ("Allow Update ticket for …").
      ...(entry?.title === undefined ? {} : { toolLabel: entry.title }),
      // A reader who may not decide sees no card, whether it waits or was decided.
      ...(readOnly ? { hidden: true } : {}),
      ...(operation === undefined ? {} : { operation }),
      ...(decidedIn === undefined
        ? {}
        : { decidedIn, ...(decidedInHref === undefined ? {} : { decidedInHref }) }),
      ...(asked?.question === undefined ? {} : { question: asked.question }),
      ...(asked?.requestedAt === undefined ? {} : { requestedAt: asked.requestedAt }),
      ...(disclosure?.consequence === undefined ? {} : { consequence: disclosure.consequence }),
      // A denied, known refund has a durable action plus approval outcome, so its receipt can say
      // that no refund was issued. A generic refusal has no equally trustworthy effect to claim.
      ...(denialOutcome === undefined ? {} : { result: denialOutcome }),
      ...(entry?.approvalExpiresAt === undefined
        ? {}
        : { expiresAt: new Date(entry.approvalExpiresAt).toISOString() }),
      ...(unavailableReason === undefined
        ? {
            ...(asked?.alwaysAsks === true
              ? {}
              : { rememberScope: CHAT_COPY.approval.rememberScope }),
            ...(connection.unreachable ? { disabledReason: CHAT_COPY.approval.unreachable } : {}),
            ...(noProvider && availability?.kind !== 'unconfigured'
              ? { footnote: CHAT_COPY.approval.continuesOnProvider(agentShown) }
              : {}),
            ...(deciding || session.streaming ? { resolving: decidingAs ?? 'approve' } : {}),
          }
        : { unavailable: true, unavailableReason }),
    };
  }
  /** The page's facts for Chat's timeline and approval cards, and the plugin panel under a finished call. */
  // The call whose panel is open beside the conversation, with where it falls in its turn. A call
  // that is gone (the page moved to another chat, or the turn was read again without it) has none.
  let selectedCallId = $state<string | undefined>();
  const selectedCall = $derived.by(() => {
    if (selectedCallId === undefined) return undefined;
    for (const group of activity.groups.values()) {
      const index = group.entries.findIndex((entry) => entry.callId === selectedCallId);
      const entry = group.entries[index];
      if (entry !== undefined) {
        const retryMessage = retryMessageForFailedStep(group.entries, entry.callId);
        return {
          entry: displayEntry(entry),
          number: index + 1,
          total: group.entries.length,
          retryMessage,
          retry: () => void retryFailedStep(group.entries, entry.callId),
        };
      }
    }
    return undefined;
  });
  const selectedCallRetry = $derived.by(() => {
    const selected = selectedCall;
    if (selected?.retryMessage === undefined) return undefined;
    return { retryMessage: selected.retryMessage, onRetry: selected.retry };
  });
  function inspectCall(callId: string): void {
    selectedCallId = selectedCallId === callId ? undefined : callId;
  }
  // Closing the panel hands focus back to the row that opened it.
  async function focusCallRow(callId: string): Promise<void> {
    await tick();
    for (const row of route?.querySelectorAll<HTMLElement>('[data-cinder-tool-call-row]') ?? []) {
      if (row.dataset['cinderToolCallRow'] === callId) {
        row.focus();
        return;
      }
    }
  }
  function closeCallPanel(): void {
    const callId = selectedCallId;
    selectedCallId = undefined;
    if (callId !== undefined) void focusCallRow(callId);
  }
  const toolCallHost = $derived<ToolCallHost>({
    facts: factsOf,
    // A failed call, and a call with a plugin panel, open in the call's panel beside the
    // conversation; the page keeps the times to the tenth of a second.
    onInspect: inspectCall,
    inspectedId: selectedCallId,
    formatDuration: formatCallDuration,
    // The page is read by people: no connector slugs, statuses as badges, each fact said once.
    restrained: true,
    decisionReview: reviewInDeck,
    // The time a turn's calls were under way: calls that ran together count once (row 21q).
    groupDuration: (callIds) =>
      [...activity.groups.values()].find((group) => group.entries[0]?.callId === callIds[0])
        ?.durationMilliseconds,
    approval: approvalAppearanceOf,
    panel: resultPanel,
  });
  const parkedOnLapsed = $derived(
    lapsedCalls.size > 0 &&
      !approvalWaits &&
      shownRequests.length === 0 &&
      !session.streaming &&
      context.data?.activity === 'awaiting-input',
  );
  $effect(() => {
    // A fresh turn or a real wait revokes an earlier refusal.
    const contextActivity = context.data?.activity;
    if (
      (contextActivity !== undefined && contextActivity !== 'awaiting-input') ||
      (session.waitingApprovals?.size ?? 0) > 0 ||
      session.humanRequests.length > 0
    ) {
      untrack(() => lapsedChats.delete(sessionId));
    }
  });
  /** Whether the chat's latest run stopped without failing, as the runs say; `undefined` until read. */
  let latestRunStopped = $state<boolean | undefined>();
  const chatStatus = $derived.by(() => {
    if (choosing || Object.keys(session.conversation.messages).length === 0) return undefined;
    if (endedByRestart) return codexAgent ? CHAT_COPY.status.stopped : CHAT_COPY.status.ended;
    if (approvalWaits || shownRequests.length > 0 || codexApproval !== undefined)
      return CHAT_COPY.status.waiting;
    if (runGoing && !parkedOnLapsed) return CHAT_COPY.status.running;
    // `shown` intentionally removes the canonical stopped/failed line once its richer outcome
    // row owns it. Keep the title state attached to that durable stop, not that filtered view.
    // The same word the chat list says for the same run (`settledStatusWord`), from the same fact:
    // whether the latest run stopped (`chatsWithStoppedRun`), not whether this page still draws an
    // outcome row for it: Discard removes the row and the run stays stopped. Until the runs are
    // read, the stopped turn the page draws stands in.
    return settledStatusWord({
      failed: lastStop?.state.kind === 'failed' || retryNoteId !== undefined,
      ended: false,
      stopped: latestRunStopped ?? lastStop?.state.kind === 'stopped',
    });
  });
  /** The Badge tone of each status word beside the title. */
  function chatStatusTone(word: string): 'warning' | 'info' | 'danger' | 'neutral' | 'success' {
    if (word === CHAT_COPY.status.waiting) return 'warning';
    if (word === CHAT_COPY.status.running) return 'info';
    if (word === CHAT_COPY.status.failed) return 'danger';
    if (word === CHAT_COPY.status.ended || word === CHAT_COPY.status.stopped) return 'neutral';
    return 'success';
  }
  // What holds Archive back in the More menu, in the order and the words of the status: the
  // person's turn first (an approval, or else a question), then a run going. The Bureau refuses to
  // archive a chat in either state, so the menu says why before it is pressed.
  const archiveBlock = $derived.by<'approval' | 'question' | 'running' | undefined>(() => {
    if (chatStatus === CHAT_COPY.status.waiting) return approvalWaits ? 'approval' : 'question';
    if (runGoing) return 'running';
    return undefined;
  });
  $effect(() => {
    // Re-read the canonical review when the pending-review poll changes status or round.
    void pendingReviews.data;
    const generation = ++historicalReviewGeneration;
    for (const candidate of approvalReviewCandidates) {
      const identity = `${candidate.reviewId}:${candidate.rowId}`;
      const previousKey = historicalReviewKeyByIdentity.get(identity);
      if (previousKey !== undefined && previousKey !== candidate.key) {
        const previousExpiry = expiredApprovalAt[previousKey];
        if (previousExpiry !== undefined && expiredApprovalAt[candidate.key] === undefined) {
          expiredApprovalAt = { ...expiredApprovalAt, [candidate.key]: previousExpiry };
        }
        const previousTerminalRound = historicalReviewTerminalReads.get(previousKey);
        if (previousTerminalRound !== undefined) {
          historicalReviewTerminalReads.set(candidate.key, previousTerminalRound);
        }
      }
      historicalReviewKeyByIdentity.set(identity, candidate.key);
    }
    const controllers = new Map<string, AbortController>();
    for (const candidate of approvalReviewCandidates) {
      if (historicalReviewReads.has(candidate.key)) continue;
      historicalReviewReads.add(candidate.key);
      const controller = new AbortController();
      controllers.set(candidate.key, controller);
      void getBureauReview(candidate.reviewId, { signal: controller.signal })
        .then((review) => {
          if (controller.signal.aborted || generation !== historicalReviewGeneration)
            return undefined;
          if (
            review.kind !== 'tool-approval' ||
            review.runId !== candidate.runId ||
            review.approval.callId !== candidate.rawCallId
          )
            return undefined;
          const terminalRound = historicalReviewTerminalReads.get(candidate.key) ?? -1;
          if (review.status === 'pending') {
            // A pending read from the terminal round can be an older request resolving after the
            // terminal review. It must not restore the future deadline over the authoritative
            // terminal marker; only a strictly newer round represents a renewed approval.
            if (review.round <= terminalRound) return undefined;
            if (review.round > terminalRound) delete expiredApprovalAt[candidate.key];
            const expiresAt =
              review.approval.action.type === 'approval'
                ? review.approval.action.expiresAt
                : undefined;
            if (
              expiresAt !== undefined &&
              review.round >= (observedPendingApprovalExpiry[candidate.key]?.round ?? -1)
            ) {
              session.controller.reconcileApprovalExpiry({
                toolCallId: candidate.callId,
                expiresAt,
                expectedAction: candidate.expectedAction,
              });
              observedPendingApprovalExpiry = {
                ...observedPendingApprovalExpiry,
                [candidate.key]: { expiresAt, round: review.round },
              };
            }
          } else if (review.status === 'expired' && review.round >= terminalRound) {
            // A terminal review is authoritative even when the original action deadline was
            // serialized in a different clock domain or remains future-dated in the transcript.
            const now = session.clock.now();
            const expiresAt = new Date(expiredAt(review, now)).toISOString();
            // The terminal review can arrive after the approval clock's last tick. Advance the
            // rail's projection clock with the same observation used to clamp the marker, so the
            // canonical rail and card settle in the same render.
            bureauNow = now;
            session.controller.reconcileApprovalExpiry({
              toolCallId: candidate.callId,
              expiresAt,
              expectedAction: candidate.expectedAction,
            });
            expiredApprovalAt = {
              ...expiredApprovalAt,
              [candidate.key]: expiresAt,
            };
            const { [candidate.key]: _cleared, ...remainingObservedExpiry } =
              observedPendingApprovalExpiry;
            observedPendingApprovalExpiry = remainingObservedExpiry;
            historicalReviewTerminalReads.set(candidate.key, review.round);
          }
          return undefined;
        })
        .catch(() => undefined)
        .finally(() => {
          controllers.delete(candidate.key);
          historicalReviewReads.delete(candidate.key);
        });
    }
    return () => {
      for (const [key, controller] of controllers) {
        controller.abort();
        historicalReviewReads.delete(key);
      }
    };
  });
  const callRunning = $derived(
    [...activity.groups.values()].some((group) =>
      group.entries.some((entry) => entry.state === 'running'),
    ),
  );
  // An approval can expire while its call is parked, so the clock must keep advancing for live
  // approval deadlines too. Otherwise the expiry projection recomputes against the timestamp from
  // before the deadline and remains visually pending.
  const clockNeedsRefresh = $derived(callRunning || approvals.some(approvalIsLive));
  $effect(() => {
    // Read once on every dependency transition, including when a terminal review makes the
    // approval non-live and tears down the interval. Otherwise toolGroups can retain the tick from
    // before the terminal marker while the card reads the current Bureau clock.
    bureauNow = untrack(() => session.clock.now());
    if (!clockNeedsRefresh) return;
    // poll-reason: clock
    const timer = setInterval(() => {
      bureauNow = session.clock.now();
    }, RUNNING_CALL_TICK_MILLISECONDS);
    return () => clearInterval(timer);
  });
  const panels = createQuery(
    () => ({
      queryKey: queryKeys.hostPanels(),
      queryFn: ({ signal }) => getPanels({ signal }),
      retry: false,
    }),
    undefined,
  );
  // Host context is sent through postMessage; keep it raw so the bridge receives a structured-
  // cloneable object rather than a deeply proxied Svelte state value.
  let mcpHostContext = $state.raw<McpUiHostContext>({ theme: 'light' });

  onMount(() => {
    const root = document.documentElement;
    const update = (): void => {
      mcpHostContext = readMcpHostContext(root);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  });
  // Every panel with a `chat-tool` placement, for any agent tool a plugin names (COR-2214).
  const chatToolPanels = $derived(
    (panels.data ?? []).filter((panel) => chatToolsOf(panel).length > 0),
  );
  /** The panel placed on this call's agent tool, whether the call arrives as `plugin:name` or `plugin__name`. */
  const chatToolPanelFor = (entry: ToolCallEntry) =>
    chatToolPanels.find(
      (candidate) =>
        chatToolsOf(candidate).includes(entry.name) ||
        chatToolsOf(candidate).includes(entry.name.replace('__', ':')),
    );
  // A finished call's result as the panel receives it: a plain JSON object that did not fail
  // (`tool-call-panel-result.ts`), so an invalid or stale proposal opens no panel.
  const structuredResultText = (entry: ToolCallEntry): string | undefined =>
    panelResultText(entry.result);

  // A decision made somewhere else (`/reviews`, a run's page, another tab) is written into the
  // conversation by the Bureau, and this page is not told. While the conversation waits on a person,
  // the Bureau's pending reviews are read again when `bureau.events` reports a review (the shell
  // invalidates them), and every few seconds while that feed is not live. When a review this page has seen
  // pending is no longer pending, the thread is read again. A review is decided only if it was seen
  // pending first: the list is shared with the navigation's count, so a read can predate the review
  // (a chat that has just started the run) and say nothing about a decision. Each set of decided
  // reviews is read once, and the record is cleared when nothing is decided, so the next decision
  // of the same kind is read again.
  const REREAD_POLL_MILLISECONDS = 3_000;
  const bureauLive = useBureauEventsLive();
  const waitingOnPerson = $derived(
    !choosing &&
      !session.streaming &&
      (session.approvals.length > 0 || session.humanRequests.length > 0),
  );
  const pendingReviews = createQuery(
    () => ({
      queryKey: queryKeys.bureauReviews.list(),
      queryFn: ({ signal }) => listBureauReviews({ signal }),
      enabled:
        waitingOnPerson ||
        (codexAgent && !choosing && !readOnly) ||
        (session.streaming && hasLiveCodexChild(shown)),
      // poll-reason: fallback
      refetchInterval: bureauLive() ? false : REREAD_POLL_MILLISECONDS,
      retry: false,
    }),
    undefined,
  );
  const codexApproval = $derived(
    codexAgent && !readOnly
      ? pendingReviews.data?.find(
          (review) =>
            review.kind === 'human-wait' &&
            review.child?.protocol === 'codex' &&
            review.sessionId === sessionId,
        )
      : undefined,
  );
  const codexApprovalAnchor = $derived.by(() =>
    shown.ids.findLast((id) => {
      const message = shown.messages[id];
      return message?.hidden === false && (message.role === 'assistant' || message.role === 'user');
    }),
  );
  async function decideCodex(
    id: string,
    decision: 'approve' | 'deny',
    reason: string,
    remember: boolean,
  ) {
    await resolveBureauReview({
      id,
      decision,
      decisionSurface: 'chat',
      ...(reason === '' ? {} : { reason }),
      ...(remember ? { remember: true } : {}),
    });
    await pendingReviews.refetch();
  }

  const conversationWithChildReviews = $derived(
    withChildReviewNotes(
      transcript,
      (pendingReviews.data ?? []).flatMap((review) => {
        if (
          review.kind !== 'human-wait' ||
          review.status !== 'pending' ||
          review.sessionId !== sessionId ||
          review.child?.protocol !== 'codex'
        )
          return [];
        return [
          {
            childRunId: review.child.childRunId,
            subject:
              review.child.action === 'command'
                ? `Asked to run ${review.child.command ?? 'a command'}`
                : fileChangeStep(review.child),
            href: router.href(`/reviews?review=${encodeURIComponent(inboxKey(review))}`),
          },
        ];
      }),
    ),
  );
  /** The calls the Bureau's pending reviews of this chat hold, once they have been read. */
  const reviewedCalls = $derived(
    pendingReviews.data === undefined
      ? undefined
      : new Set(
          pendingReviews.data.flatMap((review) =>
            review.kind === 'tool-approval' && review.sessionId === sessionId
              ? [review.approval.callId]
              : [],
          ),
        ),
  );
  // A stream that gave up while Interborough could not be reached is joined again once it answers,
  // so the person is not left to press Reconnect for a drop the banner already explained.
  let wasUnreachable = false;
  $effect(() => {
    const unreachable = connection.unreachable;
    const recovered = wasUnreachable && !unreachable;
    wasUnreachable = unreachable;
    if (recovered && untrack(() => session.disconnected)) void untrack(() => session.reconnect());
  });
  let rereadFor = '';
  /**
   * Says, for the approvals that were waiting here and were decided on another page, what became of
   * them: the row collapses to the decision (`decidedAway`) and a polite live region announces it
   * once. Only a call whose thread now carries the Bureau's record of the decision is spoken for: an
   * approval that was gated again, or whose outcome the Bureau could not write, was not decided.
   */
  function sayDecidedAway(calls: readonly string[], questions: ReadonlyMap<string, string>): void {
    const entries = [...activity.groups.values()].flatMap((group) => group.entries);
    const away = calls.flatMap((callId) => {
      const entry = entries.find((candidate) => candidate.callId === callId);
      return decidedHere.has(callId) || entry?.decision === undefined ? [] : [entry];
    });
    if (away.length === 0) return;
    decidedAway = new Set([...decidedAway, ...away.map((entry) => entry.callId)]);
    continuingCalls = new Set([...continuingCalls, ...away.map((entry) => entry.callId)]);
    announcement = away
      .map((entry) =>
        CHAT_COPY.tools.decided.announcement(
          entry.decision?.outcome === 'denied'
            ? CHAT_COPY.tools.decided.denied
            : CHAT_COPY.tools.decided.approved,
          CHAT_COPY.tools.decided.elsewhere,
          questions.get(entry.callId) ??
            approvalQuestion({
              toolName: entry.title ?? entry.name,
              arguments: entry.arguments,
              summary: declaredSummary(entry.decision?.asked),
            }),
        ),
      )
      .join(' ');
  }
  /**
   * Whether a decision made on another page settled what the chat waited on and the page has not yet
   * joined the run that continues it. `bureau.reviews.resolve` starts that run once the last
   * approval of the chat's run is decided (COR-2016), just after the decision itself is announced, so
   * the read of the thread the announcement causes can come before it. The chat's newest runs are
   * read until one is going, and the page joins it: the chat shows Running, Stop takes Send's place,
   * and a message steers the run. They are read again whenever `bureau.events` reports a run, and
   * every few seconds while that feed is not live. The wait ends when the page joins a run, when the
   * person sends, or when the chat waits on a person again.
   */
  let awaitingContinuation = $state(false);
  const latestRuns = createQuery(
    () => ({
      queryKey: queryKeys.bureauTasks.sessionLatest(sessionId),
      queryFn: ({ signal }) => listTasks({ contextId: sessionId, limit: 5 }, { signal }),
      enabled: awaitingContinuation && !session.streaming && !session.attaching,
      // poll-reason: fallback
      refetchInterval: bureauLive() ? false : REREAD_POLL_MILLISECONDS,
      retry: false,
    }),
    undefined,
  );
  $effect(() => {
    if (!awaitingContinuation) return;
    if (session.streaming || waitingOnPerson) {
      untrack(() => (awaitingContinuation = false));
      return;
    }
    const tasks = latestRuns.data?.tasks ?? [];
    if (session.attaching) return;
    if (tasks.some(isRunning)) {
      untrack(() => void joinContinuation());
      return;
    }
    // A continuation that has already stopped, or parked on another approval or question, is not
    // going to be joined, and nothing else reloads the thread it wrote.
    if (continuationRan(tasks, decidedRuns)) untrack(() => void settleContinuation());
  });
  /**
   * The tool call each pending approval of this chat was last read for, with the run it parked:
   * once the call is decided, that run is the one the decision continued.
   */
  const parkedRuns = new Map<string, string>();
  /** The runs the decisions made on another page settled, until the chat has caught up with what followed. */
  const decidedRuns = new Set<string>();
  /** The calls those decisions were for, whose "running…" ends when the chat has caught up. */
  const awaitedCalls = new Set<string>();
  let settlingContinuation = false;
  /**
   * Whether a run newer than the decided ones exists in `tasks` (most recently changed first),
   * whatever its status. The decided run is found among them, and a run created after it is the
   * one the decision started.
   */
  function continuationRan(tasks: readonly TaskView[], decided: ReadonlySet<string>): boolean {
    const created = tasks
      .filter((task) => decided.has(task.id))
      .map((task) => Date.parse(task.createdAt));
    if (created.length === 0) return false;
    const since = Math.max(...created);
    return tasks.some((task) => !decided.has(task.id) && Date.parse(task.createdAt) > since);
  }
  /**
   * Catches the chat up with a continuation that stopped before the page could join it: the thread
   * and what the chat waits on are read again, the awaited calls stop reading as running, and the
   * wait for a continuation ends. A read that could not be made is tried again at the next read of
   * the chat's runs.
   */
  async function settleContinuation(): Promise<void> {
    if (settlingContinuation) return;
    settlingContinuation = true;
    try {
      if (!(await session.refresh().catch(() => false))) return;
      awaitingContinuation = false;
      continuingCalls = new Set([...continuingCalls].filter((callId) => !awaitedCalls.has(callId)));
      decidedRuns.clear();
      awaitedCalls.clear();
      void queryClient.invalidateQueries({ queryKey: queryKeys.contexts.detail(sessionId) });
    } finally {
      settlingContinuation = false;
    }
  }
  /**
   * Joins the run the chat's runs show going, and stops waiting for one once it has. The chat is
   * read again then: what was read while it waited on the approval says it still does, and the
   * header reads Running from the Bureau's own record of the chat (design row 18j).
   */
  async function joinContinuation(): Promise<void> {
    if (!(await session.attach())) return;
    awaitingContinuation = false;
    decidedRuns.clear();
    awaitedCalls.clear();
    void queryClient.invalidateQueries({ queryKey: queryKeys.contexts.detail(sessionId) });
  }
  const NOTHING_CONTINUING: ReadonlySet<string> = new Set();
  let continuationWasStreaming = false;
  let wasWaitingOnPerson = false;
  $effect(() => {
    const streaming = session.streaming;
    const waiting = waitingOnPerson;
    const stopped = continuationWasStreaming && !streaming;
    const waitsAgain = !wasWaitingOnPerson && waiting;
    continuationWasStreaming = streaming;
    wasWaitingOnPerson = waiting;
    if ((stopped || waitsAgain) && untrack(() => continuingCalls.size) > 0) {
      continuingCalls = new Set();
    }
  });
  /** The words of a decided approval depend on who the person is to this chat and where it was decided. */
  const decisionContext = $derived<DecisionContext>({
    owner: context.data?.owner,
    elsewhere: decidedAway,
    // Only while a run is going or about to be joined: a continuation that ended before the page
    // could join it leaves nothing running.
    continuing:
      awaitingContinuation || session.streaming || context.data?.activity === 'running'
        ? continuingCalls
        : NOTHING_CONTINUING,
  });
  const seen = new SeenReviews();
  $effect(() => {
    const reviews = pendingReviews.data;
    if (!waitingOnPerson) {
      // Nothing is owed, so what was seen belongs to a wait that is over.
      seen.clear();
      rereadFor = '';
      return;
    }
    if (reviews === undefined) return;
    for (const review of reviews) {
      if (review.kind === 'tool-approval' && review.sessionId === sessionId) {
        parkedRuns.set(review.approval.callId, review.runId);
      }
    }
    const decided = seen.observe(
      reviews.filter((review) => review.sessionId === sessionId),
      {
        shownCalls: approvals.map((entry) => entry.toolCallId),
        questionOpen: session.humanRequests.length > 0,
      },
    );
    const key = decidedKey(decided);
    if (key === '') {
      rereadFor = '';
      return;
    }
    if (key === rereadFor) return;
    rereadFor = key;
    untrack(() => {
      // A superseded approval keeps its review id, so what was read of it is out of date, and the
      // run page's wait must read the approval it is at now.
      for (const reviewId of decided.superseded) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.bureauReviews.detail(reviewId) });
      }
      // A read the page could not make (a turn is going) is tried again at the next poll.
      void (async () => {
        // A read that threw is as unsuccessful as one that said no: the key is cleared for both, so
        // the next poll tries again instead of skipping this set of reviews for good.
        const questions = new Map(approvals.map((entry) => [entry.toolCallId, entry.question]));
        const read = await session.refresh().catch(() => false);
        if (read) {
          // The thread now says what is decided, so these reviews are not watched for any longer.
          seen.forget(decided);
          sayDecidedAway(decided.calls, questions);
          // An approval decided there continues the chat with a run of its own, which the read
          // may have come too early to join.
          if (decided.calls.length > 0 && !session.streaming) {
            for (const callId of decided.calls) {
              awaitedCalls.add(callId);
              const run = parkedRuns.get(callId);
              if (run !== undefined) decidedRuns.add(run);
            }
            awaitingContinuation = true;
          }
        } else if (rereadFor === key) {
          rereadFor = '';
        }
      })();
      // The strip of runs under the header reads the same decision.
      void queryClient.invalidateQueries({ queryKey: ['bureau-tasks'] });
    });
  });

  /**
   * Sends the person's decision on one approval: Approve or Deny, with the note they left (a refusal
   * carries it to the agent as the reason) and, on an approval, whether to allow the tool for the
   * rest of the chat. The grant rides the same resume Approve sends, so the turn continues the same
   * way and a refused round or a superseded approval is reported the same way (COR-1990).
   */
  async function resolveApproval(
    toolCallId: string,
    resolution: ApprovalResolution,
  ): Promise<ChatToolApprovalResolution | void> {
    deciding = true;
    decidingAs = resolution.decision === 'deny' ? 'deny' : 'approve';
    decidedHere.add(toolCallId);
    ownDecisionUnread = true;
    try {
      return await session.controller.adapter.resolveToolApproval?.(toolCallId, resolution);
    } catch {
      // The controller reported it, and the approval is still pending for another try, or nothing
      // waits on it any more and the chat is read again: so is its record, whose activity says
      // whether it still waits on its person (COR-2438).
      decidedHere.delete(toolCallId);
      if (session.refusedApprovals.has(toolCallId) && context.data?.activity === 'awaiting-input') {
        lapsedChats.add(sessionId);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.contexts.detail(sessionId) });
      return 'pending';
    } finally {
      deciding = false;
      // Whether it took effect or not, the approval is not what `/reviews` last listed, so the
      // inbox and the count in the navigation read again at once and do not wait for their poll.
      void invalidateReviewQueries(queryClient);
    }
  }

  /** Said when the Bureau took the approval but the grant did not loosen the tool. */
  function grantNotLoosened(notice: GrantNotLoosened): void {
    showToast(
      notice.remembered
        ? `${REVIEWS_COPY.notLoosened.title}. ${REVIEWS_COPY.notLoosened.message(notice.toolName)}`
        : `${REVIEWS_COPY.notRemembered.title}. ${REVIEWS_COPY.notRemembered.message}`,
      { variant: 'warning', duration: 0 },
    );
  }

  onMount(() => {
    // 1 to 9 pick the open question's choices. A key does nothing while the question is held (its
    // buttons are disabled) or when none is open.
    const removals = Array.from({ length: 9 }, (_, index) =>
      shortcuts.register({
        keys: [String(index + 1)],
        label: CHAT_COPY.pickShortcut(index + 1),
        group: CHAT_COPY.shortcutGroup,
        scope: { route: '/chats/:chat' },
        handler: () => {
          if (session.humanRequests.length > 0) pickChoice(questionElement, index + 1);
        },
      }),
    );
    // A new chat has no thread yet, so there is nothing to attach to or to read back, and a session
    // retained from an earlier visit is still reading its run: `openChatSession` attaches neither.
    void opened.attached.then((joined) => (arriving = joined || arriving));
    // "New chat about <topic>" in the palette (`?about=`) opens with the topic in the box, for the
    // person to send or change. It sends nothing.
    const about = untrack(() => (isNew ? router.current.search.get('about') : null));
    if (about !== null && about.trim() !== '') void tick().then(() => fillComposer(about));
    // Home's Start a chat hands the new chat a message (`new-chat-handoff.ts`), sent once as the
    // chat's first. It is not in the address, so no link can start a run.
    const first = untrack(() => (isNew ? takeFirstMessage(agent) : undefined));
    if (first !== undefined) void sendFirstFromComposer(first);
    return () => {
      for (const remove of removals) remove();
      restart.dispose();
      // Leaving is a release, not a stop: a session with a run going is kept for a route return.
      opened.release();
    };
  });
</script>

{#snippet reviewInDeck(
  callId: string,
  commit: (decision: 'approve' | 'deny') => void,
  disabled: boolean,
)}
  <!-- "Review in deck" at the inline end of Chat's approval card, which sends what it confirms. -->
  {@const entry = entriesByCall.get(callId)}
  {@const asked = approvalsByCall.get(callId)}
  {#if entry !== undefined}
    <ChatApprovalDeck
      {entry}
      question={asked?.question ?? ''}
      source={agentShown}
      dangerous={approvalRisk(entry.tier, asked?.action?.risk) === 'high'}
      irreversible={(asked?.action as ApprovalDisclosure | undefined)?.irreversible === true}
      {commit}
      {disabled}
    />
  {/if}
{/snippet}

{#snippet resultPanel(pair: ToolCallPair)}
  <!-- A plugin's panel under the finished call it is placed on, with the page's own callbacks to
       load the plugin's app and to call its tools. -->
  {@const entry = entriesByCall.get(pair.call.id)}
  {@const panel = entry === undefined ? undefined : chatToolPanelFor(entry)}
  {@const resultText = entry === undefined ? undefined : structuredResultText(entry)}
  {@const codex = codexToolResult(pair.call.name, pair.result)}
  {#if codex?.kind === 'command'}
    <div class="weft-chat-codex-output">
      <CodeBlock code={codex.output} />
    </div>
    {#if codexCommandFailedToStart(codex)}
      <p class="weft-chat-codex-recovery">{CHAT_COPY.codexCommandStartupRecovery}</p>
    {/if}
  {:else if codex?.kind === 'files'}
    {#each codex.changes as change (change.path)}
      {@const counts = countPatchChanges(change.diff)}
      <div class="weft-chat-codex-output">
        <div class="weft-chat-codex-diff-label">
          <code>{change.path}</code>
          <span>{counts.added} added, {counts.removed} removed</span>
        </div>
        <SourceDiffViewer
          patch={change.diff}
          variant="inline"
          headers={false}
          expanded
          wrap={false}
          tabindex={0}
          ariaLabel={`Changes to ${change.path}`}
        >
          {#snippet empty()}<CodeBlock code={change.diff} />{/snippet}
        </SourceDiffViewer>
      </div>
    {/each}
  {:else if entry !== undefined && panel !== undefined && entry.state === 'done' && resultText !== undefined}
    {@const loadResource = () => loadPluginApp(panel.plugin, panel.app)}
    {@const onToolCall = pluginToolCaller(panel.plugin, panel.app)}
    <McpApp
      resourceUri={panel.uri}
      title={panel.title}
      {loadResource}
      {onToolCall}
      hostContext={mcpHostContext}
      maxHeight={560}
      toolInput={{ arguments: entry.arguments as Record<string, unknown> }}
      toolResult={{
        content: [],
        structuredContent: resultText,
      }}
    />
  {/if}
{/snippet}

{#snippet details()}
  {#if context.data?.parentContextId}
    <BranchOrigin parentId={context.data.parentContextId} />
  {/if}
{/snippet}

<!-- The popover the last breadcrumb opens. The top bar renders it, so it holds only what the page
     read; the session's own facts are left out until the session has been read. -->
{#snippet detailsPopover()}
  <ChatDetails
    {sessionId}
    {agent}
    agentLabel={agentLabel(agent, agents.data)}
    agentHref={router.href(agentPath(agent))}
    startedAt={context.data === undefined ? null : epochOf(context.data.createdAt)}
    lastActiveAt={context.data === undefined ? null : epochOf(context.data.updatedAt)}
    now={clock()}
    asRun={context.data === undefined
      ? undefined
      : {
          model: modelInUse(context.data.model, models.data, lastReplyModel),
          effort: context.data.effort,
          permissionMode: context.data.permissionMode,
        }}
  />
{/snippet}

{#snippet headerStatus()}
  {@const status = approvalWaits ? CHAT_COPY.status.done : chatStatus}
  {#if status !== undefined}
    <!-- An approval shows its waiting Badge on the tool row. Reserve the heading's settled Badge
         space so a long title keeps the same height when a refused decision ends the approval. -->
    <Badge
      variant={chatStatusTone(status)}
      size="sm"
      {...approvalWaits ? { class: 'weft-chat-heading__reserved-status', 'aria-hidden': true } : {}}
      >{status}</Badge
    >
  {/if}
{/snippet}

<!-- The context meter is the composer's alone, by Send (COR-2438): one meter in one place. -->
{#snippet headerActions()}
  {#if !readOnly}
    <ChatMoreMenu
      {sessionId}
      title={displayTitle}
      {runGoing}
      branchTarget={lastBranchTarget}
      {branching}
      canExport={hasTranscriptText(shown)}
      archived={archivedAt !== null}
      {archiveBlock}
      onBranch={(messageId) => void branchThrough(messageId)}
      onExport={exportChat}
      onArchive={(archive) => void setArchived(archive, false)}
      canShare={context.data !== undefined}
    />
  {/if}
{/snippet}

<div class="ib-chat-frame">
  <section
    class="weft-chat-route"
    aria-label={CHAT_COPY.regionLabel}
    data-session={sessionId}
    bind:this={route}
  >
    {#snippet markdownTitle()}<InlineMarkdown text={displayTitle} />{/snippet}
    <!-- The header, the runs line and the alerts sit in the conversation's own column, at the
         transcript's inset, so the title, each line under it, the transcript and the composer share
         one left edge at every width (COR-2327 B4). -->
    <div class="weft-chat-head cinder-translucent-surface" bind:this={head}>
      <!-- While the host restarts for this chat's plugin the conversation stays on screen at full
         contrast, and the shared restart preset says what is happening above the heading (row 20e):
         no action while the restart is asked for, Try again once the host stopped answering. A
         restart that never came back is the shared failed dialog below (`RestartDialog`). -->
      {#if restart.running}
        <Banner
          preset={restart.phase === 'starting' ? 'reconnecting' : 'restarting'}
          attempt={restart.attempt === 0 ? undefined : restart.attempt}
          retryInSeconds={restart.retryInSeconds}
          onRetry={() => restart.retryNow()}
          data-testid="chat-restart-banner"
        />
      {/if}
      <!-- A new chat has no header: the breadcrumb names the page, and its greeting is the one title. -->
      {#if !choosing}
        <PageHeader
          class="weft-chat-heading"
          data-testid="chat-header"
          title={markdownTitle}
          titleText={displayTitle}
          titleLines={1}
          headingLevel={1}
          narrowActions="beside-status"
          narrowTitle={chatStatus === undefined ? 'visible' : 'visually-hidden'}
          {...context.data?.parentContextId ? { description: details } : {}}
          {...gone ? {} : { actions: headerActions }}
          {...gone || chatStatus === undefined ? {} : { status: headerStatus }}
          statusPlacement="inline"
        />
      {/if}
      <!-- The transcript already explains the current failed reply; older failed notes remain
           ordinary history, so their run summaries can still appear here. -->
      {#if !choosing && !endedByRestart}
        <SessionTasks
          {sessionId}
          streaming={session.streaming}
          headerSaysWaiting={chatStatus === CHAT_COPY.status.waiting}
          hidden={retryNoteId !== undefined ||
            lastStop !== undefined ||
            chatStatus === CHAT_COPY.status.stopped}
          bind:latestRunStopped
        />
      {/if}
    </div>

    <!-- What went wrong is laid over the top of the conversation, under the header, and is not part
         of the header band whose height is the transcript's top inset: an error never moves a
         message, the scroll position or the composer (COR-2438). Each error is one Alert that says
         one thing, and a refused decision replaces the failure that was showing. -->
    <div class="weft-chat-alerts" data-testid="chat-alerts">
      {#if session.approvalNotice !== undefined && !choosing}
        <Alert
          class="weft-chat-alerts__decision"
          variant="warning"
          dismissible
          onDismiss={() => session.dismissFailure()}
        >
          <p class="weft-chat-approval__message">{session.approvalNotice}</p>
        </Alert>
      {:else if session.failure !== undefined && !failureShownInTranscript && !choosing}
        <Alert
          variant="danger"
          dismissible
          onDismiss={() => session.dismissFailure()}
          {...stopFailureReconnects ? { actions: reconnectButton } : {}}
        >
          <p class="weft-chat-approval__title">
            {session.failureHeading ?? CHAT_COPY.failureTitle}
          </p>
          <p class="weft-chat-approval__message">{session.failure}</p>
        </Alert>
      {/if}

      <!-- While Interborough cannot be reached the shell's banner is the one account of it: a dropped
       stream gets no banner of its own (design row 18e). A Stop that failed has the Reconnect in its
       own alert, so the two never cover the conversation together (COR-3702). -->
      {#if session.disconnected && !connection.unreachable && !stopFailureReconnects}
        <Alert variant="warning">
          <p class="weft-chat-approval__title">{CHAT_COPY.disconnected.title}</p>
          <p class="weft-chat-approval__message">{CHAT_COPY.disconnected.description}</p>
          {@render reconnectButton()}
        </Alert>
      {/if}

      {#if branchFailure !== undefined}
        <Alert
          variant="danger"
          dismissible
          onDismiss={() => {
            branchFailure = undefined;
          }}
        >
          <p class="weft-chat-approval__message">{branchFailure}</p>
        </Alert>
      {/if}
    </div>

    <!-- A decision made on another page, said once to a screen reader; the row itself changes in place. -->
    <VisuallyHidden role="status" aria-live="polite" data-testid="chat-decision-announcement">
      {announcement}
    </VisuallyHidden>
    {#snippet reconnectButton()}
      <Button
        data-reconnect
        size="sm"
        variant="secondary"
        label={CHAT_COPY.disconnected.reconnect}
        onclick={(event: MouseEvent) => {
          leadFocus(event, focusAfterReconnect);
          void session.reconnect();
        }}
      />
    {/snippet}
    {#snippet stoppedCodexTurn()}
      <div class="weft-chat-codex-stop">
        <span class="weft-chat-codex-stop__status">
          <Badge variant="neutral">Stopped by you</Badge>
          <span>Changes {agentShown} already made stay in the folder.</span>
        </span>
        {#if !readOnly}
          <Button
            data-changes
            variant="primary"
            size="sm"
            loading={continuingCodex}
            onclick={() => void resumeTurn()}>Continue</Button
          >
        {/if}
      </div>
    {/snippet}
    {#snippet regenerationStatus({ message }: ChatRowContext)}
      {#if codexAgent && message.role === 'user' && !session.openedTurns.has(message.id) && message.metadata['_deliveryStatus'] !== 'failed' && (message.metadata[FOLLOW_UP_METADATA_KEY] === true || typeof message.metadata['sessionInputId'] === 'string')}
        <span class="weft-chat-live-follow-up">Sent while {agentShown} was working</span>
      {/if}
      {#if session.regeneration?.messageId === message.id && regenerationSays !== undefined}
        {#snippet again()}
          <div class="weft-chat-regeneration__again">
            {#if regenerationSays === 'failed'}
              <Button
                size="sm"
                variant="secondary"
                label={CHAT_COPY.regeneration.action}
                onclick={(event: MouseEvent) => {
                  leadFocus(event, focusRegenerate);
                  void regenerateAnswer(message.id);
                }}
              />
            {:else}
              <Button
                size="sm"
                variant="secondary"
                label={CHAT_COPY.regeneration.readAgain}
                onclick={(event: MouseEvent) => {
                  leadFocus(event, focusRegenerate);
                  session.readAnswerAgain(message.id);
                }}
              />
            {/if}
          </div>
        {/snippet}
        <Alert
          variant={regenerationSays === 'failed' || regenerationSays === 'unread'
            ? 'danger'
            : 'info'}
          {...regenerationSays === 'running' || (regenerationSays === 'failed' && !mayRegenerate)
            ? {}
            : { actions: again }}
        >
          <p class="weft-chat-approval__title">{CHAT_COPY.regeneration[regenerationSays]}</p>
          {#if regenerationSays === 'failed'}
            <p class="weft-chat-approval__message">
              {session.regeneration.error ?? CHAT_COPY.regeneration.failed}
            </p>
          {/if}
        </Alert>
      {/if}
    {/snippet}
    {#if chatMissing !== undefined}
      <!-- A new chat that cannot work yet says why and links to the step it is missing, instead of
           a composer that cannot send (COR-2438): every New chat lands here. -->
      <div class="weft-chat-not-ready" data-testid="new-chat-not-ready">
        <EmptyState
          kind="first-use"
          headingLevel={2}
          title={CHAT_COPY.readiness[chatMissing].title}
          description={CHAT_COPY.readiness[chatMissing].description}
        >
          {#snippet action()}
            <Button
              href={router.href(CHAT_READINESS_PATHS[chatMissing])}
              variant="primary"
              size="sm"
            >
              {CHAT_COPY.readiness[chatMissing].action}
            </Button>
          {/snippet}
        </EmptyState>
      </div>
    {:else}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="weft-chat-surface">
        <Chat
          bind:this={chat}
          id={`chat-${sessionId}`}
          codeHighlighter={chatCodeHighlighter}
          conversation={choosing ? unstartedConversation : conversationWithChildReviews}
          adapter={chatAdapter}
          {...mayRegenerate ? { onRegenerate: regenerateAnswer } : {}}
          messageStatus={regenerationStatus}
          {availability}
          {...choosing ? { empty: newChatEmpty } : {}}
          emptyTitle={CHAT_COPY.emptyTranscript.title}
          {emptyDescription}
          {emptyPrompts}
          streaming={(session.streaming || session.runDropped || session.retryUnread) && !choosing}
          trailingAskPending={!session.streaming && session.humanRequests.length > 0}
          lapsedApprovals={lapsedCalls}
          keepToolCallGroups
          toolCallOwnContent={(row) => assetsOf(row).length > 0}
          {toolCallHost}
          currentPrincipal={context.data?.owner ?? undefined}
          approvalReceiptHref={reviewHrefOf}
          {...readOnly || noNewRun !== undefined ? {} : { onApprovalRequestAgain: askAgainOf }}
          {...readOnly ? {} : { onRetryStep: retryStepOf }}
          surfaceMode="transparent"
          scrollFadeVisible
          variant="transcript"
          notSent={connection.unreachable
            ? {
                summary: CHAT_COPY.notSent.unreachable,
                retryDisabled: true,
                retryNote: CHAT_COPY.notSent.retryNote,
              }
            : {
                summary: CHAT_COPY.notSent.online,
                summaryFor: (messageId) =>
                  session.uncheckedRetries.has(messageId) ? CHAT_COPY.notSent.unchecked : undefined,
              }}
          disabled={readOnly || session.disconnected || gone || answerHeld}
          composerHint={false}
          composerPlaceholder={answering
            ? numberedChoices > 0
              ? CHAT_COPY.composer.answerPlaceholder
              : CHAT_COPY.questionAnswerLabel
            : CHAT_COPY.composer.placeholder(agentShown)}
          composerStatus={sharedComposerStatus ?? composerStatus}
          onComposerInput={rememberDraft}
          messageTurnState={turnState}
          {turnLabels}
          turnCommands={session.turnCommands}
          {...!readOnly
            ? {
                // A reconnect that finds no run to join has still done what was asked.
                onRetryConnection: async () => {
                  await session.reconnect();
                },
              }
            : {}}
          {...!readOnly && offersRetry ? { onRetryTurn: retryTurn } : {}}
          {...!readOnly && !codexAgent && discardableRun !== undefined
            ? { onDiscardTurn: discardTurn }
            : {}}
          {...!readOnly &&
          noNewRun === undefined &&
          (discardableRun !== undefined || (codexAgent && lastStop?.state.kind === 'stopped'))
            ? { onContinueTurn: resumeTurn }
            : {}}
          {...codexAgent &&
          !endedByRestart &&
          !runGoing &&
          latestRunStopped === true &&
          lastStop === undefined
            ? { trailing: stoppedCodexTurn }
            : {}}
          {hostQuestions}
          composerHeader={choosing && agent !== '' ? newChatHeader : undefined}
          composerLead={choosing && (fromWorkflows || agent === '' || (phone.current && moreAgents))
            ? newChatLead
            : undefined}
          composerFooter={!choosing
            ? undefined
            : startFailure !== undefined
              ? newChatFailed
              : !phone.current && !fromWorkflows && !startingFirstMessage
                ? newChatChoices
                : undefined}
          composerStarting={startingFirstMessage ? CHAT_COPY.newChatWelcome.starting : undefined}
          clearComposerOnSubmit={!choosing}
          liveFollowUps={codexAgent && !session.runDropped}
          sendNowUnavailable={session.runDropped || session.retryUnread}
          composerPlacement={choosing && !phone.current ? 'centered' : 'docked'}
          composerFormattingToolbar
          composerAnswering={answering}
          streamingStatus={session.stopping ? CHAT_COPY.stopping : ''}
          capabilities={{
            attachments: attachable && !gone,
            // The transcript offers Branch on a message and no Edit: editing a sent message is a
            // fork, which Branch on that message is.
            editing: false,
            quote: !readOnly,
          }}
          uploadAttachment={upload}
          acceptedTypes={settings?.acceptedTypes ?? []}
          maxFileSize={settings?.maxFileSize}
          formatAttachmentError={chatAttachmentErrorMessage}
        >
          {#snippet hostQuestion(placed, placement)}
            {@const request = shownRequests.find((entry) => entry.interruptId === placed.id)}
            {#if request !== undefined}
              {@render questionBlock(
                request,
                placement.docked,
                placement.docked ? placement.replyInChat : undefined,
              )}
            {/if}
          {/snippet}
          {#snippet composerControls({ folded })}
            {#if codexAgent}
              {@render settingControls()}
            {:else}
              <ChatComposerSettings {folded}>{@render settingControls()}</ChatComposerSettings>
            {/if}
          {/snippet}
          {#snippet composerActions()}
            {#if !choosing && usesModel && !(codexAgent && phone.current && session.streaming)}
              <ChatContextMeter
                report={contextWindow.data === undefined
                  ? undefined
                  : contextReportOf(contextWindow.data, contextTotal)}
                failed={contextWindow.isError}
                labels={contextMeterLabels(contextTotal)}
              />
            {/if}
          {/snippet}
          {#snippet messageActions({ message })}
            {@const replyStep = message.role === 'assistant' ? replyStepOf(message.id) : undefined}
            {@const branchAt = branchTargetOf(message)}
            {#if !readOnly && replyStep !== undefined && !session.streaming}
              {@const replyModel = replyModelName(message.metadata)}
              {#if replyModel !== undefined}
                <span class="weft-chat-reply-model">{replyModel}</span>
              {/if}
              <ReplyDetails
                model={replyModel}
                runId={replyStep.runId}
                step={replyStep.step}
                usage={session.usage.get(replyStep.runId)}
              />
            {/if}
            {#if !readOnly && branchAt !== undefined}
              <ChatBranchAction
                data-changes
                messageId={branchAt.messageId}
                label={CHAT_COPY.branch.short}
                ariaLabel={message.role === 'user'
                  ? CHAT_COPY.branch.before
                  : CHAT_COPY.branch.action}
                disabled={branching}
                onBranch={(messageId) => void branchThrough(messageId)}
              />
            {/if}
          {/snippet}
          {#snippet noteAction(note: MessageNoteInfo)}
            <!-- A failed run's line says why it stopped in a few words, and leads to the Run page's
                 explanation of the failure (COR-2533), for every failed attempt on record. -->
            <!-- The link and Retry are one group a Cinder space apart, never touching. -->
            {#if !readOnly && codexAgent && endedByRestart && note.kind === 'stopped' && note.reason === codexRestartMessage}
              <Button
                data-changes
                size="sm"
                variant="primary"
                loading={continuingCodex}
                disabled={session.streaming}
                onclick={() => void resumeTurn()}>Continue</Button
              >
            {:else if !readOnly && ((note.kind === 'stopped' && note.failed === true) || note.id === retryNoteId)}
              <Stack direction="row" align="center" wrap gap="var(--cinder-space-3)">
                {#if note.kind === 'stopped' && note.failed === true}
                  {@const failedRunId = stoppedRunIdOf(note.id)}
                  {#if failedRunId !== undefined}
                    <Link
                      color="inherit"
                      underline="always"
                      data-chat-note-link
                      data-chat-explain-link
                      href={router.href(failureExplanationPath(failedRunId))}
                    >
                      {CHAT_COPY.stopLine.explain}
                    </Link>
                  {/if}
                {/if}
                {#if note.id === retryNoteId && noNewRun === undefined}
                  <Button
                    data-changes
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={session.retryPending}
                    disabled={!offersRetry}
                    onclick={() => void retryTurn()}
                    label={CHAT_COPY.stopLine.retry}
                  >
                    {#snippet leadingIcon()}<RotateCcw aria-hidden="true" />{/snippet}
                  </Button>
                {/if}
              </Stack>
            {/if}
          {/snippet}
          {#snippet row({ message }, renderDefault)}
            {@const assets = assetsOf(session.conversation.messages[message.id] ?? message)}
            {#if assets.length === 0 || hasContent(message)}
              <!-- A message of only files has no bubble to show. A row with no file is Chat's own;
               Chat draws the calls of a turn in one group, with their approvals. -->
              {@render renderDefault()}
            {/if}
            {#if planFailureBeforeReply?.messageId === message.id}
              {@const early = planFailureBeforeReply}
              <Alert variant="danger" heading={early.recovery.title}>
                Failed before an answer.
                {#if early.failure === 'not-eligible'}
                  {ineligiblePlanCopy}
                {:else if early.failure === 'sign-in-again' && !reconnectedChatgpt}
                  Sign in again, then retry.
                {/if}
                {#snippet actions()}
                  {#if early.recovery.action?.href !== undefined}
                    <Button variant="secondary" size="sm" href={early.recovery.action.href}>
                      {early.recovery.action.label}
                    </Button>
                  {:else if early.recovery.action !== undefined}
                    <Button
                      data-changes
                      variant="secondary"
                      size="sm"
                      disabled={early.recovery.action.disabled ?? false}
                      onclick={early.recovery.action.onclick}
                    >
                      {early.recovery.action.label}
                    </Button>
                  {/if}
                  {#if !early.recovery.hideRetry}
                    <Button
                      data-changes
                      variant="secondary"
                      size="sm"
                      loading={session.retryPending}
                      disabled={!offersRetry}
                      onclick={() => void retryTurn()}
                    >
                      {CHAT_COPY.stopLine.retry}
                    </Button>
                  {/if}
                {/snippet}
              </Alert>
            {/if}
            {#if codexApproval?.kind === 'human-wait' && message.id === codexApprovalAnchor}
              {#key codexApproval.id}
                <CodexChatApproval
                  review={codexApproval}
                  agent={agentShown}
                  decide={(decision, note, remember) =>
                    decideCodex(codexApproval.id, decision, note, remember)}
                />
              {/key}
            {/if}
            <ChatMessageAssets
              assets={messageAssetsOf(assets)}
              firstPosition={filesBefore(message.id) + 1}
              role={message.role === 'user' ? 'user' : 'assistant'}
              labels={CHAT_COPY.assets}
            />
          {/snippet}
        </Chat>
      </div>
      {#snippet questionBlock(request: HumanRequest, docked: boolean, onReply?: () => void)}
        <div
          class="weft-chat-question"
          data-interrupt={request.interruptId}
          data-docked={docked ? '' : undefined}
        >
          <p class="weft-chat-question__prompt">
            {request.message === '' ? CHAT_COPY.humanRequestFallback : request.message}
          </p>
          <div bind:this={questionElement} data-question-answer-region>
            <ChatQuestion
              {...{ 'data-changes': true }}
              id={`chat-question-${request.interruptId}`}
              schema={request.schema ?? FREE_TEXT_SCHEMA}
              answerInComposer={!docked}
              choiceStyle={docked ? 'row' : 'card'}
              busy={session.attaching}
              uploadFile={uploadQuestionFile}
              undoMilliseconds={answerUndoMilliseconds()}
              onHoldChange={(held) => (answerHeld = held)}
              onSubmit={async (value) => {
                const asked = request;
                sentRequest = asked;
                const taken = await session.answerQuestion(asked.interruptId, value);
                if (!taken) sentRequest = undefined;
                return taken;
              }}
            />
          </div>
          {#if numberedChoices > 0 || onReply !== undefined}
            <!-- The hint leads and Reply in chat, a quiet button, ends the row under Answer. -->
            <div class="weft-chat-question__footer">
              {#if numberedChoices > 0}
                <p class="weft-chat-question__hint">{CHAT_COPY.pickHint(numberedChoices)}</p>
              {/if}
              {#if onReply !== undefined}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={answerHeld}
                  title={answerHeld ? 'Reply in chat is available after Undo expires.' : undefined}
                  onclick={onReply}>{CHAT_COPY.replyInChat}</Button
                >
              {/if}
            </div>
          {/if}
        </div>
      {/snippet}
    {/if}
    <!-- Model, Effort and Permissions: the live session's, or, on a new chat, the person's choices
       before it has a session (applied once the first message has started it). Rendered once, in
       the row or folded into the one Settings control. -->
    {#snippet settingControls()}
      {#if codexAgent}
        <Select
          id="codex-chat-model"
          label="Model"
          // hidden-label-allowed: Model is visible in the trigger beside its selected value
          labelVisible={false}
          valuePrefix="Model"
          size="sm"
          variant="ghost"
          presentation="listbox"
          width="auto"
          value={codexModelName}
          options={[{ value: codexModelName, label: codexModelName }]}
          readonly
        />
      {:else if usesModel}
        <ModelPicker
          {sessionId}
          agentName={agent}
          current={choosing
            ? draftModel === undefined
              ? null
              : { provider: draftModel.provider, model: draftModel.model }
            : context.data?.model}
          revision={context.data?.configVersion}
          reload={reloadContext}
          locked={steering}
          unavailable={cannotSteer}
          onBusyChange={(busy) => (steering = busy)}
          onApplied={(value) => noted('step', SETTINGS.model, value)}
          draft={choosing}
          onDraft={(choice) => (draftModel = choice)}
        />
        <SettingSelect
          {sessionId}
          id="weft-chat-effort"
          label={SETTINGS.effort}
          options={SETTINGS.effortOptions}
          current={choosing ? (draftEffort ?? null) : context.data?.effort}
          unsetLabel={SETTINGS.agentDefault}
          revision={context.data?.configVersion}
          send={(value, commandId, expectedRevision) =>
            steerContext({
              contextId: sessionId,
              commandId,
              expectedRevision,
              effort: value as Effort,
            })}
          notices={SETTINGS.effortNotices}
          reload={reloadContext}
          locked={steering}
          unavailable={cannotSteer}
          onBusyChange={(busy) => (steering = busy)}
          onApplied={(value) => noted('step', SETTINGS.effort, value)}
          draft={choosing}
          onDraft={(value) => (draftEffort = value)}
        />
      {/if}
      {#if !codexAgent}<SettingSelect
          {sessionId}
          id="weft-chat-permission"
          label={SETTINGS.permission}
          options={SETTINGS.permissionOptions}
          current={choosing ? (draftPermission ?? 'on-changes') : context.data?.permissionMode}
          revision={context.data?.configVersion}
          send={(value, commandId, expectedRevision) =>
            steerContext({
              contextId: sessionId,
              commandId,
              expectedRevision,
              permissionMode: value as PermissionMode,
            })}
          notices={SETTINGS.permissionNotices}
          reload={reloadContext}
          locked={steering}
          unavailable={cannotSteer}
          onBusyChange={(busy) => (steering = busy)}
          onApplied={(value) => noted('toolCall', SETTINGS.permission, value)}
          draft={choosing}
          onDraft={(value) => (draftPermission = value)}
        />{/if}
    {/snippet}

    <!-- The prompts and the other agents to chat with, under a new chat's composer. -->
    <!-- A new chat's greeting. An open chat with no message yet has Chat's own first-use state, with
         the agent's description and its suggested prompts (COR-2285 V1). -->
    {#snippet newChatEmpty()}
      <NewChatWelcome
        agents={agents.data ?? []}
        selected={agent === '' ? undefined : agent}
        sentence={!fromWorkflows}
      />
      <!-- On a phone the composer is docked to the bottom, so the prompts and the other agents
           scroll in one column with the greeting instead of sitting under the composer. -->
      {#if phone.current && startFailure === undefined && !fromWorkflows && !startingFirstMessage}
        {@render newChatChoices()}
      {/if}
    {/snippet}

    {#snippet newChatChoices()}
      <NewChatChoices
        agents={agents.data ?? []}
        selected={agent}
        blocked={composerStatus?.kind === 'blocked'}
        onChoose={chooseAgent}
        onExample={fillComposer}
        onMoreChange={(more) => (moreAgents = more)}
      />
    {/snippet}

    <!-- Under the composer of a new chat whose first message could not be sent: the typed text is
       kept, and Retry sends it again (design rows 24c and 24r). -->
    {#snippet newChatFailed()}
      <NewChatFailure reason={startFailure ?? ''} onRetry={retryStart} />
    {/snippet}

    <!-- Above the composer of a chat started from Workflows: the chip that says so, and, when no
       agent can create workflows, the pill to choose one with, which has no composer box to sit in. -->
    {#snippet newChatLead()}
      <div class="ib-new-chat-lead">
        {#if fromWorkflows}
          <Chip
            class="ib-new-chat-lead__chip"
            label={CHAT_COPY.newChatWelcome.fromWorkflows}
            data-testid="new-chat-source"
          >
            {#snippet leadingIcon()}
              <Workflow size={14} aria-hidden="true" />
            {/snippet}
          </Chip>
        {/if}
        {#if agent === ''}
          <AgentSelect
            agents={agents.data ?? []}
            {unavailableAgents}
            value={undefined}
            providerConnected={providers.data?.providers.some((provider) => provider.connected)}
            {...mayEnableUnavailablePlugin ? { onEnablePlugin: openUnavailablePluginEnable } : {}}
            onChange={chooseAgent}
          />
        {/if}
      </div>
      <!-- The list of agents continues past the end of the scroll box: said in a band of its own
           above the composer, outside the box, so it covers none of the choices. -->
      {#if phone.current && moreAgents}
        <div class="ib-new-chat-more">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onclick={() =>
              document
                .querySelector<HTMLElement>(
                  '[data-testid="other-agents"] [data-agent]:last-of-type',
                )
                ?.scrollIntoView({ block: 'nearest' })}
          >
            {#snippet leadingIcon()}<ChevronDown aria-hidden="true" />{/snippet}
            {CHAT_COPY.newChatWelcome.moreAgents}
          </Button>
        </div>
      {/if}
    {/snippet}

    <!-- The agent a new chat is with, at the top of the composer. -->
    {#snippet newChatHeader()}
      <AgentSelect
        agents={agents.data ?? []}
        {unavailableAgents}
        value={agent}
        providerConnected={providers.data?.providers.some((provider) => provider.connected)}
        disabled={startingFirstMessage}
        {...mayEnableUnavailablePlugin ? { onEnablePlugin: openUnavailablePluginEnable } : {}}
        onChange={chooseAgent}
      />
    {/snippet}
    <ConfirmDialog
      bind:open={confirmingEnable}
      title={CHAT_COPY.composer.enableDialog.title(enablingPluginTitle)}
      description={CHAT_COPY.composer.enableDialog.description}
      confirmLabel={CHAT_COPY.composer.enableDialog.confirm}
      onConfirm={() =>
        void restart.run([{ name: enablingPlugin, enabled: true }], false, {
          changes: [enablingPluginTitle],
        })}
    />
    <RestartDialog flow={restart} failedOnly />
  </section>
  {#if selectedCall !== undefined}
    {@const call = selectedCall.entry}
    <ToolCallPanel
      class="ib-chat-panel"
      name={call.title ?? call.name}
      identifier={call.name}
      status={railCall(call, false, decisionContext).status}
      duration={call.durationMilliseconds === undefined
        ? undefined
        : formatCallDuration(call.durationMilliseconds)}
      position={selectedCall.total > 1
        ? CHAT_COPY.tools.position(selectedCall.number, selectedCall.total)
        : undefined}
      input={call.arguments}
      result={call.state === 'done' || call.state === 'denied' ? call.result : undefined}
      error={call.state !== 'failed'
        ? undefined
        : (call.failure ?? (call.summary === '' ? undefined : { message: call.summary }))}
      {...selectedCallRetry ?? {}}
      onClose={closeCallPanel}
    />
  {/if}
</div>

<style>
  .weft-chat-codex-stop {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--cinder-space-2);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .weft-chat-codex-stop__status {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: var(--cinder-space-2);
  }

  /* On a narrow column the badge, the sentence and Continue no longer share one row: the sentence
   * took the sliver between the badge and the button and wrapped to four lines (COR-3317). The
   * notice stacks, the sentence wraps across the whole column under the badge, and Continue keeps
   * the inline end on its own row. */
  @container weft-chat-route (max-width: 480px) {
    .weft-chat-codex-stop {
      grid-template-columns: minmax(0, 1fr);
      justify-items: start;
    }

    .weft-chat-codex-stop__status {
      grid-template-columns: minmax(0, 1fr);
      justify-items: start;
    }

    .weft-chat-codex-stop > :global(button) {
      justify-self: end;
    }
  }

  .weft-chat-live-follow-up {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .weft-chat-codex-diff-label {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--cinder-space-2);
  }

  .weft-chat-codex-output {
    min-inline-size: 0;
    max-block-size: 16rem;
    overflow: auto;
    overflow-wrap: anywhere;
  }

  .weft-chat-codex-recovery {
    margin: var(--cinder-space-2) 0 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
</style>
