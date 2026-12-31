<!--
  One mounted `SpeedDial` for `speed-dial-fit.playwright.ts` (COR-3719), chosen by the query: its
  direction, how many actions it has, where its trigger sits, the size of the text and what it opens
  in.
-->
<script lang="ts">
  import { Modal, SpeedDial } from '@lostgradient/cinder';

  const NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  const SPOTS = {
    middle: 'position: fixed; top: calc(50% - 1.5rem); left: calc(50% - 1.5rem)',
    'top-left': 'position: fixed; top: 0; left: 0',
    'bottom-right': 'position: fixed; bottom: 0; right: 0',
    left: 'position: fixed; top: calc(50% - 1.5rem); left: 0',
    // Scrolls with the page, halfway down the first screen.
    flow: 'position: absolute; top: calc(50vh - 1.5rem); left: calc(50% - 1.5rem)',
  } as const;

  const query = new URLSearchParams(globalThis.location.search);
  const direction = (query.get('direction') ?? 'up') as 'up' | 'down' | 'left' | 'right';
  const labels = NUMBERS.slice(0, Number(query.get('count') ?? 5));
  const spot = (query.get('spot') ?? 'middle') as keyof typeof SPOTS;
  const modal = query.get('surface') === 'modal';
  document.documentElement.dir = query.get('dir') ?? 'ltr';
  document.documentElement.style.fontSize = `${query.get('text') ?? 100}%`;

  let open = $state(false);
</script>

{#snippet dial()}
  <div style={SPOTS[spot]}>
    <SpeedDial {direction} aria-label="Quick actions">
      {#snippet trigger()}<span aria-hidden="true">+</span>{/snippet}
      {#each labels as label (label)}
        <SpeedDial.Action {label} onclick={() => {}}>
          {#snippet icon()}{label.charAt(0)}{/snippet}
        </SpeedDial.Action>
      {/each}
    </SpeedDial>
  </div>
{/snippet}

{#if modal}
  <button type="button" onclick={() => (open = true)}>Open dialog</button>
  <Modal bind:open title="Actions">
    <div style="min-block-size: 8rem">{@render dial()}</div>
  </Modal>
{:else}
  {#if spot === 'flow'}<div style="block-size: 300vh"></div>{/if}
  {@render dial()}
{/if}
