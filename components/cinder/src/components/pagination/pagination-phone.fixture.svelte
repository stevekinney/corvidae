<script lang="ts">
  import Pagination from './pagination.svelte';
</script>

<!-- Three modes, so the narrow layout is measured in each: numbered with a total, numbered with no
     total, and callback paging. -->
<div class="phone-stack">
  <div data-testid="numbered">
    <Pagination currentPage={3} totalPages={12} totalCount={302} />
  </div>
  <div data-testid="open-ended">
    <Pagination currentPage={3} hasNextPage totalCount={302} />
  </div>
  <div data-testid="callbacks">
    <Pagination
      currentPage={2}
      totalPages={4}
      hasPreviousPage
      hasNextPage
      onPrevious={() => {}}
      onNext={() => {}}
    />
  </div>
</div>

<style>
  /* Real pages separate a pagination from the content around it. Stacked with no gap, the next
     root's 44px press area (drawn 4px past its face) overlaps this root's and wins the hit test
     below the lower step buttons, which is a fixture artefact and not a defect of the target. */
  .phone-stack {
    display: grid;
    gap: var(--cinder-space-4);
  }
</style>
