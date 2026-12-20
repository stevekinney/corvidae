<script lang="ts">
  /**
   * COR-2772: FilterBar's first paint. Rendered twice by `filter-bar-first-paint.playwright.ts`:
   * on the server with JavaScript off, and by the fixture host after hydration. It reads no browser
   * global, so the server can render it. The segments and the two choice facets are those of
   * `filter-bar.svelte`, with a search value, so the server's wide form is the longest it draws.
   */
  import {
    type FacetDefinition,
    default as FilterBar,
  } from '@lostgradient/filter-bar/components/filter-bar/index.ts';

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
</script>

<FilterBar
  aria-label="First paint filters"
  {segments}
  segmentsLabel="Status"
  {facets}
  searchQuery="needle"
  searchPlaceholder="Search runs"
/>
