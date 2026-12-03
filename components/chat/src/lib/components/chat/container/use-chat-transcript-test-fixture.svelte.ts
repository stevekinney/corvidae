import type { ConversationHistory, Message } from '../conversation-model.ts';
import type { ChatTurnState } from '../message/turn-state.ts';
import { useChatTranscript } from './use-chat-transcript.svelte.ts';

export function createTranscriptFixture(conversation: ConversationHistory) {
  let currentConversation = $state(conversation);
  let firstUnreadId = $state<string | null>(null);
  let streaming = $state(false);
  let streamingMessageId = $state<string | null>(null);
  let streamingContent = $state('');
  let ungroupAllToolCalls = $state(false);
  let reasoning = $state<((item: Message) => string | undefined) | undefined>(undefined);
  let turnState = $state<((item: Message) => ChatTurnState | undefined) | undefined>(undefined);
  const transcript = useChatTranscript({
    getMessageTurnState: () => turnState,
    getConversation: () => currentConversation,
    getRollbackMessageId: () => null,
    getStreaming: () => streaming,
    getStreamingMessageId: () => streamingMessageId,
    getStreamingContent: () => streamingContent,
    getMessageReasoning: () => reasoning,
    getFirstUnreadId: () => firstUnreadId,
    getUngroupAllToolCalls: () => ungroupAllToolCalls,
  });
  return {
    transcript,
    setConversation: (value: ConversationHistory) => (currentConversation = value),
    setFirstUnreadId: (value: string | null) => (firstUnreadId = value),
    setStreaming: (value: boolean) => (streaming = value),
    setStreamingMessageId: (value: string | null) => (streamingMessageId = value),
    setStreamingContent: (value: string) => (streamingContent = value),
    setUngroupAllToolCalls: (value: boolean) => (ungroupAllToolCalls = value),
    setReasoning: (value: ((item: Message) => string | undefined) | undefined) =>
      (reasoning = value),
    setTurnState: (value: ((item: Message) => ChatTurnState | undefined) | undefined) =>
      (turnState = value),
  };
}
