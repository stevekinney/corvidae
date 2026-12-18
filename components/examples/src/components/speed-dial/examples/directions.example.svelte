<script lang="ts" module>
  export const title = 'Directions';
  export const description = 'Actions can fan out up, down, left, or right from the trigger.';
</script>

<script lang="ts">
  import { SpeedDial, Text } from '@lostgradient/cinder';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import Share2 from '@lucide/svelte/icons/share-2';
</script>

<div
  style="min-height: 14rem; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-around; gap: var(--cinder-space-8);"
>
  <div style="display: grid; justify-items: center; gap: var(--cinder-space-2);">
    <SpeedDial aria-label="Open upward actions" direction="up">
      {#snippet trigger()}<ArrowUp size={24} aria-hidden="true" />{/snippet}
      <SpeedDial.Action label="Create">
        {#snippet icon()}<FilePlus size={16} aria-hidden="true" />{/snippet}
      </SpeedDial.Action>
      <SpeedDial.Action label="Share">
        {#snippet icon()}<Share2 size={16} aria-hidden="true" />{/snippet}
      </SpeedDial.Action>
    </SpeedDial>
    <Text variant="caption">direction="up"</Text>
  </div>

  <div
    style="display: grid; justify-items: center; gap: var(--cinder-space-2); padding-inline-start: 8rem;"
  >
    <SpeedDial aria-label="Open left actions" direction="left">
      {#snippet trigger()}<ArrowLeft size={24} aria-hidden="true" />{/snippet}
      <SpeedDial.Action label="Create">
        {#snippet icon()}<FilePlus size={16} aria-hidden="true" />{/snippet}
      </SpeedDial.Action>
      <SpeedDial.Action label="Share">
        {#snippet icon()}<Share2 size={16} aria-hidden="true" />{/snippet}
      </SpeedDial.Action>
    </SpeedDial>
    <Text variant="caption">direction="left"</Text>
  </div>
</div>
