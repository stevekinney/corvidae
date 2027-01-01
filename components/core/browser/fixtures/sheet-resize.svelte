<script lang="ts">
  import {
    Button,
    Citation,
    ColorField,
    ColorPicker,
    Combobox,
    CopyButton,
    DatePicker,
    DateRangeField,
    Dropdown,
    FormField,
    Input,
    MultiSelect,
    Popover,
    Select,
  } from '@lostgradient/cinder';

  // One surface that is a sheet on a phone, chosen by `kind`, for what happens to it when the
  // window changes size while it is open (COR-3718).
  const kind = new URLSearchParams(globalThis.location.search).get('kind') ?? 'popover';

  const options = Array.from({ length: 30 }, (_, index) => ({
    value: `option-${String(index + 1)}`,
    label: `Option number ${String(index + 1)}`,
  }));
  const items = options.map(({ value, label }) => ({ id: value, label }));
  const rows = Array.from({ length: 9 }, (_, index) => `Use preset ${String(index + 1)}`);

  let open = $state(false);
  let name = $state('');
  let color = $state('#22c55e');
  // `popover` takes focus and is drawn on opening, `served` has its panel in the page,
  // `arrow` points at its button and `preserve` leaves the focus there.
  const served = kind === 'served' || kind.endsWith('-served');
</script>

{#snippet content()}
  <div class="form">
    <FormField id="project-name" label="Project name"
      ><Input id="project-name" bind:value={name} /></FormField
    >
    <div class="history" role="region" aria-label="History" tabindex="-1">
      {#each rows as row (row)}<p>{row.replace('Use', 'Changed to')}</p>{/each}
    </div>
    {#each rows as row (row)}<Button variant="secondary" label={row} />{/each}
  </div>
{/snippet}

<main class:boxed={kind.endsWith('-boxed')}>
  <h1>Project settings</h1>
  {#if kind === 'color-picker'}
    <Popover lazy bind:open label="Any color" placement="bottom-start">
      {#snippet trigger()}<Button
          variant="secondary"
          label="Any color"
          onclick={() => (open = !open)}
        />{/snippet}
      <ColorPicker bind:value={color} label="Accent color" />
      <div class="copies">
        {#each ['HEX', 'RGB', 'HSL'] as format (format)}
          <div class="copy">
            <span>{format}</span><CopyButton value={color} label="Copy {format}" />
          </div>
        {/each}
      </div>
    </Popover>
  {:else if kind === 'color-field'}
    <FormField id="accent" label="Accent color">
      <ColorField id="accent" value="#22c55e" />
    </FormField>
  {:else if kind === 'select' || kind === 'select-served'}
    <Select
      id="pick"
      label="Pick"
      presentation="listbox"
      {options}
      {...kind === 'select-served' ? { name: 'pick' } : {}}
    />
  {:else if kind === 'picker' || kind === 'picker-served'}
    <Combobox
      id="pick"
      label="Pick"
      presentation="picker"
      {options}
      {...kind === 'picker-served' ? { name: 'pick' } : {}}
    />
  {:else if kind === 'combobox'}
    <Combobox id="pick" label="Pick" {options} />
  {:else if kind === 'multi-select'}
    <MultiSelect id="pick" label="Pick" {items} selectedIds={[]} filterable />
  {:else if kind === 'date-picker'}
    <DatePicker id="day" label="Day" value="2026-03-18" />
  {:else if kind === 'citation' || kind === 'citation-in-place'}
    <Citation
      label="Sources"
      inPlace={kind === 'citation-in-place'}
      sources={rows.map((row) => ({
        label: row.replace('Use preset', 'Release notes, part'),
        url: 'https://example.com/',
        detail: 'The preset keeps the colors, the type and the spacing of a project together.',
      }))}
    />
  {:else if kind === 'date-range'}
    <DateRangeField id="stay" label="Stay" />
  {:else if kind === 'dropdown'}
    <Dropdown id="actions">
      <Dropdown.Trigger variant="secondary">Actions</Dropdown.Trigger>
      <Dropdown.Menu>
        {#each rows as row (row)}<Dropdown.Item>{row}</Dropdown.Item>{/each}
      </Dropdown.Menu>
    </Dropdown>
  {:else}
    <Popover
      lazy={!served}
      bind:open
      label="Project settings"
      placement="bottom-start"
      arrowVisible={kind.startsWith('arrow')}
      focusManagement={kind.startsWith('preserve') ? 'preserve' : 'panel'}
      class={kind.startsWith('sized') ? 'sized' : ''}
    >
      {#snippet trigger(attributes)}<Button
          {...attributes}
          variant="secondary"
          label="Open settings"
          onclick={() => (open = !open)}
        />{/snippet}
      {#if kind === 'preserve-text'}
        {#each [...rows, ...rows] as row, index (index)}<p>
            {row}, which is only to be read.
          </p>{/each}
      {:else}
        {@render content()}
      {/if}
    </Popover>
  {/if}
</main>

<style>
  main {
    display: grid;
    justify-items: start;
    gap: var(--cinder-space-4);
    /* Far enough down that a tall panel under its trigger ends below a phone's screen. */
    padding-block-start: calc(var(--cinder-space-4) * 8);
  }

  /* The trigger stands in a part of the page that scrolls. */
  .boxed {
    max-block-size: calc(100dvh - var(--cinder-space-8));
    overflow-y: auto;
  }

  .boxed::after {
    content: '';
    block-size: 100dvh;
  }

  /* A page's own width for the anchored panel. */
  :global(.sized) {
    inline-size: calc(var(--cinder-space-4) * 16);
    max-inline-size: calc(100vw - var(--cinder-space-8));
  }

  .form {
    display: grid;
    gap: var(--cinder-space-2);
    min-inline-size: calc(var(--cinder-space-4) * 15);
  }

  .history {
    max-block-size: calc(var(--cinder-space-4) * 5);
    overflow-y: auto;
  }

  .copies {
    display: grid;
    gap: var(--cinder-space-2);
    padding-block-start: var(--cinder-space-3);
  }

  .copy {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
</style>
