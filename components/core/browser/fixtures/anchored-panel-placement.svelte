<script lang="ts">
  import {
    Autocomplete,
    Button,
    Combobox,
    DatePicker,
    DateRangeField,
    Drawer,
    HoverCard,
    Modal,
    MultiSelect,
    Popover,
    Select,
    SpeedDial,
    Tooltip,
  } from '@lostgradient/cinder';

  // One anchored panel, chosen by the query: what it is, where it asks to go, where its trigger
  // sits, how much it says and what it opens in.
  const query = new URLSearchParams(globalThis.location.search);
  const kind = query.get('kind') ?? 'popover';
  const surface = query.get('surface') ?? 'page';
  const align = query.get('align') ?? 'center';
  const placement = (query.get('placement') ?? 'bottom') as 'bottom';
  // Content after the trigger, so that whatever it is in can be scrolled.
  const scrollable = query.get('scrollable') === 'yes';
  const words =
    query.get('text') === 'short'
      ? 'Open late.'
      : query.get('text') === 'tall'
        ? 'Open late every day. '.repeat(24)
        : 'Open from noon until late every day of the week, and until midnight on Fridays.';
  document.documentElement.dir = query.get('dir') ?? 'ltr';

  const options = Array.from({ length: Number(query.get('options') ?? 30) }, (_, index) => ({
    value: `option-${String(index + 1)}`,
    label: `Option number ${String(index + 1)}`,
  }));
  const items = options.map(({ value, label }) => ({ id: value, label }));
  const withFooter = query.get('footer') === 'yes';
  // The field about halfway down a screen with little height, with or without a dialog around it.
  const tight = query.get('room') === 'tight';

  let shown = $state(surface === 'page');
  let open = $state(false);
</script>

{#snippet footer()}
  <a href="#choices">Manage the choices</a>
{/snippet}

{#snippet panel()}
  <div class="row" data-align={align} data-room={tight ? surface : undefined}>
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
    {:else if kind === 'speed-dial'}
      <SpeedDial direction={placement as unknown as 'left'} aria-label="Quick actions">
        {#snippet trigger()}+{/snippet}
        {#each ['Create', 'Upload', 'Share it', 'Archive'] as label (label)}
          <SpeedDial.Action {label} onclick={() => {}}>
            {#snippet icon()}{label.charAt(0)}{/snippet}
          </SpeedDial.Action>
        {/each}
      </SpeedDial>
    {:else}
      <div class="field">
        {#if kind === 'date-picker'}
          <DatePicker id="day" label="Day" value="2026-03-18" />
        {:else if kind === 'date-range'}
          <DateRangeField id="stay" label="Stay" />
        {:else if kind === 'combobox' || kind === 'picker'}
          <Combobox
            id="choice"
            label="Choice"
            presentation={kind === 'picker' ? 'picker' : 'input'}
            {options}
            {...withFooter ? { footer } : {}}
          />
        {:else if kind === 'multi-select'}
          <MultiSelect
            id="choices"
            label="Choices"
            {items}
            selectedIds={[]}
            filterable={query.get('filterable') === 'yes'}
          />
        {:else if kind === 'autocomplete'}
          <Autocomplete
            id="find"
            label="Find"
            suggestionSource={(typed) =>
              options.filter(({ label }) => label.toLowerCase().includes(typed.toLowerCase()))}
          />
        {:else}
          <Select
            id="pick"
            label="Pick"
            presentation="listbox"
            {options}
            {...withFooter ? { footer } : {}}
          />
        {/if}
      </div>
    {/if}
  </div>
  {#if scrollable}
    <div class="more"></div>
  {/if}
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

  /* Near the top, where a tall panel beside its trigger does not fit centred on it. */
  .row[data-align='top'] {
    padding-block: var(--cinder-space-4) calc(var(--cinder-space-4) * 10);
  }

  .row[data-room='page'] {
    padding-block: calc(var(--cinder-space-4) * 5) calc(var(--cinder-space-4) * 10);
  }

  .row[data-room='modal'],
  .row[data-room='drawer'] {
    padding-block: var(--cinder-space-4);
  }

  .field {
    inline-size: calc(var(--cinder-space-4) * 18);
    max-inline-size: 100%;
  }

  .more {
    block-size: calc(var(--cinder-space-4) * 60);
  }
</style>
