<script lang="ts">
  import {
    type AppliedFilter,
    type CustomFacet,
    type FacetDefinition,
    FilterBar,
  } from '@lostgradient/cinder';

  import WorkflowIdControl from './filter-bar/workflow-id-control.svelte';

  const choiceContainment =
    new URLSearchParams(globalThis.location.search).get('choice-containment') === '1';
  const appliedFirst = new URLSearchParams(globalThis.location.search).has('appliedFirst');
  const menuRows = new URLSearchParams(globalThis.location.search).has('menuRows');
  const menuLabel = new URLSearchParams(globalThis.location.search).has('menuLabel');

  const segments = [
    { value: 'all', label: 'All', count: 19 },
    { value: 'waiting', label: 'Waiting on you', count: 2 },
    { value: 'running', label: 'Running', count: 0 },
    { value: 'done', label: 'Done', count: 15 },
    { value: 'failed', label: 'Failed', count: 1 },
    { value: 'canceled', label: 'Canceled', count: 1 },
  ];

  const facets: FacetDefinition[] = [
    {
      type: 'choice',
      key: 'startedBy',
      label: 'Started by',
      options: [
        { value: 'you', label: 'You', count: 0 },
        { value: 'chats', label: 'Chats', count: 5 },
        { value: 'schedules', label: 'Schedules', count: 4 },
        { value: 'goals', label: 'Goals', count: 8 },
        { value: 'interborough', label: 'Interborough', count: 2 },
        { value: 'workflows', label: 'Workflows', count: 0 },
        { value: 'agents', label: 'Agents', count: 0 },
      ],
    },
    {
      type: 'choice',
      key: 'agent',
      label: 'Agent',
      multiple: false,
      options: [
        { value: 'assistant', label: 'Assistant' },
        { value: 'tool-runner', label: 'Tool runner' },
      ],
    },
  ];

  const longFacet: FacetDefinition = {
    type: 'choice',
    key: 'outcome',
    label: 'Outcome',
    multiple: false,
    options: Array.from({ length: 20 }, (_, index) => ({
      value: `outcome-${String(index + 1)}`,
      label: `Outcome ${String(index + 1)}`,
    })),
  };

  let segmentValue = $state('all');
  let appliedFilters = $state<AppliedFilter[]>([
    { key: 'agent', value: 'tool-runner', label: 'Agent' },
  ]);
  let searchQuery = $state('');

  function setFilter(key: string, values: readonly string[]) {
    const facet = [...facets, longFacet].find((candidate) => candidate.key === key);
    const rest = appliedFilters.filter((filter) => filter.key !== key);
    appliedFilters =
      values.length === 0
        ? rest
        : [...rest, { key, value: values.join(','), label: facet?.label ?? key, values }];
  }

  /**
   * The list with one filter set or, with no values, removed. A filter that is already applied
   * keeps its place in the list, and a new one goes last, which is where the leading placement
   * draws it.
   */
  function withFilter(
    list: readonly AppliedFilter[],
    known: readonly FacetDefinition[],
    key: string,
    values: readonly string[],
  ): AppliedFilter[] {
    if (values.length === 0) return list.filter((filter) => filter.key !== key);
    const next = {
      key,
      value: values.join(','),
      label: known.find((candidate) => candidate.key === key)?.label ?? key,
      values,
    };
    return list.some((filter) => filter.key === key)
      ? list.map((filter) => (filter.key === key ? next : filter))
      : [...list, next];
  }

  // The applied-first section (COR-2815): Status and Type are choices, Kind a multiple choice with
  // no filter, Started a toggle and Workflow ID a custom facet. Type is applied, then Status, so the
  // leading row reads Type, Status, Kind, Started, Workflow ID.
  function appliedFirstFacets(control: CustomFacet['control']): FacetDefinition[] {
    return [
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
      { type: 'custom', key: 'workflowId', label: 'Workflow ID', control },
    ];
  }

  const appliedFirstInitial = (): AppliedFilter[] => [
    { key: 'type', value: 'chat', label: 'Type' },
    { key: 'status', value: 'failed', label: 'Status' },
  ];
  let wideApplied = $state<AppliedFilter[]>(appliedFirstInitial());
  let columnApplied = $state<AppliedFilter[]>(appliedFirstInitial());

  // The menu-rows section (COR-2817): Status and Type are choices, Region a select, Missed runs a
  // toggle and Workflow ID a custom facet with a text field.
  function menuRowsFacets(control: CustomFacet['control']): FacetDefinition[] {
    return [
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
        type: 'select',
        key: 'region',
        label: 'Region',
        options: [
          { value: 'eu', label: 'Europe' },
          { value: 'us', label: 'United States' },
        ],
      },
      { type: 'toggle', key: 'missed', label: 'Missed runs' },
      { type: 'custom', key: 'workflowId', label: 'Workflow ID', control },
    ];
  }

  // Status, Region, Missed runs and Workflow ID are applied, the last keyed to its custom facet, and
  // one more filter, Updated, has no facet to draw it.
  let menuRowsNarrowApplied = $state<AppliedFilter[]>([
    { key: 'status', value: 'failed', label: 'Status' },
    { key: 'region', value: 'eu', label: 'Region' },
    { key: 'missed', value: 'true', label: 'Missed runs' },
    { key: 'workflowId', value: 'wf_1', label: 'Workflow ID' },
    { key: 'updated', value: 'Last 24 hours', label: 'Updated' },
  ]);
  let menuRowsColumnApplied = $state<AppliedFilter[]>([]);

  // The menu-label section (COR-2819): eight choice chips, more than a 600px column holds in one
  // row, so the bar folds some of them into its Filter menu and the menu button is on screen.
  const menuLabelFacets: FacetDefinition[] = [
    'Status',
    'Type',
    'Kind',
    'Region',
    'Agent',
    'Owner',
    'Team',
    'Source',
  ].map((label): FacetDefinition => ({
    type: 'choice',
    key: label.toLowerCase(),
    label,
    multiple: false,
    options: [
      { value: 'first', label: `${label} one` },
      { value: 'second', label: `${label} two` },
    ],
  }));
  const menuLabelApplied: AppliedFilter[] = [{ key: 'status', value: 'first', label: 'Status' }];
