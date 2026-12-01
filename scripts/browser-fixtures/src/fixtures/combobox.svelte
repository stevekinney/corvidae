<script lang="ts">
  import { Button, Combobox, MultiSelect, Popover, Select, Stack } from '@lostgradient/cinder';

  const showInSheet = new URLSearchParams(globalThis.location.search).has('inSheet');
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
  const attributes = [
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

{#if showInSheet}
  <section aria-label="Fields in a sheet">
    <Popover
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
        <Combobox id="filter-attribute" label="Attribute" options={attributes} />
        <Select id="filter-operator" label="Operator" options={operators} presentation="listbox" />
        <MultiSelect id="filter-kinds" label="Kinds" items={kinds} />
        <Button id="apply-filters" type="submit">Apply filters</Button>
      </Stack>
    </Popover>
  </section>
{/if}
