<script lang="ts" module>
  export const title = 'Vertical divider';
  export const description = 'Vertical separator between toolbar groups in a flex row.';
</script>

<script lang="ts">
  import { Divider } from '@lostgradient/cinder';
</script>

<div
  style="display: inline-flex; align-items: center; gap: var(--cinder-space-3); padding: var(--cinder-space-2) var(--cinder-space-3); border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <span>Bold</span>
  <span>Italic</span>
  <Divider orientation="vertical" tone="strong" />
  <span>Insert link</span>
  <span>Insert image</span>
  <Divider orientation="vertical" tone="strong" />
  <span>Preview</span>
</div>
