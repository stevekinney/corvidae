<script lang="ts" module>
  export const title = 'Quick actions';
  export const description =
    'A FloatingAction trigger reveals a directional cluster of labeled quick actions. The trigger shows a plus when closed and a close glyph when open.';
</script>

<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';
  import Archive from '@lucide/svelte/icons/archive';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import Plus from '@lucide/svelte/icons/plus';
  import Share2 from '@lucide/svelte/icons/share-2';
  import X from '@lucide/svelte/icons/x';

  let open = $state(false);
</script>

<!-- The actions open upward, so the trigger stands at the bottom of the room they need. -->
<div style="min-height: 17rem; display: grid; place-items: end center;">
  <SpeedDial aria-label="Quick actions" bind:open>
    {#snippet trigger()}
      {#if open}<X size={24} aria-hidden="true" />{:else}<Plus size={24} aria-hidden="true" />{/if}
    {/snippet}

    <SpeedDial.Action label="Create">
      {#snippet icon()}<FilePlus size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Share">
      {#snippet icon()}<Share2 size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>

    <SpeedDial.Action label="Archive" disabled>
      {#snippet icon()}<Archive size={16} aria-hidden="true" />{/snippet}
    </SpeedDial.Action>
  </SpeedDial>
</div>
