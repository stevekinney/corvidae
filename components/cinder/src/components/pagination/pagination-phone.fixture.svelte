<script lang="ts">
  import Pagination from './pagination.svelte';
</script>

<!-- Three modes, so the narrow layout is measured in each: numbered with a total, numbered with no
     total, and callback paging. -->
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
