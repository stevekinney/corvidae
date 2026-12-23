<script lang="ts">
  /**
   * What one tab of an agent's page shows in its body while its read has nothing to show (board
   * PageAgent, "Loading" and "Error" frames, rows 39e to 39g). The header, its actions and the tab
   * bar stay live above it in every state.
   *
   * - Still reading with nothing to show: nothing for 300 ms, then placeholders in the tab's own
   *   shape (rows of a list, or the fields of a form), and after 10 s a "Still loading" line.
   * - The read failed with nothing to show: the error state in the tab body, with Try again.
   * - A later read failed while the tab shows data: a warning banner over the data, which stays at
   *   full contrast, saying when it was read; the page holds back Edit meanwhile
   *   (`agent-tab-stale.ts`). Never both the banner and the error state.
   */
  import type { Snippet } from 'svelte';

  import { Banner, ErrorState, Skeleton } from '@lostgradient/cinder';
  import { HttpClientError } from '@lostgradient/weft/client';

  import { AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { useAgentTabStale } from './agent-tab-stale.ts';

  interface Props {
    /** The tab's name, as the tab bar shows it, for the name of the loading region. */
    tab: string;
    /** The shape the placeholders take: rows of a list, or the fields of a form. */
    shape: 'rows' | 'form';
    /** Whether the tab's read is in flight. */
    pending: boolean;
    /** The tab's last read failure, or `null` when the last read succeeded. */
    error: unknown;
    /** When the data the tab shows was read, in epoch milliseconds, or `0` while it has none. */
    updatedAt: number;
    /** Reads the tab again. */
    onRetry: () => void;
    /** The words a tab owns when its retained data cannot refresh. */
    staleTitle?: string | undefined;
    /** What the retained-data notice calls the still-visible data. */
    staleSubject?: string | undefined;
    /** The controls held while a retained-data refresh is waiting. */
    staleConsequence?: string | undefined;
    /** Seconds until an actual scheduled retry, omitted when no retry is scheduled. */
    retryInSeconds?: number | undefined;
    /** A scope-specific label for the retained-data retry, leaving generic tabs unchanged. */
    staleRetryLabel?: string | undefined;
    /** The error state's title when a tab names what it could not load; the generic one otherwise. */
    failedTitle?: string | undefined;
    /** A scope-specific explanation for a forbidden initial read. */
    forbiddenDescription?: string | undefined;
    /** Whether a non-HTTP client error represents a forbidden response. */
    forbidden?: boolean | undefined;
    /** The tab's body, drawn once there is data to show. */
    children: Snippet;
  }

  let {
    tab,
    shape,
    pending,
    error,
    updatedAt,
    onRetry,
    staleTitle,
    staleSubject,
    staleConsequence,
    retryInSeconds,
    staleRetryLabel,
    failedTitle,
    forbiddenDescription,
    forbidden,
    children,
  }: Props = $props();

  const copy = AGENT_PAGE_COPY.tabState;
  const failed = $derived(error !== null && error !== undefined);
  const hasData = $derived(updatedAt > 0);
  const stale = $derived(failed && hasData);
  /** The status the server answered the failed read with, when it answered. */
  const status = $derived(error instanceof HttpClientError ? error.status : undefined);

  const markStale = useAgentTabStale();
  $effect(() => {
    if (!stale) return;
    return markStale(staleConsequence ?? copy.staleTitle);
  });
</script>

{#if failed && !hasData}
  <div class="ib-agent-tab-state" data-testid="agent-tab-failed">
    <ErrorState
      variant="flat"
      measure
      title={failedTitle ?? copy.failedTitle}
      description={(status === 403 || forbidden === true) && forbiddenDescription !== undefined
        ? forbiddenDescription
        : copy.failedDescription(status)}
      headingLevel={2}
      retryLabel={RETRY_LABEL}
      {...faultErrorStateAdvice(error, onRetry)}
    />
  </div>
{:else if !hasData && pending}
  <div class="ib-agent-tab-state" data-testid="agent-tab-loading">
    <Skeleton
      variant={shape === 'rows' ? 'list' : 'form'}
      rows={3}
      statusMarker="dot"
      delay={300}
      stillLoadingAfter={10_000}
      stillLoadingLabel={copy.stillLoading}
      label={copy.loading(tab)}
    />
  </div>
{:else}
  {#if stale}
    <div class="ib-agent-tab-state__stale">
      <Banner
        preset="refresh-failed"
        title={staleTitle ?? copy.staleTitle}
        subject={staleSubject ?? copy.staleSubject}
        dataUpdatedAt={updatedAt}
        retryLabel={staleRetryLabel ?? RETRY_LABEL}
        consequence={staleConsequence}
        {retryInSeconds}
        {onRetry}
        data-testid="agent-tab-stale"
      />
    </div>
  {/if}
  {@render children()}
{/if}

<style>
  .ib-agent-tab-state {
    padding-block: var(--cinder-space-4);
  }

  /* A tab can open with a notice of its own, which must not run into this one. */
  .ib-agent-tab-state__stale {
    margin-block-end: var(--cinder-space-3);
  }
</style>
