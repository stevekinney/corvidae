<script lang="ts">
  /**
   * The details of a schedule that the sentence under its name does not say, in a card beside its
   * runs: Input (only for a workflow that has input), Behaviour (what happens when a run is still
   * going, when Interborough was off, and which workflow version a run starts on) and when it was
   * created. What it runs, with which agent and when are the sentence's to say, and changing them is
   * the header's Edit. The runs queued behind one that is going are said here only while there are
   * any, each by when it was queued; the one that is going is the Runs list's to say.
   */
  import { Button, Card, formatDate, formatDateTime, Link, Tooltip } from '@lostgradient/cinder';
  import { Info } from '@lucide/svelte';

  import type { ScheduleSummary } from '@lostgradient/weft';

  import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
  import { router, workflowDetailPath } from '~/src/lib/router.svelte.ts';
  import { overlapConsequence } from './overlap-policy.ts';
  import type { ScheduleInput } from './schedule-detail-model.ts';
  import ScheduleInputGroup from './schedule-input-group.svelte';

  interface Props {
    schedule: ScheduleSummary;
    input: ScheduleInput | undefined;
    /** Whether a workflow's file sets the schedule, whose Run now is not held to its overlap policy. */
    setInFile: boolean;
    now: number;
  }

  let { schedule, input, setInFile, now }: Props = $props();

  const copy = SCHEDULE_COPY.detail.card;
  const pinned = $derived(
    schedule.revisionPolicy === 'pinned' && schedule.pinnedRevision !== undefined,
  );
  const revision = $derived(
    pinned ? copy.revisionPinned(schedule.pinnedRevision ?? '') : copy.revisionLatest,
  );
  const overlap = $derived(
    (setInFile ? copy.overlapValueInFile : copy.overlapValue)[schedule.overlap],
  );
</script>

<aside aria-label={copy.label} data-testid="schedule-details">
  <Card class="ib-schedule-card">
    <div class="ib-schedule-card__body">
      {#if input !== undefined}
        <ScheduleInputGroup {input} />
      {/if}

      <section class="ib-schedule-card__group">
        <h3 class="ib-schedule-card__title">{copy.behaviour}</h3>
        <dl class="ib-schedule-card__rows">
          <div class="ib-schedule-card__row">
            <dt>{copy.overlap}</dt>
            <dd data-testid="schedule-overlap" title={overlapConsequence(schedule.overlap)}>
              {overlap}
            </dd>
          </div>
          <div class="ib-schedule-card__row">
            <dt>{copy.catchUp}</dt>
            <dd data-testid="schedule-catch-up">
              {schedule.backfill ? copy.catchUpOn : copy.catchUpOff}
            </dd>
          </div>
          <div class="ib-schedule-card__row">
            <dt>
              {copy.revision}
              <!-- The button only shows its tooltip, so a press keeps it open: a tap is how a phone reads it. -->
              <Tooltip
                text={pinned ? copy.revisionInfoPinned : copy.revisionInfo}
                closeOnPress={false}
              >
                <Button variant="ghost" size="sm" iconOnly aria-label={copy.revisionInfoLabel}
                  ><Info aria-hidden="true" size={14} /></Button
                >
              </Tooltip>
            </dt>
            <dd data-testid="schedule-revision">{revision}</dd>
          </div>
          {#if schedule.queuedRuns.length > 0}
            <div class="ib-schedule-card__row">
              <dt>{copy.queued}</dt>
              <dd>
                <ul class="ib-schedule-card__queue">
                  {#each schedule.queuedRuns as queued (queued.workflowId)}
                    {@const path = workflowDetailPath(queued.workflowId)}
                    <li>
                      <Link href={router.href(path)}
                        >{formatDateTime(queued.queuedAt, { dayWords: false, now })}</Link
                      >
                    </li>
                  {/each}
                </ul>
              </dd>
            </div>
          {/if}
        </dl>
      </section>

      <p class="ib-schedule-card__created" data-testid="schedule-created">
        {copy.created(formatDate(schedule.createdAt, 'en-US', { month: 'short', day: 'numeric' }))}
      </p>
    </div>
  </Card>
</aside>
