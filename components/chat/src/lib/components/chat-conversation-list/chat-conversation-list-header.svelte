<script lang="ts">
  /**
   * The header of the conversation list a host draws beside an open conversation (COR-2726): the
   * title with the host's action at the inline end, a search field, and the status segments, each
   * with its count, one line apiece so the action never reads as the field's submit button. The
   * host owns what the search and the segments narrow; this draws them. `before` sits above the
   * title (the way back from a view), and the search and the segments can be left out.
   */
  import { SearchField, SectionHeading, Segment, SegmentedControl } from '@lostgradient/cinder';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { ChatConversationListHeaderProps } from './chat-conversation-list-header.types.ts';
  import './chat-conversation-list-header.css';

  let {
    title,
    headingLevel = 2,
    actions,
    before,
    searchVisible = true,
    searchLabel = 'Search conversations',
    searchPlaceholder = 'Search',
    search = $bindable(''),
    segments,
    segmentsVisible = true,
    segmentsLabel = 'Status',
    segment,
    onSegmentChange,
    titleWidth = $bindable(0),
    class: className,
    ...rest
  }: ChatConversationListHeaderProps = $props();
</script>

<div {...rest} class={classNames('cinder-chat-conversation-list-header', className)}>
  {#if before}
    <div class="cinder-chat-conversation-list-header__before">{@render before()}</div>
  {/if}
  <div class="cinder-chat-conversation-list-header__title" bind:clientWidth={titleWidth}>
    <SectionHeading level={headingLevel} {title} {...actions === undefined ? {} : { actions }} />
  </div>
  {#if searchVisible}
    <SearchField
      class="cinder-chat-conversation-list-header__search"
      size="md"
      aria-label={searchLabel}
      placeholder={searchPlaceholder}
      bind:value={search}
    />
    {#if segments !== undefined && segmentsVisible}
      <!-- A block of its own: the control reads its room from its parent, and the header's root
           draws no box. -->
      <div class="cinder-chat-conversation-list-header__segments">
        <SegmentedControl
          id="chat-conversation-list-status"
          label={segmentsLabel}
          labelVisible={false}
          size="sm"
          value={segment ?? segments[0]?.value ?? ''}
          onValueChange={(next: string) => onSegmentChange?.(next)}
        >
          {#each segments as option (option.value)}
            <Segment
              value={option.value}
              {...option.count === undefined ? {} : { count: option.count }}
            >
              {option.label}
            </Segment>
          {/each}
        </SegmentedControl>
      </div>
    {/if}
  {/if}
</div>
