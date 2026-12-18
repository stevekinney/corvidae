<script lang="ts" module>
  export const title = 'Basic empty state';
  export const description =
    'A filtered view with a title, a description and Clear filters, the secondary button that undoes a filter. A first-use state has a primary button instead.';
</script>

<script lang="ts">
  import { EmptyState, Text } from '@lostgradient/cinder';

  let cleared = $state(0);
</script>

<EmptyState
  kind="filtered"
  title="No results found"
  description="Try adjusting your filters or search query."
  onClearFilters={() => (cleared += 1)}
/>
<div style="text-align: center; color: var(--cinder-text-muted);">
  <Text variant="caption">Filters cleared {cleared} times.</Text>
</div>
