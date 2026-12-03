<script lang="ts">
  /**
   * Compact active-versus-bound badge for list-scale revision cells (COR-15):
   * the workflow list, the children tab, and the lineage panel's children
   * preview. The single-record equivalent lives in `runs/run-details.svelte`
   * (same labels and variants, so the two never disagree in wording).
   *
   * Renders only the two comparisons a row can assert — `'active'` and
   * `'stale'`. `'unpinned'` is already shown by the row's own "Unpinned"
   * label, and `'unknown'` (still loading, denied, never activated, or a
   * failed lookup) renders nothing rather than repeating an "unknown" chip
   * on every row of a page; the detail header keeps that explicit state.
   *
   * `quiet` is for a column that repeats on every row: the expected case (`'active'`) draws
   * nothing, and the exception draws the one short word "Differs", whole, with the full sentence
   * in its tooltip, so no row carries a clipped chip or a badge that repeats down the page.
   */
  import { Badge, Tooltip } from '@lostgradient/cinder';
  import { CircleCheck, TriangleAlert } from '@lucide/svelte';

  import {
    EAGER_REVISION_HEDGE,
    type RevisionActiveComparison,
  } from '~/src/lib/workflow-revision.ts';

  interface Props {
    readonly comparison: RevisionActiveComparison;
    readonly quiet?: boolean;
  }

  let { comparison, quiet = false }: Props = $props();
</script>

{#if comparison === 'active'}
  {#if !quiet}
    <Tooltip
      text="Matches the revision currently active for this workflow type. {EAGER_REVISION_HEDGE}"
    >
      <Badge variant="success" size="xs" truncate>
        <CircleCheck aria-hidden="true" size={10} />
        Active
      </Badge>
    </Tooltip>
  {/if}
{:else if comparison === 'stale'}
  <Tooltip
    text="Differs from the revision currently active for this workflow type. {EAGER_REVISION_HEDGE}"
  >
    <Badge variant="warning" size="xs" truncate={!quiet}>
      <TriangleAlert aria-hidden="true" size={10} />
      {quiet ? 'Differs' : 'Differs from active'}
    </Badge>
  </Tooltip>
{/if}
