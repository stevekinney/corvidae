<script lang="ts" module>
  export const title = 'Directions';
  export const description = 'Actions can fan out up, down, left, or right from the trigger.';
</script>

<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';
</script>

<div
  style="min-height: 14rem; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-around; gap: var(--cinder-space-8);"
>
  <div style="display: flex; justify-content: center;">
    <SpeedDial aria-label="Open upward actions" direction="up">
      {#snippet trigger()}<span aria-hidden="true">U</span>{/snippet}
      <SpeedDial.Action label="Create"
        >{#snippet icon()}<span aria-hidden="true">C</span>{/snippet}</SpeedDial.Action
      >
      <SpeedDial.Action label="Share"
        >{#snippet icon()}<span aria-hidden="true">S</span>{/snippet}</SpeedDial.Action
      >
    </SpeedDial>
  </div>

  <div style="display: flex; justify-content: center; padding-inline-start: 8rem;">
    <SpeedDial aria-label="Open left actions" direction="left">
      {#snippet trigger()}<span aria-hidden="true">L</span>{/snippet}
      <SpeedDial.Action label="Create"
        >{#snippet icon()}<span aria-hidden="true">C</span>{/snippet}</SpeedDial.Action
      >
      <SpeedDial.Action label="Share"
        >{#snippet icon()}<span aria-hidden="true">S</span>{/snippet}</SpeedDial.Action
      >
    </SpeedDial>
  </div>
</div>
