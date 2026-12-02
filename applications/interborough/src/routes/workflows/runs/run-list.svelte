<script lang="ts">
  /**
   * `/runs`: what the agents have done, newest first, in the words of a task (`run-rows.ts`). The
   * header says what the page is, with Start run as its secondary "+". Under it, one filter bar
   * with status counts, facets and Search runs. The address holds the filters so a filtered list
   * can be shared. Then one list: status-first two-line rows
   * (`run-list-row.svelte`) under day bands that name the zone their times are in, ten at a time
   * with "Showing 10 of 20" and Load more, and the runs a schedule missed as one collapsed row last
   * among the runs of the day the misses were logged (`missed-runs-row.svelte`).
   *
   * The Bureau's task listing has no total, so every page is read (`listAllTasks`, the read Home's
   * Running now count makes too) and the segments, the facets, the search and the page of ten are
   * all applied here. The Needs attention chip (`?attention=1`) asks the Bureau for the runs that
   * are stalled, looping or over the spend threshold instead (`listAllTasksNeedingAttention`), so
   * it also lists a run that overspent and settled after the Needs attention feed dropped it; each
   * such run's row says which states it is in with a badge each (COR-2528). A list the filters
   * leave empty says so and offers Clear filters. The engine's
   * own table of workflows is the Health area's; it is not here.
   *
   * The page keeps its header in every state, so it draws its own (`ownsStatesOnPatterns` in
   * `application/views.ts`): nothing yet is an empty state that is the page, with no filter bar and a
   * primary Start run beside a secondary Chat with an agent; filters that match nothing keep the
   * bar, every count at 0, over a Clear filters state that names the agent; a read in progress
   * shows placeholders after 300 ms (`run-list-states.svelte`), and once it is slow, a Cancel that
   * leaves "Loading canceled" and Try again; a read that failed with nothing to show is the full
   * error state with the header's "+" muted. A connection notice in the page column leaves the
   * list at full contrast, with the header's "+" held by the stale region.
   */
  import {
    Banner,
    Button,
    DataList,
    EmptyState,
    ErrorState,
    FilterBar,
    LoadMore,
    PageHeader,
    Segment,
    SegmentedControl,
    StaleRegion,
    type AppliedFilter,
    type FacetDefinition,
    type FilterSegment,
  } from '@lostgradient/cinder';
  import { createQuery, keepPreviousData, useQueryClient } from '@tanstack/svelte-query';
  import { tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import {
    CONNECTION_MAX_ATTEMPTS,
    CONNECTION_RETRY_LABEL,
    connectionBannerPreset,
    getConnection,
  } from '~/src/application/connection.svelte.ts';
  import ListPageEmpty from '~/src/application/list-page-empty.svelte';
  import { CONNECTION_COPY, RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { RUN_ATTENTION_COPY } from '~/src/application/copy/run-attention.ts';
  import { TASK_COPY } from '~/src/application/copy/tasks.ts';
  import { useBureauEventsLive } from '~/src/application/live-polling.svelte.ts';
  import { restartActivity } from '~/src/application/restart/host-restart-flow.svelte.ts';
  import { agentLabel as agentLabelOf } from '~/src/lib/agent-label.ts';
  import { readScheduleAttention } from '~/src/lib/bureau-attention.ts';
  import { listAgents, listAllContexts } from '~/src/lib/bureau-client.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { listAllGoals } from '~/src/lib/bureau-goals.ts';
  import { listAllTasks, listAllTasksNeedingAttention } from '~/src/lib/bureau-tasks.ts';
  import { viewerTimeZone } from '~/src/lib/format/clock.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { usePluginTitle } from '~/src/lib/plugin-title.svelte.ts';
  import { workflowTypeName } from '~/src/lib/workflow-type-name.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { getPrincipalStore } from '~/src/lib/scopes.svelte.ts';
  import { HOME_CLOCK_MILLISECONDS } from '~/src/routes/home/home-clock.svelte.ts';
  import { REVIEW_POLL_MILLISECONDS } from '~/src/routes/reviews/reviews-data.ts';
  import { loadModelAgents } from '~/src/routes/schedules/schedule-row-context.ts';
  import MissedRunsRow from './missed-runs-row.svelte';
  import { readRunSchedules } from './missed-runs.ts';
  import RunListRow from './run-list-row.svelte';
  import RunListStates, { RUN_LIST_LOADING_DELAY_MILLISECONDS } from './run-list-states.svelte';
  import { runListFailure, runNoMatchDescription } from './run-list-states.ts';
  import {
    buildRunRows,
    filterLabelOf,
    filterRunRows,
    isEngineRunTask,
    isRunRowRunning,
    parseRunFilter,
    RUN_PAGE_SIZE,
    runDayGroup,
    runListEntries,
    runListRows,
    runSegmentCounts,
    runStatusWord,
    serializeRunFilter,
    serverRunFilter,
    visibleRunSegments,
    type RunFilter,
    type RunListEntry,
  } from './run-rows.ts';
  import RunFailedStep from './run-failed-step.svelte';
  import { STARTED_BY_FILTER_LABELS, STARTED_BY_KINDS } from './started-by.ts';

  /** The form that starts a run. */
  const START_RUN_PATH = '/runs/new';
  /** The query that reads every task: its key is cancelled by name when a slow read is given up. */
  const TASKS_QUERY_KEY = ['bureau-tasks', 'runs', 'all'] as const;
  /** The failed tasks, read for the step names to suggest while a server filter narrows the list. */
  const FAILED_TASKS_QUERY_KEY = ['bureau-tasks', 'runs', 'failed'] as const;
  /** How often a running run's duration is read again while one is on the list. */
  const RUNNING_CLOCK_MILLISECONDS = 1_000;
  const filter = $derived(parseRunFilter(router.current.search));
  // The two filters the Bureau applies (COR-2535): the read narrows by them first, and every other
  // filter is applied here to what it returns.
  const serverFilter = $derived(serverRunFilter(filter));
  const serverFiltered = $derived(
    Object.keys(serverFilter).length > 0 || filter.attention !== undefined,
  );
  const queryClient = useQueryClient();
  const connection = getConnection();
  const wideDesktop = new MediaQuery('(min-width: 90rem)', false);
  $effect(() => {
    if (!wideDesktop.current) return;
    return connection.claimBanner();
  });
  // A run only the workflow engine holds opens on the engine's page, for a caller who may read it.
  const engineReadable = $derived(getPrincipalStore().hasScope('workflows:read'));

  // The queries below follow `bureau.events`: a run by `run.*` and `action`, a goal by `goal.*`,
  // a chat by `session.*` (`application/bureau-event-queries.ts`). Each asks again on a timer only while the
  // feed is not live, read in the option getter so the timer returns when the feed is lost.
  const bureauLive = useBureauEventsLive();
  /** Whether the list still holds an engine-only instance waiting for an execution slot. */
  function hasQueuedWorkflowInstance(tasks: Parameters<typeof buildRunRows>[0]['tasks']): boolean {
    return tasks.some(
      (task) =>
        task.status === 'submitted' &&
        task.workflow?.type !== 'scheduleTick' &&
        isEngineRunTask(task),
    );
  }
  // Every run, every page of them: the listing has no total, and the segments count all of them.
  // With the Needs attention filter on, the Bureau is asked for the runs that carry a state, so a run
  // that overspent and settled long ago is listed whether or not the whole list holds it (COR-2528).
  const attentionOnly = $derived(filter.attention !== undefined);
  const tasks = createQuery(() => {
    const polling = !bureauLive();
    return {
      queryKey: [...TASKS_QUERY_KEY, attentionOnly ? 'attention' : 'all', serverFilter] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        attentionOnly
          ? listAllTasksNeedingAttention(serverFilter, { signal })
          : listAllTasks(serverFilter, { signal }),
      // A change of filter keeps the list and the bar (and the focus in the step field) on screen
      // until the narrowed read answers.
      placeholderData: keepPreviousData,
      // A catalog run is announced by `run.settled` alone: no event says it took an execution slot.
      // Keep this query current while a shown engine-only instance is queued, even with a live feed;
      // its next read stops the timer once the instance starts or settles (COR-1730, COR-2433).
      // poll-reason: fallback
      refetchInterval: (query) =>
        polling || hasQueuedWorkflowInstance(query.state.data ?? [])
          ? REVIEW_POLL_MILLISECONDS
          : false,
      retry: false,
    };
  }, undefined);
  // While the read is narrowed by the Bureau, the runs it listed say nothing of the other steps
  // runs failed at, so the failed runs are read for the names to suggest. Unnarrowed, the list is
  // the source and nothing more is read.
  const failedTasks = createQuery(
    () => ({
      queryKey: FAILED_TASKS_QUERY_KEY,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        listAllTasks({ status: 'failed' }, { signal }),
      enabled: serverFiltered,
      retry: false,
    }),
    undefined,
  );
  // Every goal, a page at a time: a run past the first hundred is still a run.
  const goals = createQuery(() => {
    const polling = !bureauLive();
    return {
      queryKey: queryKeys.goals.runs(),
      queryFn: ({ signal }: { signal: AbortSignal }) => listAllGoals({ signal }),
      // poll-reason: fallback
      refetchInterval: polling ? REVIEW_POLL_MILLISECONDS : false,
      retry: false,
    };
  }, undefined);
  // The agents to filter by come from the catalog as well as the runs, so an agent with no run yet
  // can be chosen, and each is named as a person reads it.
  const agents = createQuery(
    () => ({
      queryKey: ['agents', 'runs'] as const,
      queryFn: () => listAgents(),
      retry: false,
    }),
    undefined,
  );
  const chats = createQuery(() => {
    const polling = !bureauLive();
    return {
      queryKey: queryKeys.contexts.runs(),
      queryFn: ({ signal }: { signal: AbortSignal }) => listAllContexts({ signal }),
      // poll-reason: fallback
      refetchInterval: polling ? REVIEW_POLL_MILLISECONDS : false,
      retry: false,
    };
  }, undefined);
  // The schedules' names, which title the runs their fires started, and the runs each missed. A
  // caller who may not read schedules, or a read that fails, loses only those: never the list.
  const schedules = createQuery(
    () => ({
      queryKey: ['bureau-schedules', 'runs'] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => readRunSchedules({ signal }),
      retry: false,
    }),
    undefined,
  );

  const loading = $derived(tasks.isPending || goals.isPending || chats.isPending);

  function agentLabel(agentName: string): string {
    return agentLabelOf(agentName, agents.data);
  }

  // A run a trigger started names its plugin by its title.
  const pluginTitle = usePluginTitle();
  // A schedule's chat run says when its schedule runs (row 53l).
  function scheduleCadence(scheduleId: string): string | undefined {
    return schedules.data?.cadences?.get(scheduleId);
  }

  // Under the Needs attention filter the tasks are only those that carry a state, and a workflow
  // instance made of some of its steps would state a status and a cost it does not have, so each
  // step is listed as itself.
  const everyRun = $derived(
    runListRows(
      buildRunRows({
        tasks: tasks.data ?? [],
        goals: goals.data ?? [],
        chats: chats.data ?? [],
        scheduleNames: schedules.data?.names ?? new Map<string, string>(),
      }),
      { foldSteps: !attentionOnly },
    ),
  );
  // Every filter but the status: the segments count what these leave, so each says what choosing it
  // would show, and a filter that matches nothing makes every count 0.
  const others = $derived<RunFilter>({
    ...(filter.attention === undefined ? {} : { attention: filter.attention }),
    ...(filter.agent === undefined ? {} : { agent: filter.agent }),
    ...(filter.startedBy === undefined ? {} : { startedBy: filter.startedBy }),
    ...(filter.workflow === undefined ? {} : { workflow: filter.workflow }),
    ...(filter.failedStep === undefined ? {} : { failedStep: filter.failedStep }),
    ...(filter.retrying === undefined ? {} : { retrying: filter.retrying }),
    ...(filter.search === undefined ? {} : { search: filter.search }),
  });
  const unsegmented = $derived(filterRunRows(everyRun, others, agentLabel));
  const counts = $derived(runSegmentCounts(unsegmented));
  const rows = $derived(
    filter.status === undefined
      ? unsegmented
      : filterRunRows(unsegmented, { status: filter.status }, agentLabel),
  );
  const filtered = $derived(Object.keys(filter).length > 0);

  // Ten runs at a time. Load more shows ten more; a change of filter starts at ten again.
  const filterKey = $derived(serializeRunFilter(filter));
  let paging = $state({ filterKey: '', shown: RUN_PAGE_SIZE });
  const shown = $derived(paging.filterKey === filterKey ? paging.shown : RUN_PAGE_SIZE);
  // Cinder announces insertions and preserves the reader's scroll anchor. Suppress it for a
  // deliberate page expansion: Load more reveals existing rows; it does not mean new runs arrived.
  let suppressPageRevealAnnouncement = $state(false);
  async function showMore(): Promise<void> {
    const requestedFilterKey = filterKey;
    const requestedShown = shown;
    // The Bureau only exposes a complete task listing. Re-reading it here makes Load more a
    // recoverable data operation instead of a local counter, and leaves the already read rows
    // intact when the next read fails.
    await tasks.refetch({ throwOnError: true });
    // A filter change starts its own read while this one is in flight; do not apply the old page
    // size when it returns.
    if (filterKey !== requestedFilterKey) return;
    // Let the refreshed first page render before the deliberate page reveal. If it brought a live
    // run with it, DataList announces that insertion and restores the reader's anchor on this tick.
    await tick();
    // Only the deliberate reveal is quiet. A live insertion while the read is in flight remains
    // visible to DataList, so it still announces and keeps the reader's anchor.
    suppressPageRevealAnnouncement = true;
    paging = { filterKey: requestedFilterKey, shown: requestedShown + RUN_PAGE_SIZE };
    await tick();
    suppressPageRevealAnnouncement = false;
  }
  // The missed runs are a schedule's, not a filter's: a filtered list leaves them out.
  const entries = $derived(
    runListEntries(rows, filtered ? [] : (schedules.data?.missed ?? []), shown),
  );
  const shownRuns = $derived(Math.min(shown, rows.length));

  // The clock the rows' waits and running durations are counted to: each second while a run on the
  // list is going, so its duration ticks in place, and each minute otherwise.
  const zone = viewerTimeZone();
  let now = $state(Date.now());
  const going = $derived(rows.some((row) => isRunRowRunning(row, now)));
  // The Cost column (COR-2525): above a phone the trailing track is one width in every row, with a
  // cost or without, as wide as the widest figure ("At least $1,204.50"), so the times before it end
  // at one edge, and a cost sits on the first line's baseline. A phone's row has no column: its cost
  // is the line under line two (`run-list-row.svelte`).
  const costColumn = $derived(
    phoneViewport.current ? {} : { trailingTrack: '9rem', trailingAlign: 'baseline' as const },
  );
  $effect(() => {
    const period = going ? RUNNING_CLOCK_MILLISECONDS : HOME_CLOCK_MILLISECONDS;
    // poll-reason: clock
    const timer = setInterval(() => {
      now = Date.now();
    }, period);
    return () => clearInterval(timer);
  });

  // The agents of the schedules' runs that are due, which are the only rows that say whether a
  // provider is connected for them (row 10h): only a list that has one asks, as the Schedules
  // list does, whether no provider is connected and which of those agents needs a model.
  const dueScheduleAgents = $derived(
    [
      ...new Set(
        everyRun
          .filter(
            (row) =>
              row.origin.kind === 'schedule' &&
              row.agentName !== null &&
              runStatusWord(row, now) === 'Scheduled',
          )
          .map((row) => row.agentName ?? ''),
      ),
    ].toSorted(),
  );
  const providerHold = createQuery(
    () => ({
      queryKey: ['runs', 'provider-hold', dueScheduleAgents.join(',')] as const,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const [attention, modelAgents] = await Promise.all([
          readScheduleAttention({ signal }),
          loadModelAgents(dueScheduleAgents, { signal }),
        ]);
        return { noProvider: attention.noProvider, modelAgents };
      },
      enabled: dueScheduleAgents.length > 0,
      retry: false,
    }),
    undefined,
  );
  // What holds a schedule from starting its due run (row 10h): the workflow whose file cannot
  // load, and no provider for an agent whose definition names a model.
  function scheduleHolds(scheduleId: string, agentName: string | null): readonly string[] {
    const blocked = schedules.data?.blockers?.get(scheduleId);
    const provider = providerHold.data;
    const needsModel = agentName !== null && provider?.modelAgents.has(agentName) === true;
    return [
      ...(blocked === undefined ? [] : [blocked]),
      ...(provider?.noProvider === true && needsModel ? [TASK_COPY.list.holds.noProvider] : []),
    ];
  }

  const agentNames = $derived(
    [
      ...new Set([
        ...(agents.data ?? []).map((agent) => agent.name),
        ...everyRun.flatMap((row) => (row.agentName === null ? [] : [row.agentName])),
        ...(filter.agent === undefined ? [] : [filter.agent]),
      ]),
    ].toSorted(),
  );

  // The workflows to filter by are the ones the runs ran on (row 52d), each named as a person
  // reads it, so "Chat with an agent" and "Release notes" are choices and `agentRun` is not.
  const workflowTypes = $derived(
    [
      ...new Set([
        ...everyRun.flatMap((row) => (row.workflowType == null ? [] : [row.workflowType])),
        ...(filter.workflow === undefined ? [] : [filter.workflow]),
      ]),
    ].toSorted((left, right) => workflowTypeName(left).localeCompare(workflowTypeName(right))),
  );

  // The steps runs failed at (COR-2535), offered to the Failed at step field: the names present in
  // the listed runs, and the one the address names.
  const failedSteps = $derived(
    [
      ...new Set([
        ...(serverFiltered ? (failedTasks.data ?? []) : (tasks.data ?? [])).flatMap((task) => {
          const label = task.failure?.step?.label;
          return label === undefined || label === '' ? [] : [label];
        }),
        ...(filter.failedStep === undefined ? [] : [filter.failedStep]),
      ]),
    ].toSorted(),
  );

  const segments = $derived<FilterSegment[]>(
    visibleRunSegments(counts, filter.status).map((value) => ({
      value,
      label: TASK_COPY.list.segments[value],
      // The counts wait for every read: a segment is not 0 because a read has not arrived.
      count: loading || settling ? 'pending' : counts[value],
    })),
  );
  // The runs that carry a state, which the Needs attention chip counts beside its label.
  const attentionCount = $derived(
    everyRun.filter((row) => (row.attention?.length ?? 0) > 0).length,
  );
  const facets = $derived<FacetDefinition[]>([
    {
      type: 'toggle',
      key: 'attention',
      label: RUN_ATTENTION_COPY.filter,
      tone: 'warning',
      menuOnly: !wideDesktop.current,
      ...(loading ? {} : { count: attentionCount }),
    },
    {
      type: 'choice',
      key: 'startedBy',
      label: TASK_COPY.startedByLabel,
      multiple: false,
      options: STARTED_BY_KINDS.map((value) => ({
        value,
        label: STARTED_BY_FILTER_LABELS[value],
      })),
    },
    {
      type: 'choice',
      key: 'workflow',
      label: TASK_COPY.workflowLabel,
      multiple: false,
      options: workflowTypes.map((value) => ({ value, label: workflowTypeName(value) })),
    },
    {
      type: 'choice',
      key: 'agent',
      label: TASK_COPY.agentLabel,
      multiple: false,
      options: agentNames.map((name) => ({ value: name, label: filterLabelOf(agentLabel(name)) })),
    },
    {
      type: 'toggle',
      key: 'retrying',
      label: TASK_COPY.retryingLabel,
      menuOnly: !wideDesktop.current,
    },
    {
      type: 'custom',
      key: 'failedStep',
      label: TASK_COPY.failedStepLabel,
      menuOnly: !wideDesktop.current,
      control: failedStepControl,
    },
  ]);
  // The chips that move into the Filter menu when the row cannot hold them, least used first: a
  // chip with a filter applied never moves, so an applied filter stays visible and removable
  // (row 52x). The Needs attention chip is left out of the order on purpose: the chips it does not
  // name fold after those it does, so it is the last to leave the row.
  const FOLD_ORDER = ['workflow', 'agent', 'startedBy'] as const;
  const appliedFilters = $derived<AppliedFilter[]>([
    ...(filter.attention === undefined
      ? []
      : [{ key: 'attention', value: 'On', label: RUN_ATTENTION_COPY.filter }]),
    ...(filter.startedBy === undefined
      ? []
      : [{ key: 'startedBy', value: filter.startedBy, label: TASK_COPY.startedByLabel }]),
    ...(filter.workflow === undefined
      ? []
      : [{ key: 'workflow', value: filter.workflow, label: TASK_COPY.workflowLabel }]),
    ...(filter.agent === undefined
      ? []
      : [{ key: 'agent', value: filter.agent, label: TASK_COPY.agentLabel }]),
    ...(filter.retrying === undefined
      ? []
      : [{ key: 'retrying', value: TASK_COPY.retryingOn, label: TASK_COPY.retryingLabel }]),
    ...(filter.failedStep === undefined
      ? []
      : [{ key: 'failedStep', value: filter.failedStep, label: TASK_COPY.failedStepLabel }]),
  ]);

  // What is typed in Search runs. The address holds it as typed, and the list reads it trimmed, so
  // a space at the end of a word is not taken back while it is typed.
  let typed = $state(untrack(() => filter.search ?? ''));

  function clearFilters(): void {
    typed = '';
    router.navigate('/runs', { replace: true });
  }

  function change(next: Record<string, string>): void {
    const params = new URLSearchParams(serializeRunFilter(filter));
    for (const [key, value] of Object.entries(next)) {
      if (value === '') params.delete(key);
      else params.set(key, value);
    }
    const query = params.toString();
    router.navigate(`/runs${query === '' ? '' : `?${query}`}`, { replace: true });
  }

  function search(query: string): void {
    typed = query;
    change({ q: query });
  }

  // A list built from what could be read would pass a missing goal or chat off as none: the runs
  // of a goal would be gone and the runs of a chat would lose their origin. Any of the three
  // failing with nothing cached is a failed list, and Try again reads the ones with nothing yet.
  const failed = $derived(
    (tasks.isError && tasks.data === undefined) ||
      (goals.isError && goals.data === undefined) ||
      (chats.isError && chats.data === undefined),
  );
  const failure = $derived(
    runListFailure([
      { operation: 'bureau.tasks.list', error: tasks.data === undefined ? tasks.error : null },
      { operation: 'bureau.goals.list', error: goals.data === undefined ? goals.error : null },
      { operation: 'bureau.contexts.list', error: chats.data === undefined ? chats.error : null },
    ]),
  );
  // The list held from the last filter while the one the address names is read: what it holds says
  // nothing of the filter on screen, so no count is told and no first use is declared from it.
  const settling = $derived(tasks.isPlaceholderData);

  // Cancel, in the status line a slow read shows, gives the read up: the rows are replaced by
  // "Loading canceled" and Try again, and the header and the bar stay. Reads that go on to deliver
  // (the fallback timer asks again) end it, because it is the state of a list with nothing yet.
  let canceled = $state(false);
  const showCanceled = $derived(canceled && loading);
  let filterBarRevealed = $state(false);
  $effect(() => {
    filterBarRevealed = false;
    if (!loading) return;
    // poll-reason: timer
    const timer = setTimeout(() => {
      filterBarRevealed = true;
    }, RUN_LIST_LOADING_DELAY_MILLISECONDS);
    return () => clearTimeout(timer);
  });
  function cancelLoading(): void {
    canceled = true;
    void queryClient.cancelQueries({
      queryKey: TASKS_QUERY_KEY,
    });
    void queryClient.cancelQueries({ queryKey: queryKeys.goals.runs() });
    void queryClient.cancelQueries({ queryKey: queryKeys.contexts.runs() });
  }
  function retry(): void {
    canceled = false;
    if (tasks.data === undefined) void tasks.refetch();
    if (goals.data === undefined) void goals.refetch();
    if (chats.data === undefined) void chats.refetch();
  }
  // A read the Bureau narrowed that lists nothing (the Needs attention filter included) is a filter
  // matching nothing, not a first use.
  const firstUse = $derived(
    !loading && !settling && !failed && !serverFiltered && everyRun.length === 0,
  );
  const noMatch = $derived(
    runNoMatchDescription(
      filter,
      filter.agent === undefined ? undefined : agentLabel(filter.agent),
    ),
  );
</script>

{#snippet failedStepControl({
  onValueChange,
  disabled,
}: {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
})}
  <RunFailedStep
    value={filter.failedStep ?? ''}
    steps={failedSteps}
    {disabled}
    onCommit={onValueChange}
  />
{/snippet}

