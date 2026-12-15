<script lang="ts">
  /**
   * `/hooks`: the caller's hooks as Cinder's status-first two-line rows (`hook-rows.svelte`): a
   * status word beside the hook's name and when it last delivered, the hook as a sentence on line
   * two ("When a run fails, send a webhook to events.pagerduty.com"), and an On switch at the end.
   * One filter row has a search over the sentences, an event filter, an agent filter and the count.
   * The header's "+" makes a hook.
   *
   * The list carries each hook's newest delivery, so every hook sorts by it, a failing one first. A
   * home that keeps hooks off says so in place of the page (`hooks-unavailable.svelte`).
   *
   * The page keeps its header in every state, so it draws its own (`ownsStates` in `application/views.ts`):
   * nothing yet is an empty state that is the page, with no filter row and the one primary "New
   * hook"; filters that match nothing keep the filter row over a "Clear filters" state; a read in
   * progress shows placeholders after 300 ms, and after 10 s a status line with Cancel; a read that
   * failed with nothing to show is a full error state with the header's "+" inert; and one that
   * failed over hooks already on screen leaves them in place under the shared refresh-failed banner,
   * with filters and links live and every control that changes something (the "+", New hook and each
   * row's switch) held, described by why (`StaleRegion`). The frame still says whether the caller
   * may see the view at all.
   */
  import {
    Banner,
    Button,
    EdgeToEdgeList,
    EmptyState,
    ErrorState,
    FilterBar,
    PageHeader,
    Skeleton,
    StaleRegion,
  } from '@lostgradient/cinder';
  import { Search } from '@lucide/svelte';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';

  import { getConnection } from '~/src/application/connection.svelte.ts';
  import ListPageEmpty from '~/src/application/list-page-empty.svelte';
  import { CONNECTION_COPY, RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
  import { listHooks } from '~/src/lib/bureau-hooks.ts';
  import { classifyFault, faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { getPlugins } from '~/src/lib/host-plugins.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { HOOKS_COPY } from './hook-copy.ts';
  import {
    eventChosenLabel,
    eventKindOf,
    hookListFailure,
    hookMatches,
    pluginEventOf,
  } from './hook-presentation.ts';
  import HookRows from './hook-rows.svelte';
  import { pluginTitleOf } from './hook-standing.ts';
  import HooksUnavailable from './hooks-unavailable.svelte';

  const NEW_HOOK_PATH = '/hooks/new';
  /** How long a read is let to finish before anything is drawn for it, which is Cinder's loading rule. */
  const LOADING_DELAY_MILLISECONDS = 300;
  /** How long a read runs before the placeholders say it is taking longer than usual. */
  const STILL_LOADING_MILLISECONDS = 10_000;

  const copy = HOOKS_COPY.list;
  const queryClient = useQueryClient();
  const connection = getConnection();

  const hooks = createQuery(
    () => ({
      queryKey: queryKeys.hooks.list(),
      queryFn: ({ signal }: { signal: AbortSignal }) => listHooks(undefined, { signal }),
      retry: false,
    }),
    undefined,
  );
  const rows = $derived(hooks.data ?? []);
  const unavailable = $derived(
    hooks.isError && classifyFault(hooks.error)?.kind === 'not-supported',
  );

  // A read that failed with nothing to show is the page's error; one that failed over hooks already
  // read leaves them in place under the refresh-failed banner. A server that gives no answer at all
  // is the shell's to say, in its own banner, so the page adds none.
  const failedFirstLoad = $derived(hooks.isError && hooks.data === undefined);
  const refreshFailed = $derived(
    hooks.isError && hooks.data !== undefined && !connection.unreachable,
  );
  // "Cancel" in the still-loading line stopped the first read, and "Try again" reads again.
  let loadStopped = $state(false);
  const stopped = $derived(hooks.isPending && loadStopped);
  const loading = $derived(hooks.isPending && !loadStopped);
  const nothingYet = $derived(!hooks.isPending && !hooks.isError && rows.length === 0);

  function stopLoading(): void {
    loadStopped = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.hooks.list() });
  }

  function readAgain(): void {
    loadStopped = false;
    void hooks.refetch();
  }

  /** Reads the list again, and the frame's own probe of it, so what the frame says follows. */
  function retry(): void {
    void hooks.refetch();
    void queryClient.refetchQueries({ queryKey: queryKeys.view('hooks', null) });
  }

  const search = $derived(router.current.search.get('q') ?? '');
  const eventFilter = $derived(router.current.search.get('event') ?? undefined);
  const agentFilter = $derived(router.current.search.get('agent') ?? undefined);

  // The plugins' titles, read only when a hook lists a plugin's event kind: the event filter and the
  // search name that plugin by its title, as the rows do (COR-2226, rows R3 and R10). The rows read
  // the same query.
  const listsPluginEvent = $derived(
    rows.some((hook) => hook.events.some((entry) => pluginEventOf(entry) !== undefined)),
  );
  const plugins = createQuery(
    () => ({
      queryKey: queryKeys.hostPlugins(),
      queryFn: ({ signal }: { signal: AbortSignal }) => getPlugins({ signal }),
      enabled: listsPluginEvent,
      retry: false,
    }),
    undefined,
  );
  const titleOf = (plugin: string): string => pluginTitleOf(plugin, plugins.data?.plugins);

  const visible = $derived(
    rows.filter(
      (hook) =>
        hookMatches(hook, search, titleOf) &&
        // A plugin kind filters by its kind, whatever version a hook pinned it to (COR-2226).
        (eventFilter === undefined ||
          hook.events.some((entry) => eventKindOf(entry) === eventFilter)) &&
        (agentFilter === undefined ||
          (hook.scope?.kind === 'agent' && hook.scope.id === agentFilter)),
    ),
  );

  const eventKinds = $derived(
    [
      ...new Set([
        ...rows.flatMap((hook) => hook.events.map(eventKindOf)),
        ...(eventFilter ? [eventFilter] : []),
      ]),
    ].toSorted(),
  );
  const agentNames = $derived(
    [
      ...new Set([
        ...rows.flatMap((hook) => (hook.scope?.kind === 'agent' ? [hook.scope.id] : [])),
        ...(agentFilter ? [agentFilter] : []),
      ]),
    ].toSorted(),
  );
  const facets = $derived([
    {
      type: 'select' as const,
      key: 'event',
      label: HOOKS_COPY.eventFilter,
      placeholder: HOOKS_COPY.anyEvent,
      options: eventKinds.map((kind) => ({ value: kind, label: eventChosenLabel(kind, titleOf) })),
    },
    {
      type: 'select' as const,
      key: 'agent',
      label: HOOKS_COPY.agentFilter,
      placeholder: HOOKS_COPY.anyAgent,
      options: agentNames.map((name) => ({ value: name, label: name })),
    },
  ]);
  const appliedFilters = $derived([
    ...(eventFilter === undefined
      ? []
      : [{ key: 'event', value: eventFilter, label: HOOKS_COPY.eventFilter }]),
    ...(agentFilter === undefined
      ? []
      : [{ key: 'agent', value: agentFilter, label: HOOKS_COPY.agentFilter }]),
  ]);

  function setParameter(key: string, value: string): void {
    const params = new URLSearchParams(router.current.search);
    if (value === '') params.delete(key);
    else params.set(key, value);
    const query = params.toString();
    router.navigate(`/hooks${query === '' ? '' : `?${query}`}`, { replace: true });
  }

  function clearFilters(): void {
    router.navigate('/hooks', { replace: true });
  }

  /** The words of a held control: the connection's when the server does not answer, else the list's. */
  const heldReason = $derived(
    connection.unreachable ? CONNECTION_COPY.changesOff : copy.refreshOff,
  );
