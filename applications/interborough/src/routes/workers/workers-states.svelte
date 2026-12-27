<script lang="ts">
  /**
   * What the Workers page is while its workers are not read: being read (rows 78x and 78y), or not
   * read at all (row 78z). Both keep the page's own heading (`workers-heading.svelte`), and their
   * bodies are Cinder: `skeleton` and `error-state`. Read and empty is `workers-empty.svelte`.
   * None of them draws a worker row, a status word, or a banner.
   */
  import { ErrorState, Skeleton } from '@lostgradient/cinder';

  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { WORKER_COPY } from './worker-copy.ts';
  import WorkersHeading from './workers-heading.svelte';
  import { workersLoadFailure, type WorkersStateKind } from './workers-states.ts';

  interface Props {
    /** Which state the page is in. */
    readonly kind: WorkersStateKind;
    /** What the read failed with, for the failed state's sentence. */
    readonly error?: unknown;
    /** Called when "Cancel" is pressed in the loading state's "Still loading" line. */
    readonly onCancel: () => void;
    /** Called when "Try again" is pressed in the failed state. */
    readonly onRetry: () => void;
  }

  let { kind, error, onCancel, onRetry }: Props = $props();

  const copy = WORKER_COPY.states;
  const failure = $derived(workersLoadFailure(error, kind === 'cancelled'));
</script>

<section
  class="ib-workers-state"
  data-testid="workers-state"
  data-state={kind}
  aria-label={copy.regionLabel}
  aria-busy={kind === 'loading' ? 'true' : undefined}
>
  {#if kind === 'loading'}
    <WorkersHeading line={copy.loadingLine} lineTestId="workers-loading-line" />
    <Skeleton
      variant="list"
      rows={4}
      statusMarker="dot"
      statusColumn={false}
      delay={copy.loadingDelayMilliseconds}
      stillLoadingAfter={copy.stillLoadingMilliseconds}
      {onCancel}
    />
  {:else}
    <WorkersHeading />
    <ErrorState
      bordered
      headingLevel={3}
      tone={kind === 'cancelled' ? 'neutral' : 'danger'}
      title={failure.title}
      description={failure.description}
      retryLabel={copy.failed.tryAgain}
      {...kind === 'cancelled' ? { onRetry } : faultErrorStateAdvice(error, onRetry)}
    />
  {/if}
</section>

<style>
  .ib-workers-state {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    min-width: 0;
  }
</style>
