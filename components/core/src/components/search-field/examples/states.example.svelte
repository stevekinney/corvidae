<script lang="ts" module>
  export const title = 'Empty, sizes and disabled';
  export const description =
    'An empty field shows its placeholder and no clear button; the three sizes share one width cap; a disabled field is inert. The field fills its container, so cap the container, not the field.';
</script>

<script lang="ts">
  import { SearchField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let prefix = $derived(mountIdPrefix ?? uid);
</script>

<div style="display: grid; gap: var(--cinder-space-3); max-inline-size: 24rem;">
  <SearchField
    id={`${prefix}-empty`}
    aria-label="Search components"
    placeholder="Search components"
  />
  <SearchField id={`${prefix}-small`} size="sm" aria-label="Search, small" placeholder="Small" />
  <SearchField id={`${prefix}-large`} size="lg" aria-label="Search, large" placeholder="Large" />
  <SearchField
    id={`${prefix}-disabled`}
    aria-label="Search, disabled"
    placeholder="Search is unavailable"
    disabled
  />
</div>
