<script lang="ts">
  /**
   * The delivery log beside a hook's steps (design rows 84u to 84y, 85k and 86a to 86c): the heading
   * "Delivery log" with an All / Failed switch at its right, and the hook's recent deliveries, newest
   * first, as plain lines, not a table. Each line reads what the delivery is about, where it
   * stands (a status word, with the receiver's answer or the try it is on), and when, with a
   * disclosure chevron. A line opens to its cause and the facts, its tries, the payload it sent in
   * the payload inspector, and Retry delivery for one that failed. A delivery still retrying shows
   * when its next try is due with Retry now beside it, closed or open.
   *
   * The log is read again when the editor sends a test event or saves, and each time the page opens;
   * a test event is a line of its own. Its states are its own and leave the form untouched: a new
   * hook has no log yet, a slow read shows placeholders (and after ten seconds a status line with
   * Cancel), a read that failed offers Try again for the log alone. A delivery holds the payload it
   * sent, so no plugin formatter's sentence is written for it: formatters read payloads, and a
   * sentence built on an empty one would name nothing.
   */
  import {
    Button,
    Collapsible,
    EmptyState,
    ErrorState,
    Segment,
    SegmentedControl,
    Skeleton,
    StatusDot,
  } from '@lostgradient/cinder';
  import { Webhook } from '@lucide/svelte';
  import {
    createMutation,
    createQueries,
    createQuery,
    useQueryClient,
  } from '@tanstack/svelte-query';
  import { SvelteMap } from 'svelte/reactivity';

  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { showFault, showToast } from '~/src/application/toast-host.svelte';
  import {
    listHookDeliveries,
    retryHookDelivery,
    type HookDelivery,
  } from '~/src/lib/bureau-hooks.ts';
  import { getBureauReview } from '~/src/lib/bureau-reviews.ts';
  import { getTask } from '~/src/lib/bureau-tasks.ts';
  import { faultErrorStateAdvice, faultTreatment } from '~/src/lib/faults.ts';
  import { nextTryWords } from '~/src/lib/format/next-try.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { workflowTypeName } from '~/src/lib/workflow-type-name.ts';
  import { HOOKS_COPY } from './hook-copy.ts';
  import HookDeliveryDetail from './hook-delivery-detail.svelte';
  import {
    deliveryLogFailure,
    deliveryReferences,
    deliveryStamp,
    deliveryStatusWord,
    deliverySubject,
    retryKind,
  } from './hook-delivery-presentation.ts';
  import { deliveryFailed, kindsReadingAlike } from './hook-presentation.ts';
  import { reviewTitle } from '~/src/routes/reviews/review-items.ts';

  interface Props {
    /** The hook whose log this is, or `undefined` for a hook not yet saved, which has none. */
    hookId: string | undefined;
    /** The events the hook listens to, which decide when a delivery's raw kind is shown. */
    events?: readonly string[];
    /** The hook's saved name, used only to identify a review delivery beside its review title. */
    hookName?: string | null;
  }

  let { hookId, events = [], hookName = null }: Props = $props();

  /**
   * The kinds whose words another of the hook's events shares: only these show their raw kind beside
   * the words, as the event picker does (R10-23).
   */
  const alike = $derived(kindsReadingAlike(events));

  const copy = HOOKS_COPY.editor.deliveries;
  const DELIVERIES_SHOWN = 20;
  /** How long a read is let to finish before anything is drawn for it, which is Cinder's loading rule. */
  const LOADING_DELAY_MILLISECONDS = 300;
  /** How long a read runs before the placeholders say it is taking longer than usual. */
  const STILL_LOADING_MILLISECONDS = 10_000;
  const queryClient = useQueryClient();

  // hidden-label-allowed: the Delivery log heading beside the switch is the visible label of the filter
  const hiddenLabel = { labelVisible: false } as const;

  type Filter = 'all' | 'failed';
  let filter = $state<Filter>('all');

  const deliveries = createQuery(
    () => ({
      queryKey: queryKeys.hooks.deliveries(hookId ?? ''),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        listHookDeliveries(hookId ?? '', DELIVERIES_SHOWN, { signal }),
      enabled: hookId !== undefined,
      retry: false,
    }),
    undefined,
  );

  // "Cancel" in the still-loading line stopped the first read, and "Try again" reads again.
  let loadStopped = $state(false);
  const stopped = $derived(deliveries.isPending && loadStopped);
  const loading = $derived(deliveries.isPending && !loadStopped);
  /** The log holds nothing: the empty state alone stands for the section. */
  const noDeliveries = $derived(
    hookId === undefined ||
      (!deliveries.isPending &&
        !deliveries.isError &&
        (deliveries.data === undefined || deliveries.data.length === 0)),
  );
  function stopLoading(): void {
    loadStopped = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.hooks.deliveries(hookId ?? '') });
  }
  function readAgain(): void {
    loadStopped = false;
    void deliveries.refetch();
  }

  /** The moment the log was read, which "Next try in" counts from. */
  const now = $derived.by(() => {
    void deliveries.dataUpdatedAt;
    return Date.now();
  });

  const shown = $derived(
    filter === 'failed'
      ? (deliveries.data ?? []).filter((delivery) => deliveryFailed(delivery))
      : (deliveries.data ?? []),
  );

  // Hook event bodies carry durable identifiers, not display text. Read each referenced record through
  // its existing owner-checked endpoint, then leave a line on its event wording if that read is absent.
  const runIds = $derived([
    ...new Set(
      (deliveries.data ?? []).flatMap((delivery) => {
        const id = deliveryReferences(delivery).runId;
        return id === undefined ? [] : [id];
      }),
    ),
  ]);
  const reviewIds = $derived([
    ...new Set(
      (deliveries.data ?? []).flatMap((delivery) => {
        const id = deliveryReferences(delivery).reviewId;
        return id === undefined ? [] : [id];
      }),
    ),
  ]);
  const runs = createQueries(() => ({
    queries: runIds.map((runId) => ({
      queryKey: queryKeys.bureauTasks.detail(runId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getTask(runId, { signal }),
      retry: false,
    })),
  }));
  const reviews = createQueries(() => ({
    queries: reviewIds.map((reviewId) => ({
      queryKey: queryKeys.bureauReviews.detail(reviewId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getBureauReview(reviewId, { signal }),
      retry: false,
    })),
  }));
  const referenceNames = $derived.by(() => {
    const runNames = new SvelteMap<string, string>();
    runIds.forEach((runId, index) => {
      const type = runs[index]?.data?.workflow?.type;
      if (type !== undefined) runNames.set(runId, workflowTypeName(type));
    });
    const reviewNames = new SvelteMap<string, string>();
    reviewIds.forEach((reviewId, index) => {
      const review = reviews[index]?.data;
      if (review !== undefined) reviewNames.set(reviewId, reviewTitle(review));
    });
    return { runNames, reviewNames };
  });
  function namesFor(delivery: HookDelivery) {
    const references = deliveryReferences(delivery);
    const run =
      references.runId === undefined ? undefined : referenceNames.runNames.get(references.runId);
    const review =
      references.reviewId === undefined
        ? undefined
        : referenceNames.reviewNames.get(references.reviewId);
    return {
      ...(run === undefined ? {} : { run }),
      ...(review === undefined ? {} : { review }),
      ...(hookName === null ? {} : { hook: hookName }),
    };
  }
  function relatedRunFor(delivery: HookDelivery) {
    const runId = deliveryReferences(delivery).runId;
    if (runId === undefined) return undefined;
    const index = runIds.indexOf(runId);
    const run = index === -1 ? undefined : runs[index]?.data;
    if (run === undefined) return undefined;
    const step = run.failure?.step?.label;
    return {
      id: runId,
      name: workflowTypeName(run.workflow?.type ?? 'agentRun'),
      ...(step === undefined ? {} : { step }),
      ...(run.statusMessage === undefined || run.statusMessage === null
        ? {}
        : { error: run.statusMessage }),
    };
  }

  const retrying = createMutation(() => ({
    mutationFn: (delivery: HookDelivery): Promise<HookDelivery> => {
      if (hookId === undefined)
        throw new Error('A hook that is not saved has no delivery to retry.');
      return retryHookDelivery(hookId, delivery.id);
    },
    onSuccess: (sent) => {
      showToast(
        sent.status === 'delivered'
          ? copy.retried.delivered
          : sent.status === 'pending'
            ? copy.retried.waiting
            : copy.retried.failed,
        { variant: sent.status === 'delivered' ? 'success' : 'info' },
      );
    },
    onError: (error: unknown) => {
      const treatment = faultTreatment(error);
      showFault({ ...treatment, message: `${copy.retryFailed}. ${treatment.message}` });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['hooks'] }),
  }));
</script>

<section
  class="ib-hook-deliveries"
  aria-labelledby={noDeliveries ? undefined : 'ib-hook-deliveries-heading'}
  aria-label={noDeliveries ? copy.heading : undefined}
  data-testid="hook-deliveries"
>
  <!-- With no delivery the empty state stands alone: no "Deliveries" heading above it saying the
  same thing (owner report, 2026-11-19). -->
  {#if !noDeliveries}
    <div class="ib-hook-deliveries__top">
      <h2 id="ib-hook-deliveries-heading" class="ib-hook-deliveries__heading">{copy.heading}</h2>
      {#if deliveries.isSuccess && deliveries.data.length > 0}
        <SegmentedControl
          id="ib-hook-deliveries-filter"
          label={copy.filterLabel}
          {...hiddenLabel}
          size="sm"
          value={filter}
          onValueChange={(next: Filter) => (filter = next)}
        >
          <Segment value="all">{copy.all}</Segment>
          <Segment value="failed">{copy.failed}</Segment>
        </SegmentedControl>
      {/if}
    </div>
  {/if}

  {#if hookId === undefined}
    <EmptyState
      kind="first-use"
      title={copy.none.title}
      description={copy.none.description}
      headingLevel={2}
    >
      {#snippet icon()}<Webhook aria-hidden="true" />{/snippet}
    </EmptyState>
  {:else if loading}
    <div data-testid="hook-deliveries-loading">
      <Skeleton
        lines={3}
        delay={LOADING_DELAY_MILLISECONDS}
        stillLoadingAfter={STILL_LOADING_MILLISECONDS}
        stillLoadingLabel={copy.stillLoading}
        label={copy.loadingLabel}
        onCancel={stopLoading}
      />
    </div>
  {:else if stopped}
    <ErrorState
      tone="neutral"
      title={copy.stopped.title}
      description={copy.stopped.description}
      headingLevel={3}
      retryLabel={RETRY_LABEL}
      retryVariant="secondary"
      onRetry={readAgain}
    />
  {:else if deliveries.isError}
    <ErrorState
      title={copy.loadFailed.title}
      description={deliveryLogFailure(deliveries.error)}
      headingLevel={3}
      retryLabel={RETRY_LABEL}
      {...faultErrorStateAdvice(deliveries.error, readAgain)}
    />
  {:else if deliveries.data === undefined || deliveries.data.length === 0}
    <EmptyState
      kind="first-use"
      title={copy.none.title}
      description={copy.none.description}
      headingLevel={2}
    >
      {#snippet icon()}<Webhook aria-hidden="true" />{/snippet}
    </EmptyState>
  {:else if shown.length === 0}
    <EmptyState
      kind="done"
      title={copy.noneFailed.title}
      description={copy.noneFailed.description}
      headingLevel={3}
    />
  {:else}
    <ul class="ib-hook-deliveries__list" data-testid="hook-delivery-list">
      {#each shown as delivery (delivery.id)}
        <li
          class="ib-hook-deliveries__item"
          data-delivery={delivery.id}
          data-status={delivery.status}
        >
          <Collapsible lazy variant="flat" chevron="end">
            {#snippet trigger()}
              <span class="ib-hook-deliveries__line">
                <span class="ib-hook-deliveries__subject"
                  >{deliverySubject(delivery, namesFor(delivery))}</span
                >
                {#if !delivery.test && alike.has(delivery.kind)}
                  <code class="ib-hook-deliveries__kind" data-testid="event-kind"
                    >{delivery.kind}</code
                  >
                {/if}
                <StatusDot
                  word={deliveryStatusWord(delivery)}
                  size="sm"
                  wordTone={delivery.test ? 'status' : 'muted'}
                  data-status-word={delivery.status}
                />
                <span class="ib-hook-deliveries__muted">{deliveryStamp(delivery.updatedAt)}</span>
              </span>
            {/snippet}
            <HookDeliveryDetail
              {delivery}
              {alike}
              names={namesFor(delivery)}
              relatedRun={relatedRunFor(delivery)}
              retrying={retrying.isPending}
              onRetry={() => retrying.mutate(delivery)}
            />
          </Collapsible>
          {#if retryKind(delivery) === 'retry-now' && delivery.nextAttemptAt !== null}
            <p class="ib-hook-deliveries__soon" data-testid="hook-delivery-next-try">
              <span class="ib-hook-deliveries__muted"
                >{copy.nextTry(nextTryWords(delivery.nextAttemptAt, now))}</span
              >
              <Button
                variant="secondary"
                size="sm"
                data-changes
                disabled={retrying.isPending}
                onclick={() => retrying.mutate(delivery)}
                label={copy.retryNow}
              />
            </p>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .ib-hook-deliveries {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-width: 0;
  }

  .ib-hook-deliveries__top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
  }

  .ib-hook-deliveries__heading {
    margin: 0;
    font-size: var(--cinder-text-md);
    font-weight: 600;
  }

  .ib-hook-deliveries__list {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .ib-hook-deliveries__item {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* One line: what the delivery is about, its word, and its time. The chevron is the disclosure's own. */
  .ib-hook-deliveries__line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-1) var(--cinder-space-3);
    min-width: 0;
  }

  .ib-hook-deliveries__subject {
    font-weight: 600;
  }

  .ib-hook-deliveries__muted {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-hook-deliveries__kind {
    font-family: var(--cinder-font-mono);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-hook-deliveries__soon {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-2);
    margin: 0;
  }
</style>
