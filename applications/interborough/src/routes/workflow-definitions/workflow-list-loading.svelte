<script lang="ts" module>
  /** Cinder's delayed reveal keeps a quick catalog read from flashing placeholders. */
  export const WORKFLOW_LIST_LOADING_DELAY_MILLISECONDS = 300;
  /** The shared slow-read status and Cancel action begin after this long. */
  export const WORKFLOW_LIST_STILL_LOADING_MILLISECONDS = 10_000;
</script>

<script lang="ts">
  /**
   * The Workflows first-read layout. The shared Skeleton owns both the delayed reveal and slow-read
   * announcement; this component supplies the actual filter and three-row list geometry around it.
   */
  import {
    EdgeToEdgeList,
    FilterBar,
    Skeleton,
    Stack,
    type AppliedFilter,
    type FacetDefinition,
    type FilterSegment,
  } from '@lostgradient/cinder';

  import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';

  interface Props {
    segments: readonly FilterSegment[];
    segmentValue: string;
    facets: readonly FacetDefinition[];
    appliedFilters: readonly AppliedFilter[];
    searchQuery: string;
    onSegmentChange: (value: string) => void;
    onFacetChange: (key: string, value: string) => void;
    onFilterRemove: (key: string) => void;
    onSearchChange: (query: string) => void;
    onCancel: () => void;
  }

  let {
    segments,
    segmentValue,
    facets,
    appliedFilters,
    searchQuery,
    onSegmentChange,
    onFacetChange,
    onFilterRemove,
    onSearchChange,
    onCancel,
  }: Props = $props();

  // Counts wait for the catalog, rather than briefly claiming that an empty result is known.
  const placeholders = $derived(
    segments.map((segment): FilterSegment => {
      const { count: _count, ...withoutCount } = segment;
      return withoutCount;
    }),
  );
</script>

<Skeleton
  class="ib-spaced-loading-placeholder"
  label={WORKFLOW_COPY.list.loading}
  delay={WORKFLOW_LIST_LOADING_DELAY_MILLISECONDS}
  stillLoadingAfter={WORKFLOW_LIST_STILL_LOADING_MILLISECONDS}
  stillLoadingLabel={WORKFLOW_COPY.list.stillLoading}
  {onCancel}
>
  <Stack gap="var(--cinder-space-3)" data-testid="workflows-list-loading">
    <FilterBar
      aria-label={WORKFLOW_COPY.list.segmentsLabel}
      layout="medium"
      searchVisible={false}
      {searchQuery}
      searchPlaceholder={WORKFLOW_COPY.list.searchPlaceholder}
      searchAriaLabel={WORKFLOW_COPY.list.searchLabel}
      segments={placeholders}
      segmentsLabel={WORKFLOW_COPY.list.statusLabel}
      {segmentValue}
      {facets}
      {appliedFilters}
      {onSegmentChange}
      {onFacetChange}
      {onFilterRemove}
      {onSearchChange}
    />
    <EdgeToEdgeList gutter="var(--weft-outlet-gutter)">
      <Skeleton variant="list" rows={3} statusMarker="bar" />
    </EdgeToEdgeList>
  </Stack>
</Skeleton>
