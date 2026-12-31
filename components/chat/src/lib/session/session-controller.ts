import type {
  ChatAdapter,
  ChatPushHandlers,
  ChatToolApprovalResolution,
} from '../components/chat/adapter/chat-adapter.ts';
import {
  appendMessages,
  appendUserMessage,
  isFollowUpMessage,
  promoteFollowUpMessage,
  replaceToolResult,
  rewindBeforeMessage,
} from '../components/chat/builders.ts';
import type {
  ConversationHistory,
  MessageInput,
  ToolAction,
  ToolResult,
} from '../components/chat/conversation-model.ts';
import type { ChatAttachment } from '../components/chat/input/chat-attachment.ts';
import { getOwn } from '../utilities/get-own.ts';
import {
  approvalClock,
  isPendingApprovalResult,
  latestResolvedApprovalOwner,
  rebuildApprovalState,
  retireSettledApprovals,
  toolResultOf,
} from './session-controller-approval-state.ts';
import { createDelivery } from './session-controller-delivery.ts';
import { createFollowUpQueue, type RunOutcome } from './session-controller-follow-ups.ts';
import {
  captureHistoryToken as captureToken,
  createSessionRunState,
  invalidateOutstandingWork,
  isHistoryTokenCurrent as isTokenCurrent,
  startSubmission,
} from './session-controller-history.ts';
import { createSessionRunner } from './session-controller-run.ts';
import {
  ChatRunFailureError,
  cleanIncompleteToolRows,
  ownRowEnvironment,
  pruneMessageAttachments,
  type ChatHistoryToken,
  type ChatSessionController,
  type ChatSessionControllerOptions,
} from './session-controller-support.ts';

function fingerprintApprovalAction(action: ToolAction | undefined): string | undefined {
  if (action?.type !== 'approval') return undefined;
  try {
    return JSON.stringify(action);
  } catch {
    return undefined;
  }
}

function currentApprovalFingerprint(
  history: ConversationHistory,
  toolCallId: string,
): string | undefined {
  for (let index = history.ids.length - 1; index >= 0; index -= 1) {
    const result = getOwn(history.messages, history.ids[index]!)?.toolResult;
    if (result?.callId === toolCallId && result.outcome === 'action_required') {
      return fingerprintApprovalAction(result.action);
    }
  }
  return undefined;
}

function isApprovalOwnerCurrent(
  historyToken: ChatHistoryToken,
  toolCallId: string,
  actionFingerprint: string,
  getConversation: () => ConversationHistory,
  isHistoryTokenCurrent: (token: ChatHistoryToken) => boolean,
): boolean {
  return (
    isHistoryTokenCurrent(historyToken) &&
    currentApprovalFingerprint(getConversation(), toolCallId) === actionFingerprint
  );
}

