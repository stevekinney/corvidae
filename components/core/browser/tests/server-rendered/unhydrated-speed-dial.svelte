<!--
  Dials for `unhydrated-speed-dial.playwright.ts` (COR-3686). `scenario` picks the page; the server
  render and the hydration take the same one.

  - `directions`: one dial for each direction, with room around it, and a link after them.
  - `corners`: a dial of each direction in each corner and in the middle of the screen.
  - `open`: one that starts open.
  - `long` and `five`: a dial in each direction with more actions than a short screen holds, eight
    or five: `up` at the bottom of the page, the others at its top.

  Every dial writes what it reports to `data-reports` on the body.
-->
<script lang="ts">
  import { SpeedDial } from '@lostgradient/cinder';

  type Scenario = 'directions' | 'corners' | 'open' | 'long' | 'five';

  const NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

  let { scenario = 'directions' }: { scenario?: Scenario } = $props();

  const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
  const POSITIONS = {
    tl: 'top: 0; left: 0',
    tr: 'top: 0; right: 0',
    mm: 'top: calc(50% - 1.5rem); left: calc(50% - 1.5rem)',
    bl: 'bottom: 0; left: 0',
    br: 'bottom: 0; right: 0',
  } as const;

  let startsOpen = $state(true);

  function report(name: string, open: boolean): void {
    document.body.dataset['reports'] = `${document.body.dataset['reports'] ?? ''}${name}:${open} `;
  }
</script>

{#snippet dial(name: string, direction: (typeof DIRECTIONS)[number])}
  <SpeedDial {direction} aria-label={name} onOpenChange={(open) => report(name, open)}>
    {#snippet trigger()}<span aria-hidden="true">+</span>{/snippet}
    <SpeedDial.Action label="Create">{#snippet icon()}C{/snippet}</SpeedDial.Action>
    <SpeedDial.Action label="Archive" disabled>{#snippet icon()}A{/snippet}</SpeedDial.Action>
    <SpeedDial.Action label="Share">{#snippet icon()}S{/snippet}</SpeedDial.Action>
  </SpeedDial>
{/snippet}

{#if scenario === 'directions'}
  <h1 style="margin: 0">Project</h1>
  <div style="display: flex; flex-wrap: wrap; justify-content: space-around">
    {#each DIRECTIONS as direction (direction)}
      <div style="display: grid; place-items: center; inline-size: 18rem; block-size: 18rem">
        {@render dial(direction, direction)}
      </div>
    {/each}
  </div>
  <a href="#after">After the dials</a>
{:else if scenario === 'corners'}
  {#each Object.entries(POSITIONS) as [position, style] (position)}
    {#each DIRECTIONS as direction (direction)}
      <!-- One corner holds four dials, one at a time: the spec hides the other three. -->
      <div data-dial="{position}-{direction}" style="position: fixed; {style}">
        {@render dial(`${position}-${direction}`, direction)}
      </div>
    {/each}
  {/each}
{:else if scenario === 'long' || scenario === 'five'}
  <!-- `up` stands at the bottom, where the side it asks for is the one with the room. -->
  {#each ['down', 'left', 'right', 'up'] as const as direction, index (direction)}
    <div
      style="position: fixed; {direction === 'up' ? 'bottom' : 'top'}: 1rem; left: {1 +
        index * 5}rem"
    >
      <SpeedDial {direction} aria-label="long-{direction}">
        {#snippet trigger()}<span aria-hidden="true">+</span>{/snippet}
        {#each NUMBERS.slice(0, scenario === 'five' ? 5 : 8) as label (label)}
          <SpeedDial.Action {label}>{#snippet icon()}C{/snippet}</SpeedDial.Action>
        {/each}
      </SpeedDial>
    </div>
  {/each}
{:else}
  <div style="display: grid; place-items: end center; block-size: 18rem">
    <SpeedDial
      bind:open={startsOpen}
      aria-label="Started open"
      onOpenChange={(open) => report('open', open)}
    >
      {#snippet trigger()}<span aria-hidden="true">+</span>{/snippet}
      <SpeedDial.Action label="Create">{#snippet icon()}C{/snippet}</SpeedDial.Action>
    </SpeedDial>
  </div>
{/if}
