<script lang="ts">
  /**
   * `/workflows`: the workflows a person can read and act on, as Cinder's status-first two-line rows,
   * one each, by name (`lib/workflow-catalog.ts` says how the engine's types and the Bureau's files
   * are joined; `workflow-row.svelte` says a row). The header is "Workflows", its subtitle, and the
   * labelled primary New workflow. Segments (All, Paused, Problems) partition the rows, each with the
   * number of rows it shows, counted from the same rows (`workflow-presentation.ts`). A workflow that
   * cannot load follows ready files and comes before paused files, with its file and problem, so a
   * broken workflow is never silently missing, and a source that failed to load shows its category.
   *
   * The types Interborough registers itself to run agents, goals and its heartbeat are not
   * workflows a person starts, so a secondary "Internal workflows (N)" in the header, beside New
   * workflow, leads to a page of their own (`internal-workflows.svelte`). It counts them from the
   * same catalog, and it is not drawn while the list loads or when the engine holds none of them.
   *
   * With no workflow besides those the page is the one list-page empty state (`ListPageEmpty`): the
   * header stays, there is no filter row, and the state has Ask an agent (a new chat with an agent
   * that can create workflows) and a small direct file-location hint; the header's New workflow is
   * the one primary. The header
   * keeps the separate Internal workflows affordance. The frame leaves that state to this page
   * (`pageOwnsEmptyOn` in `application/views.ts`).
   */
  import {
    Button,
    DataList,
    EdgeToEdgeList,
    EmptyState,
    ErrorState,
    FilterBar,
    Link,
    PageHeader,
    StaleRegion,
    Text,
    type AppliedFilter,
    type FacetDefinition,
  } from '@lostgradient/cinder';
  import { MessageCircle, Search } from '@lucide/svelte';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { tick } from 'svelte';

  import { CONNECTION_MAX_ATTEMPTS, getConnection } from '~/src/application/connection.svelte.ts';
  import ListPageEmpty from '~/src/application/list-page-empty.svelte';
  import { CONNECTION_COPY, RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
  import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
  import { getClient } from '~/src/lib/client.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { getProviders } from '~/src/lib/host-providers.ts';
  import { newChatFromWorkflowsPath } from '~/src/lib/new-chat-address.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { fetchScheduleList } from '~/src/routes/schedules/schedule-queries.ts';
  import {
    CATALOG_STALE_TIME_MS,
    loadCatalog,
    loadCodeActivity,
  } from '~/src/lib/workflow-catalog.ts';
  import { internalWorkflowsPath, workflowNewPath } from '~/src/lib/workflow-type-paths.ts';
  import {
    inSegment,
    noMatchDescription,
    segmentCounts,
    sortListRows,
    startsOnSchedule,
    workflowListRow,
    type ListSegment,
  } from './workflow-presentation.ts';
  import WorkflowRow from './workflow-row.svelte';
  import WorkflowListLoading from './workflow-list-loading.svelte';

  const phone = $derived(phoneViewport.current);
  const client = getClient();
  const queryClient = useQueryClient();
  const connection = getConnection();
  const copy = WORKFLOW_COPY.list;

  const catalog = createQuery(
    () => ({
      queryKey: queryKeys.workflowCatalog.list(),
      queryFn: ({ signal }) => loadCatalog(client, { signal }),
      // The frame's probe loaded it a moment ago, under this key.
      staleTime: CATALOG_STALE_TIME_MS,
      // The page draws the probe's loading and its failure (`pageOwnsLoadingOn`,
      // `pageOwnsFailureOn`), so it takes the probe's answer as it is: it never retries the load it
      // shares, and a failed load is shown, not asked again behind a skeleton. Try again asks.
      retry: false,
      retryOnMount: false,
    }),
    undefined,
  );

  const rows = $derived(catalog.data ?? []);
  // A query error replaces this page only before it has ever supplied rows. Once data exists,
  // TanStack retains it, so the rows remain the truthful thing to show rather than an empty error.
  const failedFirstLoad = $derived(catalog.isError && catalog.data === undefined);
  const retryStatus = $derived(
    connection.unreachable &&
      !connection.browserOffline &&
      connection.attempt > 0 &&
      connection.retryInSeconds !== undefined
      ? `Retrying in ${connection.retryInSeconds} s (attempt ${connection.attempt} of ${CONNECTION_MAX_ATTEMPTS}).`
      : undefined,
  );

  // A full-page first-read fault is the account of an unreachable host. The shell banner describes
  // retained data, which this page deliberately does not have.
  $effect(() => {
    connection.setShownInPlace(failedFirstLoad);
    return () => connection.setShownInPlace(false);
  });
  // The types Interborough runs itself are counted for the card, and are never rows of the list.
  const engineRows = $derived(rows.filter((row) => row.engine));
  const workflows = $derived(sortListRows(rows.filter((row) => !row.engine)));
  // The types the engine counts for the list: those code registered, and the files the Bureau cannot
  // use, which it does not count itself.
  const codeNames = $derived(
    workflows
      .filter((row) => row.kind === 'code' || row.file?.state === 'invalid')
      .map((row) => row.name),
  );

  // What the engine says of those types is read apart from the list, because a count the engine
  // would not give must not hold the rows back.
  const activity = createQuery(
    () => ({
      queryKey: queryKeys.workflowCatalog.activity(codeNames),
      queryFn: () => loadCodeActivity(client, codeNames),
      enabled: catalog.isSuccess && codeNames.length > 0,
      retry: false,
    }),
    undefined,
  );

  // A schedule configured separately from a file is still a real way that workflow starts. This
  // is the schedules area's shared list read, once for the entire list rather than once per row.
  const schedules = createQuery(
    () => ({
      queryKey: queryKeys.schedules.list({}),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchScheduleList(client, {}, { signal }),
      enabled: catalog.isSuccess,
      retry: false,
    }),
    undefined,
  );

  const providers = createQuery(
    () => ({
      queryKey: queryKeys.hostProviders(),
      queryFn: ({ signal }) => getProviders({ signal }),
      enabled: catalog.isSuccess && workflows.length === 0,
      retry: false,
    }),
    undefined,
  );
  const needsProvider = $derived(
    providers.data !== undefined &&
      !providers.data.providers.some((provider) => provider.connected),
  );
  const askUnavailable = $derived(
    needsProvider
      ? copy.empty.needsProvider
      : providers.isPending
        ? copy.empty.checkingProvider
        : undefined,
  );

  // The clock the dates are counted from, read again whenever the rows or their counts are.
  const now = $derived.by(() => {
    void catalog.dataUpdatedAt;
    void activity.dataUpdatedAt;
    return Date.now();
  });

  let segment = $state<ListSegment>('all');
  let search = $state('');
  let starts = $state('');
  let loadStopped = $state(false);
  let filterBar = $state<HTMLElement>();
  const scheduledWorkflowTypes = $derived(
    new Set((schedules.data?.items ?? []).map((schedule) => schedule.workflowType)),
  );
  const started = $derived(
    starts === 'schedule'
      ? workflows.filter((row) =>
          startsOnSchedule(row, activity.data?.get(row.name), scheduledWorkflowTypes),
        )
      : workflows,
  );
  // Applied facets narrow the segment totals; text search only narrows the displayed rows.
  const counts = $derived(segmentCounts(started));
  const segments = $derived([
    { value: 'all', label: copy.segments.all, ...(loadStopped ? {} : { count: counts.all }) },
    {
      value: 'paused',
      label: copy.segments.paused,
      ...(loadStopped ? {} : { count: counts.paused }),
    },
    {
      value: 'problems',
      label: copy.segments.problems,
      ...(loadStopped ? {} : { count: counts.problems }),
    },
  ]);
  const facets = $derived<FacetDefinition[]>([
    {
      type: 'choice',
      key: 'starts',
      label: copy.startsLabel,
      multiple: false,
      options: [{ value: 'schedule', label: copy.startsOnSchedule }],
    },
  ]);
  const appliedFilters = $derived<AppliedFilter[]>(
    starts === 'schedule' ? [{ key: 'starts', value: starts, label: copy.startsLabel }] : [],
  );
  // A filtered empty result is a compact, recoverable state: its status select and the applied
  // Starts chip stay together, including on phones, so the chip's remove control is not hidden in
  // the Filter menu. Unfiltered lists retain Cinder's responsive automatic layout.
  const filterLayout = $derived(appliedFilters.length > 0 ? 'medium' : 'auto');
  const visible = $derived.by(() => {
    const query = search.trim().toLocaleLowerCase();
    return started
      .filter(
        (row) =>
          inSegment(row, segment) &&
          (query === '' ||
            row.name.toLocaleLowerCase().includes(query) ||
            row.file?.title?.toLocaleLowerCase().includes(query) === true),
      )
      .map((row) => ({
        row,
        model: workflowListRow(row, activity.data?.get(row.name), now),
      }));
  });

  const newPath = workflowNewPath();
  const internalPath = internalWorkflowsPath();
  /** The page shows its first-use empty state: the same test as the body's empty branch. */
  const showsEmpty = $derived(
    !failedFirstLoad && !loadStopped && !catalog.isPending && workflows.length === 0,
  );
  const askPath = newChatFromWorkflowsPath();
  const providersPath = '/settings/models';

  function chooseSegment(value: string): void {
    segment = value === 'paused' || value === 'problems' ? value : 'all';
  }

  function changeFacet(key: string, value: string): void {
    if (key === 'starts') starts = value === 'schedule' ? value : '';
  }

  function removeFacet(key: string): void {
    if (key === 'starts') starts = '';
  }

  /** Cancels the exact first-read query. The selected filters stay ready for retry. */
  function stopLoading(): void {
    if (!catalog.isPending || catalog.data !== undefined) return;
    loadStopped = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.workflowCatalog.list() });
  }

  function readAgain(): void {
    loadStopped = false;
    void catalog.refetch();
  }

  async function clearFilters(): Promise<void> {
    search = '';
    segment = 'all';
    starts = '';
    await tick();
    const localSearch = filterBar?.querySelector<HTMLInputElement>('input[type="search"]');
    if (localSearch) {
      localSearch.focus();
      return;
    }
    // The narrow and medium searches live in portalled popovers. Once a page-level Clear filters
    // button disappears, put focus on FilterBar's persistent local trigger instead.
    filterBar
      ?.querySelector<HTMLButtonElement>(
        '.cinder-filter-bar__menu-button, .cinder-filter-bar__search-button',
      )
      ?.focus();
  }