/** Creates an SSR-safe controller for send, retry, edit, stop, and tool approval flows. */
export function createChatSessionController(
  options: ChatSessionControllerOptions,
): ChatSessionController {
  const maxTurns = options.maxContinuationTurns ?? 5;
  const executionOwner = options.executionOwner ?? 'browser';
  const lifecycle = createSessionRunState();
  const toolOwners = new Map<string, string>();
  const messageAttachments = new Map<string, ChatAttachment[]>();
  const pendingApprovals = new Set<string>();
  const resolvedApprovalOwners = new Set<string>();
  const subscribers = new Set<ChatPushHandlers>();
  const emit = (callback: (handlers: ChatPushHandlers) => void): void => {
    for (const handlers of subscribers) {
      try {
        callback(handlers);
      } catch (error) {
        // `reportError` isolates the error observer itself, so nothing here can throw.
        reportError(error);
      }
    }
  };
  const assertActive = (): void => {
    if (lifecycle.disposed) throw new Error('Chat session is disposed');
    if (lifecycle.running) throw new Error('Chat session is already running');
  };
  const assertNotDisposed = (): void => {
    if (lifecycle.disposed) throw new Error('Chat session is disposed');
  };
  const notifyStreaming = (value: boolean): void => {
    try {
      options.hooks?.onStreamingChange?.(value);
    } catch (error) {
      try {
        options.hooks?.onError?.(error);
      } catch {
        /* observers cannot break lifecycle cleanup */
      }
    }
  };
  const reportError = (error: unknown): void => {
    try {
      options.hooks?.onError?.(error);
    } catch {
      /* error observers cannot replace the operation failure */
    }
  };
  const update = (conversation: ConversationHistory): void => {
    pruneMessageAttachments(conversation, messageAttachments, resolvedApprovalOwners);
    // Every accepted write advances the revision, which is what retires a
    // full-session snapshot someone is still holding a token for.
    lifecycle.revision += 1;
    options.setConversation(delivery.settleAll(conversation));
  };
  const captureHistoryToken = (): ChatHistoryToken =>
    captureToken(lifecycle, options.getConversation().id);
  const isHistoryTokenCurrent = (token: ChatHistoryToken): boolean =>
    isTokenCurrent(lifecycle, options.getConversation().id, token);
  const invalidate = (): void => {
    invalidateOutstandingWork(lifecycle);
    // A stop retires the run's own work without touching this; only the host's
    // `invalidate()` retires an acknowledgement the hook still owes.
    followUps.invalidate();
  };
  const adoptHistory = (history: ConversationHistory, token: ChatHistoryToken): boolean => {
    // A run owns the conversation while it is streaming into it, and a full
    // snapshot replaces membership outright — installing one mid-run would
    // drop the rows the run is still appending to.
    if (lifecycle.running || !isHistoryTokenCurrent(token) || history.id !== token.conversationId)
      return false;
    update(history);
    return true;
  };
  const delivery = createDelivery(() => options.getConversation(), update);
  const { executeRun: executeRunner, stopActiveRun: stopRunner } = createSessionRunner({
    options,
    maxTurns,
    executionOwner,
    lifecycle,
    toolOwners,
    pendingApprovals,
    update: (next) => {
      const before = options.getConversation();
      for (const id of next.ids) if (!Object.hasOwn(before.messages, id)) turnRows.add(id);
      update(next);
    },
    emit,
    notifyStreaming,
    reportError,
    onTerminalHistory: (terminal) => {
      terminalIds = new Set(terminal.ids);
    },
    failTurn: (conversation, id) => delivery.failTurn(conversation, id),
  });
  let stopRequested = false;
  // The ids in the history the run's terminal frame carried, if one arrived.
  let terminalIds: ReadonlySet<string> | undefined;
  const stopActiveRun = async (): Promise<void> => {
    stopRequested = true;
    await stopRunner();
  };
  // Messages whose turn failed before it wrote anything. One may be retried wherever it stands.
  const unanswered = new Set<string>();
  // The rows the latest turn wrote itself: rows a host read into the history meanwhile are not.
  const turnRows = new Set<string>();
  const wroteNothing = (): boolean => {
    const history = options.getConversation();
    return !history.ids.some(
      (id) => turnRows.has(id) && getOwn(history.messages, id) !== undefined,
    );
  };
  /** Runs one turn to its end, then deals with the follow-ups still waiting for it. */
  const executeRun = async (
    userMessageId: string,
    attachments: ChatAttachment[] = [],
  ): Promise<void> => {
    stopRequested = false;
    terminalIds = undefined;
    let outcome: RunOutcome = 'completed';
    let dropped = false;
    unanswered.delete(userMessageId);
    turnRows.clear();
    try {
      await executeRunner(userMessageId, attachments);
      if (stopRequested) outcome = 'stopped';
    } catch (error) {
      if (wroteNothing()) unanswered.add(userMessageId);
      const unstarted = delivery.unanswered(userMessageId);
      outcome = stopRequested ? 'stopped' : unstarted ? 'unstarted' : 'failed';
      // A stream that broke without the run saying it failed leaves the run going on a
      // host that holds follow-ups for it: they wait for the run the host rejoins. A turn
      // whose request was never answered has no run the page knows of.
      dropped =
        !stopRequested &&
        !unstarted &&
        !(error instanceof ChatRunFailureError) &&
        options.retractRunInput !== undefined;
      throw error;
    } finally {
      delivery.endTurn();
      // Not awaited: this run's promise is about this run. A follow-up that
      // becomes its own turn reports through its own send promise, and a
      // failure that escapes the detached call goes to the isolated observer
      // rather than becoming an unhandled rejection.
      if (!dropped) followUps.runEnded(outcome, terminalIds).catch(reportError);
    }
  };
  const send = async (message: MessageInput, attachments: ChatAttachment[] = []): Promise<void> => {
    assertActive();
    startSubmission(lifecycle);
    const current = options.getConversation();
    const cleaned = cleanIncompleteToolRows(current);
    if (cleaned !== current) update(cleaned);
    const next = appendMessages(cleaned, message, ownRowEnvironment(options));
    update(next);
    const userMessageId = next.ids.at(-1);
    if (userMessageId) {
      messageAttachments.set(userMessageId, [...attachments]);
      await executeRun(userMessageId, attachments);
    }
  };
  const sendHiddenMessage = async (): Promise<void> => {
    assertActive();
    startSubmission(lifecycle);
    const next = appendMessages(
      options.getConversation(),
      { role: 'user', content: '', hidden: true },
      ownRowEnvironment(options),
    );
    update(next);
    const userMessageId = next.ids.at(-1);
    if (userMessageId !== undefined) await executeRun(userMessageId, []);
  };
  const assertNoPendingApprovals = (): void => {
    assertActive();
    assertNoApprovalWaits();
  };
  const assertNoApprovalWaits = (): void => {
    rebuildApprovalState(
      options.getConversation(),
      toolOwners,
      pendingApprovals,
      lifecycle.activeUserMessageId,
      approvalClock(options),
    );
    if (pendingApprovals.size > 0) {
      throw new Error('Cannot start a new turn while tool approval is pending');
    }
  };
  const completeToolDecision = async (
    id: string,
    owner: string | undefined,
    result: ToolResult,
  ): Promise<'pending' | 'resolved'> => {
    if (result.outcome === 'action_required' && result.action) {
      pendingApprovals.add(id);
      update(replaceToolResult(options.getConversation(), id, result));
      return 'pending';
    }
    pendingApprovals.delete(id);
    if (owner) resolvedApprovalOwners.add(owner);
    update(replaceToolResult(options.getConversation(), id, result));
    // COR-2280: an approval that expired since it was admitted no longer holds the turn back. Only
    // calls whose current result does not wait at this moment leave; a genuine one still blocks.
    retireSettledApprovals(options.getConversation(), pendingApprovals, approvalClock(options));
    if (pendingApprovals.size === 0) {
      const continuationOwner = latestResolvedApprovalOwner(
        options.getConversation(),
        resolvedApprovalOwners,
      );
      resolvedApprovalOwners.clear();
      if (continuationOwner) {
        await executeRun(continuationOwner, messageAttachments.get(continuationOwner) ?? []);
        delivery.take(continuationOwner);
      }
    }
    return 'resolved';
  };

  const sendMessage = async (
    message: MessageInput,
    attachments: ChatAttachment[],
  ): Promise<void> => {
    assertNoPendingApprovals();
    await send(message, attachments);
  };
  /** Whether a run is working, or is parked on a tool approval, so input has somewhere to go. */
  const hasRunInProgress = (): boolean => {
    if (lifecycle.running) return true;
    rebuildApprovalState(
      options.getConversation(),
      toolOwners,
      pendingApprovals,
      lifecycle.activeUserMessageId,
      approvalClock(options),
    );
    return pendingApprovals.size > 0;
  };
  /**
   * Turns a follow-up row into an ordinary turn and runs it. The row loses its
   * follow-up marker, its pending status and its follow-up entry before the run
   * starts, so it is the run's opener: it owns the run's tool calls, is the turn
   * the transport sends, and can be retried if the run fails.
   */
  const runFollowUpAsTurn = async (messageId: string): Promise<void> => {
    followUps.forget(messageId);
    startSubmission(lifecycle);
    const promoted = cleanIncompleteToolRows(
      promoteFollowUpMessage(options.getConversation(), messageId),
      messageId,
    );
    // The host appends the turn to the thread now, so its row goes last, ahead of its reply.
    const ids = [...promoted.ids.filter((id) => id !== messageId), messageId];
    update({ ...promoted, ids });
    delivery.carry(messageId);
    await executeRun(messageId, messageAttachments.get(messageId) ?? []);
  };
  const followUps = createFollowUpQueue({
    options,
    lifecycle,
    messageAttachments,
    update,
    delivery,
    reportError,
    hasRunInProgress,
    runAsTurn: runFollowUpAsTurn,
  });
  const sendRunInput = async (
    conversationId: string,
    message: MessageInput,
    attachments: ChatAttachment[],
  ): Promise<void> => {
    assertNotDisposed();
    if (conversationId !== options.getConversation().id)
      throw new Error('Run input targets a different conversation');
    // Nothing is running: this is an ordinary turn, and the composer only
    // routed it here because its view of the run was a moment out of date.
    if (!hasRunInProgress()) return sendMessage(message, attachments);
    await followUps.send(conversationId, message, attachments);
  };
  const holdMessage = (
    message: MessageInput,
    attachments: ChatAttachment[],
  ): string | undefined => {
    assertNotDisposed();
    return followUps.hold(options.getConversation().id, message, attachments);
  };
  const sendHeld = async (messageId: string): Promise<void> => {
    if (!followUps.isHeld(messageId)) return;
    assertNotDisposed();
    const opener = lifecycle.activeUserMessageId;
    // A turn of the person's own that began meanwhile takes this as input. A hidden turn, the
    // one that reads a run the page rejoined, is superseded as any new message supersedes it.
    // A hidden turn's row may be gone already, replaced by what it read.
    const row =
      opener === undefined ? undefined : getOwn(options.getConversation().messages, opener);
    const running = lifecycle.running && row !== undefined && !row.hidden;
    if (running && options.sendRunInput) return followUps.resend(messageId);
    // Any other turn still working refuses the row before anything is done to it, so it stays held.
    assertNoPendingApprovals();
    await runFollowUpAsTurn(messageId);
  };
  const retryFollowUp = async (messageId: string): Promise<void> => {
    const row = getOwn(options.getConversation().messages, messageId);
    // Pending or already admitted: nothing to retry, and nothing may be
    // forgotten on the way to saying so.
    if (row?.metadata['_deliveryStatus'] !== 'failed')
      throw new Error('Only a failed follow-up can be retried');
    if (followUps.has(messageId) && hasRunInProgress()) {
      await followUps.resend(messageId);
      return;
    }
    // The run is over, so the row becomes the opener of a turn of its own.
    assertNoPendingApprovals();
    await runFollowUpAsTurn(messageId);
  };

  const adapter: ChatAdapter = {
    sendMessage,
    // Follow-ups need the host to own the run: it is the host that cancels input
    // a run ends without delivering. A browser-owned run does not offer them.
    ...(options.sendRunInput && executionOwner === 'server'
      ? { sendRunInput, ordersRunInput: true }
      : {}),
    ...(options.sendRunInput && options.retractRunInput && executionOwner === 'server'
      ? {
          removeRunInput: async (messageId: string) => {
            assertNotDisposed();
            await followUps.remove(messageId);
          },
        }
      : {}),
    retryMessage: async (messageId) => {
      assertNotDisposed();
      if (isFollowUpMessage(getOwn(options.getConversation().messages, messageId))) {
        await retryFollowUp(messageId);
        return;
      }
      assertActive();
      startSubmission(lifecycle);
      const history = options.getConversation();
      const message = getOwn(history.messages, messageId);
      const position = history.ids.indexOf(messageId);
      if (
        !message ||
        message.role !== 'user' ||
        message.metadata['_deliveryStatus'] !== 'failed' ||
        // A follow-up sent later in the run never took ownership of it.
        (!unanswered.has(messageId) &&
          history.ids
            .slice(position + 1)
            .some(
              (id) =>
                getOwn(history.messages, id)?.role === 'user' &&
                !isFollowUpMessage(getOwn(history.messages, id)),
            ))
      )
        throw new Error('Only the latest failed owning user turn can be retried');
      delivery.carry(messageId);
      const cleared = options.getConversation();
      // A message whose turn wrote nothing has nothing to clean up: what stands after it is
      // another run's. The host appends it to the thread now, so it goes last.
      update(
        unanswered.has(messageId)
          ? { ...cleared, ids: [...cleared.ids.filter((id) => id !== messageId), messageId] }
          : cleanIncompleteToolRows(cleared, messageId),
      );
      await executeRun(messageId, messageAttachments.get(messageId) ?? []);
    },
    editMessage: async ({ messageId, content }) => {
      assertActive();
      startSubmission(lifecycle);
      const message = getOwn(options.getConversation().messages, messageId);
      if (!message || message.role !== 'user')
        throw new Error('Only a current user message can be edited');
      const attachments = messageAttachments.get(messageId) ?? [];
      const next = appendUserMessage(
        rewindBeforeMessage(options.getConversation(), messageId),
        content,
      );
      update(next);
      const id = next.ids.at(-1);
      if (id) {
        messageAttachments.set(id, [...attachments]);
        await executeRun(id, attachments);
      }
    },
    stopGenerating: async () => {
      assertNotDisposed();
      await stopActiveRun();
    },
    subscribe: (conversationId, handlers) => {
      if (conversationId !== options.getConversation().id) return () => undefined;
      subscribers.add(handlers);
      return () => {
        subscribers.delete(handlers);
      };
    },
    ...(options.hooks?.resolveToolApproval
      ? {
          resolveToolApproval: async (id: string, resolution) => {
            assertActive();
            rebuildApprovalState(
              options.getConversation(),
              toolOwners,
              pendingApprovals,
              lifecycle.activeUserMessageId,
              approvalClock(options),
            );
            if (!pendingApprovals.has(id)) {
              throw new Error('Cannot resolve a tool approval that is not pending');
            }
            const actionFingerprint = currentApprovalFingerprint(options.getConversation(), id);
            if (actionFingerprint === undefined) {
              throw new Error('Cannot resolve a tool approval without a current approval action');
            }
            const owner = toolOwners.get(id) ?? lifecycle.activeUserMessageId;
            const historyToken = captureHistoryToken();
            lifecycle.running = true;
            let result: ToolResult | undefined;
            try {
              result = await options.hooks?.resolveToolApproval?.(id, resolution);
            } catch (error) {
              if (
                !isApprovalOwnerCurrent(
                  historyToken,
                  id,
                  actionFingerprint,
                  options.getConversation,
                  isHistoryTokenCurrent,
                )
              ) {
                return 'pending' satisfies ChatToolApprovalResolution;
              }
              reportError(error);
              throw error;
            } finally {
              lifecycle.running = false;
            }
            assertNotDisposed();
            if (!result) throw new Error('Approval resolution hook must return a tool result');
            if (result.callId !== id) {
              throw new Error(
                'Approval resolution hook returned a result for a different tool call',
              );
            }
            if (
              !isApprovalOwnerCurrent(
                historyToken,
                id,
                actionFingerprint,
                options.getConversation,
                isHistoryTokenCurrent,
              )
            ) {
              return 'pending';
            }
            return completeToolDecision(id, owner, result);
          },
        }
      : {}),
  };
  const reconcileApprovalExpiry: ChatSessionController['reconcileApprovalExpiry'] = ({
    toolCallId,
    expiresAt,
    expectedAction,
  }) => {
    if (lifecycle.disposed) return false;
    const instant = Date.parse(expiresAt);
    if (!Number.isFinite(instant)) return false;
    const expected = fingerprintApprovalAction(expectedAction);
    const history = options.getConversation();
    const current = toolResultOf(history, toolCallId);
    if (
      expected === undefined ||
      current?.outcome !== 'action_required' ||
      current.action?.type !== 'approval' ||
      fingerprintApprovalAction(current.action) !== expected
    ) {
      return false;
    }
    const canonical = new Date(instant).toISOString();
    const reconciled: ToolResult =
      current.action.expiresAt === canonical
        ? current
        : { ...current, action: { ...current.action, expiresAt: canonical } };
    // An identical observation writes nothing, so a host that reconciles on every render
    // publishes no history and wakes nothing.
    if (reconciled !== current) update(replaceToolResult(history, toolCallId, reconciled));
    const waits = isPendingApprovalResult(reconciled, approvalClock(options));
    if (waits) pendingApprovals.add(toolCallId);
    else pendingApprovals.delete(toolCallId);
    return true;
  };
  return {
    adapter,
    sendHiddenMessage,
    stop: stopActiveRun,
    reconcileApprovalExpiry,
    captureHistoryToken,
    isHistoryTokenCurrent,
    adoptHistory,
    markFollowUpsDelivered: (messageIds) => {
      if (!lifecycle.disposed) followUps.delivered(messageIds);
    },
    markFollowUpsStored: (messageIds, threadIds) => {
      if (!lifecycle.disposed) followUps.stored(messageIds, threadIds);
    },
    markCarried: (messageIds) => {
      if (!lifecycle.disposed) for (const id of messageIds) delivery.announce(id);
    },
    markCarryEnded: (messageIds) => {
      if (!lifecycle.disposed) for (const id of messageIds) delivery.settle(id);
    },
    markTaken: (messageIds) => {
      if (!lifecycle.disposed) followUps.delivered(messageIds);
    },
    abandonWaiting: (messageIds) => {
      if (!lifecycle.disposed) followUps.abandon(messageIds);
    },
    isRemoved: delivery.removed,
    isCarried: delivery.carries,
    settleDelivery: delivery.settleAll,
    holdMessage,
    sendHeld,
    isHeld: followUps.isHeld,
    failHeld: (messageId) => {
      if (!lifecycle.disposed) followUps.failHeld(messageId);
    },
    releaseHeld: (messageId) => {
      if (!lifecycle.disposed) followUps.releaseHeld(messageId);
    },
    markUnsent: (messageId) => {
      if (!lifecycle.disposed) followUps.unsent(messageId);
    },
    markSent: (messageId) => {
      if (!lifecycle.disposed) followUps.sent(messageId);
    },
    invalidate,
    dispose: () => {
      invalidate();
      lifecycle.disposed = true;
      messageAttachments.clear();
      followUps.dispose();
      delivery.clear();
    },
  };
}

export {
  createChatSessionController as createChatSession,
  createChatSessionController as createSessionController,
};
