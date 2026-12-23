<script lang="ts">
  import { default as Select } from '@lostgradient/select/components/select/index.ts';

  const options = [
    { value: 'alpha', label: 'Alpha' },
    { value: 'beta', label: 'Beta' },
  ];
</script>

<div id="select-width-container">
  <Select id="width-fill" label="Fill" labelVisible={false} {options} value="alpha" />
  <Select
    id="width-listbox"
    label="Listbox"
    labelVisible={false}
    {options}
    value="alpha"
    presentation="listbox"
  />
  <Select id="width-auto" label="Auto" labelVisible={false} {options} value="alpha" width="auto" />
  <Select
    id="width-fill-lg"
    label="Fill large"
    labelVisible={false}
    {options}
    value="alpha"
    size="lg"
  />
  <Select
    id="width-auto-lg"
    label="Auto large"
    labelVisible={false}
    {options}
    value="alpha"
    size="lg"
    width="auto"
  />
  <Select
    id="width-ghost-fill"
    label="Ghost fill"
    labelVisible={false}
    {options}
    value="alpha"
    variant="ghost"
  />
  <Select
    id="width-ghost-auto"
    label="Ghost auto"
    labelVisible={false}
    {options}
    value="alpha"
    variant="ghost"
    width="auto"
  />
  <Select
    id="width-inline-fill"
    label="Inline fill"
    labelVisible={false}
    {options}
    value="alpha"
    variant="inline"
  />
  <Select
    id="width-inline-auto"
    label="Inline auto"
    labelVisible={false}
    {options}
    value="alpha"
    variant="inline"
    width="auto"
  />
</div>