</script>

{#snippet askAgentIcon()}<MessageCircle aria-hidden="true" />{/snippet}

<section class="ib-workflows ib-records" aria-label={VIEW_COPY.workflows.label}>
  <!-- While the server gives no answer the shell holds every control that changes something; this
       region is how the header's "+" (and the empty state's button) join them. Rows stay live links. -->
  <StaleRegion
    stale={connection.unreachable}
    reason={CONNECTION_COPY.changesOff}
    class="ib-workflows__body"
  >
    <PageHeader
      title={VIEW_COPY.workflows.label}
      description={copy.subtitle}
      headingLevel={1}
      error={failedFirstLoad}
      {...engineRows.length > 0 && !phone ? { actions: headerActions } : {}}
      createAction={{
        label: WORKFLOW_COPY.newAction,
        href: router.href(newPath),
        ...(failedFirstLoad
          ? { inertReason: 'New workflow is off until Interborough answers.' }
          : {}),
      }}
    />

    {#if failedFirstLoad}
      <ErrorState
        title={VIEW_COPY.workflows.error.title}
        description={VIEW_COPY.workflows.error.description}
        headingLevel={2}
        retryLabel={RETRY_LABEL}
        {...retryStatus === undefined ? {} : { retryStatus }}
        {...faultErrorStateAdvice(catalog.error, () => void catalog.refetch())}
      />
    {:else if loadStopped}
      <div bind:this={filterBar}>
        <FilterBar
          aria-label={copy.segmentsLabel}
          layout={filterLayout}
          searchQuery={search}
          searchPlaceholder={copy.searchPlaceholder}
          searchAriaLabel={copy.searchLabel}
          {segments}
          segmentsLabel={copy.statusLabel}
          segmentValue={segment}
          {facets}
          {appliedFilters}
          onSegmentChange={chooseSegment}
          onFacetChange={changeFacet}
          onFilterRemove={removeFacet}
          onSearchChange={(query) => (search = query)}
        />
      </div>
      <ErrorState
        bordered
        tone="neutral"
        headingLevel={2}
        title={copy.loadStopped.title}
        description={copy.loadStopped.description}
        retryLabel={RETRY_LABEL}
        retryVariant="secondary"
        onRetry={readAgain}
      />
    {:else if catalog.isPending}
      <WorkflowListLoading
        {segments}
        segmentValue={segment}
        {facets}
        {appliedFilters}
        searchQuery={search}
        onSegmentChange={chooseSegment}
        onFacetChange={changeFacet}
        onFilterRemove={removeFacet}
        onSearchChange={(query) => (search = query)}
        onCancel={stopLoading}
      />
    {:else if workflows.length === 0}
      <!-- The header's "+" is the page's one way to make the first item, so the state has no button of its own (owner, 2026-12-15). -->
      <ListPageEmpty
        view="workflows"
        title={copy.empty.title}
        description={copy.empty.description}
        secondary={[
          {
            label: copy.empty.askAction,
            href: router.href(askPath),
            icon: askAgentIcon,
            variant: 'ghost',
            ...(askUnavailable === undefined ? {} : { inertReason: askUnavailable }),
          },
        ]}
        data-testid="workflows-empty"
      >
        {#if needsProvider}
          <Text class="ib-workflows__hint">
            {copy.empty.needsProvider}
            <Link href={router.href(providersPath)}>
              {copy.empty.connectProvider}
            </Link>
          </Text>
        {/if}
        <Text class="ib-workflows__hint" data-testid="workflows-file-hint">
          {copy.empty.fileHint}
        </Text>
        <!-- The empty state takes the page's spare height, so on a phone the internal link joins
             its details rather than sitting at the foot of the screen (owner, 2026-12-14). -->
        {#if phone && engineRows.length > 0}
          {@render internalLink()}
        {/if}
      </ListPageEmpty>
    {:else}
      <div bind:this={filterBar}>
        <FilterBar
          aria-label={copy.segmentsLabel}
          layout={filterLayout}
          searchQuery={search}
          searchPlaceholder={copy.searchPlaceholder}
          searchAriaLabel={copy.searchLabel}
          {segments}
          segmentsLabel={copy.statusLabel}
          segmentValue={segment}
          {facets}
          {appliedFilters}
          onSegmentChange={chooseSegment}
          onFacetChange={changeFacet}
          onFilterRemove={removeFacet}
          onSearchChange={(query) => (search = query)}
        />
      </div>

      {#if visible.length === 0}
        <EmptyState
          kind="filtered"
          title={copy.noMatch.title}
          description={noMatchDescription({ starts, segment, search })}
          headingLevel={2}
          clearFiltersLabel={copy.clearAction}
          onClearFilters={clearFilters}
        >
          {#snippet icon()}<Search aria-hidden="true" />{/snippet}
        </EmptyState>
      {:else}
        <EdgeToEdgeList gutter="var(--weft-outlet-gutter)" class="ib-records__bounded-list">
          <DataList
            items={visible}
            key={(item) => item.row.name}
            statusColumn
            aria-label={copy.rowsLabel}
          >
            {#snippet children(item)}
              <WorkflowRow row={item.row} model={item.model} />
            {/snippet}
          </DataList>
        </EdgeToEdgeList>
      {/if}
    {/if}

    <!-- On a phone the header has no room for a second action, so the types Interborough runs
         itself get a quiet link under the page, with a full-height touch target. -->
    {#if phone && engineRows.length > 0 && !showsEmpty}
      {@render internalLink()}
    {/if}
  </StaleRegion>
</section>

{#snippet internalLink()}
  <p class="ib-workflows__internal">
    <Link variant="more" href={router.href(internalPath)} data-testid="internal-workflows-action">
      {copy.internalAction(engineRows.length)}
    </Link>
  </p>
{/snippet}

{#snippet headerActions()}
  <!-- The types Interborough runs itself: a secondary control beside New workflow, in every state
       that has read them (owner report, 2026-11-19). -->
  <Button
    variant="secondary"
    href={router.href(internalPath)}
    data-testid="internal-workflows-action"
  >
    {copy.internalAction(engineRows.length)}
  </Button>
{/snippet}
