<script lang="ts" module>
  /** Cinder's standard delayed reveal for a list that may resolve quickly. */
  export const AGENT_LOADING_DELAY_MILLISECONDS = 300;
  /** The point at which the loading group offers its Cancel action. */
  export const AGENT_STILL_LOADING_MILLISECONDS = 10_000;
</script>

<script lang="ts">
  /**
   * The Agents list while its first read is pending. The shared Skeleton owns the announcement,
   * delayed reveal, slow-read status and Cancel; FilterBar reserves the Status controls beside the
   * shared status-dot rows once that same reveal has elapsed.
   */
  import { FilterBar, Skeleton, Stack, type FilterSegment } from '@lostgradient/cinder';

  import { AGENTS_COPY } from '~/src/application/copy/agents.ts';

  interface Props {
    segments: readonly FilterSegment[];
    segmentValue: string;
    onSegmentChange: (value: string) => void;
    onCancel: () => void;
  }

  let { segments, segmentValue, onSegmentChange, onCancel }: Props = $props();

  const placeholders = $derived(
    segments.map((segment): FilterSegment => ({ ...segment, count: 'pending' })),
  );
</script>

<Skeleton
  class="ib-spaced-loading-placeholder"
  label={AGENTS_COPY.loading}
  delay={AGENT_LOADING_DELAY_MILLISECONDS}
  stillLoadingAfter={AGENT_STILL_LOADING_MILLISECONDS}
  stillLoadingLabel={AGENTS_COPY.stillLoading}
  {onCancel}
>
  <Stack gap="var(--cinder-space-3)" data-testid="agents-list-loading">
    <FilterBar
      aria-label={AGENTS_COPY.filtersLabel}
      segments={placeholders}
      segmentsLabel={AGENTS_COPY.statusLabel}
      {segmentValue}
      {onSegmentChange}
      searchVisible={false}
    />
    <Skeleton variant="list" rows={4} statusMarker="dot" statusColumn={false} />
  </Stack>
</Skeleton>
