<script lang="ts">
  import { Button, Modal, Popover } from '@lostgradient/cinder';

  // Two popovers side by side, on the page and inside a Modal: opening the second while the first
  // is closing, and what the page gains after a popover opened (COR-3550).
  let first = $state(false);
  let second = $state(false);
  let shown = $state(false);
  let third = $state(false);
  let fourth = $state(false);
</script>

{#snippet pair(
  where: string,
  left: boolean,
  right: boolean,
  toggleLeft: () => void,
  toggleRight: () => void,
  setLeft: (open: boolean) => void,
  setRight: (open: boolean) => void,
)}
  <div class="row">
    <Popover lazy bind:open={() => left, setLeft} label="{where} first">
      {#snippet trigger()}<Button label="{where} first" onclick={toggleLeft} />{/snippet}
      <button type="button">Inside {where} first</button>
    </Popover>
    <Popover lazy bind:open={() => right, setRight} label="{where} second" placement="bottom-end">
      {#snippet trigger()}<Button label="{where} second" onclick={toggleRight} />{/snippet}
      <button type="button">Inside {where} second</button>
    </Popover>
  </div>
{/snippet}

<div class="example-frame">
  {@render pair(
    'Page',
    first,
    second,
    () => (first = !first),
    () => (second = !second),
    (open) => (first = open),
    (open) => (second = open),
  )}
  <Button label="Open dialog" onclick={() => (shown = true)} />
</div>

<Modal open={shown} onOpenChange={(next) => (shown = next)} title="Settings">
  {@render pair(
    'Dialog',
    third,
    fourth,
    () => (third = !third),
    () => (fourth = !fourth),
    (open) => (third = open),
    (open) => (fourth = open),
  )}
  <div class="room"></div>
</Modal>

<style>
  .row {
    display: flex;
    justify-content: space-between;
    gap: var(--cinder-space-4);
  }

  /* Room for a popover under the pair inside the Modal. */
  .room {
    block-size: calc(var(--cinder-space-4) * 10);
  }
</style>
