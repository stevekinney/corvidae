<script lang="ts">
  import {
    Button,
    DatePicker,
    DateRangeField,
    Drawer,
    HoverCard,
    Modal,
    Popover,
    Tooltip,
  } from '@lostgradient/cinder';

  // One anchored panel, chosen by the query: what it is, where it asks to go, where its trigger
  // sits, how much it says and what it opens in.
  const query = new URLSearchParams(globalThis.location.search);
  const kind = query.get('kind') ?? 'popover';
  const surface = query.get('surface') ?? 'page';
  const align = query.get('align') ?? 'center';
  const placement = (query.get('placement') ?? 'bottom') as 'bottom';
  const words =
    query.get('text') === 'short'
      ? 'Open late.'
      : 'Open from noon until late every day of the week, and until midnight on Fridays.';
  document.documentElement.dir = query.get('dir') ?? 'ltr';

  let shown = $state(surface === 'page');
  let open = $state(false);
</script>

{#snippet panel()}
  <div class="row" data-align={align}>
    {#if kind === 'popover'}
      <Popover bind:open {placement} label="Hours" focusManagement="preserve">
        {#snippet trigger()}<Button
            variant="secondary"
            label="Show hours"
            onclick={() => (open = !open)}
          />{/snippet}
        <p>{words}</p>
      </Popover>
    {:else if kind === 'tooltip'}
      <Tooltip text={words} {placement}><Button variant="secondary" label="Show hours" /></Tooltip>
    {:else if kind === 'hover-card'}
      <HoverCard {placement} openDelay={0}>
        {#snippet trigger()}<Button variant="secondary" label="Show hours" />{/snippet}
        <p>{words}</p>
      </HoverCard>
    {:else}
      <div class="field">
        {#if kind === 'date-picker'}
          <DatePicker id="day" label="Day" value="2026-03-18" />
        {:else}
          <DateRangeField id="stay" label="Stay" />
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#if surface === 'page'}
  {@render panel()}
{:else}
  <Button label="Open hours" onclick={() => (shown = true)} />
  {#if surface === 'modal'}
    <Modal open={shown} onOpenChange={(next) => (shown = next)} title="Hours">
      {@render panel()}
    </Modal>
  {:else}
    <Drawer open={shown} onOpenChange={(next) => (shown = next)} title="Hours">
      {@render panel()}
    </Drawer>
  {/if}
{/if}

<style>
  .row {
    display: flex;
    justify-content: center;
    /* Room for a panel above its trigger. */
    padding-block: calc(var(--cinder-space-4) * 10);
  }

  .row[data-align='start'] {
    justify-content: flex-start;
  }

  /* A little before the centre, so neither side of the trigger ties with the other. */
  .row[data-align='near-center'] {
    padding-inline-end: var(--cinder-space-4);
  }

  .row[data-align='end'] {
    justify-content: flex-end;
  }

  .field {
    inline-size: calc(var(--cinder-space-4) * 18);
    max-inline-size: 100%;
  }
</style>
