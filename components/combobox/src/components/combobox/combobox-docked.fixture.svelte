<script lang="ts">
  import DockedActionBar from '@lostgradient/docked-action-bar/components/docked-action-bar/docked-action-bar.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Combobox from './combobox.svelte';

  // Enough two-line options that the list fills the sheet, so the sheet reaches its height cap.
  const options = Array.from({ length: 30 }, (_, index) => ({
    value: `model-${index + 1}`,
    label: `Model ${index + 1}`,
    description: `A model that answers in the style of choice number ${index + 1}.`,
  }));
</script>

<!-- An app bar pinned to the top and a save bar docked at the bottom, as a phone page lays them
     out; the picker's sheet has to stay between them without leaving a strip of page beside it. -->
<header class="docked-fixture__app-bar" data-testid="app-bar">Agent editor</header>
<main class="docked-fixture__page">
  <Combobox
    id="docked-model"
    label="Model"
    presentation="picker"
    searchPlaceholder="Search models"
    placeholder="Pick a model"
    sheetBelow="640px"
    {options}
  />
</main>
<DockedActionBar label="Save">
  {#snippet actions()}
    <Button>Save</Button>
  {/snippet}
</DockedActionBar>

<style>
  .docked-fixture__app-bar {
    position: fixed;
    inset-block-start: 0;
    inset-inline: 0;
    z-index: 1;
    box-sizing: border-box;
    block-size: var(--cinder-space-12);
    display: flex;
    align-items: center;
    padding-inline: var(--cinder-space-4);
    background: var(--cinder-surface);
    border-block-end: var(--cinder-border-width) solid var(--cinder-border);
  }

  .docked-fixture__page {
    padding-block-start: var(--cinder-space-16);
    padding-inline: var(--cinder-space-4);
    min-block-size: 100dvh;
  }
</style>
