<script lang="ts">
  /**
   * `/health/audit`: the audit log, who did what and when, newest first. One row of filters (who,
   * period, action, a search box and the count of events) with Export at its right end, and below
   * it a table of events (When, Who, What, Target) under a heading for each day, with the open event
   * beside it. The newest event is open when the page loads, and a row opens any other.
   *
   * The records the Bureau keeps are metadata only, and most of them are a run's own steps, so the
   * log lists the ones that are events (`lib/audit-event-types.ts`) and words each one
   * (`audit-events.ts`, with what the page looks up for it, `audit-lookups.svelte.ts`). The period
   * and the action reach the Bureau, which pages through and counts only those; Who and the search
   * narrow the events already read, so while either is set the page keeps reading pages until the
   * log is read or a bound is reached. The address owns the filters (`audit-filter.ts`) and the open
   * event (`?record=`), so a search can be linked to. Export saves what the filters match, as JSON
   * Lines.
   *
   * The Bureau shows each caller the records about what it owns, so the page holds no scope of its
   * own: owner scoping is the gate. The view owns its states (`application/views.ts`), so Health's heading
   * and tab bar stay in each of them and the page says them itself: a skeleton in the real layout
   * while the log is read (Cancel stops the read), a first-use empty state when the log holds no
   * event at all, an empty state for filters that match nothing, a full error state when the first
   * read fails, and, when a later read fails over events already on screen, the shared
   * refresh-failed banner with every control that changes something held (`StaleRegion`). A refusal
   * (forbidden) is still the frame's to say.
   *
   * Export reads every page the filters match. While it does, a line under the filter row says how
   * many events it prepares and offers Cancel; a failed export is a danger alert at the page with
   * Export again at its right.
   */
  import {
    Alert,
    Banner,
    Button,
    DataTable,
    EmptyState,
    ErrorState,
    FilterBar,
    InlineLoading,
    ListDetail,
    SearchField,
    Select,
    Skeleton,
    StaleRegion,
  } from '@lostgradient/cinder';
  import type { AppliedFilter, DataTableColumn, FacetDefinition } from '@lostgradient/cinder';
  import { Download, FileText, Search } from '@lucide/svelte';
  import {
    createInfiniteQuery,
    createMutation,
    createQuery,
    useQueryClient,
  } from '@tanstack/svelte-query';
  import { onDestroy, untrack } from 'svelte';

  import { getConnection } from '~/src/application/connection.svelte.ts';
  import { AUDIT_COPY } from '~/src/application/copy/audit.ts';
  import { CONNECTION_COPY, RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
  import { showToast } from '~/src/application/toast-host.svelte';
  import { AUDIT_ACTION_KINDS, AUDIT_EVENT_TYPES } from '~/src/lib/audit-event-types.ts';
  import { queryAudit } from '~/src/lib/bureau-audit.ts';
  import { combinePages } from '~/src/lib/combine-pages.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { createBureauClient } from '~/src/lib/bureau-api.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { getPrincipalStore, principalQueryScope } from '~/src/lib/scopes.svelte.ts';
  import { routerSelectionLocationFor } from '~/src/lib/router-selection-location.ts';
  import {
    COMPACT_BREAKPOINT,
    compactViewport,
  } from '~/src/routes/audit/audit-compact-viewport.svelte.ts';
  import HealthFrame from '~/src/routes/health/health-frame.svelte';
  import AuditDetail from './audit-detail.svelte';
  import {
    auditExportFilename,
    downloadText,
    JSON_LINES_TYPE,
    readAuditExport,
    toJsonLines,
  } from './audit-export.ts';
  import {
    actorChoicesOf,
    clockOf,
    dayGroupOf,
    describeRecords,
    narrowEvents,
    NO_LOOKUPS,
    recordKey,
    type AuditEvent,
  } from './audit-events.ts';
  import {
    AUDIT_PERIODS,
    DEFAULT_AUDIT_PERIOD,
    draftFromSearch,
    filterOf,
    isNarrowed,
    isPersonFilter,
    pathOf,
    type AuditDraft,
  } from './audit-filter.ts';
  import { useAuditLookups } from './audit-lookups.svelte.ts';
  import { createAuditPeople } from './audit-people.ts';
  import { browserWorkspaceStorage } from '~/src/application/workspace-lifetime.ts';
  import { auditExportFailure, auditLoadFailure, auditNoMatches } from './audit-states.ts';

  const copy = AUDIT_COPY;
  const queryClient = useQueryClient();
  const bureau = createBureauClient({ baseUrl: '' });
  const principal = getPrincipalStore();
  const queryScope = () => principalQueryScope(principal.principal);
  const connection = getConnection();

  /** How long a read runs before the skeleton is drawn, so a quick read never flashes one. */
  const LOADING_DELAY_MILLISECONDS = 300;

  /** How long a read runs before the skeleton says it is taking longer than usual. */
  const STILL_LOADING_MILLISECONDS = 10_000;

  /** How many pages an address that names an event reads, looking for it. */
  const RECORD_SEARCH_PAGES = 20;

  /** How many pages a Who choice or a search reads on its own, looking for what it narrows to. */
  const NARROWING_PAGES = 20;

  /** The width of the log below which the table and an event's pane show one at a time. */
  const PUSH_BELOW = 600;

  /** How wide the table's pane starts, in pixels, before the divider is moved. */
  const LIST_PANE_WIDTH = 640;

  /** The widest the divider gives the table's pane, in pixels: its four columns need more than a list of rows. */
  const LIST_PANE_MAXIMUM_WIDTH = 1000;

  /** The widest the Target column grows before it ends a value with an ellipsis, so the row stays one line tall. */
  const TARGET_COLUMN_WIDTH = 220;

  // Who this visit has named, kept while the filters change what is listed.
  const people = createAuditPeople(() =>
    browserWorkspaceStorage(principal.principal?.workspace, 'sessionStorage'),
  );
  // The filters the address holds are the ones the log is read with. A person this tab gave no
  // token is a value the page does not offer, which is anyone.
  const asked = $derived(draftFromSearch(router.current.search));
  const applied = $derived<AuditDraft>(
    isPersonFilter(asked.actor) && !people.knows(asked.actor) ? { ...asked, actor: '' } : asked,
  );
  // The reference time, read once: "Today" and the start of the period are as of when the page opened.
  const now = Date.now();
  const filter = $derived(filterOf(applied, now));
  const narrowing = $derived(applied.actor !== '' || applied.text.trim() !== '');

  // The open event. Beside the table the newest event the filters list opens (ListDetail's
  // `openFirst`), on load and after the filters change.
  let selectedKey = $state<string | null>(null);

  // The search box is the person's until the address catches up with it.
  let text = $state(untrack(() => applied.text));

  function go(next: Partial<AuditDraft>): void {
    // Different filters list different events, so the open one gives way to the first they list.
    selectedKey = null;
    router.navigate(pathOf({ ...applied, ...next }), { replace: true, keep: true });
  }

  $effect(() => {
    if (text !== untrack(() => applied.text)) go({ text });
  });

  const trail = createInfiniteQuery(
    () => ({
      queryKey: [...queryKeys.audit.list(filter), queryScope()],
      queryFn: ({ pageParam, signal }) =>
        queryAudit(bureau, filter, pageParam === '' ? undefined : pageParam, {
          order: 'newest',
          signal,
        }),
      initialPageParam: '',
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      retry: false,
    }),
    undefined,
  );

  // How many events the period and the action match: read once, beside the first page.
  const totalQuery = createQuery(
    () => ({
      queryKey: [...queryKeys.audit.total(filter), queryScope()],
      queryFn: async ({ signal }) => {
        const counted = await queryAudit(bureau, filter, undefined, {
          limit: 1,
          includeTotal: true,
          signal,
        });
        return counted.total ?? null;
      },
      retry: false,
      staleTime: 30_000,
    }),
    undefined,
  );

  const loaded = $derived(
    combinePages(
      trail.data?.pages ?? [],
      (page) => page.records,
      (record) => recordKey(record),
    ),
  );
  const lookups = useAuditLookups(bureau, queryScope, () => loaded);
  const allEvents = $derived(describeRecords(loaded, lookups.current, people));
  const events = $derived(narrowEvents(allEvents, applied.actor, applied.text));
  const searchedPages = $derived(trail.data?.pages.length ?? 0);

  // While Who or the search is set, read on until the log is read or a bound is reached, so what
  // they narrow to is not only what the first page held.
  $effect(() => {
    // A read that failed is not asked again on its own: the banner's Try again does that.
    if (!narrowing || !trail.hasNextPage || trail.isFetchingNextPage || trail.isError) return;
    if (searchedPages >= NARROWING_PAGES) return;
    void trail.fetchNextPage();
  });

  // An address that names an event (`?record=`) opens it, even when it is on a later page.
  const wantedRecord = $derived(router.current.search.get('record'));
  const recordMissing = $derived(
    wantedRecord !== null &&
      !trail.isPending &&
      !trail.isError &&
      !trail.isFetchingNextPage &&
      !events.some((event) => event.key === wantedRecord),
  );
  $effect(() => {
    if (!recordMissing || !trail.hasNextPage || searchedPages >= RECORD_SEARCH_PAGES) return;
    void trail.fetchNextPage();
  });

  // Who did it is read from the records loaded so far, so the choices follow them, and keep
  // everyone named earlier in the visit.
  const reading = $derived(
    trail.isPending ||
      trail.isFetchingNextPage ||
      (narrowing && !trail.isError && trail.hasNextPage && searchedPages < NARROWING_PAGES),
  );
  const actorChoices = $derived(actorChoicesOf(allEvents, applied.actor, people, reading));
  const actorOptions = $derived([{ value: '', label: copy.anyone }, ...actorChoices]);
  const periodOptions = AUDIT_PERIODS.map((period) => ({
    value: period,
    label: copy.periods[period],
  }));
  const actionOptions = [
    { value: '', label: copy.anyAction },
    ...AUDIT_ACTION_KINDS.map((kind) => ({ value: kind, label: copy.actions[kind] })),
  ];

  // On a phone the three filters live in the Filter sheet. Each facet's own first row clears it:
  // Anyone, Any action, and the default period (the page's own 7 days).
  const phoneFacets = $derived<FacetDefinition[]>([
    {
      type: 'select',
      key: 'actor',
      label: copy.actorLabel,
      placeholder: copy.anyone,
      options: actorChoices,
    },
    {
      type: 'select',
      key: 'period',
      label: copy.periodLabel,
      placeholder: copy.periods[DEFAULT_AUDIT_PERIOD],
      options: periodOptions.filter((option) => option.value !== DEFAULT_AUDIT_PERIOD),
    },
    {
      type: 'select',
      key: 'action',
      label: copy.actionLabel,
      placeholder: copy.anyAction,
      options: actionOptions.filter((option) => option.value !== ''),
    },
  ]);
  const phoneApplied = $derived<AppliedFilter[]>(
    [
      { key: 'actor', value: applied.actor, label: copy.actorLabel },
      {
        key: 'period',
        value: applied.period === DEFAULT_AUDIT_PERIOD ? '' : applied.period,
        label: copy.periodLabel,
      },
      { key: 'action', value: applied.action, label: copy.actionLabel },
    ].filter((entry) => entry.value !== ''),
  );

  /** A change in the Filter sheet; clearing a facet sets it back to what the page starts with. */
  function changePhoneFacet(key: string, value: string): void {
    if (key === 'actor') go({ actor: value as AuditDraft['actor'] });
    else if (key === 'period')
      go({ period: (value || DEFAULT_AUDIT_PERIOD) as AuditDraft['period'] });
    else if (key === 'action') go({ action: value as AuditDraft['action'] });
  }

  /** The count beside the search: what the filters match, as far as it is known. */
  const count = $derived(
    narrowing || totalQuery.data == null || !trail.hasNextPage
      ? copy.count(events.length, trail.hasNextPage)
      : copy.count(totalQuery.data, false),
  );

  // "Cancel" in the "Still loading" line stopped the first read, and "Try again" reads again.
  // TanStack puts a first read that is cancelled back to pending, so the page keeps what it was
  // told here. Different filters are a new read.
  let loadStopped = $state(false);
  const filterKey = $derived(JSON.stringify(filter));
  $effect(() => {
    void filterKey;
    loadStopped = false;
  });

  function stopLoading(): void {
    loadStopped = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.audit.list(filter) });
  }

  function readAgain(): void {
    loadStopped = false;
    void trail.refetch();
  }

  // A read that failed with nothing to show is the page's error; one that failed over events
  // already read leaves them in place under the refresh-failed banner. A server that gives no
  // answer at all is the shell's to say, in its own banner, so the page adds none.
  const failedFirstLoad = $derived(trail.isError && trail.data === undefined);
  const refreshFailed = $derived(
    trail.isError && trail.data !== undefined && !connection.unreachable,
  );
  const loadFailure = $derived(failedFirstLoad ? auditLoadFailure(trail.error) : undefined);

  /** Reads the log again, and the frame's own probe of it, so what the frame says follows. */
  function retry(): void {
    void trail.refetch();
    void queryClient.refetchQueries({ queryKey: queryKeys.view('audit', null) });
  }

  // Once a read finds no event, whether the log holds any at all decides between "Nothing recorded
  // yet" (first use) and filters that match nothing, so the page asks once.
  const settledEmpty = $derived(
    !trail.isPending && !trail.isError && events.length === 0 && !trail.hasNextPage,
  );
  const anyEvent = createQuery(
    () => ({
      queryKey: [...queryKeys.audit.anyEvent(), queryScope()],
      queryFn: async ({ signal }) => {
        const first = await queryAudit(bureau, { types: AUDIT_EVENT_TYPES }, undefined, {
          limit: 1,
          signal,
        });
        return first.records.length > 0;
      },
      enabled: settledEmpty,
      retry: false,
      // What was found last time is not what to say now: each empty read asks again.
      gcTime: 0,
    }),
    undefined,
  );
  const logIsEmpty = $derived(settledEmpty && anyEvent.data === false);
  const awaitingEmptiness = $derived(settledEmpty && anyEvent.isPending);
  const stopped = $derived(trail.isPending && loadStopped);
  const loading = $derived((trail.isPending && !loadStopped) || awaitingEmptiness);
  // Read after `allEvents`, which is what tells `people` the names.
  const noMatches = $derived(
    auditNoMatches(
      applied,
      isPersonFilter(applied.actor) && allEvents !== undefined
        ? people.nameOf(applied.actor)
        : undefined,
    ),
  );
  // The filter row has nothing to filter while the log is empty, unread or failed.
  const showControls = $derived(!failedFirstLoad && !stopped && !logIsEmpty);

  /** The words of a held control: the connection's when the server does not answer, else the log's. */
  const heldReason = $derived(connection.unreachable ? CONNECTION_COPY.changesOff : copy.exportOff);

  function clear(): void {
    selectedKey = null;
    text = '';
    router.navigate(pathOf({ actor: '', period: '7d', action: '', text: '' }), {
      replace: true,
      keep: true,
    });
  }

  type EventRow = {
    id: string;
    at: number;
    when: string;
    who: string;
    what: string;
    target: string;
  };

  const rows = $derived<EventRow[]>(
    events.map((event) => ({
      id: event.key,
      at: event.at,
      when: clockOf(event.at),
      who: event.actor.name,
      what: event.action,
      target: event.target,
    })),
  );
  const columns = $derived<DataTableColumn<EventRow>[]>([
    { key: 'when', label: copy.columns.when },
    { key: 'who', label: copy.columns.who },
    // What is the row's header and the only semibold cell (row 82f); When is a plain time.
    { key: 'what', label: copy.columns.what, rowHeader: true },
    // Below a desktop's width (a phone's fitted list and a tablet's table) the target is whole and
    // wraps, so nothing of an event is cut; a desktop keeps its compact one-line target, which
    // retains Cinder's full-text tooltip.
    {
      key: 'target',
      label: copy.columns.target,
      truncate: !compactViewport.current,
      maxWidth: TARGET_COLUMN_WIDTH,
    },
  ]);

  const selectionLocation = routerSelectionLocationFor('/health/audit');

  // Export reads every page the filters match, not only the ones the table has loaded. While Who or
  // the search narrows the log, it saves the events on screen, which the page has read in full.
  // Cancel in its progress line stops the read, which is no failure and says nothing.
  let exportController: AbortController | undefined;
  // The result is the count saved, or `null` for an export the person cancelled.
  const exportMutation = createMutation<number | null, unknown, void>(
    () => ({
      mutationFn: async () => {
        const controller = new AbortController();
        const scope = JSON.stringify(queryScope());
        exportController = controller;
        try {
          const read = narrowing
            ? undefined
            : await readAuditExport(bureau, filter, controller.signal);
          controller.signal.throwIfAborted();
          if (JSON.stringify(queryScope()) !== scope) return null;
          const matched =
            read === undefined
              ? events.map((event) => event.record)
              : read.filter((record) => describeRecords([record], NO_LOOKUPS).length > 0);
          if (matched.length === 0) return 0;
          downloadText(toJsonLines(matched), auditExportFilename(), JSON_LINES_TYPE);
          return matched.length;
        } catch (error) {
          if (controller.signal.aborted) return null;
          throw error;
        }
      },
      onSuccess: (exported) => {
        if (exported === null) return;
        showToast(exported === 0 ? copy.nothingToExport : copy.exported(exported), {
          variant: exported === 0 ? 'info' : 'success',
        });
      },
      // The failure is the page's own alert, with Export again; the generic fault toast would say
      // it a second time.
      onError: () => undefined,
    }),
    undefined,
  );

  /** How many events the export prepares: the count beside the search, as a number. */
  const exportCount = $derived(
    narrowing || totalQuery.data == null || !trail.hasNextPage
      ? events.length
      : Math.max(totalQuery.data, events.length),
  );

  function cancelExport(): void {
    exportController?.abort();
    exportMutation.reset();
  }

  onDestroy(() => exportController?.abort());
