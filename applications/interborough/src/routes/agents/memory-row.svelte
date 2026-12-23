<script lang="ts">
  /**
   * One memory in the list, in two lines: its text, clamped to two lines, and a muted line that
   * says what kind of memory it is, who wrote it and when ("Fact, From Tool runner, 10:42 AM"),
   * with no status dot or pill, because a dot means status. The whole row opens the memory's
   * details, and Correct and Forget live there. A memory that is open but not on the pages read so
   * far (one a correction replaced, or one an address names) has no `memory` yet, so the row reads
   * it the way the details do and shares the answer.
   */
  import { SelectableRow, Skeleton } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
  import { getMemory, type Memory } from '~/src/lib/memory-client.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import { queryKeys } from '~/src/lib/query.ts';
  import { highlightSegments, rowFacts } from './memory-presentation.ts';

  type Props = {
    agentId: string;
    /** What the agent is called, for the memories it wrote ("From Tool runner" on line two). */
    agentName: string;
    id: string;
    /** The memory, when the pages read so far hold it; otherwise the row reads it. */
    memory: Memory | undefined;
    /** What the list was searched for, to mark in the text; empty when it is not a search. */
    query: string;
    /** The search's relevance for this memory, or `null` when the list is not a search. */
    score: number | null;
    /** True for the open memory the list or search does not hold, which leads the list. */
    pinned?: boolean;
    /** True in the Quarantined view, whose memories `get` does not serve, so the row never reads one. */
    quarantined?: boolean;
    /** True for the open memory the quarantined list was read without: its row says it is not found. */
    unavailable?: boolean;
    selected: boolean;
    onOpen: () => void;
  };

  let {
    agentId,
    agentName,
    id,
    memory,
    query,
    score,
    pinned = false,
    quarantined = false,
    unavailable = false,
    selected,
    onOpen,
  }: Props = $props();

  const read = createQuery(
    () => ({
      queryKey: queryKeys.memory.detail(agentId, id),
      queryFn: ({ signal }) => getMemory(agentId, id, { signal }),
      // A quarantined memory is read from its list: `get` does not serve it.
      enabled: memory === undefined && !quarantined,
      retry: false,
    }),
    undefined,
  );

  const shown = $derived(memory ?? read.data?.memory);
  const segments = $derived(highlightSegments(shown?.content ?? '', query));
</script>

<SelectableRow {selected} selectedState="current" onclick={onOpen} data-memory={id}>
  {#snippet title()}
    {#if shown !== undefined}
      <span class="ib-memory__content"
        >{#each segments as segment, index (index)}{#if segment.match}<mark class="ib-memory__match"
              >{segment.text}</mark
            >{:else}{segment.text}{/if}{/each}</span
      >
    {:else if unavailable}
      <span class="ib-memory__content">{MEMORY_COPY.detail.notFound.title}</span>
    {:else if read.isError}
      <span class="ib-memory__content">{MEMORY_COPY.detail.failed}</span>
    {:else}
      <Skeleton height="1rem" width="70%" />
    {/if}
  {/snippet}
  {#snippet meta()}
    {#if shown !== undefined}
      <span class="ib-memory__facts">
        <span data-memory-line><RowFacts facts={rowFacts(shown, agentName, Date.now())} /></span>
        {#if pinned}
          <span data-pinned>{MEMORY_COPY.pinnedNote}</span>
        {/if}
        {#if score !== null}
          <span>{MEMORY_COPY.relevance}: {score.toFixed(2)}</span>
        {/if}
      </span>
    {/if}
  {/snippet}
</SelectableRow>

<style>
  .ib-memory__content {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .ib-memory__match {
    background: var(--cinder-status-warning-background);
    color: var(--cinder-status-warning-text);
    border-radius: var(--cinder-radius-sm);
  }

  .ib-memory__facts {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-1) var(--cinder-space-3);
  }
</style>
