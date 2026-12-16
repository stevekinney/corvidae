<script lang="ts" module>
  export const title = 'Open actions';
  export const description =
    'The cluster already open, so every SpeedDial.Action is visible: a labelled action, one whose label sits at the start, one with its label hidden (still named for assistive technology) and a disabled one.';
</script>

<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';
  import Archive from '@lucide/svelte/icons/archive';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import Plus from '@lucide/svelte/icons/plus';
  import Printer from '@lucide/svelte/icons/printer';
  import Share2 from '@lucide/svelte/icons/share-2';
  import X from '@lucide/svelte/icons/x';

  let open = $state(true);
</script>

<div style="min-height: 18rem; display: grid; place-items: end center;">
  <SpeedDial bind:open aria-label="Document actions" direction="up">
    {#snippet trigger()}
      {#if open}<X size={24} aria-hidden="true" />{:else}<Plus size={24} aria-hidden="true" />{/if}
    {/snippet}

    <SpeedDial.Action label="Create">
      {#snippet icon()}<FilePlus size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Share" labelPlacement="start">
      {#snippet icon()}<Share2 size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Print" labelPlacement="none">
      {#snippet icon()}<Printer size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Archive" disabled>
      {#snippet icon()}<Archive size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>
  </SpeedDial>
</div>
