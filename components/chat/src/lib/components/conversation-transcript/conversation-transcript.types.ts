import type { Snippet } from 'svelte';
import type { ConversationHistory, Message } from '../chat/conversation-model.ts';

export type ConversationTranscriptProps = {
  conversation: ConversationHistory;
  /** Keeps the child transcript visually active while its owner is running. */
  live?: boolean;
  /** Optional label for the nested transcript landmark. */
  label?: string;
  /**
   * A short visible title above the transcript that names it as a sub-session, such as the name
   * of the agent or task it belongs to. Omit it and only the left rule marks the nesting.
   */
  heading?: string;
  /** Render a custom row while retaining the child transcript shell. */
  row?: Snippet<[message: Message]>;
};
