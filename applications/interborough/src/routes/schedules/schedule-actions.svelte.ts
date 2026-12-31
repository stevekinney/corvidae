/**
 * Pause, resume, skip a run or undo the skip, run now, and cancel for the schedules list and a schedule's page, sharing one way of
 * answering a write that did not go through. Called while a component initialises, because it
 * creates mutations.
 *
 * A write that named a revision or a hash that is no longer current is refused, and nothing is
 * written. That is not a failure of the person's: the page says the schedule changed since it was
 * loaded, reloads it, and leaves the next move to them. A workflow file's write that reached the
 * file but that the engine could not follow is the same kind of answer. Anything else is a toast.
 */
import { createMutation, useQueryClient } from '@tanstack/svelte-query';
import { onDestroy } from 'svelte';

import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { dismissToast, showFault } from '~/src/application/toast-host.svelte';
import { agentFaultOf } from '~/src/lib/agent-definitions.ts';
import type { RunNowOutcome } from '~/src/lib/bureau-schedules.ts';
import { getClient } from '~/src/lib/client.ts';
import { faultTreatment, type FaultTreatment } from '~/src/lib/faults.ts';
import { isApplyFailure } from '~/src/lib/workflow-files.ts';
import {
  cancelTarget,
  continueInNewChat,
  pauseTarget,
  resumeTarget,
  runNowTarget,
  skipNextTarget,
  StaleScheduleError,
  unskipTarget,
  type ContinuingTarget,
  type ScheduleTarget,
} from './schedule-writes.ts';

/** What the page says after a write that was refused for being stale, or applied late. */
export type ScheduleNotice = {
  readonly kind: 'stale' | 'unapplied';
  readonly scheduleId: string;
};

/**
 * The toast that says a schedule's last write was refused, by the schedule. It stays on screen until
 * it is dismissed, so it is known to every page that opens the schedule, and not only to the one
 * that raised it.
 */
const refusals = new Map<string, string>();

function dismissRefusal(scheduleId: string): void {
  const toast = refusals.get(scheduleId);
  if (toast === undefined) return;
  refusals.delete(scheduleId);
  dismissToast(toast);
}

const conflict = (message: string): FaultTreatment => ({
  kind: 'conflict',
  message,
  isSpentIdempotencyKey: false,
});

