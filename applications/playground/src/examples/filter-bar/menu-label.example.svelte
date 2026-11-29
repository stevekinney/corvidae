<script lang="ts" module>
  export const title = 'Visible Filter button label';
  export const description =
    'menuLabel="Add filter" names the Filter menu button in the medium and narrow forms, where it is an icon or reads "Filter" by default. Narrow the window to see the button keep its label.';
</script>

<script lang="ts">
  import { type AppliedFilter, type FacetDefinition, FilterBar } from '@lostgradient/cinder';

  const facets: FacetDefinition[] = ['Status', 'Type', 'Kind', 'Region', 'Agent', 'Owner'].map(
    (label): FacetDefinition => ({
      type: 'choice',
      key: label.toLowerCase(),
      label,
      multiple: false,
      options: [
        { value: 'first', label: `${label} one` },
        { value: 'second', label: `${label} two` },
      ],
    }),
  );

  let appliedFilters = $state<AppliedFilter[]>([
    { key: 'status', value: 'first', label: 'Status' },
  ]);

  function setFilter(key: string, value: string) {
    const facet = facets.find((candidate) => candidate.key === key);
    const rest = appliedFilters.filter((filter) => filter.key !== key);
    appliedFilters = value === '' ? rest : [...rest, { key, value, label: facet?.label ?? key }];
  }
</script>

<FilterBar
  aria-label="Run filters"
  menuLabel="Add filter"
  {facets}
  {appliedFilters}
  onFacetChange={setFilter}
  onFilterRemove={(key) => setFilter(key, '')}
/>
