<script lang="ts" module>
  export type {
    TimelineEntry,
    TimelineEntryKind,
    TimelineGroupBy,
    TimelineHeadingLevel,
    TimelineOrientation,
    TimelineProps,
    TimelineTone,
    TimelineVariant,
    TimelineWeekStartsOn,
  } from './timeline.types.ts';

  // See documentation/decisions/chronological-display-boundaries.md for this family's boundary.
</script>

<script lang="ts">
  import type { Attachment } from 'svelte/attachments';
  import { overflowFadeEdges } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import TimelineItem from '../_timeline-item/timeline-item.svelte';
  import { buildTimelineRenderPlan } from './timeline-groups.ts';
  import type { TimelineProps } from './timeline.types.ts';

  // The public TimelineProps omits `role`; this internal slot exists only so the
  // `role: _role` destructure below can strip a role injected through an untyped
  // spread, preserving the `<ol>`'s implicit `list` role for assistive technology.
  type TimelineInternalProps = TimelineProps & { role?: never };

  let {
    entries,
    orientation = 'vertical',
    variant = 'rail',
    groupBy = 'none',
    weekStartsOn = 'monday',
    groupHeaderLevel = 3,
    gapThresholdMinutes,
    label,
    class: className,
    children,
    marker: customMarker,
    actions: entryActions,
    onExpandedChange,
    role: _role,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledby,
    ...rest
  }: TimelineInternalProps = $props();

  const renderGroups = $derived(
    buildTimelineRenderPlan({
      entries,
      groupBy,
      weekStartsOn,
      gapThresholdMinutes,
    }),
  );

  // Marks the edges a horizontal timeline has more entries past, which the CSS fades. It is also a
  // keyboard stop only while there is something to scroll to: a timeline that fits (a wide box)
  // would otherwise be a tab stop with a focus ring around nothing. Without layout (the server, a
  // test DOM) it stays a stop, so a keyboard user is never locked out of a list that scrolls.
  const markEdges = overflowFadeEdges('inline');
  const scrollEdges: Attachment<HTMLElement> = (node) => {
    const stopMarking = markEdges(node);
    const syncStop = (): void => {
      const measurable = node.clientWidth > 0;
      const overflows = node.scrollWidth - node.clientWidth > 1;
      if (measurable && !overflows) node.removeAttribute('tabindex');
      else node.setAttribute('tabindex', '0');
    };
    syncStop();
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncStop);
    resizeObserver?.observe(node);
    const mutationObserver =
      typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(syncStop);
    mutationObserver?.observe(node, { childList: true, subtree: true, characterData: true });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      stopMarking?.();
    };
  };

  // Home and End scroll a focused horizontal timeline to its first and last entry. The browser's own
  // Home and End move the page vertically, so without this a keyboard user could only reach a late
  // entry by holding an arrow key.
  function scrollToEdge(event: KeyboardEvent & { currentTarget: HTMLOListElement }): void {
    (rest.onkeydown as ((event: KeyboardEvent) => void) | undefined)?.(event);
    if (event.defaultPrevented || orientation !== 'horizontal') return;
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Home' && event.key !== 'End') return;
    const node = event.currentTarget;
    const furthest = node.scrollWidth - node.clientWidth;
    const rightToLeft = getComputedStyle(node).direction === 'rtl';
    const toEnd = event.key === 'End';
    event.preventDefault();
    node.scrollTo({ left: toEnd ? (rightToLeft ? -furthest : furthest) : 0 });
  }

  const resolvedAriaLabel = $derived(
    ariaLabelledby === undefined && ariaLabel === undefined ? label : ariaLabel,
  );
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (The horizontal overflow list needs keyboard access to scroll its content while retaining list semantics.) -->
<ol
  {...rest}
  class={classNames('cinder-timeline', className)}
  data-cinder-orientation={orientation}
  data-cinder-variant={variant}
  tabindex={orientation === 'horizontal' ? 0 : undefined}
  onkeydown={scrollToEdge}
  {@attach orientation === 'horizontal' ? scrollEdges : undefined}
  aria-label={resolvedAriaLabel}
  aria-labelledby={ariaLabelledby}
>
  {#each renderGroups as group (group.key)}
    {#each group.entries as renderEntry (renderEntry.entry.id)}
      {@const entry = renderEntry.entry}
      {#snippet markerContent()}
        {#if customMarker}
          {@render customMarker(entry)}
        {/if}
      {/snippet}
      {#snippet actionsContent()}
        {#if entryActions}
          {@render entryActions(entry)}
        {/if}
      {/snippet}
      <TimelineItem
        datetime={entry.datetime}
        timestamp={entry.timestamp}
        title={entry.title}
        tone={entry.tone ?? 'info'}
        kind={entry.kind ?? 'event'}
        bare={variant === 'rows'}
        detail={entry.detail}
        status={entry.status}
        href={entry.href}
        duration={entry.duration}
        struck={entry.struck}
        titleMonospace={entry.titleMonospace}
        plain={entry.plain}
        class={entry.class}
        {...entry.attributes}
        expanded={entry.expanded ?? false}
        onExpandedChange={(open) => onExpandedChange?.(entry, open)}
        expandLabel={entry.expandLabel}
        collapseLabel={entry.collapseLabel}
        connectorAfter={renderEntry.connectorAfter}
        groupHeader={renderEntry.index === group.entries[0]?.index ? group.label : undefined}
        {groupHeaderLevel}
        marker={customMarker ? markerContent : undefined}
        actions={entryActions ? actionsContent : undefined}
      >
        {#if children}
          {@render children(entry)}
        {/if}
      </TimelineItem>
    {/each}
  {/each}
</ol>
