<script lang="ts">
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import { default as Combobox } from '@lostgradient/combobox/components/combobox/index.ts';
  import { default as MultiSelect } from '@lostgradient/multi-select/components/multi-select/index.ts';
  import { default as Popover } from '@lostgradient/popover/components/popover/index.ts';
  import { default as Select } from '@lostgradient/select/components/select/index.ts';
  import { default as Stack } from '@lostgradient/stack/components/stack/index.ts';

  const showTouchRows = new URLSearchParams(globalThis.location.search).has('touchRows');
  const showLoadError = new URLSearchParams(globalThis.location.search).has('loadError');
  const showDescription = new URLSearchParams(globalThis.location.search).has('description');
  const attributes = [
    'WorkflowType',
    'WorkflowId',
    'TaskQueue',
    'ExecutionStatus',
    'CustomKeywordField',
    'StartTime',
  ].map((label) => ({ value: label, label }));
  const monoOptions = showDescription
    ? attributes.map((option) =>
        option.value === 'WorkflowType'
          ? { ...option, description: 'The name registered by the worker.' }
          : option,
      )
    : attributes;
  const loadError = { title: 'Could not load', description: 'Try again in a moment.' };
  function onRetry() {}
  // Every field that draws the shared chevron, and a MultiSelect selection, opt-in by query.
  const showMarks = new URLSearchParams(globalThis.location.search).has('marks');
  const showInSheet = new URLSearchParams(globalThis.location.search).has('inSheet');
  const showWidth = new URLSearchParams(globalThis.location.search).has('width');

  const fruits = [
    'apple',
    'apricot',
    'banana',
    'blackberry',
    'cherry',
    'grape',
    'mango',
    'peach',
    'pineapple',
    'raspberry',
  ].map((value) => ({
    value,
    label: value.charAt(0).toUpperCase() + value.slice(1),
    ...(value === 'apple' ? { description: 'Crisp and lightly sweet' } : {}),
  }));
  let selected = $state('');
  let sheetOpen = $state(false);
  const sheetAttributes = [
    'Owner',
    'Status',
    'Priority',
    'Project',
    'Created',
    'Updated',
    'Assignee',
  ].map((label) => ({ value: label.toLowerCase(), label }));
  const operators = ['Is', 'Is not', 'Contains', 'Starts with'].map((label) => ({
    value: label.toLowerCase(),
    label,
  }));
  const kinds = ['Issue', 'Project', 'Task', 'Note'].map((label) => ({
    id: label.toLowerCase(),
    label,
  }));
</script>

<section aria-label="Overview preview" data-density="comfortable">
  <div id="overview-mount-basic" data-example-preview-ready="">
    <Combobox
      id="fruit"
      label="Favorite fruit"
      placeholder="Start typing…"
      options={fruits}
      appearance="filled"
      bind:value={selected}
    />
  </div>
</section>

{#if showWidth}
  <section class="width-cases" aria-label="Compact pickers">
    <Combobox id="width-input" label="Typed" options={fruits} />
    <Combobox
      id="width-default"
      label="Default"
      presentation="picker"
      sheetBelow={false}
      options={fruits}
    />
    <Combobox
      id="width-menu"
      label="Country"
      presentation="picker"
      sheetBelow={false}
      widthMode="menu"
      options={[{ value: 'us', label: 'United States of America', meta: '+1' }]}
    />
  </section>
{/if}

{#if showMarks}
  <section class="combobox-cases" data-testid="marks">
    <div data-testid="native">
      <Select id="mark-native" label="Native" options={operators} />
    </div>
    <div data-testid="loading">
      <Select id="mark-loading" label="Loading" options={operators} loading />
    </div>
    <div data-testid="listbox">
      <Select id="mark-listbox" label="Listbox" options={operators} presentation="listbox" />
    </div>
    <div data-testid="combobox">
      <Combobox id="mark-combobox" label="Combobox" options={operators} />
    </div>
    <div data-testid="multi-select">
      <MultiSelect id="mark-multi" label="Multi" items={kinds} selectedIds={['issue']} />
    </div>
  </section>
{/if}

{#if showTouchRows}
  <section class="combobox-cases" aria-label="Combobox option rows">
    <Combobox
      id="touch-plain"
      label="Attribute"
      placeholder="Search attributes"
      options={attributes}
    />
    <Combobox
      id="touch-mono"
      label="Monospace attribute"
      placeholder="Search attributes"
      options={monoOptions}
      monospace
    />
    <Combobox
      id="touch-picker"
      label="Monospace attribute picker"
      placeholder="Choose an attribute"
      options={attributes}
      presentation="picker"
      monospace
    />
  </section>
{/if}

{#if showInSheet}
  <section aria-label="Fields in a sheet">
    <Popover
      lazy
      id="filter-fields"
      bind:open={sheetOpen}
      label="Filter fields"
      role="dialog"
      initialFocus={(panel) => panel.querySelector<HTMLButtonElement>('#apply-filters')}
    >
      {#snippet trigger()}
        <Button type="button" onclick={() => (sheetOpen = true)}>Open filters</Button>
      {/snippet}

      <Stack
        as="form"
        gap="var(--cinder-space-3)"
        onsubmit={(event) => {
          event.preventDefault();
          sheetOpen = false;
        }}
      >
        <Combobox id="filter-attribute" label="Attribute" options={sheetAttributes} />
        <Select id="filter-operator" label="Operator" options={operators} presentation="listbox" />
        <MultiSelect id="filter-kinds" label="Kinds" items={kinds} />
        <Button id="apply-filters" type="submit">Apply filters</Button>
      </Stack>
    </Popover>
  </section>
{/if}

{#if showLoadError}
  <section class="combobox-cases" aria-label="Combobox load errors">
    <Combobox id="error-only" label="No attributes loaded" options={[]} {loadError} {onRetry} />
    <Combobox
      id="error-options"
      label="Some attributes loaded"
      options={attributes}
      {loadError}
      {onRetry}
    />
    <Combobox
      id="error-empty"
      label="No matching attributes"
      options={attributes}
      {loadError}
      {onRetry}
    />
    <Combobox id="error-footer" label="Attributes with help" options={[]} {loadError} {onRetry}>
      {#snippet footer()}
        Contact your workspace administrator for help.
      {/snippet}
    </Combobox>
  </section>
{/if}

<style>
  .width-cases {
    display: grid;
    gap: var(--cinder-space-4);
    inline-size: calc(var(--cinder-space-4) * 6);
    margin-inline-start: auto;
  }
  .combobox-cases {
    display: grid;
    gap: var(--cinder-space-4);
    margin-block-start: var(--cinder-space-4);
    max-inline-size: calc(var(--cinder-space-4) * 24);
  }
</style>
