<script lang="ts">
  import { Button, CopyButton, PolicyLock, Tooltip } from '@lostgradient/cinder';
  import Bookmark from '@lucide/svelte/icons/bookmark';
  import PanelLeft from '@lucide/svelte/icons/panel-left';

  // COR-3635: what a press does to an open Tooltip, one trigger of each kind. The page has its own
  // landmarks, so COR-3632's axe `region` run reads only what is drawn outside them.
  let presses = $state(0);
  let saved = $state(false);
</script>

<header><p>Neighborhood gardens</p></header>
<main class="tooltip-press">
  <h1>Visit a garden</h1>

  <Tooltip text="Save this garden" describe={false}>
    <Button variant="secondary" iconOnly label="Save this garden" onclick={() => (presses += 1)}>
      <Bookmark aria-hidden="true" />
    </Button>
  </Tooltip>

  <!-- A toggle whose words change with the press is not announcing a result. -->
  <Tooltip text={saved ? 'Hide the map' : 'Show the map'} describe={false}>
    <Button variant="secondary" iconOnly label="Map" onclick={() => (saved = !saved)}>
      <PanelLeft aria-hidden="true" />
    </Button>
  </Tooltip>

  <CopyButton value="12 Juniper Lane" label="Copy address" />

  <!-- Nothing to press: a tap is how a touch screen opens this one. -->
  <!-- No handler: its tooltip is all this button does. -->
  <Tooltip text="Counted since March" closeOnPress={false}>
    <Button variant="ghost" label="Visits" />
  </Tooltip>

  <Tooltip text="Open from nine to five">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -- focus opens the hint. -->
    <span data-testid="hours" tabindex="0">Hours</span>
  </Tooltip>

  <!-- A button that does nothing but explain. -->
  <PolicyLock id="visits" label="Why visits are locked" reason="Members book visits." />

  <button type="button">Elsewhere</button>
  <p data-testid="presses">Saved {presses} times</p>
</main>
<footer><p>Gardens change their hours in winter.</p></footer>

<style>
  .tooltip-press {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-6);
    padding-block: var(--cinder-space-12);
  }

  .tooltip-press h1 {
    flex-basis: 100%;
    margin: 0;
  }
</style>
