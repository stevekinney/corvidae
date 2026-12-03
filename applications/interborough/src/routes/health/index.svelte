<script lang="ts">
  /**
   * Health (`/health`), the Overview tab: what is wrong and what just happened. The counts that are
   * not zero (none on a healthy page, `lib/worth-showing.ts`), then Needs attention, the system problems that need a person now (the page's status, so no banner
   * sits above it), Recent activity under it, and three metric cards beside them; Advanced at the
   * foot holds the diagnostics (metrics, alerts and checks). The Health frame (`health-frame.svelte`)
   * carries the heading, the storage line, the Live indicator and the tabs. After the first
   * attention read, each band reads on its own, so one that fails shows its own state and the rest
   * stay; before then, that source of truth failing replaces the untrustworthy Overview body.
   */
  import { ErrorState } from '@lostgradient/cinder';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';

  import { getConnection } from '~/src/application/connection.svelte.ts';
  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { getClient } from '~/src/lib/client.ts';
  import { useFleetEventsLive } from '~/src/application/live-polling.svelte.ts';
  import { HEALTH_RUNNING_RUNS_KEY } from '~/src/lib/live-source/cache-integration.ts';
  import { readAttention } from '~/src/lib/bureau-attention.ts';
  import { createBureauClient } from '~/src/lib/bureau-api.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { getPrincipalStore, isForbidden, principalQueryScope } from '~/src/lib/scopes.svelte.ts';
  import { waitingReviewsQuery } from '~/src/routes/reviews/reviews-data.ts';
  import { aggregateInputFor, failedRecentlyFilter } from './health-counts.ts';
  import { parseWorkflowAggregateResult } from './aggregate-output.ts';
  import AdvancedDiagnostics from './advanced-diagnostics.svelte';
  import { attentionRows } from './attention-rows.ts';
  import { healthAttentionAccess } from './health-attention-access.svelte.ts';
  import HealthCountsRow from './health-counts-row.svelte';
  import HealthFrame from './health-frame.svelte';
  import { HEALTH_COUNTS_COPY as counts, HEALTH_OVERVIEW_COPY as copy } from './health-copy.ts';
  import {
    medianFinish,
    type HealthCount,
    OVERVIEW_WINDOW_MS,
    parseRunPage,
    readEveryRun,
    runningNow,
    startedSummary,
    waitingCaption,
    waitingRuns,
  } from './health-overview-data.ts';
  import MetricCards from './metric-cards.svelte';
  import NeedsAttention from './needs-attention.svelte';
  import RecentActivity from './recent-activity.svelte';
  import { loadRecentActivity } from './recent-activity-data.ts';
  import { latestStorageBytes } from '~/src/routes/storage/storage-size.ts';
  import { useStorageSizes } from './storage-sizes.svelte.ts';

  /** How long a first read is let to finish before anything is drawn for it (the loading rule). */
  const LOADING_DELAY_MILLISECONDS = 300;

  const client = getClient();
  const bureau = createBureauClient({ baseUrl: '' });
  const connection = getConnection();
  const principalStore = getPrincipalStore();
  const attentionAccess = healthAttentionAccess(useQueryClient());
  const queryScope = $derived(JSON.stringify(principalQueryScope(principalStore.principal)));
  const canReadRuns = $derived(principalStore.hasScope('workflows:read'));
  const fleetLive = useFleetEventsLive();

  /** The clock the windows are cut from, moved a minute at a time so a query and its window agree. */
  let now = $state(Math.floor(Date.now() / 60_000) * 60_000);
  $effect(() => {
    // poll-reason: clock
    const timer = setInterval(() => {
      now = Math.floor(Date.now() / 60_000) * 60_000;
    }, 60_000);
    return () => clearInterval(timer);
  });

  const attention = createQuery(() => ({
    queryKey: [...queryKeys.bureauAttention.list(), queryScope],
    queryFn: ({ signal }) => readAttention({ signal }),
    // poll-reason: timer
    refetchInterval: 30_000,
    retry: false,
  }));
  const attentionForbidden = $derived(attention.isError && isForbidden(attention.error));
  $effect(() => attentionAccess.observe(queryScope, attentionForbidden, attention.isSuccess));
  // The attention read is the Overview's source of truth for its body. Until it has supplied any
  // data, a failure means Health has no trustworthy content to retain; show the page-level error
  // rather than an inline card that implies the rest of the overview is current. A refusal remains
  // the established partial-access state, and a later failed refresh retains `attention.data`.
  const failedFirstRead = $derived(
    attention.isError && attention.data === undefined && !attentionForbidden,
  );

  // The full first-read state is the only account of an unreachable Health overview. The shell
  // banner describes stale data, which this branch deliberately has none of. This matches the
  // first-load ownership used by Home: the state is released as this route leaves.
  $effect(() => {
    connection.setShownInPlace(failedFirstRead);
    return () => connection.setShownInPlace(false);
  });

  const waiting = waitingReviewsQuery();
  const waitingForbidden = $derived(waiting.isError && isForbidden(waiting.error));
  let waitingDenied = $state(false);
  $effect(() => {
    if (waitingForbidden) waitingDenied = true;
    else if (waitingDenied && waiting.isSuccess) waitingDenied = false;
  });
  const queryWaitingByRun = $derived(waitingRuns(waiting.data ?? []));

  const runningRuns = createQuery(() => ({
    queryKey: [...HEALTH_RUNNING_RUNS_KEY, queryScope],
    queryFn: () =>
      readEveryRun((page) =>
        client.operations['weft.workflows.list']({ status: 'running', ...page }),
      ),
    enabled: canReadRuns,
    // poll-reason: fallback
    refetchInterval: fleetLive() ? false : 15_000,
    retry: false,
  }));
  const startedRuns = createQuery(() => ({
    queryKey: ['health', 'runs', 'started', now, queryScope],
    queryFn: () =>
      readEveryRun((page) =>
        client.operations['weft.workflows.list']({
          createdAt: { gte: now - OVERVIEW_WINDOW_MS },
          ...page,
        }),
      ),
    // The window moves a minute at a time and so does the key; the figures stay until the next ones arrive.
    placeholderData: (previous) => previous,
    enabled: canReadRuns,
    // poll-reason: timer
    refetchInterval: 15_000,
    retry: false,
  }));
  const previousRuns = createQuery(() => ({
    queryKey: ['health', 'runs', 'previous', now, queryScope],
    // Only how many started is read, which the engine's total says whatever the page size.
    queryFn: async () =>
      parseRunPage(
        await client.operations['weft.workflows.list']({
          createdAt: { gte: now - 2 * OVERVIEW_WINDOW_MS, lt: now - OVERVIEW_WINDOW_MS },
          limit: 1,
        }),
      ).total,
    placeholderData: (previous) => previous,
    enabled: canReadRuns,
    // poll-reason: timer
    refetchInterval: 60_000,
    retry: false,
  }));
  const failedFilter = $derived(failedRecentlyFilter(now));
  const failedRuns = createQuery(() => ({
    queryKey: [...queryKeys.workflows.aggregate('status', failedFilter), queryScope],
    queryFn: async () =>
      parseWorkflowAggregateResult(
        await client.operations['weft.workflows.aggregate'](aggregateInputFor(failedFilter)),
      ),
    enabled: canReadRuns,
    retry: false,
  }));
  const runningForbidden = $derived(runningRuns.isError && isForbidden(runningRuns.error));
  const startedForbidden = $derived(startedRuns.isError && isForbidden(startedRuns.error));
  const previousForbidden = $derived(previousRuns.isError && isForbidden(previousRuns.error));
  const failedForbidden = $derived(failedRuns.isError && isForbidden(failedRuns.error));
  const activityAttention = $derived(attentionAccess.denied ? [] : (attention.data?.items ?? []));
  const activityWaiting = $derived(waitingDenied ? waitingRuns([]) : queryWaitingByRun);

  const activity = createQuery(() => ({
    queryKey: [
      'health',
      'activity',
      attention.dataUpdatedAt,
      [...activityWaiting]
        .map(([run, kind]) => `${run}:${kind}`)
        .toSorted()
        .join(','),
      attentionAccess.denied,
      waitingDenied,
      queryScope,
    ],
    queryFn: ({ signal }) =>
      loadRecentActivity({
        client: bureau,
        attention: activityAttention,
        waitingRuns: activityWaiting,
        now: Date.now(),
        signal,
      }),
    enabled: !attention.isPending && !waiting.isPending,
    // poll-reason: timer
    refetchInterval: 30_000,
    retry: false,
  }));
  const activityForbidden = $derived(activity.isError && isForbidden(activity.error));

  const sizes = useStorageSizes();

  // TanStack keeps a query's last successful data through one refresh, but the rolling Overview
  // windows replace query keys. Keep each last good value while the connection monitor says the
  // host is down, without allowing a later transport fault to reveal a value access already denied.
  let retainedAttention = $state<typeof attention.data>(undefined);
  let retainedWaiting = $state<typeof waiting.data>(undefined);
  let retainedRunning = $state<typeof runningRuns.data>(undefined);
  let retainedStarted = $state<typeof startedRuns.data>(undefined);
  let retainedPrevious = $state<typeof previousRuns.data>(undefined);
  let retainedFailed = $state<typeof failedRuns.data>(undefined);
  let retainedActivity = $state<typeof activity.data>(undefined);
  let retainedScope = $state<string | undefined>(undefined);
  let runningDenied = $state(false);
  let startedDenied = $state(false);
  let previousDenied = $state(false);
  let failedDenied = $state(false);
  let activityDenied = $state(false);
  $effect(() => {
    if (retainedScope === queryScope) return;
    retainedScope = queryScope;
    retainedAttention = undefined;
    retainedWaiting = undefined;
    retainedRunning = undefined;
    retainedStarted = undefined;
    retainedPrevious = undefined;
    retainedFailed = undefined;
    retainedActivity = undefined;
    waitingDenied = false;
    runningDenied = false;
    startedDenied = false;
    previousDenied = false;
    failedDenied = false;
    activityDenied = false;
  });
  $effect(() => {
    if (runningForbidden) runningDenied = true;
    else if (runningDenied && runningRuns.isSuccess) runningDenied = false;
    if (startedForbidden) startedDenied = true;
    else if (startedDenied && startedRuns.isSuccess) startedDenied = false;
    if (previousForbidden) previousDenied = true;
    else if (previousDenied && previousRuns.isSuccess) previousDenied = false;
    if (failedForbidden) failedDenied = true;
    else if (failedDenied && failedRuns.isSuccess) failedDenied = false;
    if (activityForbidden) activityDenied = true;
    else if (activityDenied && activity.isSuccess) activityDenied = false;
  });
  $effect(() => {
    if (attention.data !== undefined) retainedAttention = attention.data;
    if (waiting.data !== undefined) retainedWaiting = waiting.data;
    if (!canReadRuns) {
      retainedRunning = undefined;
      retainedStarted = undefined;
      retainedPrevious = undefined;
      retainedFailed = undefined;
      return;
    }
    if (runningRuns.data !== undefined) retainedRunning = runningRuns.data;
    if (startedRuns.data !== undefined) retainedStarted = startedRuns.data;
    if (previousRuns.data !== undefined) retainedPrevious = previousRuns.data;
    if (failedRuns.data !== undefined) retainedFailed = failedRuns.data;
  });
  $effect(() => {
    if (!attentionAccess.denied && !waitingDenied && activity.data !== undefined) {
      retainedActivity = activity.data;
    }
  });
  $effect(() => {
    if (attentionAccess.denied || waitingDenied) retainedActivity = undefined;
  });
  const attentionData = $derived(
    attentionAccess.denied
      ? undefined
      : connection.unreachable && retainedScope === queryScope
        ? (attention.data ?? retainedAttention)
        : attention.data,
  );
  const waitingData = $derived(
    waitingDenied
      ? undefined
      : connection.unreachable && retainedScope === queryScope
        ? (waiting.data ?? retainedWaiting)
        : waiting.data,
  );
  const runningData = $derived(
    !canReadRuns || runningDenied
      ? undefined
      : connection.unreachable && retainedScope === queryScope
        ? (runningRuns.data ?? retainedRunning)
        : runningRuns.data,
  );
  const startedData = $derived(
    !canReadRuns || startedDenied
      ? undefined
      : connection.unreachable && retainedScope === queryScope
        ? (startedRuns.data ?? retainedStarted)
        : startedRuns.data,
  );
  const previousData = $derived(
    !canReadRuns || previousDenied
      ? undefined
      : connection.unreachable && retainedScope === queryScope
        ? (previousRuns.data ?? retainedPrevious)
        : previousRuns.data,
  );
  const failedData = $derived(
    !canReadRuns || failedDenied
      ? undefined
      : connection.unreachable && retainedScope === queryScope
        ? (failedRuns.data ?? retainedFailed)
        : failedRuns.data,
  );
  const activityData = $derived(
    activityDenied
      ? undefined
      : connection.unreachable &&
          retainedScope === queryScope &&
          !attentionAccess.denied &&
          !waitingDenied
        ? (activity.data ?? retainedActivity)
        : activity.data,
  );
  const waitingByRun = $derived(waitingRuns(waitingData ?? []));

  const rows = $derived(
    attentionData === undefined ? undefined : attentionRows(attentionData.items),
  );
  const storageAlert = $derived(
    attentionData?.items.find((item) => item.kind === 'alert' && item.metric === 'storage.size'),
  );
  const storageBytes = $derived(
    latestStorageBytes({
      samples: sizes.samples(),
      alertBytes: storageAlert?.kind === 'alert' ? storageAlert.currentValue : undefined,
      hostBytes: undefined,
    }),
  );

  const started = $derived.by(() => {
    if (!canReadRuns || (startedRuns.isError && startedData === undefined)) return null;
    if (startedData === undefined) return undefined;
    return startedSummary(startedData, waitingByRun, previousData);
  });
  const finish = $derived.by(() => {
    if (!canReadRuns || (startedRuns.isError && startedData === undefined)) return null;
    if (startedData === undefined) return undefined;
    return medianFinish(startedData, waitingByRun) ?? 'none';
  });

  const missedItems = $derived(
    (attentionData?.items ?? []).flatMap((item) => (item.kind === 'missed-runs' ? [item] : [])),
  );

  const runningCount = $derived<HealthCount>({
    value:
      !canReadRuns || (runningRuns.isError && runningData === undefined)
        ? null
        : runningData === undefined
          ? undefined
          : runningNow(runningData, waitingByRun),
    caption: counts.running(runningData === undefined ? 0 : runningNow(runningData, waitingByRun)),
    bad: false,
  });
  const needsYouCount = $derived<HealthCount>({
    value:
      waiting.isError && waitingData === undefined
        ? null
        : waitingData === undefined
          ? undefined
          : waitingData.length,
    caption: waitingCaption(waitingData ?? []),
    bad: true,
  });
  const failedCount = $derived<HealthCount>({
    value:
      !canReadRuns || (failedRuns.isError && failedData === undefined)
        ? null
        : failedData === undefined
          ? undefined
          : failedData.total,
    caption: counts.failed(failedData?.total ?? 0),
    bad: true,
  });
  const missedCount = $derived<HealthCount>({
    value:
      attention.isError && attentionData === undefined
        ? null
        : attentionData === undefined
          ? undefined
          : missedItems.reduce((sum, item) => sum + item.count, 0),
    caption:
      missedItems.length === 0
        ? counts.everyRunStarted
        : counts.missedFrom(
            missedItems.map((item) => item.scheduleName ?? 'a schedule').join(', '),
          ),
    bad: true,
  });

  /**
   * Whether the page is still waiting for its first answers (rows 76w and 76x): the list of what
   * needs attention, or any of the four counts. Nothing but the frame is drawn for the first
   * 300 ms, so a read that is quick never flashes a placeholder; after that the page keeps its
   * layout and shows placeholders where figures and rows will be. It is a first-load state only:
   * once everything has answered, a later read never brings the placeholders back.
   */
  const firstReadPending = $derived(
    (attention.data === undefined && !attention.isError) ||
      [runningCount, needsYouCount, failedCount, missedCount].some(
        (count) => count.value === undefined,
      ),
  );
  let settled = $state(false);
  $effect(() => {
    if (!firstReadPending) settled = true;
  });
  const loading = $derived(firstReadPending && !settled);

  let revealed = $state(false);
  $effect(() => {
    // poll-reason: timer
    const timer = setTimeout(() => {
      revealed = true;
    }, LOADING_DELAY_MILLISECONDS);
    return () => clearTimeout(timer);
  });
