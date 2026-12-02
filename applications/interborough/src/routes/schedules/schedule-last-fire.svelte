<script lang="ts">
  /**
   * When a schedule last fired and how that run ended, said at the end of a row's second line:
   * "Last run Oct 29", "Last run Oct 30, failed", or "Never run" for a schedule that has not fired.
   * How it ended is the status of the run the last fire launched, which is the newest run the
   * schedule launched that started no later than the fire (a run a person started with Run now
   * after it is not the fire's). It is the same read as the schedule's page shows as its recent
   * runs, so the two share one cache entry. A list row names a run that is still going or waiting
   * in place of the last-run date. A phone's third line says "Last ran Oct 24"
   * and has nothing to say of a schedule that never ran. The schedule's own page says it in the
   * summary line, "Last ran Oct 29, done", "Last ran Oct 30, failed at step 2" or "Never run", so a
   * run that succeeded is "done" there and a run that failed says the step it stopped at.
   */
  import { formatDate, StatusDot } from '@lostgradient/cinder';

  import { createQuery } from '@tanstack/svelte-query';
  import type { Snippet } from 'svelte';

  import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
  import { fetchWorkflowState, getClient } from '~/src/lib/client.ts';
  import { getPrincipalStore, principalQueryScope } from '~/src/lib/scopes.svelte.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { RunInstance } from '~/src/routes/workflows/runs/run-instance.svelte.ts';
  import { progressPhrase } from '~/src/routes/workflows/runs/run-instance.ts';
  import { fetchRunDetail, runDetailQueryKey } from './schedule-run-details.ts';
  import { fetchScheduleRunHistory, scheduleRunHistoryQueryKey } from './schedule-queries.ts';

  /** A run is launched a moment after the fire that launches it; a later start is another run's. */
  const FIRE_TOLERANCE_MILLISECONDS = 60_000;

  interface Props {
    scheduleId: string;
    /** When the schedule last fired, in milliseconds; `undefined` for one that never has. */
    lastFireAt: number | undefined;
    /** Say "Last ran" and nothing for a schedule that never ran, as a phone's third line does. */
    phone?: boolean;
    /** Say it as the summary line of the schedule's page does: "Last ran Oct 29, done", and "Never run". */
    summary?: boolean;
    /** Runs with an open review visible to the caller. Passed only by the list. */
    waitingRunIds?: ReadonlySet<string> | undefined;
    /** Lets the list use the same text for the linked row's tooltip and rendered last run. */
    children?: Snippet<[text: string, render: Snippet]> | undefined;
  }

  let {
    scheduleId,
    lastFireAt,
    phone = false,
    summary = false,
    waitingRunIds,
    children,
  }: Props = $props();

  const client = getClient();
  const principal = getPrincipalStore();
  const workflowAllowed = $derived(principal.hasScope('workflows:read'));
  const history = createQuery(() => ({
    queryKey: [...scheduleRunHistoryQueryKey(scheduleId), principalQueryScope(principal.principal)],
    queryFn: () => fetchScheduleRunHistory(client, scheduleId),
    enabled: lastFireAt !== undefined,
    retry: false,
  }));

  const newest = $derived(
    lastFireAt === undefined
      ? undefined
      : history.data?.items.find(
          (run) => run.createdAt <= lastFireAt + FIRE_TOLERANCE_MILLISECONDS,
        ),
  );
  const needsLiveDetail = $derived(
    !summary && (newest?.status === 'running' || newest?.status === 'suspended'),
  );
  const liveDetail = createQuery(() => {
    const runId = newest?.id ?? '';
    return {
      queryKey: [...queryKeys.workflows.detail(runId), principalQueryScope(principal.principal)],
      queryFn: () => fetchWorkflowState(client, runId),
      enabled: needsLiveDetail && workflowAllowed,
    };
  });
  const liveState = $derived(workflowAllowed ? liveDetail.data : undefined);
  const liveStatus = $derived.by(() => {
    if (summary || newest === undefined) return undefined;
    if (principal.hasScope('reviews:read') && waitingRunIds?.has(newest.id) === true) {
      return 'Waiting on you';
    }
    if (!needsLiveDetail) return undefined;
    const status = liveState?.status ?? newest.status;
    if (status !== 'running' && status !== 'suspended') return undefined;
    if ((liveState?.waitingForSignals?.length ?? 0) > 0) return 'Waiting';
    return status === 'running' ? 'Running' : undefined;
  });
  const instance = new RunInstance(
    () => ({
      runId: newest?.id ?? '',
      type: newest?.type,
      ranVersion: liveState?.versionTuple?.workflowVersion ?? newest?.version,
      updatedAt: liveState?.updatedAt ?? newest?.updatedAt,
      allowed: liveStatus === 'Running' && workflowAllowed,
    }),
    { loadCurrentFile: false },
  );
  const liveQualifier = $derived.by(() => {
    if (liveStatus !== 'Running' || !workflowAllowed) return undefined;
    const progress = instance.progress;
    return progress === undefined ? undefined : progressPhrase(progress, false);
  });
  const outcome = $derived.by<'succeeded' | 'failed' | 'canceled' | null>(() => {
    switch (newest?.status) {
      case 'completed':
        return 'succeeded';
      case 'failed':
      case 'timed-out':
        return 'failed';
      case 'cancelled':
        return 'canceled';
      default:
        return null;
    }
  });
  // Only the summary line says where a run that failed stopped, so only it reads the run's steps.
  const detail = createQuery(() => ({
    queryKey: [...runDetailQueryKey(newest?.id ?? ''), principalQueryScope(principal.principal)],
    queryFn: () => fetchRunDetail(client, newest?.id ?? ''),
    enabled: summary && outcome === 'failed' && newest !== undefined,
    retry: false,
  }));
  const failedStep = $derived(detail.data?.failedStep);
  const ending = $derived(
    outcome === 'failed'
      ? summary && failedStep !== undefined
        ? SCHEDULE_COPY.detail.summary.failedAtStep(failedStep)
        : ', failed'
      : outcome === 'canceled'
        ? ', canceled'
        : summary && outcome === 'succeeded'
          ? ', done'
          : '',
  );
  const lastRunText = $derived(
    lastFireAt === undefined
      ? phone
        ? ''
        : 'Never run'
      : `${phone || summary ? 'Last ran' : 'Last run'} ${formatDate(lastFireAt, 'en-US', { month: 'short', day: 'numeric' })}${ending}`,
  );
  const displayText = $derived(
    liveStatus === undefined
      ? lastRunText
      : liveQualifier === undefined
        ? liveStatus
        : `${liveStatus} ${liveQualifier}`,
  );
</script>

{#snippet lastRun()}
  {#if displayText !== ''}
    <span
      data-testid="schedule-last-fire"
      data-outcome={lastFireAt === undefined ? 'never' : (outcome ?? 'unknown')}
    >
      {#if liveStatus !== undefined}
        <StatusDot
          word={liveStatus}
          {...liveQualifier === undefined ? {} : { qualifier: liveQualifier }}
          size="sm"
        />
      {:else}
        {lastRunText}
      {/if}
    </span>
  {/if}
{/snippet}

{#if children}
  {@render children(displayText, lastRun)}
{:else}
  {@render lastRun()}
{/if}
