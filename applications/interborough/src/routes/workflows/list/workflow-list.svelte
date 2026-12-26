<script lang="ts">
  /**
   * Workflow list screen (plan §9.2 T2.1). Orchestrates the URL-backed
   * filter, the search-attribute query builder disclosure, the Live toggle,
   * pagination, and every Appendix-B state (loading/empty×2/denied/fault)
   * around the child components built for this track.
   */
  import { ChartBar, GitBranch, Plus } from '@lucide/svelte';
  import {
    Button,
    ConnectionIndicator,
    EmptyState,
    PageHeader,
    Skeleton,
    Toggle,
  } from '@lostgradient/cinder';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';

  import { getFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import type { AttributeFilter } from '~/src/lib/attribute-filters.ts';
  import { createActiveRevisionComparisons } from '~/src/lib/active-revision-comparisons.svelte.ts';
  import { getClient } from '~/src/lib/client.ts';
  import {
    parseWorkflowListFilter,
    serializeWorkflowListFilter,
    workflowListOperationInput,
    type WorkflowListQuery,
  } from '~/src/lib/filters.ts';
  import {
    WORKFLOWS_AGGREGATE_KEY_PREFIX,
    WORKFLOWS_LIST_KEY_PREFIX,
  } from '~/src/lib/live-source/cache-integration.ts';
  import { usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import { humanizeName } from '~/src/lib/plugin-presentation.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { getWorkflowFileRun, type WorkflowFileRunDetail } from '~/src/lib/workflow-files.ts';
  import { getPrincipalStore, principalQueryScope, scopeGate } from '~/src/lib/scopes.svelte.ts';
  import {
    ENGINE_RUNS_PATH,
    workflowRunsPath,
    workflowTypePath,
  } from '~/src/lib/workflow-type-paths.ts';
  import BulkSelectionBar from './bulk-selection-bar.svelte';
  import QueryBuilder from './query-builder.svelte';
  import QueryFaultBanner from './query-fault-banner.svelte';
  import WorkflowListFilters from './workflow-list-filters.svelte';
  import { WorkflowListLiveController } from './workflow-list-live.svelte.ts';
  import WorkflowListPagination, { DEFAULT_PAGE_SIZE } from './workflow-list-pagination.svelte';
  import WorkflowTable from './workflow-table.svelte';

  interface WorkflowListProps {
    /**
     * Narrows the list to one workflow type, whose runs live at their own address
     * (`/workflows/:workflow/runs`). The type is the address's, so a `type` in the query string is
     * ignored and the list offers no filter for it.
     */
    scopedType?: string | undefined;
    /** The enclosing page already owns the level-one heading. */
    headingLevel?: 1 | 2;
    /** The Health frame owns the page-level connection indicator. */
    showConnectionIndicator?: boolean;
  }

  let {
    scopedType = undefined,
    headingLevel = 1,
    showConnectionIndicator = true,
  }: WorkflowListProps = $props();

  const client = getClient();
  const principalStore = getPrincipalStore();
  const queryClient = useQueryClient();
  /** The address the list lives at, which a change of filter keeps the page on. */
  const listPath = $derived(
    scopedType === undefined ? ENGINE_RUNS_PATH : workflowRunsPath(scopedType),
  );
  // The trail names the workflow in words, as the heading does, in place of its identifier.
  usePageLabel(() => ({
    path: scopedType === undefined ? '' : workflowTypePath(scopedType),
    label: scopedType === undefined ? undefined : humanizeName(scopedType),
  }));
  const listGate = $derived(scopeGate(principalStore, ['workflows:read']));
  const bulkAdminGate = $derived(scopeGate(principalStore, ['workflows:admin']));

  const filter = $derived<WorkflowListQuery>({
    limit: DEFAULT_PAGE_SIZE,
    offset: 0,
    ...parseWorkflowListFilter(router.current.search),
    ...(scopedType === undefined ? {} : { type: scopedType }),
  });

  const hasActiveFilter = $derived(
    Boolean(
      filter.status ||
      (filter.type && scopedType === undefined) ||
      (filter.tags && filter.tags.length > 0) ||
      filter.idPrefix ||
      (filter.attributes && filter.attributes.length > 0) ||
      filter.failedStep !== undefined ||
      filter.retrying !== undefined ||
      filter.createdAt ||
      filter.updatedAt,
    ),
  );

  function navigateToFilter(next: WorkflowListQuery, resetOffset = false): void {
    const nextFilter = { ...next };
    if (resetOffset) delete nextFilter.offset;
    // The address names the type, so the query string does not.
    if (scopedType !== undefined) delete nextFilter.type;
    const params = serializeWorkflowListFilter(nextFilter);
    const query = params.toString();
    router.navigate(`${listPath}${query ? `?${query}` : ''}`, { replace: true });
  }

  const listQuery = createQuery(() => ({
    queryKey: [...queryKeys.workflows.list(filter), principalQueryScope(principalStore.principal)],
    queryFn: async () => {
      const page = await client.operations['weft.workflows.list'](
        workflowListOperationInput(filter),
      );
      return {
        ...page,
        items: page.items.map(({ tags, ...item }) => ({
          ...item,
          ...(tags === undefined ? {} : { tags: [...tags] }),
        })),
      };
    },
    placeholderData: (previous, previousQuery) =>
      JSON.stringify(previousQuery?.queryKey.at(-1)) ===
      JSON.stringify(principalQueryScope(principalStore.principal))
        ? previous
        : undefined,
    enabled: !listGate.disabled,
  }));

  const rows = $derived(listQuery.data?.items ?? []);
  const total = $derived(listQuery.data?.total ?? 0);

  // The engine list is paginated and may be filtered, so correlate Bureau provenance only for the
  // visible rows that carry its agent-run marker. This keeps the lookup bounded to the page and
  // avoids pairing rows with an independently ordered "newest runs" list.
  const agentRunIds = $derived(
    rows.filter((row) => row.tags?.includes('origin:agent-run')).map((row) => row.id),
  );
  const fileRuns = createQuery(
    () => ({
      queryKey: ['workflows', 'visible-file-origins', agentRunIds],
      queryFn: async ({ signal }) => {
        const results = await Promise.all(
          agentRunIds.map(async (id) => {
            try {
              return await getWorkflowFileRun(id, { signal });
            } catch {
              return undefined;
            }
          }),
        );
        return results.filter((run): run is WorkflowFileRunDetail => run !== undefined);
      },
      enabled: agentRunIds.length > 0,
      retry: false,
    }),
    undefined,
  );
  const workflowOrigins = $derived(
    new Map(
      (fileRuns.data ?? [])
        .filter(
          (
            run,
          ): run is WorkflowFileRunDetail & {
            origin: { kind: 'agent-run'; runId: string; agentId: string };
          } => run.origin?.kind === 'agent-run',
        )
        .map((run) => [run.id, run.origin]),
    ),
  );

  // One `weft.workflows.active.get` per DISTINCT workflow type on the page
  // (COR-15), never per row; gated on `workflows:read`, the operation's own
  // scope (`listGate` is that same scope).
  const revisionComparisons = createActiveRevisionComparisons({
    client,
    rows: () => rows,
    enabled: () => !listGate.disabled,
  });

  // --- Live toggle (plan §5.2, §9.2) ---------------------------------------
  const liveController = new WorkflowListLiveController(getFleetEventSource(), queryClient);
  $effect(() => {
    return () => liveController.dispose();
  });

  function onLiveRefresh(): void {
    liveController.refresh();
    // Fleet frames only invalidate the list query directly
    // (`WorkflowListLiveController.refresh`); the aggregate card on the
    // dashboard reads a separate cache entry this list doesn't own, so it
    // is invalidated here too rather than teaching the live controller
    // about a query key outside its own module.
    void queryClient.invalidateQueries({ queryKey: WORKFLOWS_AGGREGATE_KEY_PREFIX });
  }

  /**
   * Invalidates list + aggregate queries after a bulk action commits (plan
   * §13 T8.1) — same two keys `onLiveRefresh` above already invalidates for
   * the same reason. Also clears the row selection: after a successful
   * bulk action the previously-checked rows may no longer exist (cancel/
   * delete/purge) or no longer match the filter, so leaving them "selected"
   * (`bulk-selection-bar.svelte`'s own bar would then show a stale "N
   * selected" against a changed/empty result set) is confusing rather than
   * a convenience. Wired to `BulkActionDialog`/`BulkPurgeDialog`'s
   * `onSuccess` — fires ONLY when a commit actually succeeds, never on a
   * plain dismiss (`onClose`), so trying a different action against the
   * same selection after backing out of one dialog still works.
   */
  function onBulkActionComplete(): void {
    void queryClient.invalidateQueries({ queryKey: WORKFLOWS_LIST_KEY_PREFIX });
    void queryClient.invalidateQueries({ queryKey: WORKFLOWS_AGGREGATE_KEY_PREFIX });
    selectedIds = new Set();
  }

  // --- Query builder disclosure (plan §10.3) -------------------------------
  // Seeded once from the initial URL (`untrack` makes that explicit); the
  // user's own open/close toggle afterward should not snap shut just
  // because a later edit changes `filter.attributes.length`.
  // The conditions it holds are the search attributes and the two built-in fields (COR-2535).
  const conditionCount = $derived(
    (filter.attributes?.length ?? 0) +
      (filter.failedStep === undefined ? 0 : 1) +
      (filter.retrying === undefined ? 0 : 1),
  );
  let queryBuilderOpen = $state(untrack(() => conditionCount > 0));
  const knownAttributeKeys = $derived(Array.from(new Set(rows.flatMap((row) => row.tags ?? []))));

  function onAttributesChange(
    nextAttributes: AttributeFilter[],
    failure: { readonly failedStep?: string; readonly retrying?: boolean },
  ): void {
    const next: WorkflowListQuery = { ...filter };
    if (nextAttributes.length > 0) next.attributes = nextAttributes;
    else delete next.attributes;
    if (failure.failedStep === undefined) delete next.failedStep;
    else next.failedStep = failure.failedStep;
    if (failure.retrying === undefined) delete next.retrying;
    else next.retrying = failure.retrying;
    navigateToFilter(next, true);
  }

  // --- Bulk selection scaffold (plan §9.2: SCAFFOLD only) ------------------
  let selectedIds = $state(new Set<string>());
  $effect(() => {
    // A page/filter change invalidates any prior selection.
    void filter;
    selectedIds = new Set();
  });

  function clearFilters(): void {
    const next: WorkflowListQuery = {};
    if (filter.limit !== undefined) next.limit = filter.limit;
    navigateToFilter(next);
  }

  const deniedDescription = $derived(
    listGate.title
      ? `You don't have permission to view workflows. ${listGate.title}.`
      : "You don't have permission to view workflows.",
  );
</script>

<div class="weft-workflow-list">
  {#snippet heading()}
    {#if scopedType === undefined}
      Workflow runs
    {:else}
      Runs of {humanizeName(scopedType)}
    {/if}
  {/snippet}
  <!-- On a phone the Live updates switch is inside the Filter sheet, so a sentence says where. -->
  {#snippet snapshot()}
    {liveController.enabled
      ? 'New runs appear here as they start.'
      : 'Turn on Live updates in Filter to see new runs.'}
  {/snippet}
  {#snippet workflowLink()}
    {#if scopedType !== undefined}
      <a class="weft-workflow-list__workflow-link" href={router.href(workflowTypePath(scopedType))}
        >Open the workflow</a
      >
    {/if}
  {/snippet}
  {#snippet wideLiveSwitch()}
    {#if !phoneViewport.current && !listGate.disabled}
      <div class="weft-workflow-list__live">{@render liveToggle({ labelVisible: true })}</div>
    {/if}
  {/snippet}
  {#snippet pageActions()}
    {@render wideLiveSwitch()}
    {@render headerActions()}
  {/snippet}
  {#snippet headerActions()}
    {#if scopedType === undefined}
      <div class="weft-workflow-list__header-actions">
        <Button
          variant="secondary"
          size="sm"
          class="weft-workflow-list__header-action"
          href={router.href('/runs?view=aggregate')}
        >
          <ChartBar aria-hidden="true" size={14} />
          Aggregate view
        </Button>
        <Button
          variant="primary"
          size="sm"
          class="weft-workflow-list__header-action"
          href={router.href('/runs/new')}
        >
          <Plus aria-hidden="true" size={14} />
          Start workflow
        </Button>
      </div>
    {/if}
  {/snippet}
  {#if headingLevel === 2}
    <!-- Under a page that already has its title (Health), the section says what it is for
         assistive technology and shows the live switch and actions, with no second title. -->
    <div class="weft-workflow-list__section-intro">
      <h2 class="weft-workflow-list__section-title">{@render heading()}</h2>
      {#if phoneViewport.current}
        <p class="weft-workflow-list__snapshot">{@render snapshot()}</p>
      {:else}
        {@render wideLiveSwitch()}
      {/if}
      {@render headerActions()}
    </div>
  {:else}
    <!-- On a phone one workflow's runs need no note: its breadcrumb is the link to the workflow, and
         Filter holds Live updates (owner, 2026-12-23). -->
    <PageHeader
      title={heading}
      {headingLevel}
      {...phoneViewport.current
        ? scopedType === undefined
          ? { description: snapshot }
          : {}
        : scopedType === undefined
          ? {}
          : { description: workflowLink }}
      actions={pageActions}
    />
  {/if}

  {#if listGate.disabled}
    <EmptyState kind="first-use" title="Access restricted" description={deniedDescription}>
      {#snippet icon()}<GitBranch aria-hidden="true" size={22} />{/snippet}
    </EmptyState>
  {:else}
    <WorkflowListFilters
      {filter}
      lockType={scopedType !== undefined}
      onFilterChange={(next) => navigateToFilter(next, true)}
      {queryBuilderOpen}
      onQueryBuilderOpenChange={(open) => (queryBuilderOpen = open)}
      activeConditionCount={conditionCount}
      liveSwitch={sheetLiveSwitch}
      liveUpdatesOn={liveController.enabled}
    />

    {#if queryBuilderOpen}
      <QueryBuilder
        attributes={filter.attributes ?? []}
        failedStep={filter.failedStep}
        retrying={filter.retrying}
        {onAttributesChange}
        {knownAttributeKeys}
      />
    {/if}

    {#if liveController.newCount > 0 || rows.length !== total}
      <div class="weft-workflow-list__toolbar">
        {#if liveController.newCount > 0}
          <button type="button" class="weft-workflow-list__new-count" onclick={onLiveRefresh}>
            +{liveController.newCount} new
          </button>
        {/if}
        {#if rows.length !== total}
          <span class="weft-workflow-list__showing">
            Showing <strong>{rows.length}</strong> of {total.toLocaleString()}
          </span>
        {/if}
      </div>
    {/if}

    {#if listQuery.isPending}
      <div
        class="weft-workflow-list__skeleton"
        role="status"
        aria-busy="true"
        aria-label="Loading workflows"
      >
        <Skeleton height="2.5rem" />
        <Skeleton height="2.5rem" />
        <Skeleton height="2.5rem" />
        <Skeleton height="2.5rem" />
      </div>
    {:else if listQuery.isError}
      <QueryFaultBanner
        error={listQuery.error}
        subject="workflows"
        onRetry={() => void listQuery.refetch()}
      />
    {:else if rows.length === 0 && !hasActiveFilter}
      <!-- The header's Start workflow is the one primary, so the empty state repeats no create
           (owner, 2026-12-15). -->
      <EmptyState
        kind="first-use"
        data-list-empty="workflow-runs"
        title="No workflow runs yet"
        description="Start one from a registered type, or kick one off from your SDK."
      >
        {#snippet icon()}<GitBranch aria-hidden="true" size={22} />{/snippet}
      </EmptyState>
    {:else if rows.length === 0}
      <EmptyState
        kind="filtered"
        title="No workflow runs match"
        description="No results for the current filter set. Try widening the status or date range, or the step and retrying filters."
        onClearFilters={clearFilters}
      />
    {:else}
      <WorkflowTable
        {rows}
        oneType={scopedType !== undefined}
        {workflowOrigins}
        {...phoneViewport.current
          ? {}
          : { selectedIds, onSelectionChange: (next: Set<string>) => (selectedIds = next) }}
        revisionComparison={revisionComparisons.compare}
      />
      {#if total > (filter.limit ?? DEFAULT_PAGE_SIZE)}
        <WorkflowListPagination
          offset={filter.offset ?? 0}
          limit={filter.limit ?? DEFAULT_PAGE_SIZE}
          {total}
          onOffsetChange={(offset) => navigateToFilter({ ...filter, offset })}
          onLimitChange={(limit) => navigateToFilter({ ...filter, limit })}
        />
      {/if}
    {/if}

    <BulkSelectionBar
      {client}
      {filter}
      selectedCount={selectedIds.size}
      totalMatchingFilter={total}
      onDeselect={() => (selectedIds = new Set())}
      adminGate={bulkAdminGate}
      onActionComplete={onBulkActionComplete}
    />
  {/if}
</div>

{#snippet sheetLiveSwitch()}
  <!-- hidden-label-allowed: the Filter sheet's Live updates row names this switch above it -->
  {@render liveToggle({ labelVisible: false })}
{/snippet}

{#snippet liveToggle({ labelVisible }: { labelVisible: boolean })}
  <!-- One switch named Live updates, as the phone's Filter sheet names its row (owner decision,
       2026-12-16). The switch says whether it is on, so the indicator draws only while it is: a
       "Live off" beside an off switch would say the same fact twice. In the sheet the row already
       says Live updates, so the switch keeps the name for a screen reader and hides it. Its label is
       visible only in the header, whose buttons are small, so there it takes their height
       (COR-3171). -->
  {#if showConnectionIndicator && liveController.enabled}
    <ConnectionIndicator status={liveController.status} />
  {/if}
  <Toggle
    id="workflow-list-live-updates"
    label="Live updates"
    {labelVisible}
    {...labelVisible ? { controlHeight: 'sm' as const } : {}}
    checked={liveController.enabled}
    onCheckedChange={(next) => (next ? liveController.enable() : liveController.disable())}
  />
{/snippet}
