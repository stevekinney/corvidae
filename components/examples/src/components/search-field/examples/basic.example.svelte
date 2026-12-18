<script lang="ts" module>
  export const title = 'Clearable search field';
  export const description = 'Search input with an initial value so the clear button is visible.';
</script>

<script lang="ts">
  import { SearchField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);
</script>

<div style="max-inline-size: 24rem;">
  <SearchField
    id={fieldId}
    aria-label="Search components"
    value="cinder"
    placeholder="Filter by name"
  />
</div>
