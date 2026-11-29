<script lang="ts">
  /** EmptyState placements with one and two actions in wide and narrow columns. */
  import { EmptyState } from './index.ts';

  const placements = ['content', 'page'] as const;
</script>

<div class="empty-state-row-action">
  {#each [{ name: 'wide' }, { name: 'narrow' }] as column (column.name)}
    {#each placements as placement (placement)}
      {#each [{ name: 'one' }, { name: 'two' }] as actionCount (actionCount.name)}
        <div
          class="column"
          data-column={column.name}
          data-testid={`column-${placement}-${column.name}-${actionCount.name}`}
        >
          <EmptyState
            kind="done"
            {placement}
            headingLevel={3}
            title="Nothing needs attention"
            description="Storage, schedules, providers and hooks are fine."
            actions={actionCount.name === 'one'
              ? [{ label: 'Open Health', href: '#health', variant: 'secondary' }]
              : [
                  { label: 'Open Health', href: '#health', variant: 'secondary' },
                  { label: 'Open settings', href: '#settings', variant: 'secondary' },
                ]}
          />
        </div>
      {/each}
    {/each}
  {/each}
</div>

<style>
  .empty-state-row-action {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-6);
    padding: var(--cinder-space-4);
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
  }

  .column[data-column='narrow'] {
    max-inline-size: calc(var(--cinder-content-width-narrow) / 2);
  }
</style>
