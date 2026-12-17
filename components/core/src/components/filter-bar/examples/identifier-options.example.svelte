<script lang="ts" module>
  export const title = 'Identifier options';
  export const description =
    'Options whose labels are identifiers, such as price versions and model names, set code on each option. A select facet draws them in the monospace face in its list and on the control once one is chosen, and a choice facet draws them so in its popover rows. The clearing row ("All") keeps the default face.';
</script>

<script lang="ts">
  import { type AppliedFilter, type FacetDefinition, FilterBar } from '@lostgradient/cinder';

  const facets: FacetDefinition[] = [
    {
      type: 'select',
      key: 'priceVersion',
      label: 'Price version',
      options: [
        { value: 'pv-2026-09', label: 'pv-2026-09', code: true },
        { value: 'pv-2026-11', label: 'pv-2026-11', code: true },
      ],
    },
    {
      type: 'choice',
      key: 'model',
      label: 'Model',
      options: [
        { value: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5', code: true, count: 12 },
        { value: 'claude-haiku-5-5', label: 'claude-haiku-5-5', code: true, count: 4 },
      ],
    },
  ];

  let appliedFilters = $state<AppliedFilter[]>([
    { key: 'priceVersion', value: 'pv-2026-09', label: 'Price version' },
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
  aria-label="Usage filters"
  {facets}
  {appliedFilters}
  onFacetChange={(key, value) => setFilter(key, value === '' ? [] : [value])}
  onFacetValuesChange={setFilter}
  onFilterRemove={(key) => setFilter(key, [])}
/>