</script>

{#snippet wideWorkflowId(control: {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
})}
  <WorkflowIdControl {...control} testId="applied-first-wide-workflow-id" />
{/snippet}

{#snippet columnWorkflowId(control: {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
})}
  <WorkflowIdControl {...control} testId="applied-first-column-workflow-id" />
{/snippet}

{#snippet menuRowsNarrowWorkflowId(control: {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
})}
  <WorkflowIdControl {...control} testId="menu-rows-narrow-workflow-id" />
{/snippet}

{#snippet menuRowsColumnWorkflowId(control: {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
})}
  <WorkflowIdControl {...control} testId="menu-rows-column-workflow-id" />
{/snippet}

<FilterBar
  aria-label="Workflow filters"
  {segments}
  segmentsLabel="Status"
  {segmentValue}
  {facets}
  {appliedFilters}
  {searchQuery}
  searchPlaceholder="Search runs"
  onSegmentChange={(value) => (segmentValue = value)}
  onSearchChange={(query) => (searchQuery = query)}
  onFacetChange={(key, value) => setFilter(key, value === '' ? [] : [value])}
  onFacetValuesChange={setFilter}
  onFilterRemove={(key) => setFilter(key, [])}
/>

<!-- The same bar in a column too narrow for the wide form and wide enough to keep its segments
     (COR-2449): the search folds into an icon button first. The wide form of this content needs
     about 945px (the controls run about 760px, a gap, then the search field at its 11rem basis);
     with the search as a 32px icon button it needs about 800px. 880px sits in the middle of the
     two, so a font that measures a little wider or narrower leaves the bar in the same form. -->
<div
  data-testid="filter-bar-search-folded"
  class="filter-bar-search-folded-layout margin-block-start-8"
>
  <FilterBar
    aria-label="Run filters in a narrower column"
    {segments}
    segmentsLabel="Status"
    {segmentValue}
    {facets}
    {appliedFilters}
    {searchQuery}
    searchPlaceholder="Search runs"
    onSegmentChange={(value) => (segmentValue = value)}
    onSearchChange={(query) => (searchQuery = query)}
    onFacetChange={(key, value) => setFilter(key, value === '' ? [] : [value])}
    onFacetValuesChange={setFilter}
    onFilterRemove={(key) => setFilter(key, [])}
  />
