<script lang="ts" module>
  import type { TimelineTone } from '../../components/timeline/timeline.types.ts';

  /** Test-only fixture driving Timeline via its `entries` + snippet API. */
  export type TimelineFixtureProps = {
    items: Array<{
      id: string;
      title?: string | undefined;
      datetime: string;
      timestamp: string;
      tone?: TimelineTone | undefined;
      groupLabel?: string | undefined;
      titleMonospace?: boolean | undefined;
      body?: string | undefined;
    }>;
    orientation?: 'vertical' | 'horizontal' | undefined;
    variant?: 'rail' | 'list' | 'rows' | undefined;
    groupBy?: 'none' | 'day' | 'week' | undefined;
    weekStartsOn?: 'sunday' | 'monday' | undefined;
    groupHeaderLevel?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    gapThresholdMinutes?: number | undefined;
    dateSize?: string | undefined;
  };
</script>

<script lang="ts">
  import Timeline from '../../components/timeline/timeline.svelte';

  let {
    items,
    orientation = 'vertical',
    variant = 'rail',
    groupBy = 'none',
    weekStartsOn = 'monday',
    groupHeaderLevel,
    gapThresholdMinutes,
    dateSize,
  }: TimelineFixtureProps = $props();
</script>

<Timeline
  entries={items.map((item) => ({
    id: item.id,
    datetime: item.datetime,
    timestamp: item.timestamp,
    title: item.title ?? '',
    tone: item.tone,
    groupLabel: item.groupLabel,
    titleMonospace: item.titleMonospace,
  }))}
  {orientation}
  {variant}
  {groupBy}
  {weekStartsOn}
  {groupHeaderLevel}
  {gapThresholdMinutes}
  {dateSize}
>
  {#snippet children(item)}
    {@const body = items.find((sourceItem) => sourceItem.id === item.id)?.body}
    {#if body}
      {body}
    {/if}
  {/snippet}

  {#snippet marker(item)}
    <span data-testid={`marker-${item.id}`}></span>
  {/snippet}
</Timeline>
