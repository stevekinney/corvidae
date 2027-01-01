<script lang="ts">
  /**
   * One schedule (`/schedules/:schedule`; COR-2018, the heading, its actions and the details card
   * of `ScheduleDetail`): named by what it does ("Daily summary"), with the Active switch and, when
   * the switch does not say it all, one status word ("Missed runs", "Paused") beside the name, and
   * the sentence that says what it runs and when ("Runs Chat with an agent with Assistant every day
   * at 3:00 AM (9:00 AM UTC)."). Under the header are its runs, which alone say when it runs next,
   * what is running now and how earlier runs ended, and beside them the details card: what runs, its
   * input, when, and how it behaves.
   *
   * The heading's actions are Edit, Run now and a menu that holds Delete schedule. A schedule that
   * is the trigger in a workflow file whose values it fixes is changed in the file, so it offers
   * Open file and Run now and nothing else, and its sentence says the file sets it. Run now is off,
   * with its reason as its description, while the workflow cannot load or a model agent has no
   * provider; Pause and resume are the Active switch's alone.
   *
   * While a run of the schedule is going, Run now is named for what it does to that run: "Start a
   * second run", "Queue a run" or "Replace the current run". On a schedule that skips an overlapping
   * run it is off, and reads "A run is going", until that run ends.
   *
   * The page refreshes the moment a `schedule:fired` or `schedule:missed-fire` event arrives. Every
   * write is made against the revision (or file hash) the page read, and one that was refused for
   * being stale says so and reads the schedule again.
   */
  import {
    Button,
    ConfirmDialog,
    Dropdown,
    EmptyState,
    ErrorState,
    formatTimeZoneLabel,
    Link,
    PageHeader,
    Skeleton,
    StatusDot,
    Toggle,
    VisuallyHidden,
  } from '@lostgradient/cinder';
  import { CirclePause, Ellipsis, ExternalLink, Pencil, Play, Trash2 } from '@lucide/svelte';

  import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { tick } from 'svelte';

  import { usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
  import { getConnection } from '~/src/application/connection.svelte.ts';
  import { getFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import NotFoundState from '~/src/application/not-found-state.svelte';
  import { showFault, showToast } from '~/src/application/toast-host.svelte';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { agentPath } from '~/src/lib/agent-paths.ts';
  import { getClient } from '~/src/lib/client.ts';
  import { faultErrorStateAdvice, faultTreatment } from '~/src/lib/faults.ts';
  import IdentifierText from '~/src/lib/identifier-text.svelte';
  import {
    router,
    scheduleDetailPath,
    scheduleEditPath,
    workflowDetailPath,
  } from '~/src/lib/router.svelte.ts';
  import { AGENT_RUN_TYPE, kindOf } from '~/src/lib/schedule-kinds.ts';
  import { getPrincipalStore, principalQueryScope, scopeGate } from '~/src/lib/scopes.svelte.ts';
  import { getWorkflowFile, resumeWorkflowFile } from '~/src/lib/workflow-files.ts';
  import {
    internalWorkflowsPath,
    workflowEditPath,
    workflowTypePath,
  } from '~/src/lib/workflow-type-paths.ts';
  import FaultBanner from './fault-banner.svelte';
  import { OVERLAY_FAILURE } from './overlay-failure.ts';
  import { useScheduleOverlay } from './overlay-query.svelte.ts';
  import { createScheduleActions } from './schedule-actions.svelte.ts';
  import ScheduleDetailsCard from './schedule-details-card.svelte';
  import {
    hasNoNextRun,
    isFileDefined,
    jsonProblemLine,
    problemLocation,
    runNowLabel,
    runNowOffReason,
    scheduleInput,
    sentenceCadence,
    waitsForRun,
  } from './schedule-detail-model.ts';
  import ScheduleBlockers from './schedule-blockers.svelte';
  import ScheduleNotice from './schedule-notice.svelte';
  import ScheduleRuns from './schedule-runs.svelte';
  import { upcomingRows } from './schedule-runs-model.ts';
  import { cadenceIdentifiers, scheduleNameIdentifiers } from './schedule-presentation.ts';
  import {
    fetchScheduleDetail,
    fetchScheduleRunHistory,
    scheduleDetailQueryKey,
    scheduleMissedQueryKey,
    scheduleRunHistoryQueryKey,
  } from './schedule-queries.ts';
  import { createScheduleRowQueries } from './schedule-row-queries.svelte.ts';
  import { actionsOf, type ScheduleTarget as Target } from './schedule-writes.ts';

  interface Props {
    id: string;
  }

  let { id }: Props = $props();

  const copy = SCHEDULE_COPY.detail;
  const client = getClient();
  const principal = getPrincipalStore();
  const queryClient = useQueryClient();
  const fleetSource = getFleetEventSource();
  const connection = getConnection();

  // `weft.schedules.get` requires `schedules:read`; without it the query never fires.
  const readGate = $derived(scopeGate(principal, ['schedules:read']));
  const writeGate = $derived(scopeGate(principal, ['schedules:write']));

  const detailQuery = createQuery(() => ({
    queryKey: [...scheduleDetailQueryKey(id), principalQueryScope(principal.principal)],
    queryFn: () => fetchScheduleDetail(client, id),
    enabled: !readGate.disabled,
  }));

  function invalidateDetail(): void {
    void queryClient.invalidateQueries({ queryKey: scheduleDetailQueryKey(id) });
    void queryClient.invalidateQueries({ queryKey: scheduleRunHistoryQueryKey(id) });
    void queryClient.invalidateQueries({ queryKey: scheduleMissedQueryKey(id) });
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  // A plain `$effect` owns the subscription: its cleanup runs before the next run whenever `id`
  // changes, so the previous schedule's subscription is disposed before a new one opens.
  $effect(() => {
    return fleetSource.subscribe((frame) => {
      if (frame.kind !== 'schedule:fired' && frame.kind !== 'schedule:missed-fire') return;
      if (!isRecord(frame.payload) || frame.payload['scheduleId'] !== id) return;
      invalidateDetail();
    });
  });

  // What the Bureau knows of this schedule: whether it starts an agent, or is a workflow's trigger,
  // and the start of the text it sends. Until it answers, the schedule is of no known kind, and
  // nothing is written to it.
  const overlay = useScheduleOverlay(client, connection);

  const schedule = $derived(detailQuery.data ?? null);
  // The runs the schedule launched, which the Runs list reads from the same cache entry: while one of
  // them is going, Run now says what it does to that run.
  const runHistory = createQuery(() => ({
    queryKey: [...scheduleRunHistoryQueryKey(id), principalQueryScope(principal.principal)],
    queryFn: () => fetchScheduleRunHistory(client, id),
    enabled: !readGate.disabled,
    retry: false,
  }));
  const goingRun = $derived(runHistory.data?.items.find((run) => run.status === 'running'));
  // The clock the next run is counted from, read again whenever the schedule is.
  const now = $derived.by(() => {
    void detailQuery.dataUpdatedAt;
    return Date.now();
  });
  // The row the list shows for this schedule: its name, its one status word, why it will not start.
  const rowQueries = createScheduleRowQueries({
    schedules: () => (schedule === null ? [] : [schedule]),
    overlay: () => overlay.data,
    now: () => now,
  });
  const row = $derived(schedule === null ? undefined : rowQueries.rows[0]);
  const target = $derived(
    schedule === null
      ? undefined
      : ({ schedule, kind: kindOf(schedule, overlay.data) } satisfies Target),
  );
  const name = $derived(row?.title ?? '');

  // The blocker card says which line of the workflow's file stopped it parsing, so the file's text is
  // read, only for a schedule whose workflow cannot load.
  const brokenType = $derived(
    row?.allBlockers.find((blocker) => blocker.kind === 'cannot-load')?.workflowType,
  );
  const brokenFile = createQuery(() => ({
    queryKey: ['schedules', 'workflow-file-text', brokenType ?? ''],
    queryFn: () => getWorkflowFile(brokenType ?? ''),
    enabled: brokenType !== undefined,
    retry: false,
  }));
  const brokenLine = $derived(
    brokenFile.data?.text == null ? undefined : jsonProblemLine(brokenFile.data.text),
  );

  // The breadcrumb names the schedule while this page is open, not the identifier in the address.
  usePageLabel(() => ({ path: scheduleDetailPath(id), label: row?.title }));

  const actions = createScheduleActions({
    name: () => name,
    onRunNow(outcome) {
      if (outcome.outcome === 'skipped') {
        showToast(copy.runNowOutcome.skipped, { variant: 'warning' });
        return;
      }
      const path = workflowDetailPath(outcome.runId);
      showToast(
        outcome.outcome === 'queued' ? copy.runNowOutcome.queued : copy.runNowStarted(name),
        {
          variant: 'success',
          showIcon: true,
          action: { label: copy.openRun, onAction: () => router.navigate(path) },
        },
      );
    },
    onNewChat() {
      showToast(copy.runs.blockers.newChatDone, { variant: 'success', showIcon: true });
      void focusHeading();
    },
  });

  let page = $state<HTMLElement>();

  /**
   * Puts the focus on the schedule's name once the button that was pressed has gone with its reason.
   * A person who moved on meanwhile stays where they are.
   */
  async function focusHeading(): Promise<void> {
    await tick();
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    const heading = page?.querySelector<HTMLElement>('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  }

  /** Resumes the workflow whose file is paused, which a paused schedule on it is waiting for. */
  const resumeWorkflow = createMutation(() => ({
    mutationFn: (file: { readonly id: string; readonly hash: string }) =>
      resumeWorkflowFile(file.id, file.hash),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['schedules'] }),
    onError: (error: unknown) =>
      showFault({
        ...faultTreatment(error),
        message: `${copy.workflowPaused.failed}. ${faultTreatment(error).message}`,
      }),
  }));

  let deleteDialogOpen = $state(false);
  /**
   * What the operator was shown when they asked to delete, revision included. The page reads the
   * schedule again while the confirmation is open, so delete sends this snapshot, not the newest
   * read: a schedule that moved on is refused as stale.
   */
  let deleteTarget = $state.raw<Target | null>(null);

  /**
   * The switch writes, and Cinder's Toggle passes no `data-*` attribute on to its button, so the
   * page marks the button itself: the shell holds a marked control while the server does not answer.
   * The spread on the component is what the guard reads (`changing-controls.guard.test.ts`).
   */
  let switchHost = $state<HTMLElement>();
  $effect(() => {
    switchHost?.querySelector('[role="switch"]')?.setAttribute('data-changes', '');
  });

  function backToList(): void {
    router.navigate('/schedules');
  }
</script>

<section
  class="ib-records ib-schedule"
  aria-label={SCHEDULE_COPY.title}
  data-page="schedule"
  bind:this={page}
>
  {#if readGate.disabled}
    <EmptyState kind="first-use" title={copy.locked.title} description={readGate.title ?? ''}>
      {#snippet action()}
        <Button variant="secondary" onclick={backToList} label={SCHEDULE_COPY.backToList} />
      {/snippet}
    </EmptyState>
  {:else if detailQuery.isPending}
    <div role="status" aria-busy="true" aria-label={copy.loading}>
      <Skeleton height="3.5rem" />
      <Skeleton height="3.5rem" />
    </div>
  {:else if detailQuery.isError}
    <ErrorState
      variant="flat"
      title={copy.loadFailed}
      description={faultTreatment(detailQuery.error).message}
      headingLevel={1}
      retryLabel={RETRY_LABEL}
      {...faultErrorStateAdvice(detailQuery.error, () => void detailQuery.refetch())}
    />
  {:else if schedule === null || target === undefined || row === undefined}
    <NotFoundState
      title={copy.notFound.title}
      description={copy.notFound.description}
      back={copy.notFound.back}
      search={false}
    />
  {:else}
    {@const allowed = actionsOf(target)}
    {@const kind = target.kind}
    {@const file = overlay.data?.files?.get(schedule.workflowType)}
    {@const fileDefined = kind.kind === 'workflow-file' && isFileDefined(kind.file)}
    {@const input = scheduleInput(schedule, overlay.data?.inputs?.get(schedule.id), file)}
    {@const switchWritable = !fileDefined && (allowed.pause || allowed.resume)}
    {@const switchable = switchWritable || kind.kind === 'workflow-file'}
    {@const blockedReason = runNowOffReason(row, file?.paused === true)}
    {@const waiting =
      blockedReason === null && waitsForRun(schedule, kind.kind, runHistory.data?.items ?? [])}
    {@const runNowHeld = blockedReason !== null || waiting}
    <!-- A schedule that will not start is held, whatever the Bureau last saw: its switch would claim
         it is on, so the status says what it needs, as the list's row does, and the switch is gone. -->
    {@const held = row.statusKey === 'active' && row.blockers.length > 0}
    {@const statusWord = held ? 'Needs attention' : row.statusWord}
    {@const workflowPaused = row.status === 'paused' && file?.paused === true}
    {@const fileDefinition = fileDefined ? copy.setInFileSwitch : undefined}
    <!-- Turning on a schedule that can't go on in its chat is refused, so the switch says why, as Run
         now does, and does not flip. -->
    {@const switchHeld = row.stoppedForChat && row.status === 'paused' && blockedReason !== null}
    {@const switchDescription = switchHeld
      ? blockedReason
      : fileDefinition === undefined
        ? workflowPaused
          ? copy.pausedWorkflowSwitch(row.workflowLabel)
          : undefined
        : workflowPaused
          ? `${fileDefinition} ${copy.pausedWorkflowSwitch(row.workflowLabel)}`
          : fileDefinition}
    {@const writable = !writeGate.disabled && !actions.busy}
    {@const agentNames = row.agentIds}
    {@const problems = new Map(
      row.allBlockers.flatMap((blocker) =>
        blocker.kind === 'cannot-load'
          ? [[blocker.workflowType, problemLocation(blocker.workflowType, brokenLine)] as const]
          : [],
      ),
    )}
    {@const workflowPath =
      schedule.workflowType === AGENT_RUN_TYPE
        ? internalWorkflowsPath()
        : workflowTypePath(schedule.workflowType)}

    {#if actions.notice !== null}
      <ScheduleNotice notice={actions.notice} onDismiss={actions.dismiss} />
    {/if}
    {#if overlay.failed}
      <FaultBanner treatment={OVERLAY_FAILURE} onRetry={overlay.refetch} />
    {/if}

    {#snippet heading()}
      <IdentifierText text={name} identifiers={scheduleNameIdentifiers(schedule, kind)} />
    {/snippet}
    {#snippet status()}
      {#if switchable && !held}
        <span class="ib-schedule__switch" bind:this={switchHost}>
          <Toggle
            {...{ 'data-changes': true }}
            id="ib-schedule-on"
            label={copy.onSwitch}
            labelVisible={row.status === 'active'}
            nameDetail={copy.onSwitchName(name)}
            checked={row.status === 'active'}
            disabled={!fileDefined && (writeGate.disabled || actions.busy)}
            readonly={!switchWritable || switchHeld}
            {...switchDescription === undefined
              ? {}
              : {
                  description: switchDescription,
                  descriptionVisible: false,
                }}
            onCheckedChangeRequest={() => {
              if (schedule.status === 'paused') actions.resume.mutate(target);
              else actions.pause.mutate(target);
              // The switch follows the schedule once the page has read it again, not the click.
              return schedule.status === 'active';
            }}
          />
        </span>
      {/if}
      {#if !(switchable && !held && statusWord === 'Active')}
        <!-- The switch, labeled Active while it is on, already says Active. Once it is off its label is
             hidden (its name stays), so the one word for the state is Paused here, never "Active" beside
             an off switch. -->
        <StatusDot word={statusWord} data-status-word={statusWord} />
      {/if}
    {/snippet}
    {#snippet headerActions()}
      <div class="ib-schedule__actions">
        <div class="ib-schedule__action-row">
          {#if fileDefined && kind.kind === 'workflow-file'}
            <Button
              variant="secondary"
              size="sm"
              href={router.href(workflowEditPath(kind.file.id))}
            >
              <ExternalLink aria-hidden="true" size={14} />
              {copy.openFile}
            </Button>
          {:else if allowed.edit}
            <!-- Edit opens the form that writes, so while the server does not answer the shell holds it with the other controls that change the schedule. -->
            <Button
              data-changes
              variant="secondary"
              size="sm"
              disabled={writeGate.disabled}
              title={writeGate.title}
              onclick={() => router.navigate(scheduleEditPath(schedule.id))}
            >
              <Pencil aria-hidden="true" size={14} />
              {copy.edit}
            </Button>
          {:else if allowed.editInWorkflow}
            <Button
              variant="secondary"
              size="sm"
              href={router.href(workflowEditPath(schedule.workflowType))}
            >
              <Pencil aria-hidden="true" size={14} />
              {copy.edit}
            </Button>
          {/if}
          {#if allowed.runNow}
            <!-- A reason it is off keeps the button in the tab order, so the reason is read where it is felt.
                 What blocks the schedule is described; a run it waits for is the button's own label, which
                 a phone shows too. -->
            <Button
              data-changes
              variant="secondary"
              size="sm"
              disabled={!runNowHeld && !writable}
              title={blockedReason ?? writeGate.title}
              {...runNowHeld ? { 'aria-disabled': 'true' } : {}}
              {...blockedReason === null
                ? {}
                : { 'aria-describedby': 'ib-schedule-run-now-reason' }}
              onclick={() => {
                if (!runNowHeld) actions.runNow.mutate(target);
              }}
            >
              {#if waiting}
                {copy.runNowWhileGoing.wait}
              {:else}
                <Play aria-hidden="true" size={14} />
                {runNowLabel(schedule.overlap, kind.kind, !runNowHeld && goingRun !== undefined)}
              {/if}
            </Button>
            {#if blockedReason !== null}
              <VisuallyHidden id="ib-schedule-run-now-reason">{blockedReason}</VisuallyHidden>
            {/if}
          {/if}
          {#if !fileDefined && kind.kind !== 'unknown'}
            <Dropdown id="ib-schedule-actions" placement="bottom-end">
              <Dropdown.Trigger caretVisible={false} data-changes>
                <Ellipsis aria-hidden="true" size={16} />
                <VisuallyHidden>{SCHEDULE_COPY.moreActions}</VisuallyHidden>
              </Dropdown.Trigger>
              <Dropdown.Menu>
                <Dropdown.Item
                  data-changes
                  variant="danger"
                  disabled={!allowed.cancel || !writable}
                  title={allowed.cancel ? undefined : copy.deleteInFile}
                  onclick={() => {
                    deleteTarget = target;
                    deleteDialogOpen = true;
                  }}
                >
                  <Trash2 aria-hidden="true" size={14} />
                  {copy.deleteAction}
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown>
          {/if}
        </div>
      </div>
    {/snippet}

    {#snippet description()}
      <span data-testid="schedule-status-line">
        {copy.sentence.runs}
        <Link underline="always" href={router.href(workflowPath)}>{row.workflowLabel}</Link>
        {#if agentNames.length > 0}
          {copy.sentence.with}
          {#each agentNames as agent, index (agent)}
            {#if index > 0}{index === agentNames.length - 1 ? ' and ' : ', '}{/if}<Link
              underline="always"
              href={router.href(agentPath(agent))}>{agentLabel(agent, rowQueries.agents)}</Link
            >
          {/each}
        {/if}
        <IdentifierText
          text={sentenceCadence(schedule, now)}
          identifiers={cadenceIdentifiers(schedule)}
        />{fileDefined ? copy.sentence.setInFile : ''}.
        {#if hasNoNextRun(schedule, row)}{copy.sentence.noNextRun}{/if}
      </span>
    {/snippet}

    <PageHeader
      headingLevel={1}
      title={heading}
      titleText={name}
      {description}
      {status}
      statusPlacement="inline"
      actions={headerActions}
    />

    <!-- Shown for a schedule turned back on too: a paused workflow still starts nothing. -->
    {#if file?.paused === true}
      <div class="ib-schedule__blocker" data-testid="schedule-workflow-paused">
        <span class="ib-schedule__blocker-glyph" data-tone="muted" aria-hidden="true"
          ><CirclePause size={16} /></span
        >
        <span class="ib-schedule__blocker-text">{copy.workflowPaused.text(row.workflowLabel)}</span>
        {#if file.hash !== null}
          {@const resumable = { id: file.id, hash: file.hash }}
          <Link
            underline="always"
            href="#resume-workflow"
            role="button"
            data-changes
            onclick={(event: MouseEvent) => {
              event.preventDefault();
              resumeWorkflow.mutate(resumable);
            }}>{copy.workflowPaused.resume}</Link
          >
        {/if}
      </div>
    {/if}
    {#if row.allBlockers.length > 0}
      <ScheduleBlockers
        blockers={row.allBlockers}
        {problems}
        id="ib-schedule-blockers"
        onNewChat={() => actions.newChat.mutate(target)}
        newChatPending={actions.newChat.isPending}
        newChatWaits={actions.busy && !actions.newChat.isPending}
        readOnly={writeGate.disabled}
      />
    {/if}

    <div class="ib-schedule__layout">
      <section class="ib-schedule__main" aria-labelledby="ib-schedule-runs-heading">
        <div class="ib-schedule__section-head">
          <h2 id="ib-schedule-runs-heading" class="ib-records__subheading">{copy.runsHeading}</h2>
          <p class="ib-records__muted" data-testid="schedule-zone">
            {(upcomingRows(schedule, row, now).length > 0 ? copy.runsNote : copy.runsNotePast)(
              formatTimeZoneLabel(now, { style: 'long' }),
            )}
          </p>
        </div>
        <ScheduleRuns
          {schedule}
          {row}
          filePaused={file?.paused === true}
          {now}
          canSkip={allowed.skip && !writeGate.disabled}
          busy={actions.busy}
          onSkip={(occurrence) => actions.skip.mutate({ target, occurrence })}
          onUnskip={(occurrence) => actions.unskip.mutate({ target, occurrence })}
        />
      </section>
      <ScheduleDetailsCard {schedule} {input} setInFile={kind.kind === 'workflow-file'} {now} />
    </div>

    <ConfirmDialog
      bind:open={deleteDialogOpen}
      title={copy.deleteDialog.title(name)}
      description={copy.deleteDialog.description}
      confirmLabel={copy.deleteDialog.confirm}
      destructive
      onConfirm={() => {
        if (deleteTarget !== null) {
          actions.cancel.mutate(deleteTarget, { onSuccess: backToList });
        }
      }}
    />
  {/if}
</section>