</script>

{#if unavailable}
  <HooksUnavailable />
{:else}
  <section class="ib-hooks ib-records" aria-label={VIEW_COPY.hooks.label} data-page="hooks">
    <!-- While the list on screen is old, the controls that change something are held, each described
         by why; the hooks keep full contrast, and filters, search, rows and links stay live. -->
    <StaleRegion stale={connection.unreachable || refreshFailed} reason={heldReason}>
      <PageHeader
        title={VIEW_COPY.hooks.label}
        description={nothingYet ? copy.subtitleShort : copy.subtitle}
        narrowActions="beside-status"
        headingLevel={1}
        error={failedFirstLoad}
        createAction={{
          label: HOOKS_COPY.newAction,
          onclick: () => router.navigate(NEW_HOOK_PATH),
          ...(failedFirstLoad ? { inertReason: copy.newActionOffReason } : {}),
        }}
      />

      {#if refreshFailed}
        <Banner preset="refresh-failed" dataUpdatedAt={hooks.dataUpdatedAt} onRetry={retry} />
      {/if}

      {#if failedFirstLoad}
        <ErrorState
          bordered
          title={copy.loadFailed.title}
          description={hookListFailure(hooks.error)}
          headingLevel={2}
          retryLabel={RETRY_LABEL}
          {...faultErrorStateAdvice(hooks.error, retry)}
        >
          {#snippet secondaryAction()}
            <Button
              variant="secondary"
              href={router.href(copy.loadFailed.openHealthPath)}
              label={copy.loadFailed.openHealth}
            />
          {/snippet}
        </ErrorState>
      {:else if stopped}
        <ErrorState
          bordered
          tone="neutral"
          title={copy.stopped.title}
          description={copy.stopped.description}
          headingLevel={2}
          retryLabel={RETRY_LABEL}
          retryVariant="secondary"
          onRetry={readAgain}
        />
      {:else if loading}
        <div data-testid="hooks-loading" aria-busy="true">
          <Skeleton
            variant="list"
            rows={4}
            statusMarker="dot"
            delay={LOADING_DELAY_MILLISECONDS}
            stillLoadingAfter={STILL_LOADING_MILLISECONDS}
            stillLoadingLabel={copy.stillLoading}
            label={copy.loading}
            onCancel={stopLoading}
          />
        </div>
      {:else if nothingYet}
        <!-- The one list-page first use (owner report, 2026-11-19). -->
        <!-- The header's "+" is the page's one way to make the first item, so the state has no button of its own (owner, 2026-12-15). -->
        <ListPageEmpty
          view="hooks"
          title={copy.firstUse.title}
          description={copy.firstUse.description}
        />
      {:else}
        <div class="ib-hooks__controls">
          <FilterBar
            aria-label={HOOKS_COPY.filtersLabel}
            searchQuery={search}
            searchPlaceholder={HOOKS_COPY.searchPlaceholder}
            searchAriaLabel={HOOKS_COPY.searchLabel}
            {facets}
            {appliedFilters}
            onSearchChange={(query) => setParameter('q', query)}
            onFacetChange={setParameter}
            onFilterRemove={(key) => setParameter(key, '')}
          />
          <p class="ib-hooks__count" role="status" data-testid="hooks-count">
            {HOOKS_COPY.count(visible.length)}
          </p>
        </div>

        {#if visible.length === 0}
          <EmptyState
            kind="filtered"
            title={copy.noMatch.title}
            description={copy.noMatch.description(eventFilter !== undefined, search)}
            headingLevel={2}
            clearFiltersLabel={HOOKS_COPY.clearAction}
            onClearFilters={clearFilters}
          >
            {#snippet icon()}<Search aria-hidden="true" />{/snippet}
          </EmptyState>
        {:else}
          <EdgeToEdgeList gutter="var(--weft-outlet-gutter)">
            <HookRows hooks={visible} />
          </EdgeToEdgeList>
        {/if}
      {/if}
    </StaleRegion>
  </section>
{/if}

<style>
  .ib-hooks__controls {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-3);
    min-width: 0;
  }

  .ib-hooks__controls > :global(:first-child) {
    flex: 1 1 auto;
    min-width: 0;
  }

  /* The count sits at the right end of the filter row. */
  .ib-hooks__count {
    flex: none;
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    white-space: nowrap;
  }
  @media (width < 640px) {
    .ib-hooks__controls {
      flex-direction: column;
      align-items: stretch;
      gap: var(--cinder-space-2);
    }

    /* The count captions the list: on the page's leading edge, directly over the first row. */
    .ib-hooks__count {
      align-self: flex-start;
    }

    .ib-hooks__controls {
      margin-block-end: calc(-1 * var(--cinder-space-2));
    }
  }
</style>
