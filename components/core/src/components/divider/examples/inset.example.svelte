<script lang="ts" module>
  export const title = 'Inset divider';
  export const description = 'Horizontal rule shortened by --cinder-space-2 on each side.';
</script>

<script lang="ts">
  import { Divider } from '@lostgradient/cinder';
</script>

<div
  style="display: flex; flex-direction: column; gap: var(--cinder-space-3); padding: var(--cinder-space-4); border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <span>Item one</span>
  <Divider inset />
  <span>Item two</span>
  <Divider inset />
  <span>Item three</span>
</div>
