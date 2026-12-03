<script lang="ts">
  /**
   * `/goals/:goal`: one goal and the attempts it has made. A goal runs an agent on a prompt until
   * its check passes, so the page says where it stands: the goal's name as the heading (and the top
   * bar's last crumb), its status word with a qualifier for what it is doing ("Running, checking the
   * result"), a note that says how it ended or what its attempt waits on, then its attempts newest
   * first (`goal-attempts.svelte`) with a Details panel beside them. Every rule for what it says is
   * in `goal-page-rows.ts`. The goal's owner reads its prompt and each attempt's check feedback too
   * (COR-2425): the prompt shows under "Asked" (`goal-asked.svelte`), held to three lines with
   * Show all, and a failed attempt says what the check said on line two. A read without them says
   * neither. Each attempt's Verdict button opens what the check decided about it, read from
   * `bureau.goals.verdict` (`goal-verdict-panel.svelte`), and the Details panel names the
   * validator by its exact name and version beside the check's words (COR-2124).
   *
   * The header's actions follow the goal, all secondary: Edit on every goal; Stop goal, the page's
   * main action, while it works, behind a confirmation; and Start again on a goal that ended without meeting its
   * check, which opens New goal prefilled from it. Start again is off for a model agent while no
   * provider holds a key, with "Connect a provider" under it. While the server gives no answer, Edit
   * and Stop goal are inert and say why beneath them; Start again only opens a page, so it stays.
   *
   * The attempt that is running is a run, and its run is read too, so an attempt parked on a review
   * says "Waiting on you" and the note links to the review in Reviews, where it is answered. The page
   * reads the goal again when `bureau.events` reports a goal event, and, while that feed is not live
   * and the goal has not ended, on a timer instead.
   *
   * The page draws its own loading and failed states under its own header (`ownsStatesOnPatterns`
   * in `application/views.ts`): while the goal is read the heading is "Goal" and the Attempts heading is
   * real, placeholders show after 300 ms, and after 10 s Cinder's "Still loading this goal…" line
   * offers Cancel. A goal the caller does not own answers as a missing one does, and the view frame
   * says so before this page opens (`application/view-probes.ts`).
   */
  import {
    Banner,
    Button,
    ConfirmDialog,
    ErrorState,
    Link,
    PageHeader,
    Skeleton,
    StaleRegion,
    StatusDot,
  } from '@lostgradient/cinder';
  import { Info, RotateCcw, Square } from '@lucide/svelte';
  import { createQueries, createQuery, useQueryClient } from '@tanstack/svelte-query';

  import { usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import {
    CONNECTION_MAX_ATTEMPTS,
    CONNECTION_RETRY_LABEL,
    connectionBannerPreset,
    getConnection,
  } from '~/src/application/connection.svelte.ts';
  import { GOALS_COPY } from '~/src/application/copy/goals.ts';
  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { useBureauEventsLive } from '~/src/application/live-polling.svelte.ts';
  import { restartActivity } from '~/src/application/restart/host-restart-flow.svelte.ts';
  import { useAgentDisplayName } from '~/src/lib/agent-display-name.svelte.ts';
  import { listAgents, wireCodeOf } from '~/src/lib/bureau-client.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { cancelGoal, getGoal, goalHasEnded, type Goal } from '~/src/lib/bureau-goals.ts';
  import { getBureauReview } from '~/src/lib/bureau-reviews.ts';
  import { getTask, isTerminalState, type TaskView } from '~/src/lib/bureau-tasks.ts';
  import { viewerTimeZone } from '~/src/lib/format/clock.ts';
  import { getProviders } from '~/src/lib/host-providers.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router, workflowDetailPath } from '~/src/lib/router.svelte.ts';
  import { getPrincipalStore, hasPrincipalStore } from '~/src/lib/scopes.svelte.ts';
  import GoalAsked from './goal-asked.svelte';
  import { goalName } from '~/src/routes/workflows/runs/run-rows.ts';
  import GoalAttempts from './goal-attempts.svelte';
  import GoalVerdictPanel from './goal-verdict-panel.svelte';
  import {
    attemptRows,
    attemptWaitOf,
    goalActions,
    goalEditPath,
    goalFacts,
    goalNote,
    goalPageWord,
    liveAttempt,
    reviewPath,
    startAgainPath,
    stopDescription,
    type GoalNoteTarget,
  } from './goal-page-rows.ts';

  const copy = GOALS_COPY.detail;
  /** How often the goal is read again while it has not ended and the Bureau's feed is not live. */
  const POLL_MS = 1_500;
  /** How long a read is let to finish before its placeholders are drawn (Cinder's loading rule). */
  const LOADING_DELAY_MILLISECONDS = 300;
  /** How long a read runs before the placeholders say it is taking longer than usual. */
  const STILL_LOADING_MILLISECONDS = 10_000;

  const queryClient = useQueryClient();
  const connection = getConnection();
  // Who the caller is, so a goal it made reads "by you"; with no principal the owner is named.
  const principalStore = hasPrincipalStore() ? getPrincipalStore() : undefined;
  const zone = viewerTimeZone();
  const uid = $props.id();
  const offlineReasonId = `${uid}-offline`;
  const providerReasonId = `${uid}-provider`;

  const goalRunId = $derived(router.current.params['goal'] ?? '');
  const bureauLive = useBureauEventsLive();
  const agentLabel = useAgentDisplayName();
  const goal = createQuery(() => {
    // Read here, not in the interval below, which TanStack calls on its own and so is not tracked.
    const polling = !bureauLive();
    return {
      queryKey: queryKeys.goals.detail(goalRunId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getGoal(goalRunId, { signal }),
      retry: false,
      // poll-reason: fallback
      refetchInterval: (query: { state: { data: Goal | undefined } }) =>
        polling && query.state.data !== undefined && !goalHasEnded(query.state.data.status)
          ? POLL_MS
          : false,
    };
  }, undefined);

  // The attempt that is running is a run; its run says whether it is parked on a review.
  const live = $derived(goal.data === undefined ? undefined : liveAttempt(goal.data));
  const liveTask = createQuery(() => {
    const polling = !bureauLive();
    const runId = live?.runId ?? '';
    return {
      queryKey: queryKeys.bureauTasks.detail(runId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getTask(runId, { signal }),
      enabled: runId !== '',
      retry: false,
      // poll-reason: fallback
      refetchInterval: (query: { state: { data: TaskView | undefined } }) =>
        polling && query.state.data !== undefined && !isTerminalState(query.state.data.status)
          ? POLL_MS
          : false,
    };
  }, undefined);
  // How long each finished attempt's run took, read from the run itself, as Runs says it (rows 67l,
  // 67r): an attempt's own `completedAt` is when its check answered. An attempt whose result is
  // being checked has a run that has ended too, and says what that run took, never the time since
  // it started (row 67x). A run that cannot be read leaves its attempt's line saying the attempt's
  // own span.
  const endedRunIds = $derived(
    (goal.data?.attempts ?? [])
      .filter(
        (attempt) =>
          (attempt.completedAt !== null || attempt.status === 'evaluating') && attempt.runId !== '',
      )
      .map((attempt) => attempt.runId),
  );
  const attemptRuns = createQueries(() => ({
    queries: endedRunIds.map((runId) => ({
      queryKey: queryKeys.bureauTasks.detail(runId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getTask(runId, { signal }),
      retry: false,
    })),
  }));
  const runDurations = $derived.by(() => {
    const durations = new Map<string, number>();
    for (const read of attemptRuns) {
      const run = read.data;
      if (run === undefined || !isTerminalState(run.status)) continue;
      const took = Date.parse(run.updatedAt) - Date.parse(run.createdAt);
      if (Number.isFinite(took)) durations.set(run.id, Math.max(0, took));
    }
    return durations;
  });
  // The review it is parked on names the tool and says how long it has waited.
  const openWait = $derived(
    liveTask.data?.status === 'input-required' ? liveTask.data.openWaits[0] : undefined,
  );
  const review = createQuery(() => {
    const reviewId = openWait?.reviewId ?? '';
    return {
      queryKey: queryKeys.bureauReviews.detail(reviewId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getBureauReview(reviewId, { signal }),
      enabled: reviewId !== '',
      retry: false,
    };
  }, undefined);
  const liveWait = $derived(
    live === undefined ? undefined : attemptWaitOf(liveTask.data, review.data),
  );

  // Whether Start again is off: the goal's agent needs a model and no provider holds a key.
  const agents = createQuery(() => ({
    queryKey: queryKeys.agents.list(),
    queryFn: ({ signal }: { signal: AbortSignal }) => listAgents({ signal }),
    retry: false,
  }));
  const providers = createQuery(() => ({
    queryKey: queryKeys.hostProviders(),
    queryFn: ({ signal }: { signal: AbortSignal }) => getProviders({ signal }),
    retry: false,
  }));
  const needsProvider = $derived.by(() => {
    const found = goal.data;
    if (found === undefined) return false;
    // A scripted agent names no model (`media` is null), so it needs no provider.
    const summary = (agents.data ?? []).find((agent) => agent.name === found.agentName);
    return (
      summary !== undefined &&
      summary.media !== null &&
      providers.data !== undefined &&
      !providers.data.providers.some((provider) => provider.connected)
    );
  });

  // The clock line two counts from, read again whenever the goal or its run is.
  const now = $derived.by(() => {
    void goal.dataUpdatedAt;
    void liveTask.dataUpdatedAt;
    return Date.now();
  });

  const name = $derived.by(() => {
    const found = goal.data;
    if (found === undefined) return undefined;
    // The one helper every page names a goal with (rows 55f, 55h).
    return goalName(found);
  });
  usePageLabel(() => ({ path: router.pathname, label: name }));

  // Once the retained goal is loaded, this page owns the one connection account directly beneath
  // its header. Before then, the shell owns the loading page's connection state.
  $effect(() => {
    if (goal.data === undefined) return;
    return connection.claimBanner();
  });

  // "Cancel" in the "Still loading" line stops the first read, and "Try again" reads again.
  // TanStack puts a first read that is cancelled back to pending, so the page keeps what it was
  // told here.
  let loadStopped = $state(false);

  function stopLoading(): void {
    loadStopped = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.goals.detail(goalRunId) });
  }

  function readAgain(): void {
    loadStopped = false;
    void goal.refetch();
  }

  /** Where a note's link goes: the attempt's run, or the review in Reviews. */
  function notePath(target: GoalNoteTarget): string {
    return target.kind === 'run' ? workflowDetailPath(target.runId) : reviewPath(target.reviewKey);
  }

  // The attempt whose verdict panel is open, by its `attemptIndex`, or `undefined` while none is.
  let verdictAttempt = $state<number | undefined>(undefined);

  // Stop goal asks first. The dialog stays open until the Bureau answers, so a stop that fails says
  // why where it was asked, and pressing Stop goal again is the retry.
  let confirmingStop = $state(false);
  let stopping = $state(false);
  let stopFailure = $state<string | undefined>(undefined);

  async function stopGoal(found: Goal): Promise<void> {
    if (stopping) return;
    // What is stopped is read once, before the first await: the goal is read again under it.
    const { goalRunId: id, revision } = found;
    stopping = true;
    stopFailure = undefined;
    try {
      const answer = await cancelGoal(id, revision);
      if (answer.outcome === 'contended') {
        stopFailure = copy.stop.changed;
      } else {
        confirmingStop = false;
      }
    } catch (error) {
      stopFailure = wireCodeOf(error) === 'StaleRevision' ? copy.stop.changed : copy.stop.failed;
    } finally {
      stopping = false;
      void queryClient.invalidateQueries({ queryKey: ['goals'] });
    }
  }

  function closeStop(): void {
    if (stopping) return;
    confirmingStop = false;
    stopFailure = undefined;
  }
</script>

<section class="ib-records ib-goal" aria-label={name ?? copy.loadingTitle} data-page="goal">
  {#if goal.data !== undefined}
    {@const found = goal.data}
    {@const word = goalPageWord(found)}
    {@const actions = goalActions(found)}
    {@const agent = agentLabel(found.agentName)}
    {@const note = goalNote(found, { zone, liveWait })}
    {@const rows = attemptRows(found, { agent, zone, now, liveWait, agentLabel, runDurations })}
    {@const facts = goalFacts(found, {
      agent,
      zone,
      viewer: principalStore?.principal?.subject,
    })}
    <!-- StaleRegion associates the disabled actions with the reason beneath the header. -->
    {#snippet status()}
      <StatusDot {word} />
    {/snippet}
    {#snippet headerActions()}
      <div class="ib-goal__actions" data-testid="goal-actions">
        <div class="ib-goal__buttons">
          {#if connection.unreachable}
            <Button variant="secondary" disabled mutating label={copy.editAction} />
          {:else}
            <Button
              variant="secondary"
              href={router.href(goalEditPath(found.goalRunId))}
              label={copy.editAction}
            />
          {/if}
          {#if actions.startAgain}
            <!-- The logical next step on a goal that ended: the primary, with its reason under it. -->
            <span class="ib-goal__start-again">
              <Button
                variant="primary"
                href={router.href(startAgainPath(found.goalRunId))}
                aria-disabled={needsProvider ? 'true' : undefined}
                aria-describedby={needsProvider ? providerReasonId : undefined}
              >
                {#snippet leadingIcon()}<RotateCcw size={16} />{/snippet}
                {copy.startAgainAction}
              </Button>
              {#if needsProvider}
                {@render providerReason()}
              {/if}
            </span>
          {/if}
          {#if actions.stop}
            <Button
              variant="secondary"
              onclick={() => (confirmingStop = true)}
              disabled={connection.unreachable}
              mutating
              data-changes
            >
              {#snippet leadingIcon()}<Square size={16} />{/snippet}
              {copy.stopAction}
            </Button>
          {/if}
        </div>
      </div>
    {/snippet}
    <!-- The note's own words say what waits; the dot is its amber mark, so it carries no word. -->
    {#snippet amberDot()}<StatusDot
        status="warning"
        size="sm"
        label=""
        aria-hidden="true"
      />{/snippet}
    {#snippet infoGlyph()}<Info
        data-testid="goal-note-info"
        aria-hidden="true"
        size={16}
      />{/snippet}
    <!-- Why Start again is held sits directly beneath it (row 67p), with the way to fix it, tied to
         the button by its own aria-describedby. -->
    {#snippet providerReason()}
      <span class="ib-goal__reason" id={providerReasonId} data-testid="goal-provider-reason">
        {copy.needsProvider}
        <a href={router.href(copy.connectProviderPath)}>{copy.connectProvider}</a>
      </span>
    {/snippet}
    <StaleRegion
      stale={connection.unreachable}
      describedBy={connection.unreachable ? offlineReasonId : undefined}
    >
      <div>
        <PageHeader
          title={name ?? copy.loadingTitle}
          headingLevel={1}
          {status}
          statusPlacement={connection.unreachable ? 'below' : 'inline'}
          actions={headerActions}
        />
        {#if connection.unreachable}
          <p
            class="ib-goal__reason ib-goal__offline-reason"
            id={offlineReasonId}
            data-testid="goal-offline-reason"
          >
            {copy.offlineReason}
          </p>
        {/if}
      </div>

      {#if connection.unreachable && !restartActivity.active}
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

      {#if found.prompt !== undefined && found.prompt.trim() !== ''}
        <GoalAsked prompt={found.prompt} />
      {/if}

      {#if note !== undefined}
        <!-- What became of the goal, as a flat lead sentence with its link, not a card: the page's
             other sections are flat, so a grey box here read as a second surface. -->
        <div class="ib-goal__note" role="note" data-testid="goal-note" data-tone={note.tone}>
          <span class="ib-goal__note-mark">
            {#if note.tone === 'warning'}{@render amberDot()}{:else}{@render infoGlyph()}{/if}
          </span>
          <p class="ib-goal__note-text">{note.text}</p>
          {#if note.link !== undefined}
            {@const path = notePath(note.link.target)}
            <span class="ib-goal__note-link">
              <Link variant="more" href={router.href(path)}>{note.link.label}</Link>
            </span>
          {/if}
        </div>
      {/if}

      <div class="ib-goal__layout">
        <GoalAttempts
          {rows}
          made={found.usage.attempts}
          allowed={found.bounds.maximumAttempts}
          {zone}
          onOpenVerdict={(attemptIndex) => (verdictAttempt = attemptIndex)}
        />
        <aside class="ib-goal__details" aria-labelledby={`${uid}-details`}>
          <h2 class="ib-goal__details-heading" id={`${uid}-details`}>{copy.detailsHeading}</h2>
          <!-- Flat label and value rows with a hairline between them, no box around the group. -->
          <dl class="ib-goal__facts" data-testid="goal-facts">
            {#each facts as fact (fact.term)}
              <div class="ib-goal__fact">
                <dt>{fact.term}</dt>
                <dd>
                  {fact.definition}
                  {#if fact.validator !== undefined}
                    <span class="ib-goal__validator"
                      ><code>{fact.validator.name}</code>, {copy.validatorVersion(
                        fact.validator.version,
                      )}</span
                    >
                  {/if}
                </dd>
              </div>
            {/each}
          </dl>
        </aside>
      </div>
    </StaleRegion>

    <GoalVerdictPanel
      goalRunId={found.goalRunId}
      owner={found.owner}
      viewer={principalStore?.principal?.subject}
      attemptIndex={verdictAttempt}
      onClose={() => (verdictAttempt = undefined)}
    />

    <ConfirmDialog
      open={confirmingStop}
      title={copy.stop.title(name ?? found.goalRunId)}
      description={stopDescription(found)}
      cancelLabel={copy.stop.keepRunning}
      confirmLabel={copy.stopAction}
      busyLabel={copy.stop.busy}
      destructive
      busy={stopping}
      errorTitle={stopFailure === undefined ? undefined : copy.stop.failedTitle}
      error={stopFailure}
      closeOnConfirm={false}
      onConfirm={() => void stopGoal(found)}
      onCancel={closeStop}
    >
      {#snippet confirmIcon()}<Square size={16} />{/snippet}
    </ConfirmDialog>
  {:else}
    <PageHeader title={copy.loadingTitle} headingLevel={1} error={goal.isError} />
    {#if goal.isError}
      <ErrorState
        bordered
        headingLevel={2}
        title={copy.loadFailed.title}
        description={copy.loadFailed.description}
        retryLabel={RETRY_LABEL}
        {...faultErrorStateAdvice(goal.error, () => void goal.refetch())}
      />
    {:else if loadStopped}
      <ErrorState
        bordered
        headingLevel={2}
        tone="neutral"
        title={copy.stopped.title}
        description={copy.stopped.description}
        retryLabel={RETRY_LABEL}
        retryVariant="secondary"
        onRetry={readAgain}
      />
    {:else}
      <div class="ib-goal__layout">
        <section class="ib-goal-loading" aria-labelledby={`${uid}-loading-attempts`}>
          <h2 class="ib-goal__attempts-heading" id={`${uid}-loading-attempts`}>
            {copy.attemptsHeading}
          </h2>
          <Skeleton
            variant="list"
            rows={3}
            statusMarker="dot"
            label={copy.loading}
            delay={LOADING_DELAY_MILLISECONDS}
            stillLoadingAfter={STILL_LOADING_MILLISECONDS}
            stillLoadingLabel={copy.stillLoading}
            onCancel={stopLoading}
          />
        </section>
      </div>
    {/if}
  {/if}
</section>

<style>
  .ib-goal__actions {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--cinder-space-1);
  }

  .ib-goal__buttons {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: flex-end;
    gap: var(--cinder-space-2);
  }

  .ib-goal__start-again {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--cinder-space-1);
  }

  .ib-goal__reason {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  .ib-goal__offline-reason {
    margin-block-start: var(--cinder-space-1);
  }

  /* The reason sits under Start again and ends where the button ends. */
  .ib-goal__start-again > .ib-goal__reason {
    text-align: end;
  }

  .ib-goal__validator {
    display: block;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  /* The outcome: a mark, a sentence and its link, on the page itself. */
  .ib-goal__note {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    column-gap: var(--cinder-space-2);
    row-gap: var(--cinder-space-1);
    align-items: start;
    margin-block-end: var(--cinder-space-4);
  }

  .ib-goal__note-mark {
    display: inline-flex;
    align-items: center;
    /* The height of the sentence's first line, so the mark sits on its centre line. */
    block-size: calc(1em * var(--cinder-leading-normal));
    color: var(--cinder-text-muted);
  }

  /* The sentence holds a readable measure, however wide the page. */
  .ib-goal__note-text {
    margin: 0;
    max-inline-size: 75ch;
  }

  .ib-goal__note-link {
    grid-column: 2;
  }

  /* Details: label above value, a hairline between rows, nothing around them. */
  .ib-goal__facts {
    margin: 0;
    padding: 0;
  }

  .ib-goal__fact {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    padding-block: var(--cinder-space-3);
    border-block-end: 1px solid var(--cinder-border-muted);
  }

  .ib-goal__fact:first-child {
    padding-block-start: 0;
  }

  .ib-goal__fact:last-child {
    border-block-end: none;
  }

  .ib-goal__fact dt {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-goal__fact dd {
    margin: 0;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  /* The attempts take the room; the Details panel sits beside them, and under them on a phone. */
  .ib-goal__layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(14rem, 18rem);
    align-items: start;
    gap: var(--cinder-space-6);
  }

  @media (max-width: 47.99rem) {
    .ib-goal__layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .ib-goal__details {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-inline-size: 0;
  }

  .ib-goal__details-heading,
  .ib-goal__attempts-heading {
    margin: 0;
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }

  .ib-goal-loading {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-inline-size: 0;
  }
</style>