</div>

{#if choiceContainment}
  <FilterBar
    aria-label="Choice facet containment"
    facets={[longFacet, facets[1] as FacetDefinition]}
    {appliedFilters}
    onFacetChange={(key, value) => setFilter(key, value === '' ? [] : [value])}
    onFilterRemove={(key) => setFilter(key, [])}
  />
{/if}

<!-- The tablet form of the Runs page (row 52x): three chips, two of them applied, in a column the
     medium form cannot hold (its controls need about 640px with every chip in the row, and about
     580px with Workflow folded). The unapplied Workflow chip moves into the Filter menu
     (`foldOrder`, least used first) and the applied Started by and Agent chips stay in the row,
     removable. -->
<div data-testid="filter-bar-fold-order" class="filter-bar-fold-order-layout margin-block-start-8">
  <FilterBar
    aria-label="Run filters with chips folded in order"
    {segments}
    segmentsLabel="Status"
    segmentValue="all"
    facets={[
      facets[0] as FacetDefinition,
      {
        type: 'choice',
        key: 'workflow',
        label: 'Workflow',
        multiple: false,
        options: [{ value: 'release-notes', label: 'Release notes' }],
      },
      facets[1] as FacetDefinition,
    ]}
    appliedFilters={[
      { key: 'startedBy', value: 'chats', label: 'Started by' },
      { key: 'agent', value: 'tool-runner', label: 'Agent' },
    ]}
    foldOrder={['workflow', 'agent', 'startedBy']}
    searchPlaceholder="Search runs"
    onSegmentChange={() => undefined}
    onSearchChange={() => undefined}
    onFacetChange={() => undefined}
    onFilterRemove={() => undefined}
  />
</div>

<!-- COR-2815: the applied filters lead, in the order of the query (`?appliedFirst=1`). The first bar
     is wide (1100px holds every control). The second sits in a 600px column whose `foldOrder` puts
     Started first, so at 768px it is the medium form with Started in the Filter menu. -->
{#if appliedFirst}
  <div data-testid="filter-bar-applied-first-wide" class="margin-block-start-8" data-column="wide">
    <FilterBar
      aria-label="Applied filters first, wide"
      appliedPlacement="leading"
      facets={appliedFirstFacets(wideWorkflowId)}
      appliedFilters={wideApplied}
      searchPlaceholder="Search runs"
      onFacetChange={(key, value) =>
        (wideApplied = withFilter(
          wideApplied,
          appliedFirstFacets(wideWorkflowId),
          key,
          value === '' ? [] : [value],
        ))}
      onFacetValuesChange={(key, values) =>
        (wideApplied = withFilter(wideApplied, appliedFirstFacets(wideWorkflowId), key, values))}
      onFilterRemove={(key) =>
        (wideApplied = withFilter(wideApplied, appliedFirstFacets(wideWorkflowId), key, []))}
    />
  </div>
  <div
    data-testid="filter-bar-applied-first-column"
    class="margin-block-start-8"
    data-column="column"
  >
    <FilterBar
      aria-label="Applied filters first, in a column"
      appliedPlacement="leading"
      facets={appliedFirstFacets(columnWorkflowId)}
      appliedFilters={columnApplied}
      foldOrder={['started', 'kind', 'status', 'type']}
      searchPlaceholder="Search runs"
      onFacetChange={(key, value) =>
        (columnApplied = withFilter(
          columnApplied,
          appliedFirstFacets(columnWorkflowId),
          key,
          value === '' ? [] : [value],
        ))}
      onFacetValuesChange={(key, values) =>
        (columnApplied = withFilter(
          columnApplied,
          appliedFirstFacets(columnWorkflowId),
          key,
          values,
        ))}
      onFilterRemove={(key) =>
        (columnApplied = withFilter(columnApplied, appliedFirstFacets(columnWorkflowId), key, []))}
    />
  </div>
{/if}

<!-- COR-2817: the Filter menu's rows (`?menuRows=1`). The first bar is the narrow form, whose menu
     holds every facet: Status, Region, Missed runs and Workflow ID are applied, and Updated is an
     applied filter no facet draws. The second sits in a 600px column whose `foldOrder` puts Missed
     runs first, so at 768px it is the medium form with the toggle folded into the menu. Both bars
     remove a filter for real, so a removal shows as the row's remove button and summary going
     away. -->
{#if menuRows}
  <div data-testid="filter-bar-menu-rows-narrow" class="margin-block-start-8">
    <FilterBar
      aria-label="Menu rows, narrow"
      layout="narrow"
      facets={menuRowsFacets(menuRowsNarrowWorkflowId)}
      appliedFilters={menuRowsNarrowApplied}
      onFacetChange={(key, value) =>
        (menuRowsNarrowApplied = withFilter(
          menuRowsNarrowApplied,
          menuRowsFacets(menuRowsNarrowWorkflowId),
          key,
          value === '' ? [] : [value],
        ))}
      onFacetValuesChange={(key, values) =>
        (menuRowsNarrowApplied = withFilter(
          menuRowsNarrowApplied,
          menuRowsFacets(menuRowsNarrowWorkflowId),
          key,
          values,
        ))}
      onFilterRemove={(key) =>
        (menuRowsNarrowApplied = withFilter(
          menuRowsNarrowApplied,
          menuRowsFacets(menuRowsNarrowWorkflowId),
          key,
          [],
        ))}
    />
  </div>
  <div data-testid="filter-bar-menu-rows-column" class="margin-block-start-8" data-column="column">
    <FilterBar
      aria-label="Menu rows, in a column"
      facets={menuRowsFacets(menuRowsColumnWorkflowId)}
      appliedFilters={menuRowsColumnApplied}
      foldOrder={['missed', 'workflowId', 'region', 'type', 'status']}
      searchPlaceholder="Search runs"
      onFacetChange={(key, value) =>
        (menuRowsColumnApplied = withFilter(
          menuRowsColumnApplied,
          menuRowsFacets(menuRowsColumnWorkflowId),
          key,
          value === '' ? [] : [value],
        ))}
      onFacetValuesChange={(key, values) =>
        (menuRowsColumnApplied = withFilter(
          menuRowsColumnApplied,
          menuRowsFacets(menuRowsColumnWorkflowId),
          key,
          values,
        ))}
      onFilterRemove={(key) =>
        (menuRowsColumnApplied = withFilter(
          menuRowsColumnApplied,
          menuRowsFacets(menuRowsColumnWorkflowId),
          key,
          [],
        ))}
    />
  </div>
{/if}

<!-- COR-2819: the Filter menu button's visible label (`?menuLabel=1`). Two bars with the same facets
     in a column that is 100% wide up to 600px: at 768px, and at 1280px in a column that cannot hold
     eight chips, each folds into the medium form, and on a phone each is narrow from its width. The
     first leaves the button as it is (an icon alone in the medium form); the second names it "Add
     filter" and has one filter applied. -->
{#if menuLabel}
  <div data-testid="filter-bar-menu-label-default" data-column="shrinking">
    <FilterBar
      aria-label="Menu label, unset"
      facets={menuLabelFacets}
      appliedFilters={[]}
      searchPlaceholder="Search runs"
    />
  </div>
  <div data-testid="filter-bar-menu-label-set" class="margin-block-start-8" data-column="shrinking">
    <FilterBar
      aria-label="Menu label, Add filter"
      menuLabel="Add filter"
      facets={menuLabelFacets}
      appliedFilters={menuLabelApplied}
      searchPlaceholder="Search runs"
    />
  </div>
{/if}

<style>
  /* The columns of the newer sections. Each width is a custom property with its value as the
   * fallback, so a spec can read the column it is measuring. A `wide` column holds the wide form, a
   * `column` the medium form, and a `shrinking` one follows the viewport up to the medium form's
   * width. */
  [data-column='wide'] {
    inline-size: var(--filter-bar-fixture-wide-column, 1100px);
    max-inline-size: 100%;
  }

  [data-column='column'] {
    inline-size: var(--filter-bar-fixture-column, 600px);
    max-inline-size: 100%;
  }

  [data-column='shrinking'] {
    inline-size: 100%;
    max-inline-size: var(--filter-bar-fixture-column, 600px);
  }

  .filter-bar-search-folded-layout {
    inline-size: 880px;
  }

  .filter-bar-fold-order-layout {
    inline-size: 600px;
  }
</style>
