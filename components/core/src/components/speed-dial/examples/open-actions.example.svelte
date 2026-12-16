<script lang="ts" module>
  export const title = 'Open actions';
  export const description =
    'The cluster already open, so every SpeedDial.Action is visible: a labelled action, one whose label sits at the start, one with its label hidden (still named for assistive technology) and a disabled one.';
</script>

<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';

  let open = $state(true);
</script>

<div style="min-height: 18rem; display: grid; place-items: end center;">
  <SpeedDial bind:open aria-label="Document actions" direction="up">
    {#snippet trigger()}
      <span aria-hidden="true">+</span>
    {/snippet}

    <SpeedDial.Action label="Create">
      {#snippet icon()}<span aria-hidden="true">C</span>{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Share" labelPlacement="start">
      {#snippet icon()}<span aria-hidden="true">S</span>{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Print" labelPlacement="none">
      {#snippet icon()}<span aria-hidden="true">P</span>{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Archive" disabled>
      {#snippet icon()}<span aria-hidden="true">A</span>{/snippet}
    </SpeedDial.Action>
  </SpeedDial>
</div>
