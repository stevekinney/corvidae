import type { StatusDotWordLabel } from '@lostgradient/cinder';
import type {
  ConversationHistory,
  ConversationStatus,
  Message,
} from '../chat/conversation-model.ts';
import { getMessages } from '../chat/utilities/conversation.ts';
import { getMessageText } from '../chat/utilities/index.ts';

/** What the agent behind a conversation is doing right now. */
export type ConversationActivity = 'idle' | 'running' | 'awaiting-input';

/** The agent a conversation is with. */
export type ConversationAgent = {
  /** Agent identifier. */
  id: string;
  /** Agent display name, shown as a label on the row. */
  name: string;
};

export type ConversationSummary = {
  /** Conversation identifier. */
  id: string;
  /** Human-readable conversation title. */
  title: string;
  /** Compatible conversation lifecycle status. */
  status: ConversationStatus;
  /** Number of visible transcript messages. */
  messageCount: number;
  /** Optional unread count derived from namespaced conversation metadata. */
  unreadCount: number;
  /** ISO timestamp used for sorting and recency display. */
  updatedAt: string;
  /** ISO timestamp for the conversation creation time. */
  createdAt: string;
  /** Last visible message id, when present. */
  lastMessageId?: string;
  /** Last visible message role, when present. */
  lastMessageRole?: Message['role'];
  /** Text preview for the last visible message. */
  lastMessageText?: string;
  /** Created timestamp for the last visible message. */
  lastMessageAt?: string;
  /** Optional participant names derived from namespaced conversation metadata. */
  participantNames: readonly string[];
  /** The agent this conversation is with. Rendered as a label on the row when present. */
  agent?: ConversationAgent;
  /**
   * What the agent is doing. `running` and `awaiting-input` render a status
   * indicator with an accessible name; `idle`, or leaving it out, renders none.
   */
  activity?: ConversationActivity;
  /** Where the row links to, for the `stacked` presentation. A row with one is a link, so it opens in another tab. */
  href?: string;
  /** A status word from Cinder's table, such as `Waiting on you` or `Done`, drawn as a `StatusDot` on line two of a `stacked` row. */
  statusWord?: StatusDotWordLabel;
};

function metadataNumber(metadata: Readonly<Record<string, unknown>>, key: string): number {
  const value = metadata[key];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function metadataStringArray(
  metadata: Readonly<Record<string, unknown>>,
  key: string,
): readonly string[] {
  const value = metadata[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function fallbackTitle(message: Message | undefined): string {
  if (!message) return 'Untitled conversation';

  const text = getMessageText(message).trim().replace(/\s+/g, ' ');
  if (text.length === 0) return 'Untitled conversation';
  return text.length > 64 ? `${text.slice(0, 61)}...` : text;
}

/** Derives a list/header summary from a compatible ConversationHistory snapshot. */
export function deriveConversationSummary(conversation: ConversationHistory): ConversationSummary {
  const messages = getMessages(conversation);
  const lastMessage = messages.at(-1);
  const title = conversation.title?.trim() || fallbackTitle(lastMessage);

  return {
    id: conversation.id,
    title,
    status: conversation.status,
    messageCount: messages.length,
    unreadCount: metadataNumber(conversation.metadata, '_unreadCount'),
    updatedAt: conversation.updatedAt,
    createdAt: conversation.createdAt,
    participantNames: metadataStringArray(conversation.metadata, '_participantNames'),
    ...(lastMessage
      ? {
          lastMessageId: lastMessage.id,
          lastMessageRole: lastMessage.role,
          lastMessageText: getMessageText(lastMessage),
          lastMessageAt: lastMessage.createdAt,
        }
      : {}),
  };
}

export function conversationSummaryTimestamp(summary: ConversationSummary): number {
  const timestamp = summary.lastMessageAt ?? summary.updatedAt ?? summary.createdAt;
  const time = Date.parse(timestamp);
  return Number.isNaN(time) ? 0 : time;
}