</script>

{#snippet missingRecord(standalone: boolean)}
  <EmptyState
    kind="not-found"
    headingLevel={2}
    title={copy.recordNotFound.title}
    description={trail.hasNextPage ? copy.recordNotFound.more : copy.recordNotFound.end}
    actions={standalone
      ? [{ label: copy.recordNotFound.back, variant: 'secondary', onclick: () => go({}) }]
      : []}
  >
    {#snippet icon()}<Search aria-hidden="true" />{/snippet}
  </EmptyState>
{/snippet}

<HealthFrame active="audit">
  <section class="ib-audit" aria-label={VIEW_COPY.audit.label} data-page="audit">
    <!-- While the log on screen is old, the controls that change something are held, each described
         by why; the events keep full contrast, and filters, search, rows and links stay live. -->
    <StaleRegion
      stale={connection.unreachable || refreshFailed}
      reason={heldReason}
      class="ib-audit__region"
    >
      {#if showControls}
        <div class="ib-audit__controls">
          <form
            class="ib-audit__filters"
            role="search"
            aria-label={copy.searchLabel}
            onsubmit={(event) => event.preventDefault()}
          >
            {#if !phoneViewport.current}
              <Select
                id="ib-audit-actor"
                label={copy.actorLabel}
                labelVisible={false}
                class="ib-audit__select"
                presentation="listbox"
                data-cinder-compact-touch=""
                options={actorOptions}
                value={applied.actor}
                onValueChange={(value) => go({ actor: value as AuditDraft['actor'] })}
              />
              <Select
                id="ib-audit-period"
                label={copy.periodLabel}
                labelVisible={false}
                class="ib-audit__select"
                presentation="listbox"
                data-cinder-compact-touch=""
                options={periodOptions}
                value={applied.period}
                onValueChange={(value) => go({ period: value as AuditDraft['period'] })}
              />
              <Select
                id="ib-audit-action"
                label={copy.actionLabel}
                labelVisible={false}
                class="ib-audit__select"
                presentation="listbox"
                data-cinder-compact-touch=""
                options={actionOptions}
                value={applied.action}
                onValueChange={(value) => go({ action: value as AuditDraft['action'] })}
              />
            {/if}
            <SearchField
              compactTouch
              aria-label={copy.textLabel}
              placeholder={copy.textPlaceholder}
              class="ib-audit__search"
              bind:value={text}
              onClear={() => (text = '')}
            />
            <!-- A phone folds the three filters behind the app's Filter button and its sheet, the
                 way Runs does, so the search and the events are what the first screen shows. -->
            {#if phoneViewport.current}
              <FilterBar
                layout="narrow"
                class="ib-audit__filter-bar"
                searchVisible={false}
                facets={phoneFacets}
                appliedFilters={phoneApplied}
                onFacetChange={changePhoneFacet}
                onFilterRemove={(key) => changePhoneFacet(key, '')}
              />
            {/if}
            <!-- Nothing is counted while the log is read: "0 events" would be a claim. -->
            {#if !loading}
              <p class="ib-audit__count" data-testid="audit-count">{count}</p>
            {/if}
          </form>
          <div class="ib-audit__export">
            <Button
              variant="secondary"
              mutating
              loading={exportMutation.isPending}
              onclick={() => exportMutation.mutate()}
            >
              {#snippet leadingIcon()}<Download aria-hidden="true" size={14} />{/snippet}
              {exportMutation.isPending ? copy.exporting : copy.exportAction}
            </Button>
          </div>
        </div>
      {/if}

      {#if exportMutation.isPending}
        <div class="ib-audit__progress" data-testid="audit-export-progress">
          <InlineLoading status="active" description={copy.exportProgress(exportCount)} />
          <Button variant="ghost-accent" onclick={cancelExport} label={copy.exportCancel} />
        </div>
      {/if}

      {#if exportMutation.isError}
        <Alert variant="danger" data-testid="audit-export-failed">
          <p class="ib-audit__alert-body">
            <strong>{copy.exportFailed.lead}</strong>
            {auditExportFailure(exportMutation.error)}
          </p>
          {#snippet actions()}
            <Button
              variant="secondary"
              onclick={() => exportMutation.mutate()}
              label={copy.exportFailed.again}
            />
          {/snippet}
        </Alert>
      {/if}

      {#if refreshFailed}
        <Banner preset="refresh-failed" dataUpdatedAt={trail.dataUpdatedAt} onRetry={retry} />
      {/if}

      {#if failedFirstLoad && loadFailure !== undefined}
        <ErrorState
          bordered
          headingLevel={2}
          title={loadFailure.title}
          description={loadFailure.description}
          retryLabel={RETRY_LABEL}
          {...faultErrorStateAdvice(trail.error, retry)}
        />
      {:else if stopped}
        <ErrorState
          bordered
          headingLevel={2}
          tone="neutral"
          title={copy.stopped.title}
          description={copy.stopped.description}
          retryLabel={RETRY_LABEL}
          onRetry={readAgain}
        />
      {:else if loading}
        <div data-testid="audit-loading" aria-busy="true">
          <Skeleton
            variant="list"
            framed
            rows={5}
            statusMarker="dot"
            statusColumn={false}
            delay={LOADING_DELAY_MILLISECONDS}
            stillLoadingAfter={STILL_LOADING_MILLISECONDS}
            label={copy.loadingLabel}
            onCancel={stopLoading}
          />
        </div>
      {:else if settledEmpty}
        {#if recordMissing}
          {@render missingRecord(true)}
        {:else if logIsEmpty}
          <EmptyState
            kind="first-use"
            headingLevel={2}
            title={VIEW_COPY.audit.empty?.title ?? ''}
            description={VIEW_COPY.audit.empty?.description ?? ''}
            data-list-empty="audit"
          >
            {#snippet icon()}<FileText aria-hidden="true" />{/snippet}
          </EmptyState>
        {:else}
          <EmptyState
            kind="filtered"
            headingLevel={2}
            title={noMatches.title}
            description={noMatches.description}
            clearFiltersLabel={copy.noMatches.clear}
            {...isNarrowed(applied) ? { onClearFilters: clear } : {}}
          >
            {#snippet icon()}<Search aria-hidden="true" />{/snippet}
          </EmptyState>
        {/if}
      {:else}
        <!-- The count is metadata, said once outside the table, never as a row of it (owner,
             2026-11-19: Storage's count was a row its own scroll box cut in half). -->
        <p class="ib-audit__footer" data-testid="audit-footer">
          {copy.footer(trail.hasNextPage)}
        </p>
        <div class="ib-audit__frame" data-shortcut-region="list-detail">
          <ListDetail
            items={events}
            key={(event: AuditEvent) => event.key}
            label={copy.caption}
            detailLabel={copy.detailLabel}
            openFirst
            selectionParameter="record"
            {selectionLocation}
            bind:selectedKey
            pushBelow={PUSH_BELOW}
            stackBelow={compactViewport.current ? COMPACT_BREAKPOINT : 0}
            storageKey="interborough-audit"
            defaultListWidth={LIST_PANE_WIDTH}
            maximumListWidth={LIST_PANE_MAXIMUM_WIDTH}
            class="ib-audit__layout"
          >
            {#snippet listBody(body)}
              <DataTable
                {columns}
                {rows}
                caption={copy.caption}
                density="condensed"
                fit={compactViewport.current}
                class="ib-audit__table"
                getRowId={(row) => row.id}
                groupBy={(row) => dayGroupOf(row.at, now)}
                openRowId={body.selectedKey}
                onRowOpen={(row) => body.open(row.id)}
                onEndReached={trail.hasNextPage && !narrowing && !trail.isError
                  ? () => void trail.fetchNextPage()
                  : undefined}
              >
                {#snippet cell({ column, value })}
                  {#if column.key === 'what'}
                    <span class="ib-audit__what" data-compact={compactViewport.current || undefined}
                      >{value}</span
                    >
                  {:else if column.key === 'who'}
                    <span class="ib-audit__who" data-compact={compactViewport.current || undefined}
                      >{value}</span
                    >
                  {:else if column.key === 'target' && compactViewport.current}
                    <span class="ib-audit__target">{value}</span>
                  {:else}
                    {value}
                  {/if}
                {/snippet}
              </DataTable>
            {/snippet}
            {#snippet detail(event)}
              {#key event.key}
                <AuditDetail {event} lookups={lookups.current} {now} client={bureau} {queryScope} />
              {/key}
            {/snippet}
            {#snippet notFound()}
              {#if !trail.isError && (trail.isFetchingNextPage || (trail.hasNextPage && searchedPages < RECORD_SEARCH_PAGES))}
                <Skeleton lines={5} delay={LOADING_DELAY_MILLISECONDS} label={copy.loadingLabel} />
              {:else}
                {@render missingRecord(false)}
              {/if}
            {/snippet}
            {#snippet empty()}
              <!-- A filter that matches nothing leaves nothing to choose, so the pane asks for no
                   choice. -->
              {#if events.length > 0}
                <EmptyState
                  kind="first-use"
                  headingLevel={2}
                  title={copy.emptyDetailTitle}
                  description={copy.emptyDetailDescription}
                >
                  {#snippet icon()}<FileText aria-hidden="true" />{/snippet}
                </EmptyState>
              {/if}
            {/snippet}
          </ListDetail>
        </div>
      {/if}
    </StaleRegion>
  </section>
</HealthFrame>

<style>
  .ib-audit {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    min-width: 0;
    container-type: inline-size;
  }

  /* The stale region is the one box the page's parts sit in, so they keep the page's own rhythm. */
  .ib-audit :global(.ib-audit__region) {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    min-width: 0;
  }

  /* One row of controls, with Export at its right end because it applies to this tab only. */
  .ib-audit__controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-3);
    align-items: center;
    justify-content: space-between;
  }

  .ib-audit__filters {
    display: flex;
    flex: 1 1 auto;
    flex-wrap: wrap;
    gap: var(--cinder-space-3);
    align-items: center;
    min-width: 0;
  }

  .ib-audit__filters > :global(.ib-audit__select) {
    flex: 0 1 11rem;
    min-width: 0;
  }

  .ib-audit__filters > :global(.ib-audit__search) {
    flex: 0 1 18rem;
    min-width: 0;
  }

  .ib-audit__count {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    white-space: nowrap;
  }

  .ib-audit__export {
    display: flex;
    justify-content: flex-end;
  }

  /* On desktop, let the inputs shrink within the bounded measure before wrapping the toolbar. */
  @container (min-width: 54rem) {
    .ib-audit__controls,
    .ib-audit__filters {
      flex-wrap: nowrap;
    }
  }

  /* On a phone the four filters stack in one full-width column with even gaps, and the count sits
   * beside Export on the row below them: the form's children join the controls' grid. */
  @container (max-width: 39.99rem) {
    /* The parts sit a step closer, so the first event card is above the tab bar at 320 by 640
     * without scrolling (`27-audit.spec.ts`). */
    .ib-audit :global(.ib-audit__region),
    .ib-audit__filters {
      gap: var(--cinder-space-2);
    }

    .ib-audit__controls {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: var(--cinder-space-2);
      align-items: center;
    }

    .ib-audit__filters {
      display: contents;
    }

    .ib-audit__filters > :global(.ib-audit__select),
    .ib-audit__filters > :global(.ib-audit__search),
    .ib-audit__filters > :global(.ib-audit__filter-bar) {
      grid-column: 1 / -1;
      min-width: 0;
    }

    .ib-audit__count {
      grid-column: 1;
    }

    .ib-audit__export {
      grid-column: 2;
    }

    /* The count is said once, beside Export. */
    .ib-audit__footer {
      display: none;
    }
  }

  /* While Export reads the log: the spinner and its words, with Cancel beside them. */
  .ib-audit__progress {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-3);
    align-items: center;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-audit__alert-body {
    margin: 0;
  }

  /* The table and the open event, Cinder's list and detail, in one bordered box. Side by side the
   * two fill the height they are given and scroll each pane on its own, so the box has one; below
   * the push breakpoint they show one at a time and flow with the page. */
  .ib-audit__frame {
    min-inline-size: 0;
  }

  /* Side by side the panels draw the box's hairline themselves, and a second one around them
   * doubled it (COR-2843). Stacked (a phone) or with the detail below the list, ListDetail draws
   * none, so the layout draws the one frame there. */
  /* The corners are ListDetail's own, a card's; the frame clips its table's corners to them. */
  .ib-audit__frame :global(.ib-audit__layout) {
    min-inline-size: 0;
    overflow: hidden;
  }

  .ib-audit__frame :global(.ib-audit__layout:not([data-cinder-layout='split'])) {
    border: 1px solid var(--cinder-border-muted);
  }

  .ib-audit__frame :global(.ib-audit__layout[data-cinder-layout='split']) {
    block-size: max(28rem, calc(100dvh - 20rem));
  }

  .ib-audit__what {
    font-weight: 600;
    white-space: nowrap;
  }

  /* Below a desktop's width the table is fitted (fixed layout in the pane's width, not the width
   * of its longest value, which widened it past the frame at 768), and the value wraps, so a fitted cell that clips what overflows it never
   * cuts the action short, and a long target breaks wherever it has to, so neither is cut. */
  .ib-audit__what[data-compact] {
    white-space: normal;
    overflow-wrap: break-word;
  }

  .ib-audit__target {
    overflow-wrap: anywhere;
  }

  /* A name is as long as its owner made it. On a desktop it wraps within a measure, so a long one
   * can't push What and Target out of the list's pane; `break-word` keeps the column from being
   * squeezed to a sliver. */
  .ib-audit__who {
    display: inline-block;
    max-inline-size: 12rem;
    white-space: normal;
    overflow-wrap: break-word;
  }

  /* On a phone a row is a card of labelled lines. A long name wraps beside its label, in the column
   * the other values are in, where the card would otherwise give it the next line whole. */
  .ib-audit__who[data-compact] {
    flex: 1 1 0;
    max-inline-size: none;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .ib-audit__footer {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
</style>