export function createScheduleActions(
  options: {
    /** The schedule's name, for a refusal that arrives once its page is gone. */
    readonly name?: () => string;
    /** Told what a run now did, so the page can say so and link to the run. */
    readonly onRunNow?: (outcome: RunNowOutcome, target: ScheduleTarget) => void;
    /** Told once a schedule goes on in a new chat and the page has read it again. */
    readonly onNewChat?: () => void;
  } = {},
) {
  const client = getClient();
  const queryClient = useQueryClient();
  let notice = $state<ScheduleNotice | null>(null);

  /** The last write's schedule and its name as the page had it, which outlast the page. */
  let written: { readonly id: string; readonly name: string } | undefined;
  let left = false;

  // A refusal is about the schedule on the page, so it goes with the page. One that arrives later
  // names its schedule, because whoever left believes that the write went through.
  onDestroy(() => {
    left = true;
    if (written !== undefined) dismissRefusal(written.id);
  });

  /** What the last write was answered goes when the next one starts, so a page says one thing. */
  function startOver(target: ScheduleTarget): void {
    notice = null;
    written = { id: target.schedule.id, name: options.name?.() ?? '' };
    dismissRefusal(target.schedule.id);
  }

  /** Reads every schedule query again: the list, the page, its runs, and what the Bureau knows. */
  function reload(): void {
    void queryClient.invalidateQueries({ queryKey: ['schedules'] });
  }

  /** A write went through, so a refusal of an earlier one, which may have come late, goes. */
  function settle(target: ScheduleTarget): void {
    dismissRefusal(target.schedule.id);
    reload();
  }

  function answer(error: unknown, target: ScheduleTarget, title: string): void {
    if (isApplyFailure(error)) {
      reload();
      if (left) {
        const { title: saved, later } = SCHEDULE_COPY.unapplied;
        say(target, saved, conflict(later));
      } else notice = { kind: 'unapplied', scheduleId: target.schedule.id };
      return;
    }
    if (error instanceof StaleScheduleError || agentFaultOf(error).kind === 'stale') {
      reload();
      if (left) say(target, title, conflict(SCHEDULE_COPY.changedFirst));
      else notice = { kind: 'stale', scheduleId: target.schedule.id };
      return;
    }
    say(target, title, faultTreatment(error));
  }

  /** Says a refusal in a toast, which names the schedule once its page is gone. */
  function say(target: ScheduleTarget, title: string, treatment: FaultTreatment): void {
    const name = left ? (written?.name ?? '') : '';
    const failed = name === '' ? title : SCHEDULE_COPY.failedFor(title, name);
    const toast = showFault({ ...treatment, message: `${failed}. ${treatment.message}` });
    dismissRefusal(target.schedule.id);
    if (toast !== undefined) refusals.set(target.schedule.id, toast);
  }

  function writer(write: typeof pauseTarget, title: string) {
    return createMutation(() => ({
      mutationFn: (target: ScheduleTarget) => write(client, target),
      onMutate: startOver,
      onSuccess: (_result: unknown, target: ScheduleTarget) => settle(target),
      onError: (error: unknown, target: ScheduleTarget) => answer(error, target, title),
    }));
  }

  const pause = writer(pauseTarget, SCHEDULE_COPY.pauseFailed);
  const resume = writer(resumeTarget, SCHEDULE_COPY.resumeFailed);
  const cancel = writer(cancelTarget, SCHEDULE_COPY.cancelFailed);
  const newChat = createMutation(() => ({
    mutationFn: (target: ContinuingTarget) => continueInNewChat(target),
    onMutate: startOver,
    // It is pending until the page has read the schedule again, so its button stays as it is until
    // the reason it stands beside goes.
    onSuccess: async (_result: unknown, target: ContinuingTarget) => {
      dismissRefusal(target.schedule.id);
      await queryClient.invalidateQueries({ queryKey: ['schedules'] });
      options.onNewChat?.();
    },
    onError: (error: unknown, target: ContinuingTarget) =>
      answer(error, target, SCHEDULE_COPY.newChatFailed),
  }));
  /**
   * A skip, or its undoing, names the run the person saw, which the server compares inside its own
   * write.
   */
  function occurrenceWriter(write: typeof skipNextTarget, title: string) {
    type Skip = { target: ScheduleTarget; occurrence: number };
    return createMutation(() => ({
      mutationFn: ({ target, occurrence }: Skip) => write(client, target, occurrence),
      onMutate: ({ target }: Skip) => startOver(target),
      onSuccess: (_result: unknown, { target }: Skip) => settle(target),
      onError: (error: unknown, { target }: Skip) => answer(error, target, title),
    }));
  }

  const skip = occurrenceWriter(skipNextTarget, SCHEDULE_COPY.skipFailed);
  const unskip = occurrenceWriter(unskipTarget, SCHEDULE_COPY.unskipFailed);
  const runNow = createMutation(() => ({
    mutationFn: (target: ScheduleTarget) => runNowTarget(client, target),
    onMutate: startOver,
    onSuccess: (outcome: RunNowOutcome, target: ScheduleTarget) => {
      options.onRunNow?.(outcome, target);
      settle(target);
    },
    onError: (error: unknown, target: ScheduleTarget) =>
      answer(error, target, SCHEDULE_COPY.runNowFailed),
  }));

  return {
    pause,
    resume,
    cancel,
    newChat,
    skip,
    unskip,
    runNow,
    get notice(): ScheduleNotice | null {
      return notice;
    },
    dismiss(): void {
      notice = null;
    },
    get busy(): boolean {
      return (
        pause.isPending ||
        resume.isPending ||
        cancel.isPending ||
        newChat.isPending ||
        skip.isPending ||
        unskip.isPending ||
        runNow.isPending
      );
    },
  };
}
