import type { ApprovalResolution, ApprovalState } from '@lostgradient/cinder';
import type {
  ChatAdapter,
  ChatCommand,
  ChatToolApprovalResolution,
} from '../adapter/chat-adapter.ts';
import type { Message, MessageInput, ToolAction } from '../conversation-model.ts';
import type { ChatAttachment } from '../input/chat-attachment.ts';
import type { ToolApprovalReceiptRecord } from '../utilities/types.ts';

type CommandCallback<T extends unknown[]> = (...args: T) => void | Promise<void>;
type ApprovalResolveCallback = (
  toolCallId: string,
  resolution: ApprovalResolution,
) => void | ChatToolApprovalResolution | Promise<void | ChatToolApprovalResolution>;

type ApprovalOwner = {
  conversationIdentity: string;
  adapter: ChatAdapter | undefined;
  actionFingerprint: string;
};

type CommandActionsOptions = {
  getAdapter: () => ChatAdapter | undefined;
  getMessages: () => Message[];
  getOnAdapterError: () => ((event: { command: ChatCommand; error: unknown }) => void) | undefined;
  getOnSubmit: () =>
    CommandCallback<[{ message: MessageInput; attachments: ChatAttachment[] }]> | undefined;
  getOnRetry: () => CommandCallback<[string]> | undefined;
  getOnRemoveQueued: () => CommandCallback<[string]> | undefined;
  getOnEdit: () => CommandCallback<[{ messageId: string; content: string }]> | undefined;
  getOnApprovalResolve: () => ApprovalResolveCallback | undefined;
  getOnStop: () => CommandCallback<[{ messageId: string }]> | undefined;
  getStreaming: () => boolean;
  invalidateHistory: () => void;
  afterSubmit: (editing: boolean) => void;
  getConversationIdentity: () => string;
};

function removeFromSet(set: Set<string>, value: string): Set<string> {
  const next = new Set(set);
  next.delete(value);
  return next;
}

function setApprovalState(
  states: ReadonlyMap<string, ApprovalState>,
  toolCallId: string,
  state: ApprovalState,
): Map<string, ApprovalState> {
  return new Map(states).set(toolCallId, state);
}

function deleteApprovalState(
  states: ReadonlyMap<string, ApprovalState>,
  toolCallId: string,
): Map<string, ApprovalState> {
  const next = new Map(states);
  next.delete(toolCallId);
  return next;
}

function stateForResolution(resolution: ApprovalResolution): ApprovalState {
  if (resolution.decision === 'approve') return 'approved';
  if (resolution.decision === 'approve_with_edits') return 'approved_with_edits';
  if (resolution.decision === 'deny') return 'denied';
  return 'cancelled';
}

function isTerminalApprovalState(state: ApprovalState | undefined): boolean {
  return state !== undefined && state !== 'pending';
}

/** The name the call that asked for an approval went by, or the call id when no call row says. */
function findToolName(messages: readonly Message[], toolCallId: string): string {
  for (const message of messages) {
    if (message.toolCall?.id === toolCallId) return message.toolCall.name;
  }
  return toolCallId;
}

function findApprovalAction(
  messages: readonly Message[],
  toolCallId: string,
): ToolAction | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const result = messages[index]?.toolResult;
    if (result?.callId === toolCallId && result.outcome === 'action_required') {
      return result.action;
    }
  }
  return undefined;
}

function fingerprintApprovalAction(action: ToolAction | undefined): string | undefined {
  if (action?.type !== 'approval') return undefined;
  try {
    return JSON.stringify(action);
  } catch {
    return undefined;
  }
}

function sameApprovalOwner(a: ApprovalOwner | undefined, b: ApprovalOwner | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.conversationIdentity === b.conversationIdentity &&
    a.adapter === b.adapter &&
    a.actionFingerprint === b.actionFingerprint
  );
}

function approvalOwnerMapsEqual(
  a: ReadonlyMap<string, ApprovalOwner>,
  b: ReadonlyMap<string, ApprovalOwner>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [toolCallId, owner] of a) {
    if (!sameApprovalOwner(owner, b.get(toolCallId))) return false;
  }
  return true;
}

