<script lang="ts">
  /**
   * The stacked presentation of {@link ChatConversationList} (COR-2726): the list a host draws beside
   * an open conversation, as Cinder's `DataList` of `StackedListItem` rows. Each conversation is a
   * link (`href`, so it opens in another tab and a modified click is the browser's), its status leads
   * line two as a `StatusDot` word, the time it last changed sits at the end of line one, and the
   * rows sit under day bands (`groupBy`) in the order the host gives them. The list owns its
   * states: skeleton rows while it is read, an error with Try again when it could not be, and the
   * host's own empty state. The host owns scrolling, so load-more observes the page's own scroll.
   */
  import {
    ChevronRight,
    DataList,
    ErrorState,
    LoadMore,
    Skeleton,
    StackedListItem,
    StatusDot,
  } from '@lostgradient/cinder';
  import type { ChatConversationListProps } from './chat-conversation-list.types.ts';
  import type { ConversationSummary } from './conversation-summary.ts';

  /** The list's own props as the parent hands them on, each of which may be passed as `undefined`. */
  type StackedKey =
    | 'activeConversationId'
    | 'ariaLabel'
    | 'emptyText'
    | 'onSelectConversation'
    | 'onLoadMore'
    | 'hasMore'
    | 'loading'
    | 'buttonLabel'
    | 'onError'
    | 'endOfListMessage'
    | 'groupBy'
    | 'formatTime'
    | 'agentVisible'
    | 'titleLines'
    | 'status'
    | 'loadingLabel'
    | 'failure'
    | 'empty'
    | 'entry';
  type Props = { [Key in StackedKey]?: ChatConversationListProps[Key] | undefined } & {
    conversations: readonly ConversationSummary[];
  };

  let {
    conversations,
    activeConversationId = null,
    ariaLabel = 'Conversations',
    emptyText = 'No conversations',
    onSelectConversation,
    onLoadMore,
    hasMore = false,
    loading = false,
    buttonLabel,
    onError,
    endOfListMessage,
    groupBy,
    formatTime,
    agentVisible = false,
    titleLines = 1,
    status = 'ready',
    loadingLabel = 'Loading conversations',
    failure,
    empty,
    entry,
  }: Props = $props();

  const loadMoreOptions = $derived({
    ...(buttonLabel === undefined ? {} : { buttonLabel }),
    ...(onError === undefined ? {} : { onError }),
    ...(endOfListMessage === undefined ? {} : { endOfListMessage }),
  });

  /** Line two is the text the host gives (the latest message, or the question a conversation waits on). */
  function snippetOf(summary: ConversationSummary): string {
    return summary.lastMessageText?.trim() ?? '';
  }

  function timeOf(summary: ConversationSummary): { iso: string; label: string } | undefined {
    if (formatTime === undefined) return undefined;
    const label = formatTime(summary);
    if (label === undefined) return undefined;
    const stamp = Date.parse(summary.lastMessageAt ?? summary.updatedAt);
    return Number.isNaN(stamp) ? undefined : { iso: new Date(stamp).toISOString(), label };
  }

  /**
   * A row is a link, so a plain click opens it without leaving the application, and a modified
   * click is left to the browser. Cinder's row draws the link itself, so the click is read where it
   * lands.
   */
  function follow(event: MouseEvent): void {
    if (onSelectConversation === undefined) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target === null || target.closest('a[href]') === null) return;
    const key = target.closest('[data-cinder-row-id]')?.getAttribute('data-cinder-row-id');
    if (key === null || key === undefined) return;
    event.preventDefault();
    onSelectConversation(key);
  }

  const firstId = $derived(conversations[0]?.id);
</script>

{#if status === 'loading'}
  <Skeleton variant="list" rows={4} dayBand delay={300} label={loadingLabel} />
{:else if status === 'failed'}
  <ErrorState
    size="compact"
    headingLevel={3}
    title={failure?.title ?? 'Conversations could not be loaded'}
    description={failure?.description ?? ''}
    {...failure?.props ?? {}}
  />
{:else}
  {#if conversations.length > 0}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="cinder-chat-conversation-list__rows" onclick={follow}>
      <DataList
        items={conversations as ConversationSummary[]}
        key={(summary: ConversationSummary) => summary.id}
        aria-label={ariaLabel}
        {...groupBy === undefined
          ? {}
          : {
              groupBy: (summary: ConversationSummary) =>
                groupBy(summary, { first: summary.id === firstId }),
            }}
      >
        {#snippet children(summary: ConversationSummary)}
          {const agent = $derived(summary.agent?.name)}
          {const text = $derived(snippetOf(summary))}
          {const stamp = $derived(timeOf(summary))}
          <StackedListItem
            data-cinder-row-id={summary.id}
            data-chat={summary.id}
            {...summary.href === undefined ? {} : { href: summary.href }}
            selected={summary.id === activeConversationId}
            statusPlacement="line-two"
            {titleLines}
            tooltip={summary.title}
            metaTooltip={agent === undefined ? text : `${agent}, ${text}`}
          >
            {#snippet status()}
              {#if summary.statusWord !== undefined}<StatusDot word={summary.statusWord} />{/if}
            {/snippet}
            {#snippet title()}{summary.title}{/snippet}
            {#snippet time()}
              {#if stamp !== undefined}
                <time datetime={stamp.iso}>{stamp.label}</time>
              {/if}
            {/snippet}
            {#snippet meta()}
              {#if agentVisible && agent !== undefined}<span
                  class="cinder-chat-conversation-list__agent-name">{`${agent}, `}</span
                >{/if}{text}
            {/snippet}
          </StackedListItem>
        {/snippet}
      </DataList>
    </div>
  {:else if empty}
    {@render empty()}
  {:else}
    <p class="cinder-chat-conversation-list__empty" role="status">{emptyText}</p>
  {/if}
  {#if onLoadMore && (hasMore || loading)}
    <LoadMore {onLoadMore} {hasMore} {loading} {...loadMoreOptions} />
  {/if}
  {#if entry}
    <!-- Cinder's row draws the link, so its click is read where it lands, as a conversation's is. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="cinder-chat-conversation-list__entry"
      data-cinder-conversation-entry
      onclick={(event) => {
        if (
          entry.onSelect !== undefined &&
          event.target instanceof Element &&
          event.target.closest('a[href]') !== null
        ) {
          entry.onSelect(event);
        }
      }}
    >
      <DataList items={[entry.href]} key={(href: string) => href} aria-label={entry.label}>
        {#snippet children()}
          <StackedListItem href={entry.href} trailingGlyph>
            {#snippet leading()}{#if entry.icon}{@render entry.icon()}{/if}{/snippet}
            {#snippet title()}{entry.label}{/snippet}
            {#snippet trailing()}<ChevronRight aria-hidden="true" size={16} />{/snippet}
          </StackedListItem>
        {/snippet}
      </DataList>
    </div>
  {/if}
{/if}
