<script lang="ts" module>
  export const title = 'Applied filters first';
  export const description =
    'appliedPlacement="leading" draws the applied filters first, in the order of appliedFilters, then the chips still waiting for a value, then the select and custom facets: Type, Status, then the add chips Kind and Started.';
</script>

<script lang="ts">
  import { type AppliedFilter, type FacetDefinition, FilterBar } from '@lostgradient/cinder';

  const facets: FacetDefinition[] = [
    {
      type: 'choice',
      key: 'status',
      label: 'Status',
      multiple: false,
      options: [
        { value: 'failed', label: 'Failed' },
        { value: 'running', label: 'Running' },
      ],
    },
    {
      type: 'choice',
      key: 'type',
      label: 'Type',
      multiple: false,
      options: [
        { value: 'chat', label: 'Chat' },
        { value: 'goal', label: 'Goal' },
      ],
    },
    {
      type: 'choice',
      key: 'kind',
      label: 'Kind',
      options: [
        { value: 'fact', label: 'Fact' },
        { value: 'how-to', label: 'How-to' },
      ],
    },
    { type: 'toggle', key: 'started', label: 'Started' },
  ];

  let appliedFilters = $state<AppliedFilter[]>([
    { key: 'type', value: 'chat', label: 'Type' },
    { key: 'status', value: 'failed', label: 'Status' },
  ]);

  function setFilter(key: string, values: readonly string[]) {
    const facet = facets.find((candidate) => candidate.key === key);
    const rest = appliedFilters.filter((filter) => filter.key !== key);
    appliedFilters =
      values.length === 0
        ? rest
        : [...rest, { key, value: values.join(','), label: facet?.label ?? key, values }];
  }
</script>

<FilterBar
  aria-label="Run filters"
  appliedPlacement="leading"
  {facets}
  {appliedFilters}
  onFacetChange={(key, value) => setFilter(key, value === '' ? [] : [value])}
  onFacetValuesChange={setFilter}
  onFilterRemove={(key) => setFilter(key, [])}
/>