function approvalExpired(action: ToolAction | undefined): boolean {
  if (action?.type !== 'approval' || action.expiresAt === undefined) return false;
  const timestamp = Date.parse(action.expiresAt);
  return Number.isFinite(timestamp) && Date.now() >= timestamp;
}

/** Owns Chat command routing, retry flights, editing state, and approval rollback. */
export function useChatCommandActions(options: CommandActionsOptions) {
  let approvalStates = $state(new Map<string, ApprovalState>());
  let approvalResolutionInFlightIds = $state(new Set<string>());
  let approvalResolutionFlightTokens = $state(new Map<string, symbol>());
  let approvalOwners = $state(new Map<string, ApprovalOwner>());
  // Approvals decided in this chat, kept after their results stop asking so each stays a receipt.
  let approvalReceipts = $state(new Map<string, ToolApprovalReceiptRecord>());
  let editingMessageIds = $state(new Set<string>());
  let pendingRetryMessageTokens = $state(new Map<string, symbol>());
  let removingMessageIds = $state(new Set<string>());
  // The tail of the follow-ups handed to the adapter, so they go one at a time.
  let runInputQueue: Promise<unknown> = Promise.resolve();

  $effect(() => {
    options.getConversationIdentity();
    approvalStates = new Map();
    approvalResolutionInFlightIds = new Set();
    approvalResolutionFlightTokens = new Map();
    approvalOwners = new Map();
    approvalReceipts = new Map();
    pendingRetryMessageTokens = new Map();
    editingMessageIds = new Set();
    // Follow-ups queued for the old conversation must not hold up the new one.
    runInputQueue = Promise.resolve();
  });

  function dispatchCommand(
    command: ChatCommand,
    runAdapterMethod: (adapter: ChatAdapter) => Promise<void> | undefined,
    callback: (() => void | Promise<void>) | undefined,
    onOutcome?: (succeeded: boolean) => void,
  ): Promise<void> | void {
    const adapter = options.getAdapter();
    if (adapter) {
      try {
        const run = runAdapterMethod(adapter);
        if (run !== undefined) {
          return run.then(
            () => onOutcome?.(true),
            (error: unknown) => {
              options.getOnAdapterError()?.({ command, error });
              onOutcome?.(false);
            },
          );
        }
      } catch (error) {
        options.getOnAdapterError()?.({ command, error });
        onOutcome?.(false);
        return;
      }
    }
    // `onSubmit`-style callbacks are not awaited, so handing one the work is all
    // that can be reported: only a synchronous throw counts as a failure.
    try {
      void callback?.();
    } catch (error) {
      onOutcome?.(false);
      throw error;
    }
    onOutcome?.(true);
  }

  $effect(() => {
    const conversationIdentity = options.getConversationIdentity();
    const adapter = options.getAdapter();
    const nextOwners = new Map<string, ApprovalOwner>();

    for (const message of options.getMessages()) {
      const result = message.toolResult;
      if (
        message.role !== 'tool-result' ||
        result?.outcome !== 'action_required' ||
        result.action?.type !== 'approval'
      ) {
        continue;
      }

      const actionFingerprint = fingerprintApprovalAction(result.action);
      if (actionFingerprint === undefined) continue;
      nextOwners.set(result.callId, { conversationIdentity, adapter, actionFingerprint });
    }

    let nextStates = approvalStates;
    let nextInFlightIds = approvalResolutionInFlightIds;
    let nextFlightTokens = approvalResolutionFlightTokens;
    let nextReceipts = approvalReceipts;
    let changed = false;

    for (const [toolCallId, owner] of approvalOwners) {
      if (sameApprovalOwner(owner, nextOwners.get(toolCallId))) continue;
      if (!changed) {
        nextStates = new Map(approvalStates);
        nextInFlightIds = new Set(approvalResolutionInFlightIds);
        nextFlightTokens = new Map(approvalResolutionFlightTokens);
        changed = true;
      }
      nextStates.delete(toolCallId);
      nextInFlightIds.delete(toolCallId);
      nextFlightTokens.delete(toolCallId);
      // A result that stopped asking leaves the receipt of what was decided. A different action
      // asked under the same call id is a new question, and the old decision is not its answer.
      if (nextOwners.has(toolCallId) && nextReceipts.has(toolCallId)) {
        if (nextReceipts === approvalReceipts) nextReceipts = new Map(approvalReceipts);
        nextReceipts.delete(toolCallId);
      }
    }

    if (!approvalOwnerMapsEqual(approvalOwners, nextOwners)) {
      approvalOwners = nextOwners;
    }
    if (changed) {
      approvalStates = nextStates;
      approvalResolutionInFlightIds = nextInFlightIds;
      approvalResolutionFlightTokens = nextFlightTokens;
    }
    if (nextReceipts !== approvalReceipts) approvalReceipts = nextReceipts;
  });

  /** Whether a tool approval is waiting on the user, which parks the run without ending it. */
  function hasPendingApproval(): boolean {
    return options.getMessages().some((candidate) => {
      const result = candidate.toolResult;
      return (
        candidate.role === 'tool-result' &&
        result?.outcome === 'action_required' &&
        result.action?.type === 'approval' &&
        !isTerminalApprovalState(approvalStates.get(result.callId))
      );
    });
  }

  /**
   * Hands a composed message to the adapter (or `onSubmit`). `onOutcome`, when
   * given, hears once whether the hand-off worked: after the adapter's promise
   * settles, so a caller can keep what it was holding when the send fails.
   */
  function handleSubmit(
    message: MessageInput,
    attachments: ChatAttachment[],
    onOutcome?: (succeeded: boolean) => void,
  ): void {
    options.invalidateHistory();
    const editing = editingMessageIds.size > 0;
    const runInput = options.getAdapter()?.sendRunInput;
    if (runInput && (options.getStreaming() || hasPendingApproval())) {
      // The run is still working (or waiting on an approval): hand the message
      // to it as input instead of starting another turn. Each call starts only
      // after the previous one settles, in submission order, so a raw adapter
      // never sees two in flight at once and a slow acknowledgement cannot be
      // overtaken. The conversation is read now, not when the call starts.
      const conversationId = options.getConversationIdentity();
      if (options.getAdapter()?.ordersRunInput) {
        // The adapter orders its own input, so queueing here would only hold a
        // later follow-up out of the transcript behind a slow acknowledgement.
        void dispatchCommand(
          'sendRunInput',
          (adapter) => adapter.sendRunInput?.(conversationId, message, attachments),
          undefined,
          onOutcome,
        );
      } else {
        const previous = runInputQueue;
        const flight = dispatchCommand(
          'sendRunInput',
          (adapter) =>
            adapter.sendRunInput
              ? previous.then(() => adapter.sendRunInput?.(conversationId, message, attachments))
              : undefined,
          undefined,
          onOutcome,
        );
        // `dispatchCommand` reports a failure and settles, so the queue moves on.
        runInputQueue = Promise.resolve(flight);
      }
    } else {
      void dispatchCommand(
        'sendMessage',
        (adapter) => Promise.resolve(adapter.sendMessage(message, attachments)),
        () => options.getOnSubmit()?.({ message, attachments }),
        onOutcome,
      );
    }
    options.afterSubmit(editing);
  }

  function dispatchRetryMessage(messageId: string): void {
    if (pendingRetryMessageTokens.has(messageId)) return;
    const flightToken = Symbol(messageId);
    pendingRetryMessageTokens = new Map(pendingRetryMessageTokens).set(messageId, flightToken);
    const clearPending = (): void => {
      if (pendingRetryMessageTokens.get(messageId) !== flightToken) return;
      const next = new Map(pendingRetryMessageTokens);
      next.delete(messageId);
      pendingRetryMessageTokens = next;
    };
    try {
      let callbackRun: Promise<void> | undefined;
      const run = dispatchCommand(
        'retryMessage',
        (adapter) =>
          adapter.retryMessage ? Promise.resolve(adapter.retryMessage(messageId)) : undefined,
        () => {
          const result = options.getOnRetry()?.(messageId);
          if (result !== undefined) callbackRun = Promise.resolve(result);
        },
      );
      const flight = run ?? callbackRun;
      if (flight !== undefined) void flight.finally(clearPending);
      else clearPending();
    } catch (error) {
      clearPending();
      throw error;
    }
  }

  /**
   * Takes back a queued follow-up: through the adapter's `removeRunInput` when it
   * has one, else the host's `onRemoveQueued`. A second Remove of the same row
   * while the first is settling asks nothing more.
   */
  function handleRemoveQueued(messageId: string): Promise<void> | void {
    if (removingMessageIds.has(messageId)) return;
    removingMessageIds = new Set(removingMessageIds).add(messageId);
    const settle = (): void => {
      removingMessageIds = removeFromSet(removingMessageIds, messageId);
    };
    const flight = dispatchCommand(
      'removeRunInput',
      (adapter) =>
        adapter.removeRunInput ? Promise.resolve(adapter.removeRunInput(messageId)) : undefined,
      () => options.getOnRemoveQueued()?.(messageId),
    );
    if (flight !== undefined) return flight.finally(settle);
    settle();
  }

  function handleEdit(event: { messageId: string; content: string }): void {
    void dispatchCommand(
      'editMessage',
      (adapter) => (adapter.editMessage ? Promise.resolve(adapter.editMessage(event)) : undefined),
      () => options.getOnEdit()?.(event),
    );
  }

  function resolveToolApproval(toolCallId: string, resolution: ApprovalResolution): void {
    const callback = options.getOnApprovalResolve();
    const adapter = options.getAdapter();
    const canResolve = callback !== undefined || adapter?.resolveToolApproval !== undefined;
    if (!canResolve) return;
    if (approvalResolutionInFlightIds.has(toolCallId)) return;
    if (isTerminalApprovalState(approvalStates.get(toolCallId))) return;

    const action = findApprovalAction(options.getMessages(), toolCallId);
    const actionFingerprint = fingerprintApprovalAction(action);
    if (actionFingerprint === undefined) return;
    if (approvalExpired(action)) {
      approvalStates = setApprovalState(approvalStates, toolCallId, 'expired');
      return;
    }

    const owner: ApprovalOwner = {
      conversationIdentity: options.getConversationIdentity(),
      adapter,
      actionFingerprint,
    };
    const flightToken = Symbol(toolCallId);
    approvalStates = setApprovalState(approvalStates, toolCallId, 'pending');
    // The receipt belongs to the decision, not to its settlement: a controller that resumes the run
    // before it acknowledges stops the result asking first, and the flight is gone by then. It is
    // dropped only when the decision does not go through (rollback).
    if (action?.type === 'approval') {
      const receipt: ToolApprovalReceiptRecord['receipt'] = { decidedAt: Date.now() };
      if (resolution.reason !== undefined) receipt.reason = resolution.reason;
      approvalReceipts = new Map(approvalReceipts).set(toolCallId, {
        toolName: findToolName(options.getMessages(), toolCallId),
        action,
        state: stateForResolution(resolution),
        receipt,
      });
    }
    approvalResolutionInFlightIds = new Set([...approvalResolutionInFlightIds, toolCallId]);
    approvalResolutionFlightTokens = new Map(approvalResolutionFlightTokens).set(
      toolCallId,
      flightToken,
    );

    const isCurrentFlight = (): boolean => {
      if (approvalResolutionFlightTokens.get(toolCallId) !== flightToken) return false;
      if (!approvalResolutionInFlightIds.has(toolCallId)) return false;
      const currentAction = findApprovalAction(options.getMessages(), toolCallId);
      const currentFingerprint = fingerprintApprovalAction(currentAction);
      return sameApprovalOwner(
        owner,
        currentFingerprint === undefined
          ? undefined
          : {
              conversationIdentity: options.getConversationIdentity(),
              adapter: options.getAdapter(),
              actionFingerprint: currentFingerprint,
            },
      );
    };

    const clearFlight = (): void => {
      if (!isCurrentFlight()) return;
      approvalResolutionInFlightIds = removeFromSet(approvalResolutionInFlightIds, toolCallId);
      const nextTokens = new Map(approvalResolutionFlightTokens);
      nextTokens.delete(toolCallId);
      approvalResolutionFlightTokens = nextTokens;
    };

    const rollback = (): void => {
      if (!isCurrentFlight()) return;
      approvalStates = deleteApprovalState(approvalStates, toolCallId);
      approvalResolutionInFlightIds = removeFromSet(approvalResolutionInFlightIds, toolCallId);
      const nextTokens = new Map(approvalResolutionFlightTokens);
      nextTokens.delete(toolCallId);
      approvalResolutionFlightTokens = nextTokens;
      const nextReceipts = new Map(approvalReceipts);
      nextReceipts.delete(toolCallId);
      approvalReceipts = nextReceipts;
    };

    const acceptResolution = (acknowledgement: void | ChatToolApprovalResolution): void => {
      if (!isCurrentFlight()) return;
      if (acknowledgement === 'pending') {
        rollback();
        return;
      }
      approvalStates = setApprovalState(approvalStates, toolCallId, stateForResolution(resolution));
      clearFlight();
    };

    const failResolution = (error: unknown): void => {
      if (!isCurrentFlight()) return;
      rollback();
      options.getOnAdapterError()?.({ command: 'resolveToolApproval', error });
    };

    try {
      if (adapter?.resolveToolApproval) {
        void Promise.resolve(adapter.resolveToolApproval(toolCallId, resolution)).then(
          acceptResolution,
          failResolution,
        );
        return;
      }
      void Promise.resolve(callback?.(toolCallId, resolution)).then(
        acceptResolution,
        failResolution,
      );
    } catch (error) {
      failResolution(error);
    }
  }

  function handleStopGenerating(): void {
    // The reply being generated, or, before a reply row exists (a run whose stream dropped
    // before it wrote one, which the host shows as reconnecting), the message the run answers:
    // Stop is offered then too, and must still reach the host.
    const messages = options.getMessages();
    const streamingMessage =
      messages.findLast((message) => message.role === 'assistant') ?? messages.at(-1);
    if (!streamingMessage) return;
    void dispatchCommand(
      'stopGenerating',
      (adapter) =>
        adapter.stopGenerating
          ? Promise.resolve(adapter.stopGenerating(streamingMessage.id))
          : undefined,
      () => options.getOnStop()?.({ messageId: streamingMessage.id }),
    );
  }

  function handleEditingChange(messageId: string, editing: boolean): void {
    const next = new Set(editingMessageIds);
    if (editing) next.add(messageId);
    else next.delete(messageId);
    editingMessageIds = next;
  }

  const canResolveToolApproval = $derived(
    options.getOnApprovalResolve() !== undefined ||
      options.getAdapter()?.resolveToolApproval !== undefined,
  );

  return {
    handleSubmit,
    hasPendingApproval,
    handleRetry: dispatchRetryMessage,
    handleEdit,
    handleRemoveQueued,
    resolveToolApproval,
    handleStopGenerating,
    handleEditingChange,
    retryMessage: dispatchRetryMessage,
    get canResolveToolApproval() {
      return canResolveToolApproval;
    },
    /** Whether Remove can be offered on a queued follow-up: the adapter or the host can take one back. */
    get canRemoveQueued() {
      return (
        options.getAdapter()?.removeRunInput !== undefined ||
        options.getOnRemoveQueued() !== undefined
      );
    },
    /** The queued follow-ups whose removal is settling. */
    get removingMessageIds() {
      return removingMessageIds;
    },
    get isEditing() {
      return editingMessageIds.size > 0;
    },
    get approvalStates() {
      return approvalStates;
    },
    get approvalResolutionInFlightIds() {
      return approvalResolutionInFlightIds;
    },
    /** Approvals decided in this chat, keyed by tool-call id, kept as receipts. */
    get approvalReceipts() {
      return approvalReceipts;
    },
  };
}
