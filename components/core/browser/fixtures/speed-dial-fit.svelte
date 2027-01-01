<!--
  One mounted `SpeedDial` for `speed-dial-fit.playwright.ts` (COR-3719), chosen by the query: its
  direction, how many actions it has, where its trigger sits, the size of the text and what it opens
  in.
-->
<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';

  const NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  // `flow` scrolls with the page, halfway down the first screen. `inflow` is in the page's own
  // layout, so content that grows above it moves it.
  type Spot = 'middle' | 'top-left' | 'bottom-right' | 'left' | 'flow' | 'inflow';

  const query = new URLSearchParams(globalThis.location.search);
  const direction = (query.get('direction') ?? 'up') as 'up' | 'down' | 'left' | 'right';
  const labels = NUMBERS.slice(0, Number(query.get('count') ?? 5));
  const spot = (query.get('spot') ?? 'middle') as Spot;
  const dialog = query.get('surface') === 'dialog';
  document.documentElement.dir = query.get('dir') ?? 'ltr';
  document.documentElement.style.fontSize = `${query.get('text') ?? 100}%`;
</script>

{#snippet dial()}
  <div class="fit-spot" data-spot={spot}>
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

{#if dialog}
  <!-- A dialog that clips what is inside it, which Cinder's `Modal` does not. -->
  <dialog class="fit-clipping" {@attach (node) => node.showModal()}>{@render dial()}</dialog>
{:else}
  {#if spot === 'flow'}<div class="fit-tall"></div>{/if}
  {#if spot === 'inflow'}<div class="fit-above"></div>{/if}
  {@render dial()}
  {#if spot === 'inflow'}<div class="fit-tall"></div>{/if}
{/if}

<style>
  .fit-spot {
    position: fixed;
    top: calc(50% - var(--cinder-space-6));
    left: calc(50% - var(--cinder-space-6));
  }

  .fit-spot[data-spot='top-left'] {
    top: 0;
    left: 0;
  }

  .fit-spot[data-spot='bottom-right'] {
    inset: auto 0 0 auto;
  }

  .fit-spot[data-spot='left'] {
    left: 0;
  }

  .fit-spot[data-spot='flow'] {
    position: absolute;
    top: calc(50vh - var(--cinder-space-6));
  }

  .fit-spot[data-spot='inflow'] {
    position: static;
    inline-size: max-content;
    margin-inline: auto;
  }

  .fit-tall {
    block-size: 300vh;
  }

  .fit-above {
    block-size: 30vh;
  }

  .fit-clipping {
    position: fixed;
    inset: 20vh 0 auto;
    block-size: 60vh;
    inline-size: 80vw;
    margin-block: 0;
    margin-inline: auto;
    overflow: hidden;
  }

  .fit-clipping .fit-spot {
    position: absolute;
  }
</style>
