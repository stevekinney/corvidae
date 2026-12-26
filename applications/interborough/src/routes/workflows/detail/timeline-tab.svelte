<script lang="ts">
  /**
   * The run's steps: a list of every durable step the engine recorded (`getTimeline()`), each with
   * a waterfall bar, and the open step beside it with what went in, what came out. The list is a ListDetail, so it moves with `j` and `k`,
   * keeps the open step in the address (`?step=`), and shows one pane at a time on a narrow screen.
   * A run of ten steps or more offers a filter: All, Failed and Running (steps that have begun and
   * not ended); past 500 steps the list pages and offers a jump to a step number. This component is orchestration:
   * the sibling modules under `./steps/`, `./timeline/` and `./async-activity/` draw and map.
   *
   * ## Linked selection
   *
   * Opening a step sets the shared selection (`./timeline/timeline-selection-store.svelte.ts`),
   * which the Events section reads to show only that step's events; clearing it there leaves the
   * step open here. The selection is the step's number, minted as `step-<n>`.
   *
   * ## The step that opens itself
   *
   * Beside the list, the step a failed run ended on, the one a run is in, or a finished run's only one
   * is open from the start.
   * Nobody chose it, so it neither filters the Events section nor goes in the address.
   *
   * ## What a step can do
   *
   * An activity waiting on an outside completion offers Complete, a stream offers its stored
   * chunks, and an activity that ran on a worker offers that worker's record. Each is a separate
   * component mounted in the open step, so a step that offers none shows none.
   *
   * ## Logs
   *
   * The lines the run logged are read once, under the same query as the Details rail's whole log,
   * and placed under the entry they belong to (`../runs/run-logs-data.ts`). The open step lists
   * its own lines, and the lines logged before the first step sit above the list. A run whose lines
   * cannot be placed shows none here; the rail still lists them whole.
   */
  import {
    Alert,
    Button,
    Collapsible,
    EmptyState,
    ErrorState,
    Input,
    ListDetail,
    SegmentedControl,
    Segment,
    Skeleton,
  } from '@lostgradient/cinder';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import type {
    HttpClient,
    WorkflowFinalizerStatus,
    WorkflowTimelineEntry,
  } from '@lostgradient/weft';
  import type { WorkflowReadState as WorkflowState } from '~/src/lib/client.ts';
  import { tick, untrack } from 'svelte';
  import { MediaQuery, SvelteSet } from 'svelte/reactivity';

  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { RUN_STEPS_COPY, RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { routerSelectionLocationFor } from '~/src/lib/router-selection-location.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { howItRanPane } from '../runs/how-it-ran-pane.svelte.ts';
  import LogLines from '../runs/log-lines.svelte';
  import type { InstanceTimelineNames } from '../runs/run-instance.ts';
  import {
    LOGS_OPERATION,
    fetchRunLogs,
    placeLogLines,
    workflowLogsQueryKey,
    type LogsClient,
  } from '../runs/run-logs-data.ts';

  import { attachPendingActivitiesToSteps } from './async-activity/async-activity-matching.ts';
  import {
    pendingAsyncActivitiesQueryKey,
    pendingAsyncActivityObservations,
    PENDING_ASYNC_ACTIVITY_OPERATION,
  } from './async-activity/async-activity-query.ts';
  import AsyncActivityDrawer from './async-activity/async-activity-drawer.svelte';
  import ActivityWorkerProvenance from './async-activity/activity-worker-provenance.svelte';
  import RemoteTaskStep from './remote-task-step.svelte';
  import {
    countSteps,
    countTries,
    documentStepTitles,
    pausesAfterTries,
    stepNumbers,
    tryNumbers,
  } from './steps/document-step-titles.ts';
  import StepDetail from './steps/step-detail.svelte';
  import StepRow from './steps/step-row.svelte';
  import StepTriesHeading from './steps/step-tries-heading.svelte';
  import { earlierTries, groupTries } from './steps/step-tries.ts';
  import { openStepNumbers, stepWaterfall } from '@lostgradient/interborough-plugin/step-waterfall';
  import StreamChunksView from './streams/stream-chunks-view.svelte';
  import type { StreamChunksClient } from './streams/stream-chunks-data.ts';
  import FinalizerStrip from './timeline/finalizer-strip.svelte';
  import {
    TIMELINE_QUICK_FILTERS,
    filterTimelineEntries,
    needsTimelinePagination,
    timelineEntriesForPage,
    timelinePageCount,
    timelinePageForStep,
    timelineQuickFilterLabel,
    type TimelineQuickFilter,
  } from './timeline/timeline-filters.ts';
  import { isTerminalStatus } from './workflow-status.ts';
  import { openingScroll } from './steps/opening-scroll.ts';
  import { stepNumberFromRunStepId, timelineStepId } from './timeline/timeline-mapping.ts';
  import {
    setTimelineSelection,
    timelineSelectionFor,
  } from './timeline/timeline-selection-store.svelte.ts';
  import type { WorkflowLiveObservations } from './timeline/workflow-live-observations.svelte.ts';
  import { fetchWorkflowTimeline, workflowTimelineQueryKey } from './workflow-timeline-data.ts';
  import {
    getPrincipalStore,
    hasPrincipalStore,
    principalQueryScope,
  } from '~/src/lib/scopes.svelte.ts';

  interface TimelineTabProps {
    readonly client: {
      readonly operations: Pick<
        HttpClient['operations'],
        | typeof PENDING_ASYNC_ACTIVITY_OPERATION
        | 'weft.workflows.timeline.get'
        | 'weft.activities.complete'
        | 'weft.activities.fail'
      > &
        Partial<Pick<HttpClient['operations'], 'weft.tasks.get'>> &
        Partial<StreamChunksClient['operations']> &
        LogsClient['operations'];
    };
    readonly workflow: WorkflowState;
    readonly documentWorkflow?: boolean | undefined;
    /** What names the steps of a workflow file's run; without it each has the engine's name. */
    readonly names?: InstanceTimelineNames | undefined;
    readonly liveObservations: WorkflowLiveObservations;
    /** `weft.workflows.finalizer.get` result, fetched once by `runs/run-engine.svelte.ts` and shared with the header badge — see `finalizer-strip.svelte`'s module doc. */
    readonly finalizerStatus: WorkflowFinalizerStatus | null | undefined;
    /** Whether the principal holds `streams:read`, which a stream's chunks need. Without it no stream link renders. */
    readonly canReadStreams?: boolean | undefined;
    /** The present moment, for the bar of a step still going; the run page passes its ticking clock. */
    readonly now?: number | undefined;
  }

  let {
    client,
    workflow,
    documentWorkflow = false,
    names,
    liveObservations,
    finalizerStatus,
    canReadStreams = false,
    now,
  }: TimelineTabProps = $props();

  const timelinePrincipal = hasPrincipalStore() ? getPrincipalStore() : undefined;
  const timelineQuery = createQuery(() => ({
    queryKey: [
      ...workflowTimelineQueryKey(workflow.id),
      principalQueryScope(timelinePrincipal?.principal ?? null),
    ],
    queryFn: () => fetchWorkflowTimeline(client, workflow.id),
  }));

  const queryClient = useQueryClient();
  const pendingAsyncActivitiesQuery = createQuery(() => ({
    queryKey: pendingAsyncActivitiesQueryKey(workflow.id),
    queryFn: () =>
      client.operations[PENDING_ASYNC_ACTIVITY_OPERATION]({
        workflowId: workflow.id,
        limit: 200,
      }),
  }));

  const entries = $derived(timelineQuery.data ?? []);
  const titles = $derived(documentStepTitles(entries, names?.steps, names?.reachedAt));

  const numbers = $derived(stepNumbers(entries, names, documentWorkflow));
  const tries = $derived(tryNumbers(entries, numbers, documentWorkflow));
  const numberDigits = $derived(
    numbers.size === 0 ? 0 : String(Math.max(...numbers.values())).length,
  );

  /** The try each pause between tries follows. The pause is shown under that try, not as a row. */
  const pauses = $derived(pausesAfterTries(entries, documentWorkflow));
  const rows = $derived(entries.filter((entry) => !pauses.has(entry.step)));
  const stepCount = $derived(countSteps(rows, numbers));

  /** The pause after the try at `step`. One a restart issued again is the last of them. */
  function pauseAfter(step: number): WorkflowTimelineEntry | undefined {
    return entries.findLast((entry) => pauses.get(entry.step) === step);
  }

  /** What an action on a step calls it: its title, else the engine's name for it. */
  function actionLabel(entry: WorkflowTimelineEntry): string {
    return titles.get(entry.step) ?? entry.operationLabel;
  }

  // The same query as the Details rail's Logs section, so the two share one read.
  const logsQuery = createQuery(() => ({
    queryKey: workflowLogsQueryKey(workflow.id),
    queryFn: () => fetchRunLogs(client, workflow.id),
    enabled: client.operations[LOGS_OPERATION] !== undefined,
  }));
  const placement = $derived(placeLogLines(entries, logsQuery.data?.lines ?? []));
  const linesBeforeFirstStep = $derived(placement.kind === 'by-step' ? placement.beforeFirst : []);
  let beforeFirstOpen = $state(false);

  /** The lines placed under one entry, by its checkpoint key, and under the pause after it. */
  function linesUnder(step: number) {
    if (placement.kind !== 'by-step') return undefined;
    const { byStep } = placement;
    return entries.flatMap((entry) =>
      entry.step === step || pauses.get(entry.step) === step ? (byStep.get(entry.step) ?? []) : [],
    );
  }

  // One scale for every step of the run, whatever page or filter is showing.
  const openSteps = $derived(openStepNumbers(entries, workflow.status));
  const bars = $derived(
    stepWaterfall(entries, {
      runStartedAt: workflow.createdAt,
      now: now ?? Date.now(),
      runStatus: workflow.status,
    }),
  );

  let quickFilter = $state<TimelineQuickFilter>('all');
  /** The rows the run is still in: a run in a pause is still at the try it will make again. */
  const openRows = $derived(new Set([...openSteps].map((step) => pauses.get(step) ?? step)));
  const filteredEntries = $derived(filterTimelineEntries(rows, quickFilter, openRows));
  const failedCount = $derived(filterTimelineEntries(rows, 'failed', openRows).length);
  const shownCount = $derived(countSteps(filteredEntries, numbers));

  const shownTries = $derived(countTries(filteredEntries, numbers, tries));

  let pageIndex = $state(0);
  let selectedKey = $state<string | null>(null);

  function changeQuickFilter(next: TimelineQuickFilter): void {
    quickFilter = next;
    pageIndex = 0;
  }

  /** The tries of a step that follow each other in the list, by each one's `step`. */
  const groups = $derived(
    new Map(
      groupTries(filteredEntries, numbers, tries).flatMap((group) =>
        group.map((entry) => [entry.step, group] as const),
      ),
    ),
  );
  /** The steps, by number, whose earlier tries a person asked to see. */
  const unfolded = new SvelteSet<number | undefined>();

  /** Whether `entry` is an earlier try with no row now. The open try always has one. */
  function folded(entry: WorkflowTimelineEntry): boolean {
    const group = groups.get(entry.step);
    return (
      group !== undefined &&
      !unfolded.has(numbers.get(entry.step)) &&
      String(entry.step) !== selectedKey &&
      earlierTries(group).includes(entry)
    );
  }

  /**
   * Shows or hides the earlier tries. The heading is drawn over the first try shown, so its button is
   * a new one after this, and takes the focus the pressed one had.
   */
  async function toggleEarlierTries(number: number | undefined): Promise<void> {
    if (!unfolded.delete(number)) unfolded.add(number);
    await tick();
    frame?.querySelector<HTMLElement>(`[data-step-tries="${String(number)}"] button`)?.focus();
  }

  const visibleEntries = $derived(filteredEntries.filter((entry) => !folded(entry)));
  const paginated = $derived(needsTimelinePagination(visibleEntries.length));
  const pageCount = $derived(timelinePageCount(visibleEntries.length));
  const pageEntries = $derived(
    paginated ? timelineEntriesForPage(visibleEntries, pageIndex) : visibleEntries,
  );
  /** The entry whose row a group's heading goes over: its first one on the page. */
  const headed = $derived(
    new Set(
      pageEntries.filter((entry, position) => {
        const group = groups.get(entry.step);
        const above = pageEntries[position - 1];
        return group !== undefined && (above === undefined || !group.includes(above));
      }),
    ),
  );

  /** The pauses that ended between the tries of `group`, which its heading sums up. */
  function waitsInside(group: readonly WorkflowTimelineEntry[]): readonly WorkflowTimelineEntry[] {
    return group.slice(0, -1).flatMap((entry) => {
      const pause = pauseAfter(entry.step);
      return pause?.status === 'completed' ? [pause] : [];
    });
  }

  /** The last try there is of the step `entry` is a try of, whatever the filter leaves out. */
  function lastTry(entry: WorkflowTimelineEntry): WorkflowTimelineEntry {
    return rows.findLast((row) => numbers.get(row.step) === numbers.get(entry.step)) ?? entry;
  }

  // Called once at component init, not reactively: `timelineSelectionFor`
  // both reads AND (conditionally) mutates the shared module-level store,
  // which Svelte forbids inside a `$derived` evaluation. `workflow.id` is
  // stable for this component's whole lifetime regardless (the route
  // outlet's `{#key router.pathname}` guarantees a fresh mount per workflow
  // id change — see `timeline-selection-store.svelte.ts`'s module doc).
  // `untrack()` makes that one-time read explicit instead of triggering the
  // `state_referenced_locally` compiler warning.
  timelineSelectionFor(untrack(() => workflow.id));

  /** Below this width the list and the open step take turns, so each keeps room to read. */
  const STEPS_PUSH_BELOW = 600;
  const STEP_PARAMETER = 'step';
  const STEPS_LIST_WIDTH = 280;
  /**
   * From this many rows the list has a filter, and scrolls in a frame of its own. Tries that start
   * folded are not among them, so asking to see a few changes neither.
   */
  const LONG_LIST_FROM = 10;
  const longList = $derived(
    rows.length -
      groupTries(rows, numbers, tries).reduce(
        (total, group) => total + earlierTries(group).length,
        0,
      ) >=
      LONG_LIST_FROM,
  );
  /** A list this long scrolls in its frame however it came to be, so the open step stays beside it. */
  const TALL_LIST_FROM = 20;
  const scrolls = $derived(longList || pageEntries.length >= TALL_LIST_FROM);
  /** A phone: the steps and the open step start on the page's left edge and use its whole width. */
  const phone = new MediaQuery('(max-width: 37.49rem)', false);

  // The run page has two addresses, and the outlet mounts this fresh for each, so the address it
  // was opened at is the one its selection belongs to.
  const address = routerSelectionLocationFor(untrack(() => router.pathname));
  /** The step that opened itself, until a person chooses one. */
  let automaticKey: string | null = null;
  const selectionLocation = {
    ...address,
    // An address kept from when a pause was a row of its own opens the try it follows.
    read: (parameter: string) => {
      const key = address.read(parameter);
      const owner = key === null ? undefined : pauses.get(Number(key));
      return owner === undefined ? key : String(owner);
    },
    write: (parameter: string, key: string | null) => {
      if (key === null || key !== automaticKey) address.write(parameter, key);
    },
  };
  const openEntry = $derived(
    selectedKey === null ? undefined : entries.find((entry) => String(entry.step) === selectedKey),
  );

  // An open step that takes the list's place has a way back of its own. The pane is given back when
  // the step closes, and when the steps leave the page.
  const pane = howItRanPane();
  $effect(() => {
    if (pane === undefined || openEntry === undefined || frameWidth >= STEPS_PUSH_BELOW) return;
    pane.filled = true;
    return () => {
      pane.filled = false;
    };
  });

  /** Links the open step to the Events section, which shows only that step's events. */
  function changeSelection(key: string | null): void {
    automaticKey = null;
    const step = key === null ? null : Number(key);
    setTimelineSelection(step !== null && Number.isSafeInteger(step) ? timelineStepId(step) : null);
  }

  /** Chooses a step. The one that opened itself is already selected, so the list reports no change. */
  function chooseStep(key: string, open: () => void): void {
    if (key === automaticKey) {
      changeSelection(key);
      selectionLocation.write(STEP_PARAMETER, key);
    }
    open();
  }

  let frame = $state<HTMLElement>();
  let frameWidth = $state(0);
  let frameHeight = $state(0);
  /** A run's only step. However many tries it took, the last of them stands for it. */
  const onlyStep = $derived(
    stepCount === 1
      ? (rows.findLast((entry) => numbers.has(entry.step)) ?? rows.at(-1))
      : undefined,
  );
  const failedStep = $derived(
    workflow.status === 'completed' || workflow.status === 'cancelled'
      ? undefined
      : entries.findLast((entry) => entry.status === 'failed' || entry.status === 'timed-out'),
  );
  const leadingStep = $derived(
    isTerminalStatus(workflow.status)
      ? (failedStep ?? onlyStep)
      : rows.findLast((entry) => openRows.has(entry.step)),
  );
  // Once, and only where both panes show: a step that opened itself on a narrow screen would hide
  // the list. The list reads the address as it mounts, before the frame has a width.
  let opened = false;
  $effect(() => {
    if (opened || frameWidth < STEPS_PUSH_BELOW || leadingStep === undefined) return;
    opened = true;
    if (untrack(() => selectedKey) !== null) return;
    automaticKey = String(leadingStep.step);
    selectedKey = automaticKey;
    void tick().then(revealOpenRow);
  });

  /** Empty room after the last row, so a list opened near its end still starts on a whole row. */
  let roomAfter = $state(0);
  /** The list as it was last opened, and how far down. */
  let revealed: { readonly list: HTMLElement; readonly top: number } | undefined;
  /** That list, and how wide it is. The split narrows it a moment after the frame it sits in. */
  let openedList = $state.raw<HTMLElement>();
  let listWidth = $state(0);
  $effect(() => {
    const list = openedList;
    if (list === undefined) return;
    const observer = new ResizeObserver(() => {
      listWidth = list.clientWidth;
    });
    observer.observe(list);
    return () => observer.disconnect();
  });

  /** Scrolls a long list, and never the page, to where `openingScroll` says it opens. */
  async function revealOpenRow(): Promise<void> {
    const drawn = [...(frame?.querySelectorAll<HTMLElement>('[data-step-row]') ?? [])];
    const open = drawn.findIndex((row) => row.dataset['stepRow'] === automaticKey);
    let list = drawn[open]?.parentElement;
    while (list && list !== frame && list.scrollHeight <= list.clientHeight)
      list = list.parentElement;
    if (!list || list === frame) return;
    const start = list.getBoundingClientRect().top - list.scrollTop;
    const edges = drawn.map((row) => {
      const box = (row.closest('li') ?? row).getBoundingClientRect();
      return { top: box.top - start, bottom: box.bottom - start };
    });
    const failed = pageEntries.findLastIndex(
      (entry, position) =>
        position <= open && (entry.status === 'failed' || entry.status === 'timed-out'),
    );
    const openTry = pageEntries[open];
    if (openTry === undefined) return;
    const { top, room } = openingScroll(
      edges,
      list.clientHeight,
      open,
      failed === -1 ? undefined : failed,
      pageEntries.findIndex(
        (entry) => groups.get(entry.step)?.includes(openTry) ?? entry === openTry,
      ),
    );
    roomAfter = room;
    await tick();
    list.scrollTop = top;
    revealed = { list, top: list.scrollTop };
    openedList = list;
  }

  // A list that changes size opens again, until a person scrolls it or chooses a step: its rows are
  // another height, and so is how much of it shows. A list that grew may have been moved by the
  // browser, to the last place it can now scroll to.
  $effect(() => {
    void frameWidth;
    void frameHeight;
    void listWidth;
    if (revealed === undefined || automaticKey === null) return;
    const { list, top } = revealed;
    const furthest = list.scrollHeight - list.clientHeight;
    if (Math.abs(list.scrollTop - Math.min(top, furthest)) <= 1) void untrack(revealOpenRow);
  });

  /** How long a step the run is still in has taken. */
  function elapsedOf(entry: WorkflowTimelineEntry): number | undefined {
    return openSteps.has(entry.step) && bars.has(entry.step)
      ? Math.max(0, (now ?? Date.now()) - entry.timestamp)
      : undefined;
  }

  let jumpToStepText = $state('');

  function jumpToStep(): void {
    const step = Number(jumpToStepText.trim());
    if (!Number.isSafeInteger(step)) return;
    // By the number its row shows; a step kept without one is found by its key.
    const chosen =
      visibleEntries.find((entry) => numbers.get(entry.step) === step) ??
      visibleEntries.find((entry) => !numbers.has(entry.step) && entry.step === step);
    const target = chosen === undefined ? null : timelinePageForStep(visibleEntries, chosen.step);
    if (target !== null) pageIndex = target;
  }

  // A step opened from the address (`?step=450`) can be on a later page than the first, and the list
  // finds an open step only among the rows it shows. So when the selection changes to a step on
  // another page, the page follows it once. The page is left alone after that, so paging away from
  // the open step does not snap back.
  let pageFollowedKey: string | null = null;
  $effect(() => {
    const key = selectedKey;
    const candidates = visibleEntries;
    if (key === null) {
      pageFollowedKey = null;
      return;
    }
    if (key === pageFollowedKey) return;
    const target = timelinePageForStep(candidates, Number(key));
    if (target === null) return;
    pageFollowedKey = key;
    if (untrack(() => pageIndex) !== target) pageIndex = target;
  });

  const attachedPendingActivities = $derived(
    attachPendingActivitiesToSteps(
      pendingAsyncActivityObservations(pendingAsyncActivitiesQuery.data?.items ?? []),
      entries,
    ),
  );
  const unattachedPendingActivities = $derived(
    attachedPendingActivities.filter((activity) => activity.stepId === null),
  );

  // A stream step links to a view of its stored chunks (COR-1462), for a principal who can read them.
  const streamChunksOperation = $derived(client.operations['weft.workflows.streams.chunks']);
  const streamsClient = $derived.by((): StreamChunksClient | undefined =>
    canReadStreams && streamChunksOperation !== undefined
      ? { operations: { 'weft.workflows.streams.chunks': streamChunksOperation } }
      : undefined,
  );
  let openStreamKey = $state<string | null>(null);

  /** The stream operation behind a top-level mapped step, whose label is the stream's key. */
  function streamEntryFor(stepId: string): WorkflowTimelineEntry | undefined {
    const stepNumber = stepNumberFromRunStepId(stepId);
    if (stepNumber === null || stepId !== timelineStepId(stepNumber)) return undefined;
    return entries.find(
      (candidate) => candidate.step === stepNumber && candidate.operationType === 'stream',
    );
  }

  /** The timeline step whose settled-activity provenance is open. */
  let provenanceStep = $state<number | null>(null);
  const readTask = $derived(client.operations['weft.tasks.get']);

  /**
   * The settled activity entry behind a mapped step that names the ledger record it ran as. The
   * identity is Weft's own (`WorkflowTimelineEntry.taskOperationId`), never rebuilt from the step.
   */
  function settledActivityEntry(stepId: string): WorkflowTimelineEntry | undefined {
    const stepNumber = stepNumberFromRunStepId(stepId);
    if (stepNumber === null || stepId !== timelineStepId(stepNumber)) return undefined;
    return entries.find(
      (candidate) =>
        candidate.step === stepNumber &&
        candidate.operationType === 'activity' &&
        candidate.status !== 'running' &&
        candidate.taskOperationId !== undefined,
    );
  }

  /**
   * The ledger key behind a mapped activity step, when the step may be remote. A step whose entry
   * names its record (`taskOperationId`) is remote, and the key is that id. A running step names
   * none, so a step with a live pending-activity observation is keyed by that observation's
   * `token`, the ledger key B13's in-flight drawer reads, and is `probe`d: it is offered only if
   * the ledger holds a record for the token. Never the pending record's own `operationId`.
   */
  function remoteTaskFor(
    stepId: string,
  ): { label: string; operationId: string; probe: boolean } | undefined {
    const stepNumber = stepNumberFromRunStepId(stepId);
    if (stepNumber === null || stepId !== timelineStepId(stepNumber)) return undefined;
    const found = entries.find(
      (candidate) => candidate.step === stepNumber && candidate.operationType === 'activity',
    );
    if (found === undefined) return undefined;
    if (found.taskOperationId !== undefined) {
      return { label: actionLabel(found), operationId: found.taskOperationId, probe: false };
    }
    if (found.status !== 'running') return undefined;
    const pending = attachedPendingActivities.find((candidate) => candidate.stepId === stepId);
    return pending === undefined
      ? undefined
      : { label: actionLabel(found), operationId: pending.token, probe: true };
  }

  let openDrawerToken = $state<string | null>(null);
  const openActivity = $derived(
    attachedPendingActivities.find((activity) => activity.token === openDrawerToken) ?? null,
  );

  function closeDrawer(): void {
    openDrawerToken = null;
  }

  function handleResolved(token: string): void {
    liveObservations.forgetToken(token);
    void queryClient.invalidateQueries({
      queryKey: pendingAsyncActivitiesQueryKey(workflow.id),
    });
    openDrawerToken = null;
  }
</script>

<div class="weft-timeline-tab">
  <FinalizerStrip baseStatus={workflow.status} status={finalizerStatus} />

  {#each unattachedPendingActivities as activity (activity.token)}
    <Alert variant="warning">
      <span class="weft-timeline-tab__unattached-name">{activity.activityName}</span>
      {RUN_STEPS_COPY.awaitingCompletion}. {RUN_STEPS_COPY.unattachedNote}
      <Button
        variant="secondary"
        size="sm"
        label={RUN_STEPS_COPY.complete}
        onclick={() => (openDrawerToken = activity.token)}
      />
    </Alert>
  {/each}

  {#if timelineQuery.isPending}
    <Skeleton height="8rem" />
  {:else if timelineQuery.isError}
    <ErrorState
      variant="flat"
      title={RUN_STEPS_COPY.loadFailedTitle}
      description={timelineQuery.error.message}
      headingLevel={3}
      retryLabel={RETRY_LABEL}
      {...faultErrorStateAdvice(timelineQuery.error, () => void timelineQuery.refetch())}
    />
  {:else if entries.length === 0}
    <EmptyState
      kind="first-use"
      headingLevel={3}
      title={RUN_STEPS_COPY.emptyTitle}
      description={RUN_STEPS_COPY.emptyDescription}
    />
  {:else}
    {#if linesBeforeFirstStep.length > 0}
      <section data-section="logs-before-first-step">
        <Collapsible
          lazy
          bind:open={beforeFirstOpen}
          trigger={RUN_STEPS_COPY.logsBeforeFirst(linesBeforeFirstStep.length)}
        >
          <LogLines lines={linesBeforeFirstStep} label={RUN_STEPS_COPY.logsBeforeFirstListLabel} />
        </Collapsible>
      </section>
    {/if}
    <div
      class="ib-steps-frame"
      style:--ib-step-number-digits={numberDigits}
      data-phone={phone.current ? '' : undefined}
      data-stacked={frameWidth < STEPS_PUSH_BELOW ? '' : undefined}
      data-long={scrolls && frameWidth >= STEPS_PUSH_BELOW ? '' : undefined}
      data-testid="run-steps"
      bind:this={frame}
      bind:clientWidth={frameWidth}
      bind:clientHeight={frameHeight}
    >
      <ListDetail
        items={pageEntries}
        key={(entry: WorkflowTimelineEntry) => String(entry.step)}
        label={RUN_STEPS_COPY.listLabel}
        detailLabel={RUN_STEPS_COPY.detailLabel}
        emptyTitle={RUN_STEPS_COPY.chooseTitle}
        emptyDescription={RUN_STEPS_COPY.chooseDescription}
        flushList={phone.current}
        flushDetail={phone.current}
        backLabel={RUN_STEPS_COPY.allSteps}
        selectionParameter={STEP_PARAMETER}
        {selectionLocation}
        bind:selectedKey
        onSelectedKeyChange={changeSelection}
        storageKey="interborough-run-steps"
        pushBelow={STEPS_PUSH_BELOW}
        defaultListWidth={STEPS_LIST_WIDTH}
      >
        {#snippet header()}
          <h3 class="ib-steps-heading">
            {RUN_STEPS_COPY.heading(
              shownCount,
              stepCount,
              !isTerminalStatus(workflow.status),
              shownTries,
            )}
          </h3>
          {#if longList}
            <SegmentedControl
              id={`timeline-quick-filter-${workflow.id}`}
              label={RUN_STEPS_COPY.filterLabel}
              labelVisible={false}
              density="toolbar"
              value={quickFilter}
              onValueChange={changeQuickFilter}
            >
              {#each TIMELINE_QUICK_FILTERS as filter (filter)}
                <Segment
                  value={filter}
                  {...filter === 'failed' && failedCount > 0 ? { count: failedCount } : {}}
                >
                  {timelineQuickFilterLabel(filter)}
                </Segment>
              {/each}
            </SegmentedControl>
          {/if}
          {#if paginated}
            <nav class="ib-steps-pagination" aria-label={RUN_STEPS_COPY.paginationLabel}>
              <Button
                variant="ghost"
                size="sm"
                label={RUN_STEPS_COPY.previous}
                disabled={pageIndex === 0}
                onclick={() => (pageIndex = Math.max(0, pageIndex - 1))}
              />
              <span class="ib-steps-pagination__label">
                {RUN_STEPS_COPY.page(pageIndex + 1, pageCount)}
              </span>
              <Button
                variant="ghost"
                size="sm"
                label={RUN_STEPS_COPY.next}
                disabled={pageIndex >= pageCount - 1}
                onclick={() => (pageIndex = Math.min(pageCount - 1, pageIndex + 1))}
              />
              <Input
                id={`timeline-jump-to-step-${workflow.id}`}
                label={RUN_STEPS_COPY.jumpToStep}
                labelVisible={false}
                placeholder={RUN_STEPS_COPY.jumpToStep}
                inputmode="numeric"
                bind:value={jumpToStepText}
                onkeydown={(event) => {
                  if (event.key === 'Enter') jumpToStep();
                }}
              />
              <Button variant="ghost" size="sm" label={RUN_STEPS_COPY.go} onclick={jumpToStep} />
            </nav>
          {/if}
        {/snippet}
        {#snippet list(entry, row)}
          {@const group = groups.get(entry.step)}
          {@const after = pauseAfter(entry.step)}
          {@const pause =
            group !== undefined && after !== undefined && waitsInside(group).includes(after)
              ? undefined
              : after}
          {#if group !== undefined && headed.has(entry)}
            {@const number = numbers.get(entry.step)}
            {@const earlier = earlierTries(group)}
            {@const last = lastTry(entry)}
            <StepTriesHeading
              {group}
              title={titles.get(last.step)}
              {number}
              count={countTries(group, numbers, tries)}
              {last}
              open={openRows.has(last.step)}
              elapsed={group.includes(last) ? elapsedOf(last) : undefined}
              waits={waitsInside(group)}
              {bars}
              hidden={earlier.filter(folded).length}
              expanded={unfolded.has(number)}
              onToggle={earlier.length === 0 ? undefined : () => void toggleEarlierTries(number)}
            />
          {/if}
          <StepRow
            {entry}
            title={titles.get(entry.step)}
            number={numbers.get(entry.step)}
            tryNumber={tries.get(entry.step)}
            grouped={group === undefined ? undefined : lastTry(entry).status}
            bar={bars.get(entry.step)}
            open={openSteps.has(entry.step)}
            elapsed={elapsedOf(entry)}
            pause={pause === undefined
              ? undefined
              : { entry: pause, open: openSteps.has(pause.step), elapsed: elapsedOf(pause) }}
            row={{ ...row, open: () => chooseStep(String(entry.step), row.open) }}
          />
        {/snippet}
        {#snippet listFooter()}
          <div style:block-size={`${String(roomAfter)}px`}></div>
        {/snippet}
        {#snippet listEmpty()}
          <EmptyState
            kind="filtered"
            headingLevel={4}
            title={RUN_STEPS_COPY.filteredTitle}
            description={RUN_STEPS_COPY.filteredDescription}
            onClearFilters={() => changeQuickFilter('all')}
            clearFiltersLabel={RUN_STEPS_COPY.showAll}
          />
        {/snippet}
        {#snippet empty()}
          <EmptyState
            kind="first-use"
            headingLevel={4}
            title={RUN_STEPS_COPY.chooseTitle}
            description={RUN_STEPS_COPY.chooseDescription}
          />
        {/snippet}
        {#snippet detail(entry)}
          <StepDetail
            {entry}
            title={titles.get(entry.step)}
            number={numbers.get(entry.step)}
            tryNumber={tries.get(entry.step)}
            documentSteps={names?.steps}
            documentWorkflowId={documentWorkflow ? workflow.id : undefined}
            bar={bars.get(entry.step)}
            open={openSteps.has(entry.step)}
            logs={linesUnder(entry.step)}
            elapsed={elapsedOf(entry)}
            actions={stepActions}
          />
        {/snippet}
      </ListDetail>
    </div>
  {/if}

  {#if streamsClient !== undefined && openStreamKey !== null}
    {#key openStreamKey}
      <StreamChunksView
        client={streamsClient}
        workflowId={workflow.id}
        streamKey={openStreamKey}
        status={workflow.status}
        onClose={() => (openStreamKey = null)}
      />
    {/key}
  {/if}
</div>

{#snippet stepActions()}
  <!-- Reads the open step, so a step that offers nothing renders nothing. -->
  {#if openEntry !== undefined}
    {@const stepId = timelineStepId(openEntry.step)}
    {@const activity = attachedPendingActivities.find((candidate) => candidate.stepId === stepId)}
    {#if activity}
      <div class="weft-timeline-tab__step-async">
        <span>{RUN_STEPS_COPY.awaitingCompletion}</span>
        <Button
          variant="secondary"
          size="sm"
          label={RUN_STEPS_COPY.complete}
          onclick={() => (openDrawerToken = activity.token)}
        />
      </div>
    {/if}
    {@const stream = streamsClient === undefined ? undefined : streamEntryFor(stepId)}
    {#if stream !== undefined}
      <div class="weft-timeline-tab__step-stream">
        <Button
          variant="ghost"
          size="sm"
          label={RUN_DETAIL_COPY.streams.viewChunks(stream.operationLabel)}
          aria-expanded={openStreamKey === stream.operationLabel}
          onclick={() => (openStreamKey = stream.operationLabel)}
        />
      </div>
    {/if}
    {@const remote = readTask === undefined ? undefined : remoteTaskFor(stepId)}
    {#if remote !== undefined && readTask !== undefined}
      {#key remote.operationId}
        <RemoteTaskStep
          operationId={remote.operationId}
          label={remote.label}
          {readTask}
          probe={remote.probe}
        />
      {/key}
    {/if}
    {@const settled = readTask === undefined ? undefined : settledActivityEntry(stepId)}
    {#if settled?.taskOperationId !== undefined && readTask !== undefined}
      <div class="weft-timeline-tab__step-provenance">
        <Button
          variant="ghost"
          size="sm"
          label={RUN_STEPS_COPY.workerProvenanceFor(actionLabel(settled))}
          aria-expanded={provenanceStep === settled.step}
          onclick={() => (provenanceStep = provenanceStep === settled.step ? null : settled.step)}
        />
        {#if provenanceStep === settled.step}
          <ActivityWorkerProvenance operationId={settled.taskOperationId} {readTask} />
        {/if}
      </div>
    {/if}
  {/if}
{/snippet}

{#if openActivity}
  <AsyncActivityDrawer
    {client}
    open={true}
    activity={openActivity}
    onClose={closeDrawer}
    onResolved={handleResolved}
  />
{/if}

<style>
  .weft-timeline-tab {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-width: 0;
  }

  .weft-timeline-tab__unattached-name {
    font-weight: 600;
  }

  /* A short run's frame is as tall as what it holds, so nothing in it scrolls and no pane is mostly
   * empty (COR-2489). A long one's has a height, and each pane scrolls in it, but only while the
   * panes are side by side: one pane at a time does not scroll, so a height would cut rows off. */
  .ib-steps-frame {
    --ib-step-arrow: 0px;

    min-inline-size: 0;
  }

  /* One pane at a time: each row ends in an arrow, an icon wide and a gap from its words. */
  .ib-steps-frame[data-stacked] {
    --ib-step-arrow: calc(var(--cinder-space-4) + var(--cinder-space-3));
  }

  .ib-steps-frame[data-long] {
    block-size: max(24rem, 60dvh);
    overflow: hidden;
  }

  /* The page keeps the open step in view as the list changes size (`revealOpenRow`). The browser
   * would move the list too when its names wrap, which reads as a person's own scroll. */
  .ib-steps-frame[data-long] :global(.cinder-list-detail__rows) {
    overflow-anchor: none;
  }

  /* On a phone the frame is as tall as what it holds, so the page scrolls and the step does not scroll
   * inside it, and the Back row, the list and the open step start on the page's left edge: the
   * list's and the pane's own inset go, and the Back button's padding is pulled back so its arrow
   * sits where the page's text does. */
  .ib-steps-frame[data-phone] {
    --ib-step-detail-padding: var(--cinder-space-3) 0 0;
    --ib-step-row-inset: 0px;

    block-size: auto;
    overflow: visible;
  }

  /* The size and line of the open step's name beside it, so the two read as one row. */
  .ib-steps-heading {
    margin: 0;
    font-size: var(--cinder-text-md);
    line-height: var(--cinder-leading-normal);
    font-weight: 600;
  }

  .ib-steps-pagination {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-2);
  }

  .ib-steps-pagination__label {
    font-size: var(--cinder-text-2xs);
    color: var(--cinder-text-subtle);
    white-space: nowrap;
  }

  .weft-timeline-tab__step-provenance {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
  }

  .weft-timeline-tab__step-async {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-2);
    font-size: var(--cinder-text-sm);
  }
</style>
