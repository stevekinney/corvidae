import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Props for the ChatConversationListHeader component. */
export type ChatConversationListHeaderProps = Omit<HTMLAttributes<HTMLElement>, 'class'> & {
  /** The list's title, such as `Chats`. */
  title: string;
  /** The heading level of the title. Default `2`. */
  headingLevel?: 1 | 2 | 3;
  /** The host's action at the inline end of the title, such as a labelled New chat button. */
  actions?: Snippet;
  /** Drawn above the title, such as the way back out of a view. */
  before?: Snippet;
  /** Whether the search field (and the segments under it) are drawn. Default `true`. */
  searchVisible?: boolean;
  /** The search field's accessible name. Default `Search conversations`. */
  searchLabel?: string;
  /** The search field's placeholder. Default `Search`. */
  searchPlaceholder?: string;
  /** What is typed in the search field. Bindable. */
  search?: string;
  /** The status segments, each with an optional count (`pending` draws a placeholder while it is read). */
  segments?: readonly { value: string; label: string; count?: number | 'pending' }[];
  /** Whether the segments are drawn, when `segments` is given. Default `true`. */
  segmentsVisible?: boolean;
  /** The segments' accessible name. Default `Status`. */
  segmentsLabel?: string;
  /** The chosen segment's value. Default the first segment. */
  segment?: string;
  /** Called with the value of the segment the person chose. */
  onSegmentChange?: (value: string) => void;
  /** The measured inline size of the title row, for a host that decides what fits. Bindable. */
  titleWidth?: number;
  /** Additional class name merged with `.cinder-chat-conversation-list-header`. */
  class?: string;
};
