<script lang="ts" module>
  export const title = 'Start-aligned section label';
  export const description =
    'labelAlign start puts the label first and runs the line to the end; labelAlign end mirrors it.';
</script>

<script lang="ts">
  import { Divider } from '@lostgradient/cinder';
</script>

<div
  style="display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <Divider labelAlign="start">
    {#snippet children()}Notifications{/snippet}
  </Divider>
  <span>Build finished</span>
  <span>New comment on your pull request</span>
  <Divider labelAlign="end">
    {#snippet children()}Archived{/snippet}
  </Divider>
  <span>Deploy succeeded</span>
</div>
