<script lang="ts">
  import { Button, Modal, Popover } from '@lostgradient/cinder';

  // A wrapping popover inside a Modal, its trigger centred or at the trailing edge, opening below
  // or above it.
  const cases = [
    { align: 'center', placement: 'bottom' },
    { align: 'end', placement: 'bottom' },
    { align: 'center', placement: 'top' },
    { align: 'end', placement: 'top' },
  ] as const;

  let shown = $state<(typeof cases)[number]>();
  let open = $state(false);

  function show(chosen: (typeof cases)[number]): void {
    open = false;
    shown = chosen;
  }
</script>

<div class="example-frame">
  {#each cases as chosen (`${chosen.align} ${chosen.placement}`)}
    <Button label="Open {chosen.align} {chosen.placement}" onclick={() => show(chosen)} />
  {/each}
</div>

<Modal
  open={shown !== undefined}
  onOpenChange={(next) => !next && (shown = undefined)}
  title="Hours"
>
  {#if shown}
    <div class="row" data-align={shown.align} data-placement={shown.placement}>
      <Popover lazy bind:open placement={shown.placement} label="Hours" focusManagement="preserve">
        {#snippet trigger()}<Button
            variant="secondary"
            label="Show hours"
            onclick={() => (open = !open)}
          />{/snippet}
        <p>Open from noon until late every day of the week, and until midnight on Fridays.</p>
      </Popover>
    </div>
  {/if}
</Modal>

<style>
  .example-frame {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
  }

  .row {
    display: flex;
    justify-content: center;
  }

  .row[data-align='end'] {
    justify-content: flex-end;
  }

  /* Room for the popover above its trigger. */
  .row[data-placement='top'] {
    padding-block-start: calc(var(--cinder-space-4) * 10);
  }
</style>