</script>

<HealthFrame
  active="overview"
  live={!loading && !failedFirstRead}
  showConnectionBanner={!failedFirstRead && attentionData !== undefined}
>
  {#if failedFirstRead}
    <ErrorState
      headingLevel={2}
      title={copy.failed.title}
      description={copy.failed.description}
      retryLabel={RETRY_LABEL}
      onRetry={() => void attention.refetch()}
    />
  {:else if !loading || revealed}
    <div class="ib-health-overview">
      <HealthCountsRow
        running={runningCount}
        needsYou={needsYouCount}
        failed={failedCount}
        missed={missedCount}
      />

      <div class="ib-health-overview__grid">
        <div class="ib-health-overview__attention">
          <NeedsAttention
            {rows}
            failed={attention.isError && attentionData === undefined && !attentionAccess.denied}
            forbidden={attentionAccess.denied}
            onRetry={() => void attention.refetch()}
          />
        </div>
        <div class="ib-health-overview__metrics">
          <MetricCards {storageBytes} samples={sizes.samples()} {started} {finish} {loading} />
        </div>
        {#if !loading}
          <div class="ib-health-overview__activity">
            <RecentActivity
              lines={activityData?.lines}
              total={activityData?.total}
              failed={activity.isError && activityData === undefined}
              onRetry={() => void activity.refetch()}
            />
          </div>
        {/if}
      </div>

      {#if !loading}
        <AdvancedDiagnostics attention={attentionData} />
      {/if}
    </div>
  {/if}
</HealthFrame>

<style>
  .ib-health-overview {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-5);
    min-width: 0;
    container-type: inline-size;
  }

  @media (min-width: 90rem) {
    .ib-health-overview {
      max-inline-size: var(--cinder-content-width);
    }
  }

  /* Needs attention and Recent activity share the wide column, the metric cards the narrow one
   * beside them. Narrower than 56rem the cards sit under Needs attention and Recent activity
   * follows. */
  .ib-health-overview__grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      'attention'
      'metrics'
      'activity';
    gap: var(--cinder-space-5);
    align-items: start;
  }

  @container (min-width: 56rem) {
    .ib-health-overview__grid {
      grid-template-columns: minmax(0, 1fr) minmax(16rem, 22rem);
      grid-template-areas:
        'attention metrics'
        'activity metrics';
    }
  }

  .ib-health-overview__attention {
    grid-area: attention;
    min-width: 0;
  }

  .ib-health-overview__metrics {
    grid-area: metrics;
    min-width: 0;
    container-type: inline-size;
  }

  .ib-health-overview__activity {
    grid-area: activity;
    min-width: 0;
  }
</style>
