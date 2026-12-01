import type { DataListGroup } from '@lostgradient/cinder';
import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
import type { ConversationSummary } from './conversation-summary.ts';

/** What the list says when the host could not read the conversations. */
export type ChatConversationListFailure = {
  /** The error's title. */
  title: string;
  /** The sentence under the title. */
  description: string;
  /** Further props for the error state, such as the host's own advice and its Try again action. */
  props?: { readonly remediation?: string; readonly onRetry?: () => void };
};

/** A row at the end of the list that leads somewhere else, such as the archived conversations. */
export type ChatConversationListEntry = {
  /** The row's title, which also names its list. */
  label: string;
  /** Where the row links to, so it opens in another tab. */
  href: string;
  /** A leading icon. */
  icon?: Snippet;
  /** Called with a plain click on the row, which stays in the application; a modified click is the browser's. */
  onSelect?: (event: MouseEvent) => void;
};

/** Props for the ChatConversationList component. */
export type ChatConversationListProps = Omit<HTMLAttributes<HTMLElement>, 'class'> & {
  /** Conversation summaries to render. Sorts by latest message/update time descending unless `order` is `given`. */
  conversations: readonly ConversationSummary[];
  /** Currently active conversation id. */
  activeConversationId?: string | null;
  /** Accessible name for the conversations navigation landmark. Default `"Conversations"`. */
  ariaLabel?: string;
  /** Empty state text when no conversations are present. Default `"No conversations"`. */
  emptyText?: string;
  /** Additional class name merged with `.cinder-chat-conversation-list`. */
  class?: string;
  /** Called when a conversation is selected. */
  onSelectConversation?: (conversationId: string) => void;
  /**
   * Called when the next page of conversations should load, which is when the
   * user scrolls to the end of the list or activates the load-more button.
   * Providing it, with `hasMore`, renders Cinder's `LoadMore` after the last
   * row. The host supplies the rows and flips `hasMore` and `loading`.
   */
  onLoadMore?: () => void | Promise<void>;
  /** Whether more conversations are available. The load-more control renders only while this is `true`. Default `false`. */
  hasMore?: boolean;
  /** Whether a page is loading. Disables the load-more button and marks it busy. Default `false`. */
  loading?: boolean;
  /** Visible label for the load-more button. Default `"Load more"`. */
  buttonLabel?: string;
  /** Called when `onLoadMore` throws or rejects. */
  onError?: (error: unknown) => void;
  /**
   * How the list is drawn. `compact` (the default) is Chat's own list of buttons. `stacked` is the
   * list a host draws beside an open conversation: Cinder's `DataList` of `StackedListItem` rows,
   * each a link (`ConversationSummary.href`) with its status word and time, under day bands, which
   * the host scrolls itself. The props below apply to `stacked`.
   */
  presentation?: 'compact' | 'stacked';
  /**
   * The order of the rows. `recent` (the default) sorts by the latest message or update, newest
   * first. `given` keeps the order the host passes, for a list whose day bands and first row depend
   * on it.
   */
  order?: 'recent' | 'given';
  /**
   * Group consecutive rows under a header band, such as the day they last changed. `first` is `true`
   * for the first row, which can carry the time zone. `stacked` only.
   */
  groupBy?: (summary: ConversationSummary, context: { first: boolean }) => DataListGroup;
  /** The time a row shows at the end of its first line, as the person reads it; `undefined` shows none. `stacked` only. */
  formatTime?: (summary: ConversationSummary) => string | undefined;
  /** Whether line two names the agent before the latest message, as a list dragged wide does. Default `false`. `stacked` only. */
  agentVisible?: boolean;
  /** How many lines a row's title may take. Default `1`. `stacked` only. */
  titleLines?: 1 | 2;
  /**
   * What the list is doing: `ready` shows the rows, `loading` shows skeleton rows in their shape
   * (after 300 milliseconds, so a fast read never flickers), and `failed` shows `failure`. Default
   * `ready`. `stacked` only.
   */
  status?: 'ready' | 'loading' | 'failed';
  /** The accessible name of the loading skeleton. `stacked` only. */
  loadingLabel?: string;
  /** What the list says while `status` is `failed`. `stacked` only. */
  failure?: ChatConversationListFailure;
  /** Drawn in place of `emptyText` when there are no conversations, such as a first-use or no-match state. `stacked` only. */
  empty?: Snippet;
  /**
   * One more row after the rows and the load-more control, which leads somewhere else rather than
   * to a conversation: the way to the archived conversations. It is not drawn while the list loads
   * or has failed. `stacked` only.
   */
  entry?: ChatConversationListEntry;
  /** What the load-more control says at the end of the list; an empty string says nothing. `stacked` only. */
  endOfListMessage?: string;
};