{#snippet bar()}
  {#if wideDesktop.current}
    <div class="ib-runs__desktop-status">
      <SegmentedControl
        id="runs-status"
        label={TASK_COPY.statusLabel}
        value={filter.status ?? 'all'}
        onValueChange={(value) => change({ status: value === 'all' ? '' : value })}
      >
        {#each segments as segment (segment.value)}
          <Segment value={segment.value} count={segment.count} disabled={segment.disabled}>
            {segment.label}
          </Segment>
        {/each}
      </SegmentedControl>
    </div>
  {/if}
  <FilterBar
    layout={wideDesktop.current ? 'wide' : 'auto'}
    aria-label={TASK_COPY.filtersLabel}
    segments={wideDesktop.current ? [] : segments}
    segmentValue={filter.status ?? 'all'}
    segmentsLabel={TASK_COPY.statusLabel}
    {facets}
    {appliedFilters}
    foldOrder={FOLD_ORDER}
    searchQuery={typed}
    searchPlaceholder={TASK_COPY.list.searchPlaceholder}
    searchAriaLabel={TASK_COPY.list.searchLabel}
    onSegmentChange={(value) => change({ status: value === 'all' ? '' : value })}
    onSearchChange={search}
    onFacetChange={(key, value) =>
      // The Needs attention toggle is on or off: the address holds `1` for on.
      change({ [key]: key === 'attention' && value !== '' ? '1' : value })}
    onFilterRemove={(key) => change({ [key]: '' })}
  />
{/snippet}

<section
  class="ib-runs ib-records"
  aria-label={TASK_COPY.listHeading}
  data-page="runs"
  data-offline={connection.unreachable ? '' : undefined}
>
  {#if wideDesktop.current && connection.unreachable && !connection.shownInPlace && !restartActivity.active}
    <Banner
      preset={connectionBannerPreset(connection)}
      retryLabel={CONNECTION_RETRY_LABEL}
      dataUpdatedAt={connection.lastHealthyAt}
      retryInSeconds={connection.retryInSeconds}
      attempt={connection.browserOffline || connection.attempt === 0
        ? undefined
        : connection.attempt}
      maxAttempts={CONNECTION_MAX_ATTEMPTS}
      onRetry={() => void connection.retryNow()}
    />
  {/if}
  <StaleRegion stale={connection.unreachable} reason={CONNECTION_COPY.changesOff}>
    <!-- Starting a run needs no list, so the "+" stays live while the list loads (row 14m). Under a
         full error state it is drawn muted (inert, with its reason as its description), so Try again
         is the one strong action (row 53b). -->
    <PageHeader
      title={TASK_COPY.listHeading}
      {...phoneViewport.current ? {} : { description: TASK_COPY.list.description }}
      headingLevel={1}
      error={failed}
      createAction={{
        label: TASK_COPY.startRun,
        href: router.href(START_RUN_PATH),
        ...(failed ? { inertReason: TASK_COPY.list.loadFailed.startOffReason } : {}),
      }}
    />

    {#if !failed && !firstUse && (!loading || showCanceled || filterBarRevealed)}
      {@render bar()}
    {/if}

    {#if failed}
      <ErrorState
        bordered
        title={TASK_COPY.list.loadFailed.title}
        description={failure.description}
        detail={failure.detail}
        headingLevel={2}
        retryLabel={RETRY_LABEL}
        {...faultErrorStateAdvice(failure.fault, retry)}
      >
        {#snippet secondaryAction()}
          <Button
            variant="secondary"
            href={router.href(TASK_COPY.list.loadFailed.healthPath)}
            label={TASK_COPY.list.loadFailed.checkHealth}
          />
        {/snippet}
      </ErrorState>
    {:else if loading}
      <RunListStates
        kind={showCanceled ? 'canceled' : 'loading'}
        {now}
        {zone}
        onCancel={cancelLoading}
        onRetry={retry}
      />
    {:else if firstUse}
      <!-- The one list-page first use (owner report, 2026-11-19): Start run, and a chat beside it. -->
      <ListPageEmpty
        view="runs"
        title={TASK_COPY.empty.title}
        description={TASK_COPY.empty.description}
        create={{
          label: TASK_COPY.startRun,
          href: router.href(START_RUN_PATH),
        }}
        secondary={[
          {
            label: TASK_COPY.empty.chatAction,
            href: router.href(TASK_COPY.empty.chatPath),
          },
        ]}
      />
    {:else}
      {#if rows.length === 0}
        <EmptyState
          kind="filtered"
          title={TASK_COPY.noMatch.title}
          description={noMatch}
          headingLevel={2}
          clearFiltersLabel={TASK_COPY.clearAction}
          onClearFilters={clearFilters}
        />
      {:else}
        <div class="ib-runs__list">
          <DataList
            items={entries}
            key={(entry: RunListEntry) => entry.key}
            aria-label={TASK_COPY.list.rowsLabel}
            groupBy={(entry: RunListEntry) => runDayGroup(entry.at, now, zone)}
            insertionAnnouncement={(count) =>
              suppressPageRevealAnnouncement
                ? ''
                : `${String(count)} new run${count === 1 ? '' : 's'}`}
            {...costColumn}
          >
            {#snippet children(entry: RunListEntry)}
              {#if entry.kind === 'run'}
                <RunListRow
                  row={entry.row}
                  {now}
                  {zone}
                  {agentLabel}
                  {pluginTitle}
                  {scheduleCadence}
                  {scheduleHolds}
                  phoneWidth="viewport"
                  readable={entry.row.engineRun !== true || engineReadable}
                />
              {:else}
                <MissedRunsRow missed={entry.missed} {zone} {agentLabel} />
              {/if}
            {/snippet}
          </DataList>
          {#if shownRuns < rows.length}
            <LoadMore
              hasMore
              disabled={connection.unreachable}
              loadedCount={shownRuns}
              totalCount={rows.length}
              buttonLabel={TASK_COPY.loadMore}
              endOfListMessage=""
              itemLabel="runs"
              onLoadMore={showMore}
            />
          {/if}
        </div>
      {/if}
    {/if}
  </StaleRegion>
</section>

<style>
  @media (width < 640px) {
    /* A populated list needs its tighter row rhythm. First use stays on the shared list-page
       rhythm, so its EmptyState begins 16px below the header like every other list. */
    .ib-runs:has(.ib-runs__list) {
      gap: var(--cinder-space-2);
    }

    /* The offline notice already occupies the shell's phone band. Keep the retained list's
       controls together without spending another list gap, so four touch-safe rows remain above
       the tab bar at 320 by 640. */
    .ib-runs[data-offline]:has(.ib-runs__list) {
      gap: 0;
    }

    .ib-runs[data-offline] :global(.cinder-filter-bar) {
      margin-block-start: calc(var(--cinder-space-2) * -1);
    }
  }

  .ib-runs__desktop-status {
    margin-block-end: var(--cinder-space-2);
  }
</style>
