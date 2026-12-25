<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
  import { default as Skeleton } from '@lostgradient/skeleton/components/skeleton/index.ts';

  const pairs = [
    { testId: 'edged', edged: true, title: 'Edged' },
    { testId: 'edgeless', edged: false, title: 'Without an edge' },
  ];
</script>

<!-- COR-3613: a grouped placeholder beside the list it stands for, with and without an edge. -->
<div class="example-frame">
  {#each pairs as pair (pair.testId)}
    <div data-testid={pair.testId} class="pair">
      <div data-testid="placeholder">
        <Skeleton variant="grouped" rows={2} edged={pair.edged} label="Loading studios" />
      </div>
      <div data-testid="loaded">
        <GroupedList aria-label={pair.title} edged={pair.edged}>
          <GroupedListItem>
            {#snippet title()}Kiln room{/snippet}
            {#snippet subtitle()}Open until six{/snippet}
          </GroupedListItem>
          <GroupedListItem>
            {#snippet title()}Print room{/snippet}
            {#snippet subtitle()}Open until eight{/snippet}
          </GroupedListItem>
        </GroupedList>
      </div>
    </div>
  {/each}
  <!-- The default, with `edged` left unset. -->
  <div data-testid="unset" class="pair">
    <Skeleton variant="grouped" rows={2} />
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-6);
  }

  .pair {
    display: grid;
    grid-template-columns: repeat(
      auto-fit,
      minmax(min(100%, calc(var(--cinder-space-4) * 18)), 1fr)
    );
    align-items: start;
    gap: var(--cinder-space-4);
  }
</style>
