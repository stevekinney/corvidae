<script lang="ts">
  import { createPortalAttachment } from './portal.utilities.svelte.ts';

  let {
    source,
    target,
    initialDirection,
    computedDirection = true,
  }: {
    source: HTMLElement;
    target: HTMLElement;
    initialDirection?: 'ltr' | 'rtl' | 'auto';
    computedDirection?: boolean;
  } = $props();

  const portalAttachment = createPortalAttachment({
    source: () => source,
    target: () => target,
    inheritAttributes: true,
    // Read once, as the attachment is created.
    // svelte-ignore state_referenced_locally
    computedDirection,
  });
</script>

{#if initialDirection === undefined}
  <div data-testid="direct-portal-attachment" {@attach portalAttachment}></div>
{:else}
  <div
    data-testid="direct-portal-attachment"
    dir={initialDirection}
    {@attach portalAttachment}
  ></div>
{/if}
